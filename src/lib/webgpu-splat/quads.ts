import type { Draw, FramePass } from 'vgpu';

/**
 * Splat quads as indexed geometry: 4 corners per splat (shared by its two triangles, so the projection in
 * splat.wgsl runs 4 times instead of 6) and QUADS_PER_INSTANCE splats per instance, since GPUs handle
 * thousands of 4-vertex instances poorly. splat.wgsl works out the splat from both indices.
 */
/** Must match splat.wgsl. */
const QUADS_PER_INSTANCE = 128;
const INDICES_PER_QUAD = 6;

export interface QuadGeometry {
  indexBuffer: GPUBuffer;
  indexFormat: 'uint16';
  indexCount: number;
}

export function createQuadGeometry(device: GPUDevice): QuadGeometry {
  const indices = new Uint16Array(QUADS_PER_INSTANCE * INDICES_PER_QUAD);
  for (let q = 0; q < QUADS_PER_INSTANCE; q++) {
    // Corners 0 (-,-) 1 (+,-) 2 (+,+) 3 (-,+).
    indices.set([0, 1, 2, 0, 2, 3].map((corner) => q * 4 + corner), q * INDICES_PER_QUAD);
  }
  const indexBuffer = device.createBuffer({ label: 'splat-quads', size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(indexBuffer, 0, indices);
  return { indexBuffer, indexFormat: 'uint16', indexCount: indices.length };
}

/** Draws the first `count` splats of the order, back to front: the full groups, then what is left. */
export function drawSplats(pass: FramePass, splats: Draw, count: number) {
  const groups = Math.floor(count / QUADS_PER_INSTANCE);
  const rest = count % QUADS_PER_INSTANCE;
  if (groups > 0) pass.draw(splats, { instances: groups });
  if (rest > 0) pass.draw(splats, { instances: 1, firstInstance: groups, indices: rest * INDICES_PER_QUAD });
}
