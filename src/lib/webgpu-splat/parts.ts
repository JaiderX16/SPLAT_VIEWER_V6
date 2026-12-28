import { buildVoxelGrid, CollisionGrid, floorCutHeight, type VoxelGridData } from './collision.ts';
import { buildLod, type LodTree } from './lod.ts';
import type { Vec3 } from './math.ts';
import { giantSize } from './noise.ts';
import { buildOcclusionGrid, type OcclusionGrid } from './occlusion.ts';
import { encodeSpz, gunzip, gzip, type SplatArrays } from './spz.ts';

/**
 * `.lods`: a scene in one file, read in pieces with HTTP ranges. The scene is cut into parts (nodes of its LOD
 * tree); each has a few levels of detail, every one a complete SPZ: the coarsest levels of all the parts come first
 * and are always loaded, so the whole scene shows at once, and the worker then asks for the finer levels of the
 * parts the camera sees big enough. What needs the whole scene (collisions, occluders, the floor) is worked out
 * when the file is written.
 *
 * Layout: "LODS", version (u32), header length (u32), header (JSON), blobs. Offsets count from the first blob.
 */
const MAGIC = 0x53444f4c; // "LODS"
const VERSION = 1;
const PREAMBLE = 12;
/** First request: enough for the header of most scenes. */
const FIRST_BYTES = 131072;
/** Most splats in a part: each one is decoded and its tree built in one go in the worker. */
const PART_SPLATS = 40_000;
/** Tree nodes up to this many splats become one merged splat, per level, coarsest first; the last level is the splats. */
const LEVEL_NODES = [64, 16];
/** Up axis of the viewer's scenes (viewerHandle.ts CAMERA.UP): the floor cut is stored for it. */
const UP: Vec3 = [0, -1, 0];

type Span = [offset: number, bytes: number];

export interface PartLevel {
  /** Null for the coarsest, which comes in `overview`. */
  blob: Span | null;
  count: number;
  /** Radius that 90 % of its splats stay under: how blurry the level is. */
  radius: number;
}

export interface PartsHeader {
  splats: number;
  /** The coarsest level of every part, one after another. */
  overview: Span;
  parts: { center: Vec3; half: number; maxRadius: number; levels: PartLevel[] }[];
  giant: number;
  quantiles: number[];
  /** Collision bits and occluder depths, gzip; null for scenes too small for a voxel grid. */
  grid: { origin: Vec3; voxel: number; dims: Vec3; blob: Span } | null;
  cut: { axis: number; sign: number; height: number } | null;
}

// ─── Reading ──────────────────────────────────────────────────────────────────
export class PartsFile {
  readonly header: PartsHeader;
  private readonly url: string;
  private readonly base: number;
  /** The start of the file, or all of it when the server ignores ranges. */
  private readonly head: Uint8Array;

  private constructor(url: string, header: PartsHeader, base: number, head: Uint8Array) {
    this.url = url;
    this.header = header;
    this.base = base;
    this.head = head;
  }

  static async open(url: string, signal: AbortSignal): Promise<PartsFile> {
    let head = await fetchRange(url, 0, FIRST_BYTES, signal, 'no-cache');
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (head.length < PREAMBLE || view.getUint32(0, true) !== MAGIC) throw new Error('El archivo no es una escena por partes (.lods)');
    if (view.getUint32(4, true) !== VERSION) throw new Error('Esta escena por partes es de una versión que el visor no conoce');
    const base = PREAMBLE + view.getUint32(8, true);
    if (head.length < base) head = await fetchRange(url, 0, base, signal, 'no-cache');
    return new PartsFile(url, JSON.parse(new TextDecoder().decode(head.subarray(PREAMBLE, base))) as PartsHeader, base, head);
  }

  /** `fresh` skips the browser's cache: after a file is replaced under the same name, it can still hold pieces of the old one. */
  async read([offset, bytes]: Span, signal: AbortSignal, fresh = false): Promise<Uint8Array> {
    const from = this.base + offset;
    if (from + bytes <= this.head.length) return this.head.subarray(from, from + bytes);
    return fetchRange(this.url, from, bytes, signal, fresh ? 'reload' : 'default');
  }

  async grid(signal: AbortSignal, fresh = false): Promise<{ voxels: VoxelGridData; occluders: OcclusionGrid } | null> {
    const g = this.header.grid;
    if (!g) return null;
    const { origin, voxel, dims } = g;
    const data = await gunzip(await this.read(g.blob, signal, fresh));
    const bits = (dims[0] * dims[1] * dims[2] + 7) >> 3;
    return { voxels: { origin, voxel, dims, bits: data.slice(0, bits) }, occluders: { origin, voxel, dims, density: data.slice(bits) } };
  }
}

async function fetchRange(url: string, from: number, bytes: number, signal: AbortSignal, cache: 'default' | 'no-cache' | 'reload'): Promise<Uint8Array> {
  const response = await fetch(url, { signal, cache, headers: { Range: `bytes=${from}-${from + bytes - 1}` } });
  if (!response.ok) throw new Error(`HTTP ${response.status} al descargar la escena`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (response.status === 206) return data;
  // The whole file came. From the start it is kept as it is (PartsFile.head), so this happens once.
  return from === 0 ? data : data.subarray(from, from + bytes);
}

// ─── Which parts to load ──────────────────────────────────────────────────────
/**
 * The level a part should be at, given how far its nearest point is: the coarsest whose splats look smaller than
 * `px`, never coarser than the one it has.
 */
export function wantedLevel(levels: PartLevel[], current: number, pxPerUnit: number, px: number) {
  let level = current;
  while (level < levels.length - 1 && levels[level].radius * pxPerUnit > px) level++;
  return level;
}

// ─── Writing (convert.ts) ─────────────────────────────────────────────
/** Splats `index[…]` of a scene. */
function pick(s: SplatArrays, index: ArrayLike<number>): SplatArrays {
  const count = index.length;
  const out: SplatArrays = { count, positions: new Float32Array(count * 3), scales: new Float32Array(count * 3), quats: new Uint32Array(count), colors: new Uint32Array(count) };
  for (let j = 0; j < count; j++) {
    const i = index[j];
    out.positions.set(s.positions.subarray(i * 3, i * 3 + 3), j * 3);
    out.scales.set(s.scales.subarray(i * 3, i * 3 + 3), j * 3);
    out.quats[j] = s.quats[i];
    out.colors[j] = s.colors[i];
  }
  return out;
}

/** 90th percentile: judged by the median, a level was taken as sharp enough with half of its splats still too big. */
const typicalMax = (values: Float32Array) => values.sort()[Math.floor((values.length - 1) * 0.9)];

/** The nodes under `root` with at most `size` splats (or no children), in Morton order. */
function frontier(tree: LodTree, root: number, size: number) {
  const out: number[] = [], stack = [root];
  while (stack.length) {
    const k = stack.pop()!;
    if (tree.size[k] <= size || tree.child[k] < 0) out.push(k);
    else for (let c = tree.child[k] + tree.children[k] - 1; c >= tree.child[k]; c--) stack.push(c);
  }
  return out;
}

export async function writeParts(scene: SplatArrays, radii: Float32Array, quantiles: number[], onProgress?: (done: number) => void): Promise<Uint8Array> {
  const { count, positions } = scene;
  const alphas = Uint8Array.from(scene.colors, (c) => c >>> 24);
  const voxels = buildVoxelGrid(positions, alphas, count);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count * 3; i++) {
    lo[i % 3] = Math.min(lo[i % 3], positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], positions[i]);
  }
  const [origin, size] = voxels ? [voxels.origin, voxels.dims.map((d) => d * voxels.voxel)] : [lo, hi.map((h, a) => Math.max(h - lo[a], 1e-6))];
  const tree = buildLod(positions, scene.scales, scene.quats, scene.colors, radii, count, origin, size);
  const merged: SplatArrays = { count: tree.nodes, positions: tree.mean, scales: tree.scales, quats: tree.quats, colors: tree.colors };

  const blobs: Uint8Array[] = [];
  let offset = 0;
  const put = (data: Uint8Array): Span => {
    blobs.push(data);
    offset += data.length;
    return [offset - data.length, data.length];
  };

  const roots = frontier(tree, 0, PART_SPLATS);
  const coarse = roots.map((root) => frontier(tree, root, LEVEL_NODES[0]));
  const overview = put(await encodeSpz(pick(merged, coarse.flat())));
  let grid: PartsHeader['grid'] = null, cut: PartsHeader['cut'] = null;
  if (voxels) {
    const { density } = buildOcclusionGrid(voxels, positions, alphas, scene.scales, count);
    const both = new Uint8Array(voxels.bits.length + density.length);
    both.set(voxels.bits);
    both.set(density, voxels.bits.length);
    grid = { origin: voxels.origin, voxel: voxels.voxel, dims: voxels.dims, blob: put(await gzip(both)) };
    const ground = CollisionGrid.create(voxels, UP);
    if (ground && ground.floor !== null) {
      const { axis, sign, floor, voxel } = ground;
      cut = { axis, sign, height: floorCutHeight(positions, count, axis, sign, floor, voxel) };
    }
  }

  const parts: PartsHeader['parts'] = [];
  for (const [p, root] of roots.entries()) {
    onProgress?.(p / roots.length);
    const levels: PartLevel[] = [];
    for (const [l, nodes] of LEVEL_NODES.entries()) {
      const at = l === 0 ? coarse[p] : frontier(tree, root, nodes);
      const radius = typicalMax(Float32Array.from(at, (k) => tree.radius[k]));
      // A level hardly lighter than the splats themselves is not worth its download.
      if (l > 0 && at.length > tree.size[root] / 3) continue;
      levels.push({ blob: l === 0 ? null : put(await encodeSpz(pick(merged, at))), count: at.length, radius });
    }
    const own = tree.perm.subarray(tree.first[root], tree.first[root] + tree.size[root]);
    levels.push({ blob: put(await encodeSpz(pick(scene, own))), count: own.length, radius: typicalMax(Float32Array.from(own, (i) => radii[i])) });
    const box = [0, 1, 2].map((a) => [tree.lo[root * 3 + a], tree.hi[root * 3 + a]]);
    parts.push({
      center: box.map(([a, b]) => (a + b) / 2) as Vec3,
      half: Math.hypot(...box.map(([a, b]) => (b - a) / 2)),
      maxRadius: tree.maxRadius[root],
      levels,
    });
  }

  const header: PartsHeader = { splats: count, overview, parts, giant: giantSize(radii, count), quantiles, grid, cut };
  const json = new TextEncoder().encode(JSON.stringify(header, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(7)) : v)));
  const file = new Uint8Array(PREAMBLE + json.length + offset);
  const view = new DataView(file.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, json.length, true);
  file.set(json, PREAMBLE);
  let at = PREAMBLE + json.length;
  for (const blob of blobs) {
    file.set(blob, at);
    at += blob.length;
  }
  return file;
}
