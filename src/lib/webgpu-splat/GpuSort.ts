import cullShader from './cull.wgsl?raw';
import radixShader from './radix.wgsl?raw';
import type { PackedOcclusion } from './occlusion';

/**
 * Culls and sorts the splats on the GPU, right before they are drawn. The worker only walks the LOD tree and
 * lists what is left (`setList`); here each splat of that list is tested against the current camera and the
 * survivors are sorted by depth, so the order is never behind the camera.
 *
 * Plain WebGPU instead of vgpu's `compute`: bind groups change per pass, and the work has its own timestamps.
 */
const RUN = 16; // cull.wgsl
const ITEMS = 2048; // radix.wgsl
const LEVELS = 12;
const UNIFORM_WORDS = 64 + LEVELS * 4;

export interface CullView {
  viewProj: Float32Array;
  view: Float32Array;
  /** proj[0] and proj[5]. */
  scaleX: number;
  scaleY: number;
  splatScale: number;
  /** Drop what has no pixel on screen (hide-unseen); off keeps splats centred within the loose margin. */
  tight: boolean;
  hideNoise: boolean;
  /** Share of the splats to keep, 0–1. */
  keep: number;
}

/** What the worker found (protocol.ts 'cut'). */
export interface CullList {
  entries: Uint32Array;
  runs: number;
  singles: number;
  mergedBase: number;
  giant: number;
  /** Floor cut: splats with sign × position[axis] under `height` go. */
  cut: { axis: number; sign: number; height: number } | null;
  occlusion: PackedOcclusion | null;
}

export interface CullStats {
  /** Lanes of the list these counts belong to. */
  lanes: number;
  drawn: number;
  offscreen: number;
  noisy: number;
  underground: number;
  occluded: number;
  thinned: number;
  /** GPU time, ms (null without timestamp queries). */
  ms: number | null;
}

type Kernel = 'cull' | 'histogram' | 'reduce' | 'scanTop' | 'scanDown' | 'reorder' | 'finish';

const STORAGE = 0x80 | 0x8 | 0x4; // GPUBufferUsage.STORAGE | COPY_DST | COPY_SRC

export class GpuSort {
  /** Splat indices, farthest first; replaced when it grows (`onOrder`). */
  order: GPUBuffer;
  private readonly device: GPUDevice;
  private readonly onOrder: (order: GPUBuffer) => void;
  private readonly drawArgs: GPUBuffer;
  private kernels: Record<Kernel, GPUComputePipeline> | null = null;

  private readonly uniforms: GPUBuffer;
  private readonly uniformData = new ArrayBuffer(UNIFORM_WORDS * 4);
  private readonly counters: GPUBuffer;
  private readonly firstPass: GPUBuffer;
  private readonly secondPass: GPUBuffer;
  private readonly dispatch: GPUBuffer;
  private readonly sums2: GPUBuffer;
  private entries: GPUBuffer;
  private occ: GPUBuffer;
  private keysA!: GPUBuffer;
  private keysB!: GPUBuffer;
  private valuesB!: GPUBuffer;
  private sums0!: GPUBuffer;
  private sums1!: GPUBuffer;
  private splats: GPUBuffer | null = null;
  private blocks: GPUBuffer | null = null;
  private capacity = 0;
  private groups: Record<string, GPUBindGroup> | null = null;

  private list: Omit<CullList, 'entries'> | null = null;
  lanes = 0;

  private readonly queries: GPUQuerySet | null;
  private readonly resolved: GPUBuffer | null;
  private readonly readback: GPUBuffer;
  private reading = false;
  private disposed = false;

  constructor(device: GPUDevice, drawArgs: GPUBuffer, onOrder: (order: GPUBuffer) => void) {
    this.device = device;
    this.drawArgs = drawArgs;
    this.onOrder = onOrder;
    const buffer = (label: string, size: number, usage = STORAGE) => device.createBuffer({ label, size, usage });
    this.uniforms = buffer('cull-uniforms', UNIFORM_WORDS * 4, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.counters = buffer('cull-counters', 24);
    this.firstPass = buffer('sort-pass-1', 12);
    this.secondPass = buffer('sort-pass-2', 12);
    this.dispatch = buffer('sort-dispatch', 24, STORAGE | GPUBufferUsage.INDIRECT);
    this.sums2 = buffer('sort-sums-2', 256 * 4);
    this.entries = buffer('cull-entries', 16);
    this.occ = buffer('cull-occluders', 16);
    this.order = buffer('order', 16);
    const timed = device.features.has('timestamp-query');
    this.queries = timed ? device.createQuerySet({ label: 'sort-time', type: 'timestamp', count: 2 }) : null;
    this.resolved = timed ? buffer('sort-time', 16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC) : null;
    this.readback = buffer('cull-readback', 40, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
  }

  async compile() {
    const { device } = this;
    const cull = device.createShaderModule({ label: 'cull', code: cullShader });
    const radix = device.createShaderModule({ label: 'radix', code: radixShader });
    const make = (module: GPUShaderModule, entryPoint: string) =>
      device.createComputePipelineAsync({ label: entryPoint, layout: 'auto', compute: { module, entryPoint } });
    const names = ['histogram', 'reduce', 'scanTop', 'scanDown', 'reorder', 'finish'] as const;
    const [main, ...rest] = await Promise.all([make(cull, 'cs_main'), ...names.map((name) => make(radix, name))]);
    this.kernels = { cull: main, ...Object.fromEntries(names.map((name, i) => [name, rest[i]])) } as Record<Kernel, GPUComputePipeline>;
  }

  bindScene(splats: GPUBuffer, blocks: GPUBuffer) {
    this.splats = splats;
    this.blocks = blocks;
    this.groups = null;
  }

  /** Takes the worker's list; its arrays are uploaded, not kept. */
  setList(list: CullList) {
    const { entries, ...rest } = list;
    const count = list.runs + list.singles;
    this.entries = this.upload(this.entries, 'cull-entries', entries, count);
    if (list.occlusion) this.occ = this.upload(this.occ, 'cull-occluders', list.occlusion.cells, list.occlusion.cells.length);
    this.list = rest;
    this.lanes = list.runs * RUN + list.singles;
    this.reserve(this.lanes);
  }

  /** Lists the first `count` splats: the whole scene, before it has a LOD tree. */
  setAll(count: number) {
    const runs = Math.ceil(count / RUN);
    const entries = Uint32Array.from({ length: runs }, (_, i) => ((i * RUN) | ((Math.min(RUN, count - i * RUN) - 1) << 27)) >>> 0);
    this.setList({ entries, runs, singles: 0, mergedBase: 0xffffffff, giant: Infinity, cut: null, occlusion: null });
  }

  clear() {
    this.list = null;
    this.lanes = 0;
  }

  /** Submits the culling and sort for this view, ahead of the frame that draws `order`. */
  run(v: CullView, onStats: (stats: CullStats) => void): boolean {
    const { device, kernels, list, lanes } = this;
    if (!kernels || !list || lanes === 0 || !this.splats) return false;
    this.writeUniforms(v, list);
    const groups = Math.ceil(lanes / ITEMS);
    device.queue.writeBuffer(this.firstPass, 0, new Uint32Array([lanes, groups, 0]));
    const bind = (this.groups ??= this.bindGroups(kernels));

    const encoder = device.createCommandEncoder({ label: 'cull-sort' });
    encoder.clearBuffer(this.counters);
    const pass = encoder.beginComputePass({
      label: 'cull-sort',
      timestampWrites: this.queries ? { querySet: this.queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } : undefined,
    });
    const go = (kernel: Kernel, group: string, x: number | [GPUBuffer, number]) => {
      pass.setPipeline(kernels[kernel]);
      pass.setBindGroup(0, bind[group]);
      if (typeof x === 'number') pass.dispatchWorkgroups(x);
      else pass.dispatchWorkgroupsIndirect(x[0], x[1]);
    };
    const sort = (n: 1 | 2, perGroup: number | [GPUBuffer, number], per256: number | [GPUBuffer, number]) => {
      go('histogram', `histogram${n}`, perGroup);
      go('reduce', 'reduce0', perGroup);
      go('reduce', 'reduce1', per256);
      go('scanTop', 'scanTop', 1);
      go('scanDown', 'scanDown1', per256);
      go('scanDown', 'scanDown0', perGroup);
      go('reorder', `reorder${n}`, perGroup);
    };
    go('cull', 'cull', Math.ceil(lanes / 256));
    go('finish', 'finish', 1);
    sort(1, groups, Math.ceil(groups / 256));
    sort(2, [this.dispatch, 0], [this.dispatch, 12]);
    pass.end();

    const read = !this.reading;
    if (read) {
      encoder.copyBufferToBuffer(this.counters, 0, this.readback, 0, 24);
      if (this.queries && this.resolved) {
        encoder.resolveQuerySet(this.queries, 0, 2, this.resolved, 0);
        encoder.copyBufferToBuffer(this.resolved, 0, this.readback, 24, 16);
      }
    }
    device.queue.submit([encoder.finish()]);
    if (read) void this.readStats(lanes, onStats);
    return true;
  }

  dispose() {
    this.disposed = true;
    this.queries?.destroy();
    for (const b of [
      this.uniforms, this.counters, this.firstPass, this.secondPass, this.dispatch, this.sums2, this.entries, this.occ, this.order,
      this.resolved, this.readback, this.keysA, this.keysB, this.valuesB, this.sums0, this.sums1,
    ]) b?.destroy();
  }

  /** Bytes of the buffers that grow with the scene. */
  get bytes() {
    return [this.entries, this.occ, this.order, this.keysA, this.keysB, this.valuesB, this.sums0, this.sums1].reduce((sum, b) => sum + (b?.size ?? 0), 0);
  }

  private async readStats(lanes: number, onStats: (stats: CullStats) => void) {
    this.reading = true;
    try {
      await this.readback.mapAsync(GPUMapMode.READ);
      const data = this.readback.getMappedRange().slice(0);
      this.readback.unmap();
      if (this.disposed) return;
      const [drawn, offscreen, noisy, underground, occluded, thinned] = new Uint32Array(data, 0, 6);
      const [from, to] = new BigUint64Array(data, 24, 2);
      onStats({ lanes, drawn, offscreen, noisy, underground, occluded, thinned, ms: this.queries && to > from ? Number(to - from) / 1e6 : null });
    } catch {
      // The device or the buffer went away with the viewer.
    } finally {
      this.reading = false;
    }
  }

  private writeUniforms(v: CullView, list: Omit<CullList, 'entries'>) {
    const f = new Float32Array(this.uniformData), u = new Uint32Array(this.uniformData);
    const occ = list.occlusion;
    f.set(v.viewProj, 0);
    if (occ) f.set(occ.viewProj, 16);
    f.set([v.view[2], v.view[6], v.view[10], v.view[14]], 32);
    f.set([v.scaleX, v.scaleY, v.splatScale, Math.min(list.giant, 1e30)], 36);
    f.set([0, 0, 0, -1e30], 40);
    if (list.cut) {
      f[40 + list.cut.axis] = list.cut.sign;
      f[43] = list.cut.height;
    }
    u.set([this.lanes, list.runs, list.mergedBase, (v.tight ? 1 : 0) | (v.hideNoise ? 2 : 0) | (occ && v.tight ? 4 : 0)], 44);
    f[48] = v.keep;
    if (occ) {
      f.set([occ.front, occ.nearest, occ.stretch], 49);
      f.set([occ.tileScaleX, occ.tileScaleY, occ.tileOffsetX, occ.tileOffsetY], 52);
      f.set([occ.reachX, occ.reachY, occ.scaleX, occ.scaleY], 56);
      u.set([occ.tw, occ.th, occ.levels.length], 60);
      occ.levels.forEach(({ offset, w, h }, i) => u.set([offset, w, h, 0], 64 + i * 4));
    }
    this.device.queue.writeBuffer(this.uniforms, 0, this.uniformData);
  }

  private bindGroups(k: Record<Kernel, GPUComputePipeline>): Record<string, GPUBindGroup> {
    const group = (kernel: Kernel, buffers: Record<number, GPUBuffer>) =>
      this.device.createBindGroup({
        label: kernel,
        layout: k[kernel].getBindGroupLayout(0),
        entries: Object.entries(buffers).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })),
      });
    const { keysA, keysB, valuesB, order, sums0, sums1, sums2, firstPass, secondPass, counters } = this;
    return {
      cull: group('cull', { 0: this.uniforms, 1: this.splats!, 2: this.blocks!, 3: this.entries, 4: this.occ, 5: keysA, 6: order, 7: counters }),
      finish: group('finish', { 0: counters, 1: secondPass, 2: this.dispatch, 3: this.drawArgs }),
      // Two passes: from (keysA, order) to B and back, so the result ends in `order`.
      histogram1: group('histogram', { 0: firstPass, 1: keysA, 5: sums0 }),
      histogram2: group('histogram', { 0: secondPass, 1: keysB, 5: sums0 }),
      reduce0: group('reduce', { 0: sums0, 1: sums1 }),
      reduce1: group('reduce', { 0: sums1, 1: sums2 }),
      scanTop: group('scanTop', { 0: sums2 }),
      scanDown1: group('scanDown', { 0: sums1, 1: sums2 }),
      scanDown0: group('scanDown', { 0: sums0, 1: sums1 }),
      reorder1: group('reorder', { 0: firstPass, 1: keysA, 2: order, 3: keysB, 4: valuesB, 5: sums0 }),
      reorder2: group('reorder', { 0: secondPass, 1: keysB, 2: valuesB, 3: keysA, 4: order, 5: sums0 }),
    };
  }

  /** Writes `count` items of `data`, into a new buffer (a quarter bigger) if they do not fit. */
  private upload(buffer: GPUBuffer, label: string, data: Uint32Array | Float32Array, count: number) {
    if (count * 4 > buffer.size) {
      buffer.destroy(); // deferred by WebGPU until submitted work is done with it
      buffer = this.device.createBuffer({ label, size: Math.ceil(count * 1.25) * 4, usage: STORAGE });
      this.groups = null;
    }
    if (count > 0) this.device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, count * 4);
    return buffer;
  }

  /** Room for `lanes` items: grows with some slack, and shrinks when it is far too big. */
  private reserve(lanes: number) {
    if (lanes <= this.capacity && lanes * 4 >= this.capacity) return;
    const capacity = Math.max(ITEMS, Math.ceil((lanes * 1.25) / ITEMS) * ITEMS);
    if (capacity === this.capacity) return;
    const groups = capacity / ITEMS;
    for (const b of [this.keysA, this.keysB, this.valuesB, this.sums0, this.sums1, this.order]) b?.destroy();
    const make = (label: string, items: number) => this.device.createBuffer({ label, size: items * 4, usage: STORAGE });
    this.keysA = make('sort-keys-a', capacity);
    this.keysB = make('sort-keys-b', capacity);
    this.valuesB = make('sort-values-b', capacity);
    this.order = make('order', capacity);
    this.sums0 = make('sort-sums-0', groups * 256);
    this.sums1 = make('sort-sums-1', Math.ceil(groups / 256) * 256);
    this.capacity = capacity;
    this.groups = null;
    this.onOrder(this.order);
  }
}
