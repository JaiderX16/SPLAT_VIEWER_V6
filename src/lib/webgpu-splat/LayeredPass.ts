import splatShader from './splat.wgsl?raw';
import layersShader from './layers.wgsl?raw';
import type { QuadGeometry } from './quads';

/**
 * Draws the sorted splats nearest first, in layers, into an offscreen target. After each layer, pixels that are
 * already opaque are closed with the depth test, so the GPU skips whatever lies behind: most of the painting
 * where many surfaces overlap. The projection of each splat is worked out once per frame, in compute.
 *
 * Nearest first needs what is left to see of each pixel (its alpha) with more than 8 bits: the target is
 * half float. Reveal and point cloud are drawn the plain way (SplatRenderer.ts).
 *
 * Plain WebGPU, like GpuSort.ts: vgpu targets cannot share a depth buffer.
 */
const LAYERS = 3;
const PROJECTED_BYTES = 20;
const CAMERA_FLOATS = 80;
/** layers.wgsl `Layers`: 4 draws of 5 words, the dispatch, 4 first instances, the count. */
const LAYERS_WORDS = 4 * 5 + 3 + 4 + 1;
const DISPATCH_OFFSET = 4 * 5 * 4;
export const LAYERED_FORMAT = 'rgba16float';
const DEPTH_FORMAT = 'depth16unorm';

export interface LayeredView {
  view: Float32Array;
  proj: Float32Array;
  /** Of the target, in pixels. */
  size: [number, number];
  splatScale: number;
  ortho: boolean;
  /** splat.wgsl `params.w`. */
  clampTan: number;
}

export class LayeredPass {
  private readonly device: GPUDevice;
  private readonly quads: QuadGeometry;
  private readonly drawArgs: GPUBuffer;
  private readonly camera: GPUBuffer;
  private readonly cameraData = new Float32Array(CAMERA_FLOATS);
  private readonly screen: GPUBuffer;
  private readonly layerIndex: GPUBuffer;
  private readonly layers: GPUBuffer;
  private projected: GPUBuffer | null = null;
  private depth: GPUTexture | null = null;
  private pipelines: { layers: GPUComputePipeline; project: GPUComputePipeline; draw: GPURenderPipeline; close: GPURenderPipeline } | null = null;
  private scene: { splats: GPUBuffer; order: GPUBuffer; blocks: GPUBuffer } | null = null;
  private groups: { layers: GPUBindGroup; project: GPUBindGroup; draw: GPUBindGroup; index: GPUBindGroup[] } | null = null;
  private closing: { texture: GPUTexture; group: GPUBindGroup } | null = null;

  private readonly queries: GPUQuerySet | null;
  private readonly resolved: GPUBuffer | null;
  private readonly readback: GPUBuffer | null;
  private reading = false;
  private disposed = false;

  constructor(device: GPUDevice, quads: QuadGeometry, drawArgs: GPUBuffer) {
    this.device = device;
    this.quads = quads;
    this.drawArgs = drawArgs;
    const buffer = (label: string, size: number, usage: number) => device.createBuffer({ label, size, usage });
    const uniform = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.camera = buffer('layers-camera', CAMERA_FLOATS * 4, uniform);
    this.screen = buffer('layers-screen', 16, uniform);
    this.layerIndex = buffer('layers-index', 256 * LAYERS, uniform);
    for (let i = 0; i < LAYERS; i++) device.queue.writeBuffer(this.layerIndex, i * 256, new Uint32Array([i, 0, 0, 0]));
    this.layers = buffer('layers', LAYERS_WORDS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT);
    const timed = device.features.has('timestamp-query');
    this.queries = timed ? device.createQuerySet({ label: 'layers-time', type: 'timestamp', count: 2 }) : null;
    this.resolved = timed ? buffer('layers-time', 16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC) : null;
    this.readback = timed ? buffer('layers-readback', 16, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST) : null;
  }

  async compile() {
    const { device } = this;
    const half = device.features.has('shader-f16') ? 'enable f16;\nalias HalfColor = vec4<f16>;' : 'alias HalfColor = vec4f;';
    const module = device.createShaderModule({ label: 'layers', code: `${half}\n${splatShader}\n${layersShader}` });
    const compute = (entryPoint: string, constants?: Record<string, number>) =>
      device.createComputePipelineAsync({ label: entryPoint, layout: 'auto', compute: { module, entryPoint, constants } });
    // Under what is already there: it only adds what the pixel still lets through.
    const under: GPUBlendComponent = { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' };
    const [layers, project, draw, close] = await Promise.all([
      compute('cs_layers', { LAYERS }),
      compute('cs_project'),
      device.createRenderPipelineAsync({
        label: 'layers-draw',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_layer' },
        fragment: { module, entryPoint: 'fs_layer', targets: [{ format: LAYERED_FORMAT, blend: { color: under, alpha: under } }] },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'layers-close',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_close' },
        fragment: { module, entryPoint: 'fs_close', targets: [] },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'always' },
      }),
    ]);
    this.pipelines = { layers, project, draw, close };
  }

  bindScene(splats: GPUBuffer, order: GPUBuffer, blocks: GPUBuffer) {
    this.scene = { splats, order, blocks };
    this.groups = null;
  }

  /** Submits the drawing into `target` (LAYERED_FORMAT), ahead of the frame that shows it. */
  run(target: GPUTexture, v: LayeredView, onTime: (ms: number) => void) {
    const { device, pipelines, scene } = this;
    if (!pipelines || !scene) return;
    const [w, h] = v.size;
    const c = this.cameraData;
    c.set(v.view, 0);
    c.set(v.proj, 16);
    c.set([w, h, (v.proj[0] * w) / 2, (v.proj[5] * h) / 2, v.splatScale, 0, v.ortho ? 1 : 0, v.clampTan], 32);
    device.queue.writeBuffer(this.camera, 0, c);
    device.queue.writeBuffer(this.screen, 0, new Float32Array([w, h, 0, 0]));
    const groups = (this.groups ??= this.bindGroups(scene));
    if (this.depth?.width !== w || this.depth.height !== h) {
      this.depth?.destroy();
      this.depth = device.createTexture({ label: 'layers-depth', size: [w, h], format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
    if (this.closing?.texture !== target) {
      const layout = pipelines.close.getBindGroupLayout(0);
      this.closing = { texture: target, group: device.createBindGroup({ label: 'layers-close', layout, entries: [{ binding: 0, resource: target.createView() }] }) };
    }
    const color = target.createView(), depth = this.depth.createView();
    const { queries } = this;

    const encoder = device.createCommandEncoder({ label: 'layers' });
    const compute = encoder.beginComputePass({
      label: 'layers-project',
      timestampWrites: queries ? { querySet: queries, beginningOfPassWriteIndex: 0 } : undefined,
    });
    compute.setPipeline(pipelines.layers);
    compute.setBindGroup(0, groups.layers);
    compute.dispatchWorkgroups(1);
    compute.setPipeline(pipelines.project);
    compute.setBindGroup(0, groups.project);
    compute.dispatchWorkgroupsIndirect(this.layers, DISPATCH_OFFSET);
    compute.end();
    for (let i = 0; i < LAYERS; i++) {
      const first = i === 0, last = i === LAYERS - 1;
      if (!first) {
        const close = encoder.beginRenderPass({
          label: 'layers-close',
          colorAttachments: [],
          depthStencilAttachment: { view: depth, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
        });
        close.setPipeline(pipelines.close);
        close.setBindGroup(0, this.closing.group);
        close.draw(3);
        close.end();
      }
      const pass = encoder.beginRenderPass({
        label: 'layers-draw',
        colorAttachments: [{ view: color, loadOp: first ? 'clear' : 'load', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
        depthStencilAttachment: { view: depth, depthLoadOp: first ? 'clear' : 'load', depthClearValue: 1, depthStoreOp: 'discard' },
        timestampWrites: queries && last ? { querySet: queries, endOfPassWriteIndex: 1 } : undefined,
      });
      pass.setPipeline(pipelines.draw);
      pass.setBindGroup(0, groups.draw);
      pass.setBindGroup(1, groups.index[i]);
      pass.setIndexBuffer(this.quads.indexBuffer, this.quads.indexFormat);
      pass.drawIndexedIndirect(this.layers, i * 20);
      pass.end();
    }
    const read = queries && !this.reading;
    if (read) {
      encoder.resolveQuerySet(queries, 0, 2, this.resolved!, 0);
      encoder.copyBufferToBuffer(this.resolved!, 0, this.readback!, 0, 16);
    }
    device.queue.submit([encoder.finish()]);
    if (read) void this.readTime(onTime);
  }

  /** Whether the projected splats fit in one buffer; without room for them the plain way does. */
  fits(order: GPUBuffer) {
    return (order.size / 4) * PROJECTED_BYTES <= this.device.limits.maxStorageBufferBindingSize;
  }

  get bytes() {
    return this.projected?.size ?? 0;
  }

  dispose() {
    this.disposed = true;
    this.queries?.destroy();
    this.depth?.destroy();
    for (const b of [this.camera, this.screen, this.layerIndex, this.layers, this.projected, this.resolved, this.readback]) b?.destroy();
  }

  private async readTime(onTime: (ms: number) => void) {
    this.reading = true;
    try {
      await this.readback!.mapAsync(GPUMapMode.READ);
      const [from, to] = new BigUint64Array(this.readback!.getMappedRange().slice(0));
      this.readback!.unmap();
      if (!this.disposed && to > from) onTime(Number(to - from) / 1e6);
    } catch {
      // The device or the buffer went away with the viewer.
    } finally {
      this.reading = false;
    }
  }

  private bindGroups({ splats, order, blocks }: NonNullable<LayeredPass['scene']>) {
    const { device, pipelines: p, drawArgs, layers, camera } = this;
    const bytes = (order.size / 4) * PROJECTED_BYTES;
    if (this.projected?.size !== bytes) {
      this.projected?.destroy();
      this.projected = device.createBuffer({ label: 'projected', size: bytes, usage: GPUBufferUsage.STORAGE });
    }
    const projected = this.projected;
    const group = (pipeline: GPUComputePipeline | GPURenderPipeline, buffers: Record<number, GPUBuffer>) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: Object.entries(buffers).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })),
      });
    return {
      layers: group(p!.layers, { 4: drawArgs, 6: layers }),
      project: group(p!.project, { 0: camera, 1: splats, 2: order, 3: blocks, 4: drawArgs, 5: projected }),
      draw: group(p!.draw, { 0: this.screen, 1: projected, 2: layers }),
      index: Array.from({ length: LAYERS }, (_, i) => device.createBindGroup({
        layout: p!.draw.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: { buffer: this.layerIndex, offset: i * 256, size: 16 } }],
      })),
    };
  }
}
