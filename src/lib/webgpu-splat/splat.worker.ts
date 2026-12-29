/// <reference lib="webworker" />
/**
 * Off-main-thread `.splat` pipeline:
 *   1. Streams the file with `fetch` and parses complete 32-byte records as
 *      they arrive (progressive loading — the first splats render while the
 *      rest is still downloading).
 *   2. Packs the splats in blocks of 256 into the 20-byte GPU layout (pack.ts)
 *      and transfers each packed chunk to the main thread (zero-copy).
 *   3. Once the whole scene is in, builds the LOD tree (lod.ts) and uploads its
 *      merged splats after the originals.
 *      `.spz` files go through the same steps once downloaded; `.lods` ones (parts.ts)
 *      show a coarse version first, then the detail of the parts the camera sees.
 *   4. Answers `sort` requests: walks the tree (skipping nodes off the screen or
 *      hidden, drawing small far nodes as their merged splat) and lists what is
 *      left. The GPU culls and sorts the listed splats (GpuSort.ts); before the
 *      tree is in, it takes them all.
 */
import {
  type LodParams,
  type MainToWorker,
  type SceneTransform,
  type WorkerToMain,
} from './protocol';
import { BLOCK_FLOATS, BLOCK_SPLATS, decompose, packBlock, quatMatrix, SPLAT_WORDS } from './pack';
import { buildLod, type LodTree } from './lod';
import { distanceQuantiles, readRecords, RECORD_BYTES, splatRadius } from './records';
import { decodeSpz, type SplatArrays } from './spz';
import { PartsFile, wantedLevel, type PartsHeader } from './parts';
import { Ranges } from './ranges';
import { buildVoxelGrid, floorCutHeight, SURFACE_ALPHA } from './collision';
import { FOOTPRINT, frustumTest, LOOSE_MARGIN, nodeInsideScreen, nodeReachesScreen, type FrustumParams } from './frustum';
import { buildOcclusionGrid, nodeOccluded, occlusionMap, packOcclusion, type OcclusionGrid } from './occlusion';
import { giantSize } from './noise';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** Parse/flush granularity: ~32k splats per GPU upload. */
const FLUSH_BYTES = RECORD_BYTES * 32768;
/** Loose clip-space margin (hide-unseen off): keeps large splats centred just off-screen. */
const CULL_MARGIN = 1 + LOOSE_MARGIN;
/** Must match the vertex shader's near cull. */
const NEAR_CULL = 0.05;
/** Splats fainter than this are transparent to picking rays (the collision grid shares the threshold). */
const PICK_MIN_ALPHA = SURFACE_ALPHA;
/** Most splats per run of the list (cull.wgsl). */
const RUN = 16;
/** Marks a listed node drawn as its merged splat. */
const MERGED = 0x80000000;
/**
 * Splat budget: the pass over the tree also counts what each larger merge size would list, in bins of
 * 1/HIST_STEPS of an octave from HIST_MIN px (1/8 px to 512 px); the smallest size that fits is then applied to
 * that pass's list, with no second pass. A bin is the exponent and top mantissa bits of the size as a float
 * (evenly spaced inside each octave): a logarithm per node took a good part of the walk.
 */
const HIST_MIN = 0.125;
const HIST_STEPS = 16;
const HIST_BINS = 12 * HIST_STEPS;
const HIST_SHIFT = 23 - Math.log2(HIST_STEPS);
const floatBits = new Float32Array(1);
const intBits = new Int32Array(floatBits.buffer);
floatBits[0] = HIST_MIN;
const HIST_BASE = intBits[0] >> HIST_SHIFT;
/** First bin whose merge size is above `px`. */
const binAbove = (px: number) => {
  if (px < HIST_MIN) return 0;
  floatBits[0] = px; // Infinity ends in the last bin too
  return Math.min(HIST_BINS, (intBits[0] >> HIST_SHIFT) - HIST_BASE + 1);
};
/** Merge size of a bin. */
const binSize = (b: number) => {
  intBits[0] = (HIST_BASE + b) << HIST_SHIFT;
  return floatBits[0];
};
/** Smaller tree nodes are not tested for occlusion as a whole: it costs more than the GPU testing their splats. */
const OCCLUSION_NODE = 128;

// ─── State ──────────────────────────────────────────────────────────────────
let loadToken = 0;
let abortController: AbortController | null = null;

/** Per splat, in the GPU's order: the file's, then Morton order once the tree is built. */
let positions: Float32Array = new Float32Array(0);
/** Per-splat opacity (0–255), used to ignore faint floaters when picking. */
let alphas = new Uint8Array(0);
/** Per-splat world radius (√ largest diagonal of Σ), for culling and screen size. */
let radii = new Float32Array(0);
/** Size above which a splat is a giant (noise.ts). */
let giant = Infinity;
/** While loading only: per-splat axis scales (3 each), quaternion bytes and rgba, for packing and the tree. */
let scales = new Float32Array(0);
let quats = new Uint32Array(0);
let colors = new Uint32Array(0);
let splatCount = 0;
/** Splats already packed and sent (whole blocks while streaming). */
let packedCount = 0;
/** Scene opacity per voxel for occlusion culling (hide-unseen); null until the whole scene is in. */
let occluders: OcclusionGrid | null = null;
/** Floor cut height for the loaded scene, worked out once (collision.ts floorCutHeight). */
let floorCut: { key: string; axis: number; sign: number; height: number } | null = null;
/** Roots of the LOD trees to draw: one for a whole scene, one per part of a `.lods`; empty while streaming. */
let roots: number[] = [];
let nodeCount = 0;
/** Box of the centres of the splats under each node (min, max), for the floor cut. */
let nodeBox = new Float32Array(0);
/** End of the GPU splats sent (a whole block). */
let gpuEnd = 0;
/** A `.lods` scene: its parts as they are now. Null for whole files. */
let streamed: { file: PartsFile; parts: Part[]; wanted: number[]; loading: number; loadedBytes: number; alphaThreshold: number; token: number;
  /** The coarsest level of every part, to go back to; part `i` is its splats `starts[i]`…`starts[i + 1]`. */
  overview: SplatArrays; starts: number[];
  /** GPU splats its parts may take before those out of view go back to their coarsest level. */
  room: number;
} | null = null;
/** Where the parts are in the GPU's splats and in the walk's nodes. */
let gpuRanges = new Ranges();
let nodeRanges = new Ranges();
/** GPU room of replaced parts: the list on screen may still draw them until the next one is sent. */
let retired: [start: number, length: number][] = [];
/** With this share of the room taken, only what is in view gets more detail. */
const ROOM_AHEAD = 0.7;
interface Part {
  level: number;
  /** The level it should be at for the camera (a download is under way when `busy`). */
  target: number;
  busy: boolean;
  seen: boolean;
  gpu: [start: number, length: number][];
  nodes: [start: number, length: number];
  /** Its splats at the current level, for picking. */
  picks: PickSplats;
}
interface PickSplats { positions: Float32Array<ArrayBufferLike>; alphas: Uint8Array; count: number }
/** Part downloads at a time. */
const PART_DOWNLOADS = 4;
/** A part whose download fails is tried again this many times. */
const PART_RETRIES = 2;
/**
 * What the walk reads of each tree node, together (it visits hundreds of thousands, and a cache miss per field
 * made it twice as slow): centre of the box of its splats' centres, half its diagonal, largest radius; lowest and
 * highest centre along the floor cut's up; mean and radius of its merged splat; then, as integers (`nodeInts`,
 * the same memory), its splat count, first child (−1: leaf), number of children (+ COARSE), first splat and the
 * GPU index of its merged splat.
 */
let nodeData = new Float32Array(0);
let nodeInts = new Int32Array(0);
const NODE = 16;
const LOW = 5, HIGH = 6, MEAN = 7, RADIUS = 10, SIZE = 11, CHILD = 12, CHILDREN = 13, FIRST = 14, STAND_IN = 15;
/** Its splats are merged ones themselves (a part's coarse levels): never noise. */
const COARSE = 256;
/** Smallest merged-splat radius in the tree under each node (itself included): how far down merging could reach. */
let nodeMinRadius = new Float32Array(0);
/** Merge size (px) the splat budget settled on last sort: the next one starts its walk just below it. */
let budgetPx = 0;
/** Whether last sort came near its budget: the next walk then counts what larger merge sizes would list. */
let nearBudget = false;
/** Shares of the budget a merge size kept while moving may list: a second walk costs more than what this is off. */
const HOLD_LEAST = 0.85;
const HOLD_MOST = 1.05;

let pendingSort: { viewProj: Float32Array; view: Float32Array; lod: LodParams; frustum: FrustumParams | null } | null = null;
/** Nodes to draw: leaves, whose splats are drawn one by one, and MERGED ones. */
let listNode = new Uint32Array(0);
/** Per listed node: the first budget bin from which a larger merge size no longer draws it (an ancestor stands in). */
let listUntil = new Uint8Array(0);
let runScratch = new Uint32Array(0);
let singleScratch = new Uint32Array(0);
/** Tree nodes a larger merge size would draw merged: node, its first bin and the first past it. */
let openNode = new Uint32Array(0);
let openFrom = new Uint8Array(0);
let openTo = new Uint8Array(0);
const nodeStack = new Int32Array(4096);
/** Per stacked node: the first budget bin at which its parent would be drawn merged instead. */
const parentBin = new Int32Array(4096);
/** Per stacked node: 1 when everything under its parent is ahead of the eye and on screen, so neither is tested again. */
const parentInside = new Uint8Array(4096);
/** Budget count per merge size, as differences between bins (see HIST_STEPS). */
const histogram = new Int32Array(HIST_BINS + 1);

function post(msg: WorkerToMain, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

// ─── Scene transform (3×3 linear part + translation) ─────────────────────────
interface Affine {
  m: Float64Array; // row-major 3×3
  t: [number, number, number];
}

function buildAffine(transform?: SceneTransform): Affine | null {
  if (!transform) return null;
  const [qx, qy, qz, qw] = transform.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = transform.scale ?? [1, 1, 1];
  const t = transform.position ?? [0, 0, 0];
  const isIdentity =
    qx === 0 && qy === 0 && qz === 0 && qw === 1 &&
    sx === 1 && sy === 1 && sz === 1 &&
    t[0] === 0 && t[1] === 0 && t[2] === 0;
  if (isIdentity) return null;
  const m = new Float64Array([
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy - qw * qz) * sy, 2 * (qx * qz + qw * qy) * sz,
    2 * (qx * qy + qw * qz) * sx, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz - qw * qx) * sz,
    2 * (qx * qz - qw * qy) * sx, 2 * (qy * qz + qw * qx) * sy, (1 - 2 * (qx * qx + qy * qy)) * sz,
  ]);
  return { m, t: [t[0], t[1], t[2]] };
}

// ─── Parsing ──────────────────────────────────────────────────────────────────
function ensureCapacity(splats: number) {
  if (positions.length >= splats * 3) return;
  const capacity = Math.max(splats, Math.ceil((positions.length / 3) * 1.5));
  const grow = <T extends Float32Array | Uint32Array | Uint8Array>(old: T, per: number, make: (n: number) => T) => {
    const next = make(capacity * per);
    next.set(old.subarray(0, splatCount * per));
    return next;
  };
  positions = grow(positions, 3, (n) => new Float32Array(n));
  alphas = grow(alphas, 1, (n) => new Uint8Array(n));
  radii = grow(radii, 1, (n) => new Float32Array(n));
  scales = grow(scales, 3, (n) => new Float32Array(n));
  quats = grow(quats, 1, (n) => new Uint32Array(n));
  colors = grow(colors, 1, (n) => new Uint32Array(n));
}

/** Adds splats to the per-splat arrays, through the scene transform. */
function addSplats(from: SplatArrays, affine: Affine | null) {
  ensureCapacity(splatCount + from.count);
  positions.set(from.positions.subarray(0, from.count * 3), splatCount * 3);
  scales.set(from.scales.subarray(0, from.count * 3), splatCount * 3);
  quats.set(from.quats.subarray(0, from.count), splatCount);
  colors.set(from.colors.subarray(0, from.count), splatCount);
  if (affine) for (let i = splatCount; i < splatCount + from.count; i++) transformSplat(i, affine);
  for (let i = splatCount; i < splatCount + from.count; i++) {
    alphas[i] = colors[i] >>> 24;
    radii[i] = splatRadius({ scales, quats }, i);
  }
  splatCount += from.count;
}

function transformSplat(i: number, { m: a, t }: Affine) {
  const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
  for (let p = 0; p < 3; p++) positions[i * 3 + p] = a[p * 3] * x + a[p * 3 + 1] * y + a[p * 3 + 2] * z + t[p];
  // Σ' = (A R S)(A R S)ᵀ, back to scales + rotation (any transform, also a non-uniform scale).
  const r = quatMatrix(quats[i], new Float64Array(9)), as = new Float64Array(9);
  for (let p = 0; p < 3; p++) {
    for (let q = 0; q < 3; q++) as[p * 3 + q] = (a[p * 3] * r[q] + a[p * 3 + 1] * r[3 + q] + a[p * 3 + 2] * r[6 + q]) * scales[i * 3 + q];
  }
  const c = (p: number, q: number) => as[p * 3] * as[q * 3] + as[p * 3 + 1] * as[q * 3 + 1] + as[p * 3 + 2] * as[q * 3 + 2];
  quats[i] = decompose(c(0, 0), c(0, 1), c(0, 2), c(1, 1), c(1, 2), c(2, 2), scales, i * 3);
}

/**
 * Packs splats `from`…`to` (one or more whole blocks, the last may be short) of the given arrays and sends
 * them as GPU splats starting at index `first`.
 */
function sendSplats(first: number, from: number, to: number, pos: Float32Array, sc: Float32Array, qs: Uint32Array, cs: Uint32Array, reveal: boolean) {
  const count = to - from;
  if (count <= 0) return;
  const blocks = Math.ceil(count / BLOCK_SPLATS);
  const data = new Uint32Array(count * SPLAT_WORDS);
  const boxes = new Float32Array(blocks * BLOCK_FLOATS);
  for (let b = 0; b < blocks; b++) {
    const src = from + b * BLOCK_SPLATS;
    packBlock(pos, sc, qs, cs, src, Math.min(BLOCK_SPLATS, to - src), data, b * BLOCK_SPLATS * SPLAT_WORDS, boxes, b * BLOCK_FLOATS);
  }
  gpuEnd = Math.max(gpuEnd, first + blocks * BLOCK_SPLATS);
  post({ type: 'chunk', first, count, data, boxes, revealQuantiles: reveal ? distanceQuantiles(positions, splatCount) : undefined }, [data.buffer, boxes.buffer]);
}

/** Sends the whole blocks parsed so far (or everything, at the end). */
function sendParsed(final: boolean) {
  const to = final ? splatCount : splatCount - (splatCount % BLOCK_SPLATS);
  sendSplats(packedCount, packedCount, to, positions, scales, quats, colors, true);
  packedCount = Math.max(packedCount, to);
}

function reset() {
  positions = new Float32Array(0);
  alphas = new Uint8Array(0);
  radii = new Float32Array(0);
  giant = Infinity;
  scales = new Float32Array(0);
  quats = new Uint32Array(0);
  colors = new Uint32Array(0);
  splatCount = packedCount = 0;
  occluders = null;
  floorCut = null;
  roots = [];
  nodeCount = gpuEnd = 0;
  nodeBox = new Float32Array(0);
  streamed = null;
  gpuRanges = new Ranges();
  nodeRanges = new Ranges();
  retired = [];
  nodeData = new Float32Array(0);
  nodeInts = new Int32Array(0);
  nodeMinRadius = new Float32Array(0);
  budgetPx = 0;
  nearBudget = false;
  listNode = new Uint32Array(0);
  listUntil = new Uint8Array(0);
  runScratch = new Uint32Array(0);
  singleScratch = new Uint32Array(0);
  openNode = new Uint32Array(0);
  openFrom = new Uint8Array(0);
  openTo = new Uint8Array(0);
}

async function load({ url, format, alphaThreshold, transform, room }: Extract<MainToWorker, { type: 'load' }>, token: number) {
  abortController?.abort();
  abortController = new AbortController();
  reset();
  const affine = buildAffine(transform);

  if (format === 'lods') {
    if (affine) throw new Error('Las escenas por partes (.lods) no admiten posición, rotación ni escala');
    await loadParts(url, alphaThreshold, room, token, abortController.signal);
    return;
  }

  const response = await fetch(url, { signal: abortController.signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} al descargar la escena`);
  const totalBytes = Number(response.headers.get('content-length')) || 0;
  // An SPZ says how many splats it has once it is all here.
  const capacity = format === 'spz' ? 0 : Math.floor(totalBytes / RECORD_BYTES);
  ensureCapacity(Math.max(capacity, 1));
  post({ type: 'begin', capacity });

  const flush = (bytes: Uint8Array) => {
    addSplats(readRecords(bytes, alphaThreshold), affine);
    sendParsed(false);
  };

  const reader = response.body?.getReader();
  if (format === 'spz') {
    const parts: Uint8Array[] = [];
    let loadedBytes = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (token !== loadToken) return void reader.cancel().catch(() => {});
      if (done) break;
      parts.push(value);
      loadedBytes += value.byteLength;
      post({ type: 'progress', loadedBytes, totalBytes });
    }
    const scene = await decodeSpz(new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()));
    if (token !== loadToken) return;
    post({ type: 'begin', capacity: scene.count });
    addSplats(dropFaint(scene, alphaThreshold), affine);
  } else if (!reader) {
    const all = new Uint8Array(await response.arrayBuffer());
    if (token !== loadToken) return;
    flush(all.subarray(0, all.byteLength - (all.byteLength % RECORD_BYTES)));
  } else {
    // Accumulate network chunks into a reusable staging buffer and parse in
    // FLUSH_BYTES blocks; partial records carry over to the next block.
    let staging = new Uint8Array(FLUSH_BYTES * 2);
    let used = 0;
    let loadedBytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (token !== loadToken) {
        await reader.cancel().catch(() => {});
        return;
      }
      if (value) {
        loadedBytes += value.byteLength;
        if (used + value.byteLength > staging.byteLength) {
          const grown = new Uint8Array(Math.max(staging.byteLength * 2, used + value.byteLength));
          grown.set(staging.subarray(0, used));
          staging = grown;
        }
        staging.set(value, used);
        used += value.byteLength;
        post({ type: 'progress', loadedBytes, totalBytes });
      }
      if (used >= FLUSH_BYTES || (done && used > 0)) {
        const whole = used - (used % RECORD_BYTES);
        if (whole > 0) {
          flush(staging.subarray(0, whole));
          staging.copyWithin(0, whole, used);
          used -= whole;
        }
      }
      if (done) break;
    }
  }

  if (token !== loadToken) return;
  if (splatCount === 0) throw new Error('El archivo no contiene splats válidos');
  sendParsed(true);
  // Giants are relative to this scene's own sizes, known only now.
  giant = giantSize(radii, splatCount);
  // Before 'done': the main thread only accepts a grid while its load is still pending.
  const grid = buildVoxelGrid(positions, alphas, splatCount);
  occluders = grid && buildOcclusionGrid(grid, positions, alphas, scales, splatCount);
  if (grid) post({ type: 'grid', grid }, [grid.bits.buffer]);

  // LOD: the tree over the whole scene, its merged splats after the originals (from a fresh block).
  const [origin, size] = grid
    ? [grid.origin, grid.dims.map((d) => d * grid.voxel)]
    : sceneBox(positions, splatCount);
  const tree = buildLod(positions, scales, quats, colors, radii, splatCount, origin, size);
  const mergedBase = Math.ceil(splatCount / BLOCK_SPLATS) * BLOCK_SPLATS;
  sendSplats(mergedBase, 0, tree.nodes, tree.mean, tree.scales, tree.quats, tree.colors, false);
  // The tree's nodes are runs of splats in Morton order: put them in that order, here and on the GPU.
  const sorted = tree.splats;
  positions = sorted.positions;
  alphas = alphasOf(sorted.colors);
  // One message: with only part of the splats replaced, the scene would be drawn with holes.
  sendSplats(0, 0, splatCount, positions, sorted.scales, sorted.quats, sorted.colors, false);
  roots = [addTree(tree, 0, mergedBase, false)];
  // Packed and merged: what is left of the load-only data can go.
  scales = new Float32Array(0);
  quats = new Uint32Array(0);
  colors = new Uint32Array(0);
  radii = new Float32Array(0);
  post({ type: 'done', count: splatCount, total: mergedBase + tree.nodes });
  runPendingSort();
}

/** The splats of `s` with alpha (0–255) of at least `threshold`. */
function dropFaint(s: SplatArrays, threshold: number): SplatArrays {
  const kept: number[] = [];
  for (let i = 0; i < s.count; i++) if (s.colors[i] >>> 24 >= threshold) kept.push(i);
  return kept.length === s.count ? s : inOrder(s, Uint32Array.from(kept));
}

/** Opacity (0–255) of each rgba. */
function alphasOf(rgba: Uint32Array) {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i] >>> 24;
  return out;
}

/** Splats `index[0]`, `index[1]`… of `s`. */
function inOrder(s: SplatArrays, index: Uint32Array): SplatArrays {
  const take = <T extends Float32Array | Uint32Array>(old: T, per: number, make: (n: number) => T) => {
    const next = make(index.length * per);
    for (let j = 0; j < index.length; j++) for (let a = 0; a < per; a++) next[j * per + a] = old[index[j] * per + a];
    return next;
  };
  return {
    count: index.length,
    positions: take(s.positions, 3, (n) => new Float32Array(n)),
    scales: take(s.scales, 3, (n) => new Float32Array(n)),
    quats: take(s.quats, 1, (n) => new Uint32Array(n)),
    colors: take(s.colors, 1, (n) => new Uint32Array(n)),
  };
}

/** Adds a LOD tree to what the walk reads; its splats start at GPU index `first`, its merged ones at `merged`. Returns its root. */
function addTree(tree: LodTree, first: number, merged: number, coarse: boolean) {
  const root = nodeRanges.take(tree.nodes);
  nodeCount = nodeRanges.end;
  if (nodeBox.length < nodeCount * 6) {
    // Exact for a whole scene; with room to spare once parts keep coming.
    const room = root === 0 ? nodeCount : Math.ceil(nodeCount * 1.5);
    const data = new Float32Array(room * NODE), box = new Float32Array(room * 6), least = new Float32Array(room);
    least.set(nodeMinRadius);
    nodeMinRadius = least;
    data.set(nodeData);
    box.set(nodeBox);
    nodeData = data;
    nodeInts = new Int32Array(data.buffer);
    nodeBox = box;
  }
  const { lo, hi } = tree;
  for (let k = 0; k < tree.nodes; k++) {
    const n = (root + k) * NODE;
    const hx = (hi[k * 3] - lo[k * 3]) * 0.5, hy = (hi[k * 3 + 1] - lo[k * 3 + 1]) * 0.5, hz = (hi[k * 3 + 2] - lo[k * 3 + 2]) * 0.5;
    nodeData[n] = lo[k * 3] + hx;
    nodeData[n + 1] = lo[k * 3 + 1] + hy;
    nodeData[n + 2] = lo[k * 3 + 2] + hz;
    nodeData[n + 3] = Math.sqrt(hx * hx + hy * hy + hz * hz);
    nodeData[n + 4] = tree.maxRadius[k];
    for (let a = 0; a < 3; a++) {
      nodeData[n + MEAN + a] = tree.mean[k * 3 + a];
      nodeBox[(root + k) * 6 + a] = lo[k * 3 + a];
      nodeBox[(root + k) * 6 + 3 + a] = hi[k * 3 + a];
    }
    nodeData[n + RADIUS] = tree.radius[k];
    nodeInts[n + SIZE] = tree.size[k];
    nodeInts[n + CHILD] = tree.child[k] < 0 ? -1 : root + tree.child[k];
    nodeInts[n + CHILDREN] = tree.children[k] | (coarse ? COARSE : 0);
    nodeInts[n + FIRST] = first + tree.first[k];
    nodeInts[n + STAND_IN] = merged + k;
  }
  // Children come after their parent.
  for (let k = tree.nodes - 1; k >= 0; k--) {
    let least = tree.radius[k];
    for (let c = tree.child[k], end = c + tree.children[k]; c < end; c++) least = Math.min(least, nodeMinRadius[root + c]);
    nodeMinRadius[root + k] = least;
  }
  if (floorCut) cutNodes(floorCut, root, root + tree.nodes);
  return root;
}

/** Lowest and highest centre of the nodes `from`…`to`, along the floor cut's up. */
function cutNodes({ axis, sign }: { axis: number; sign: number }, from: number, to: number) {
  for (let k = from; k < to; k++) {
    const lo = sign * nodeBox[k * 6 + axis], hi = sign * nodeBox[k * 6 + 3 + axis];
    nodeData[k * NODE + LOW] = Math.min(lo, hi);
    nodeData[k * NODE + HIGH] = Math.max(lo, hi);
  }
}

// ─── Scenes in parts (.lods) ──────────────────────────────────────────────────
async function loadParts(url: string, alphaThreshold: number, room: number, token: number, signal: AbortSignal) {
  const file = await PartsFile.open(url, signal);
  const { header } = file;
  const totalBytes = header.overview[1] + (header.grid?.blob[1] ?? 0);
  if (token !== loadToken) return;
  post({ type: 'progress', loadedBytes: 0, totalBytes });
  const first = (fresh: boolean) => Promise.all([file.read(header.overview, signal, fresh).then(decodeSpz), file.grid(signal, fresh)]);
  const [overview, grid] = await first(false).catch(() => first(true));
  if (token !== loadToken) return;
  const coarse = header.parts.reduce((sum, p) => sum + p.levels[0].count, 0);
  if (coarse !== overview.count) throw new Error('La escena por partes está dañada');
  post({ type: 'begin', capacity: Math.ceil(coarse * 1.5) + header.parts.length * 2 * BLOCK_SPLATS });
  giant = header.giant;
  occluders = grid?.occluders ?? null;
  positions = overview.positions;
  splatCount = overview.count;
  if (grid) post({ type: 'grid', grid: grid.voxels }, [grid.voxels.bits.buffer]);
  streamed = { file, parts: [], wanted: [], loading: 0, loadedBytes: totalBytes, alphaThreshold, token, overview, starts: [0], room };
  header.parts.forEach(({ levels }, i) => {
    streamed!.starts.push(streamed!.starts[i] + levels[0].count);
    const { root, ...part } = addPart(coarsest(i), true);
    roots.push(root);
    streamed!.parts.push({ level: 0, target: 0, busy: false, seen: true, ...part });
  });
  post({ type: 'done', count: header.splats, total: gpuEnd, revealQuantiles: Float32Array.from(header.quantiles) });
  runPendingSort();
}

/** The splats of a part's coarsest level. */
function coarsest(i: number): SplatArrays {
  const { overview: o, starts } = streamed!, at = starts[i], end = starts[i + 1];
  return {
    count: end - at, positions: o.positions.subarray(at * 3, end * 3), scales: o.scales.subarray(at * 3, end * 3),
    quats: o.quats.subarray(at, end), colors: o.colors.subarray(at, end),
  };
}

/** Builds the tree of a part's splats and sends them to the GPU, where there is room. */
function addPart(s: SplatArrays, coarse: boolean) {
  const own = new Float32Array(s.count);
  for (let i = 0; i < s.count; i++) own[i] = splatRadius(s, i);
  const [origin, size] = sceneBox(s.positions, s.count);
  const tree = buildLod(s.positions, s.scales, s.quats, s.colors, own, s.count, origin, size);
  const sorted = tree.splats;
  const place = (count: number): [number, number] => {
    const length = Math.ceil(count / BLOCK_SPLATS) * BLOCK_SPLATS;
    return [gpuRanges.take(length), length];
  };
  const gpu = [place(s.count), place(tree.nodes)];
  const [[first], [merged]] = gpu;
  sendSplats(first, 0, s.count, sorted.positions, sorted.scales, sorted.quats, sorted.colors, false);
  sendSplats(merged, 0, tree.nodes, tree.mean, tree.scales, tree.quats, tree.colors, false);
  const picks: PickSplats = { count: s.count, positions: sorted.positions, alphas: alphasOf(sorted.colors) };
  const root = addTree(tree, first, merged, coarse);
  return { root, picks, gpu, nodes: [root, tree.nodes] as Part['nodes'] };
}

/** Puts a part at another level of detail; the room of the one it had can be used again. */
function replacePart(i: number, level: number, splats: SplatArrays) {
  const { parts, file } = streamed!, part = parts[i];
  nodeRanges.give(...part.nodes); // only the walk reads them, and it starts from `roots`
  retired.push(...part.gpu);
  const { root, ...rest } = addPart(splats, level < file.header.parts[i].levels.length - 1);
  roots[i] = root;
  Object.assign(part, rest, { level, busy: false });
}

/** Over the room there is, parts out of view go back to their coarsest level, the least needed first (`need`). */
function makeRoom(need: (i: number) => number) {
  const { parts, room } = streamed!;
  let used = gpuRanges.used;
  if (used <= room) return;
  const away = parts.flatMap((part, i) => (part.level > 0 && !part.busy && !part.seen ? [i] : [])).sort((a, b) => need(a) - need(b));
  for (const i of away) {
    if (used <= room * ROOM_AHEAD) break;
    used -= parts[i].gpu.reduce((sum, [, length]) => sum + length, 0);
    replacePart(i, 0, coarsest(i));
    parts[i].target = 0;
  }
  if (away.length > 0) post({ type: 'detail', loadedBytes: streamed!.loadedBytes });
}

/**
 * Works out which parts need more detail for this camera: those whose splats look bigger than the merge size the
 * walk settled on (`px`), first the ones in view, biggest first. Those out of view (or
 * behind a wall) come after and never at full detail: in a room everything is near, and it would all be downloaded. Once the budget is full `px` grows, and parts under it stop being downloaded.
 */
function chooseParts(header: PartsHeader, viewProj: Float32Array, view: Float32Array, lod: LodParams, px: number, inView: (cx: number, cy: number, cw: number, half: number, radius: number) => boolean) {
  const scene = streamed!;
  const priority = new Map<number, number>(), sizes: number[] = [];
  const ahead = gpuRanges.used < scene.room * ROOM_AHEAD;
  const vp = viewProj;
  header.parts.forEach(({ center: [x, y, z], half, maxRadius, levels }, i) => {
    const part = scene.parts[i];
    const at = (row: number) => view[row] * x + view[4 + row] * y + view[8 + row] * z + view[12 + row];
    const nearest = Math.max(Math.hypot(at(0), at(1), at(2)) - half, NEAR_CULL);
    const pxPerUnit = lod.focalPx / (lod.ortho ? 1 : nearest);
    const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12], cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
    const seen = inView(cx, cy, cw, half, maxRadius);
    const wanted = wantedLevel(levels, part.level, pxPerUnit, Math.max(px, 1));
    part.seen = seen;
    part.target = seen ? wanted : ahead ? Math.max(part.level, Math.min(wanted, levels.length - 2)) : part.level;
    sizes[i] = levels[0].radius * pxPerUnit;
    if (part.busy || part.target === part.level) return;
    priority.set(i, levels[part.level].radius * pxPerUnit + (seen ? 1e6 : 0));
  });
  scene.wanted = [...priority.keys()].sort((a, b) => priority.get(a)! - priority.get(b)!); // the most wanted last
  makeRoom((i) => sizes[i]);
  downloadParts();
}

function downloadParts() {
  const scene = streamed;
  while (scene && scene.loading < PART_DOWNLOADS && scene.wanted.length > 0) {
    const i = scene.wanted.pop()!;
    if (!scene.parts[i].seen && gpuRanges.used >= scene.room * ROOM_AHEAD) continue;
    scene.loading++;
    scene.parts[i].busy = true;
    void refinePart(scene, i, scene.parts[i].target).finally(() => {
      scene.loading--;
      if (streamed === scene) downloadParts();
    });
  }
}

async function refinePart(scene: NonNullable<typeof streamed>, i: number, level: number) {
  const { levels } = scene.file.header.parts[i];
  const blob = levels[level].blob!;
  const signal = abortController?.signal;
  for (let attempt = 0; signal; attempt++) {
    try {
      const splats = dropFaint(await decodeSpz(await scene.file.read(blob, signal, attempt > 0)), scene.alphaThreshold);
      if (scene.token !== loadToken) return;
      replacePart(i, level, splats);
      scene.loadedBytes += blob[1];
      post({ type: 'detail', loadedBytes: scene.loadedBytes });
      return;
    } catch (error) {
      if (signal.aborted || scene.token !== loadToken) return;
      if (attempt === PART_RETRIES) {
        // It stays busy, so it is not asked for again: the scene goes on with that part's coarser level.
        console.warn(`No se pudo descargar el detalle de la parte ${i}:`, error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

/** Bounding box of the splats (when the scene is too small for a voxel grid). */
function sceneBox(p: Float32Array, n: number): [number[], number[]] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[i * 3 + a]);
      hi[a] = Math.max(hi[a], p[i * 3 + a]);
    }
  }
  return [lo, hi.map((h, a) => Math.max(h - lo[a], 1e-6))];
}

// ─── Listing what to draw ─────────────────────────────────────────────────────
/** `frustum`: tight culling (only splats that can reach the screen); null keeps the loose margin. */
function sort(viewProj: Float32Array, view: Float32Array, lod: LodParams, frustum: FrustumParams | null) {
  const start = performance.now();
  const room = nodeBox.length / 6;
  if (listNode.length < room) {
    listNode = new Uint32Array(room);
    listUntil = new Uint8Array(room);
    openNode = new Uint32Array(room);
    openFrom = new Uint8Array(room);
    openTo = new Uint8Array(room);
    singleScratch = new Uint32Array(room);
  }
  if (runScratch.length < room + gpuEnd / RUN) runScratch = new Uint32Array(room + Math.ceil(gpuEnd / RUN));
  const vp = viewProj;
  const dz0 = view[2], dz1 = view[6], dz2 = view[10], dz3 = view[14];
  const cut = lod.cutBelow;
  const cutAxis = cut ? cut.axis : 0, cutSign = cut ? cut.sign : 0;
  let cutHeight = 0;
  if (cut) {
    const key = `${cut.axis},${cut.sign},${cut.floor},${cut.voxel}`;
    if (floorCut?.key !== key) {
      // A scene in parts brings it worked out, for the viewer's own up axis; for another, its coarse version has to do.
      const known = streamed?.file.header.cut;
      const height = known && known.axis === cut.axis && known.sign === cut.sign
        ? known.height
        : floorCutHeight(positions, splatCount, cut.axis, cut.sign, cut.floor, cut.voxel);
      floorCut = { key, axis: cut.axis, sign: cut.sign, height };
      cutNodes(floorCut, 0, nodeCount);
    }
    cutHeight = floorCut.height;
  }
  const occ = frustum && occluders ? occlusionMap(occluders, view, frustum.scaleX, frustum.scaleY, 1 + frustum.margin, frustum.travel) : null;
  const test = frustum && frustumTest(frustum);
  const scaleOf = (d: number) => lod.focalPx / (lod.ortho ? 1 : -d);

  /** Nodes listed, and the splats they stand for (what the GPU has to look at). */
  let listed = 0, splats = 0;
  /** Splats of whole nodes dropped: off the screen, under the floor, or behind the first layer the camera sees. */
  let offscreen = 0, underground = 0, occluded = 0;
  /** Splats saved by drawing merged ones. */
  let merged = 0;
  /** Nodes listed in openNode by the last walk. */
  let opened = 0;

  /**
   * The tree, top-down: nodes off the screen, hidden or under the floor cut are skipped whole; a node whose
   * merged splat is under `px` pixels on screen is drawn as that one splat; leaves are listed for the GPU to
   * cull splat by splat. `counting` also counts what each larger merge size would list (histogram, listUntil,
   * openNode): a node's merged splat stands in for it from its own size on screen up to the smallest of its
   * ancestors', and its splats (or children) are listed below that. Without it, a node that is listed whole
   * whatever its children say goes in as one stretch of splats, and the walk stops once past `limit`.
   */
  const walk = (px: number, counting: boolean, limit = Infinity) => {
    listed = splats = offscreen = underground = occluded = merged = opened = 0;
    if (counting) histogram.fill(0);
    const s = nodeData, ints = nodeInts;
    let sp = 0;
    for (const root of roots) {
      nodeStack[sp] = root;
      parentInside[sp] = 0;
      parentBin[sp++] = HIST_BINS;
    }
    while (sp > 0 && splats <= limit) {
      const k = nodeStack[--sp], upBin = parentBin[sp];
      const n = k * NODE, count = ints[n + SIZE];
      const bx = s[n], by = s[n + 1], bz = s[n + 2], half = s[n + 3], maxRadius = s[n + 4];
      const world = half + maxRadius * FOOTPRINT;
      const d = dz0 * bx + dz1 * by + dz2 * bz + dz3; // view-space z (more negative = farther)
      if (d - world > -NEAR_CULL) continue; // all of it behind the eye
      const ahead = d + world < -NEAR_CULL;
      const leaf = ints[n + CHILD] < 0;
      let inside = parentInside[sp];
      /** Whether some node under this one may still be hidden as a whole. */
      let hideable = false;
      if (ahead) {
        const tested = occ !== null && count >= OCCLUSION_NODE;
        if (inside === 0 || tested) {
          const cw = vp[3] * bx + vp[7] * by + vp[11] * bz + vp[15];
          const cx = vp[0] * bx + vp[4] * by + vp[8] * bz + vp[12];
          const cy = vp[1] * bx + vp[5] * by + vp[9] * bz + vp[13];
          if (inside === 0) {
            if (test && !nodeReachesScreen(cx, cy, cw, half, maxRadius, test)) {
              offscreen += count;
              continue;
            }
            // Every centre under it lies within `half` of its own, in a sphere no larger: all ahead of the eye, all on screen.
            if (d + world + half < -NEAR_CULL && (!test || nodeInsideScreen(cx, cy, cw, half, test))) inside = 1;
          }
          if (tested) {
            if (nodeOccluded(occ!, cx, cy, cw, half, maxRadius)) {
              occluded += count;
              continue;
            }
            hideable = cw + half > occ!.nearest;
          }
        }
      }
      let straddle = false;
      if (cut) {
        if (s[n + HIGH] < cutHeight) {
          underground += count;
          continue;
        }
        straddle = s[n + LOW] < cutHeight; // its merged splat would carry what the cut drops
      }
      // Listed whole: nothing under it can be off screen, hidden, cut or small enough to merge.
      if (!counting && ahead && !straddle && (leaf || (inside === 1 && !hideable))
        && (px === 0 || nodeMinRadius[k] * scaleOf(d - half) * 0.999 >= px)) {
        listNode[listed++] = k;
        splats += count;
        continue;
      }
      // Size on screen of the merged splat, or Infinity when it cannot stand in for the node.
      // shortcut: merged splats include the noise splats under them, so with hide-noise on a far merged splat still
      // carries some of a giant's colour; upgrade: merge without noise splats and draw those apart while it is off.
      let size = Infinity;
      if (ahead && !straddle) {
        const mx = s[n + MEAN], my = s[n + MEAN + 1], mz = s[n + MEAN + 2];
        const dm = dz0 * mx + dz1 * my + dz2 * mz + dz3;
        if (dm < -NEAR_CULL) {
          // Hide-unseen off keeps the loose rule: the merged centre must be in the loose box, like a splat's.
          const cw = vp[3] * mx + vp[7] * my + vp[11] * mz + vp[15], lim = cw * CULL_MARGIN;
          const cx = vp[0] * mx + vp[4] * my + vp[8] * mz + vp[12], cy = vp[1] * mx + vp[5] * my + vp[9] * mz + vp[13];
          if (test || (cx >= -lim && cx <= lim && cy >= -lim && cy <= lim)) size = s[n + RADIUS] * scaleOf(dm);
          if (size < px) {
            listNode[listed] = k | MERGED;
            listUntil[listed++] = upBin;
            splats++;
            merged += count - 1;
            if (counting) {
              histogram[0]++;
              histogram[upBin]--;
            }
            continue;
          }
        }
      }
      // Below `upBin` no ancestor is merged yet; from `bin` on, this node is.
      const bin = counting ? Math.min(binAbove(size), upBin) : HIST_BINS;
      if (bin < upBin) {
        histogram[bin]++;
        histogram[upBin]--;
        openNode[opened] = k;
        openFrom[opened] = bin;
        openTo[opened] = upBin;
        opened++;
      }
      if (leaf) {
        listNode[listed] = k;
        listUntil[listed++] = bin;
        splats += count;
        if (counting) {
          histogram[0] += count;
          histogram[bin] -= count;
        }
      } else {
        // Last child first, so leaves come out in Morton order and neighbours join into full runs.
        const first = ints[n + CHILD];
        for (let c = first + (ints[n + CHILDREN] & 255) - 1; c >= first; c--) {
          nodeStack[sp] = c;
          parentBin[sp] = bin;
          parentInside[sp] = inside;
          sp++;
        }
      }
    }
  };

  // With a budget the walk starts just below last sort's merge size: walking down to a small one costs as much
  // as drawing everything.
  // Far from the budget there is nothing to count; if it is passed after all, the walk starts again counting.
  let counting = lod.budget > 0 && (nearBudget || budgetPx > lod.minPx);
  // While the camera moves, last sort's merge size does as long as it lands near the budget: no counting either, and
  // the detail does not breathe. The sort once it rests settles the exact one.
  const hold = counting && lod.moving && budgetPx > lod.minPx;
  let px = hold ? budgetPx : lod.minPx;
  if (hold || !counting) {
    const most = lod.budget === 0 ? Infinity : lod.budget * (hold ? HOLD_MOST : 1);
    walk(px, false, most);
    counting = splats > most || (hold && splats < lod.budget * HOLD_LEAST);
  }
  if (counting) {
    px = Math.max(lod.minPx, budgetPx * 0.9);
    walk(px, true);
  }
  while (px > lod.minPx && splats < lod.budget * 0.8) {
    // Well under budget: the size it needs dropped (the camera came closer, the budget grew).
    px = Math.max(lod.minPx, px < 2 * HIST_MIN ? 0 : px * 0.6);
    walk(px, counting);
  }
  if (counting && splats > lod.budget) {
    // Over budget: the smallest larger merge size that fits. Keep what it still draws, add the nodes it merges.
    const first = binAbove(px);
    let count = 0, b = 0;
    for (; ; b++) {
      count += histogram[b];
      if (b === HIST_BINS - 1 || (b >= first && count <= lod.budget)) break;
    }
    px = binSize(b);
    let w = 0;
    splats = merged = 0;
    for (let i = 0; i < listed; i++) {
      if (listUntil[i] <= b) continue;
      const node = listNode[i], size = nodeInts[(node & ~MERGED) * NODE + SIZE];
      listNode[w++] = node;
      splats += node >= MERGED ? 1 : size;
      if (node >= MERGED) merged += size - 1;
    }
    for (let j = 0; j < opened; j++) {
      if (openFrom[j] > b || openTo[j] <= b) continue;
      listNode[w++] = openNode[j] | MERGED;
      splats++;
      merged += nodeInts[openNode[j] * NODE + SIZE] - 1;
    }
    // Self-check: the walk's count for this size is exactly what the trimmed list holds.
    if (import.meta.env?.DEV && splats !== count) console.error(`LOD: el presupuesto contó ${count} y quedaron ${splats}`);
    listed = w;
  }
  budgetPx = lod.budget > 0 ? px : 0;
  nearBudget = lod.budget > 0 && splats > lod.budget * 0.95;

  // Leaves next to each other join into one stretch of splats, cut into runs.
  let runs = 0, singles = 0, from = 0, to = 0, coarse = false;
  const flush = () => {
    for (; from < to; from += RUN) runScratch[runs++] = (from | ((Math.min(RUN, to - from) - 1) << 27) | (coarse ? MERGED : 0)) >>> 0;
  };
  for (let i = 0; i < listed; i++) {
    const node = listNode[i];
    if (node >= MERGED) {
      singleScratch[singles++] = nodeInts[(node & ~MERGED) * NODE + STAND_IN];
      continue;
    }
    const first = nodeInts[node * NODE + FIRST], merges = (nodeInts[node * NODE + CHILDREN] & COARSE) !== 0;
    if (first !== to || merges !== coarse) {
      flush();
      from = first;
      coarse = merges;
    }
    to = first + nodeInts[node * NODE + SIZE];
  }
  flush();
  const entries = new Uint32Array(runs + singles);
  entries.set(runScratch.subarray(0, runs));
  entries.set(singleScratch.subarray(0, singles), runs);

  const occlusion = occ && packOcclusion(occ, viewProj);
  post({
    type: 'sorted',
    list: { entries, runs, singles, giant, cut: cut && { axis: cutAxis, sign: cutSign, height: cutHeight }, occlusion },
    splats, trimmed: px > lod.minPx, sortMs: performance.now() - start, lodCulled: merged, offscreen, occluded, underground,
  }, occlusion ? [entries.buffer, occlusion.cells.buffer] : [entries.buffer]);
  if (streamed) {
    // No list draws them from here on.
    for (const range of retired) gpuRanges.give(...range);
    retired = [];
    chooseParts(streamed.file.header, viewProj, view, lod, px, (cx, cy, cw, half, radius) =>
      !test || (nodeReachesScreen(cx, cy, cw, half, radius, test) && !(occ && nodeOccluded(occ, cx, cy, cw, half, radius))));
  }
}

function runPendingSort() {
  if (!pendingSort || roots.length === 0) return;
  const { viewProj, view, lod, frustum } = pendingSort;
  pendingSort = null;
  sort(viewProj, view, lod, frustum);
}

// ─── Picking ──────────────────────────────────────────────────────────────────
function pick(origin: [number, number, number], dir: [number, number, number], coneTan: number, coneRadius: number, near: number) {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;
  let bestT = Infinity;
  let hit: [number, number, number] | null = null;
  for (const { positions: p, alphas: a, count } of streamed ? streamed.parts.map((part) => part.picks) : [{ positions, alphas, count: splatCount }]) {
    for (let i = 0; i < count; i++) {
      if (a[i] < PICK_MIN_ALPHA) continue;
      const vx = p[i * 3] - ox, vy = p[i * 3 + 1] - oy, vz = p[i * 3 + 2] - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t <= near || t >= bestT) continue;
      const perp2 = vx * vx + vy * vy + vz * vz - t * t;
      const r = coneRadius + coneTan * t;
      if (perp2 <= r * r) {
        bestT = t;
        hit = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
      }
    }
  }
  return hit;
}

// ─── Messages ─────────────────────────────────────────────────────────────────
ctx.onmessage = (event: MessageEvent<MainToWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'load': {
      const token = ++loadToken;
      load(msg, token).catch((error: unknown) => {
        if (token !== loadToken) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      });
      break;
    }
    case 'abort':
      loadToken++;
      abortController?.abort();
      abortController = null;
      reset();
      pendingSort = null;
      break;
    case 'sort':
      pendingSort = { viewProj: msg.viewProj, view: msg.view, lod: msg.lod, frustum: msg.frustum };
      runPendingSort();
      break;
    case 'pick':
      post({ type: 'picked', id: msg.id, point: pick(msg.origin, msg.dir, msg.coneTan, msg.coneRadius, msg.near ?? NEAR_CULL) });
      break;
  }
};
