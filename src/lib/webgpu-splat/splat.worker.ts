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
 *   4. Answers `sort` requests: walks the tree (skipping nodes off the screen or
 *      hidden, drawing small far nodes as their merged splat) and lists what is
 *      left. The GPU culls and sorts the listed splats (GpuSort.ts); before the
 *      tree is in, it takes them all.
 */
import {
  REVEAL_QUANTILE_STEPS,
  type LodParams,
  SPLAT_FILE_RECORD_BYTES,
  type MainToWorker,
  type SceneTransform,
  type WorkerToMain,
} from './protocol';
import { BLOCK_FLOATS, BLOCK_SPLATS, decompose, packBlock, quatMatrix, SPLAT_WORDS } from './pack';
import { buildLod, type LodTree } from './lod';
import { buildVoxelGrid, floorCutHeight, SURFACE_ALPHA } from './collision';
import { FOOTPRINT, frustumTest, LOOSE_MARGIN, nodeReachesScreen, type FrustumParams } from './frustum';
import { buildOcclusionGrid, nodeOccluded, occlusionMap, packOcclusion, type OcclusionGrid } from './occlusion';
import { giantSize } from './noise';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** Parse/flush granularity: ~32k splats per GPU upload. */
const FLUSH_BYTES = SPLAT_FILE_RECORD_BYTES * 32768;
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
let positions = new Float32Array(0);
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
let floorCut: { key: string; height: number } | null = null;
/** The LOD tree (null while streaming) and the GPU index of node 0's merged splat. */
let tree: LodTree | null = null;
let mergedBase = 0;
/**
 * What the walk reads of each tree node, together (it visits hundreds of thousands, and a cache miss per field
 * made it twice as slow): centre of the box of its splats' centres, half its diagonal, largest radius; lowest and
 * highest centre along the floor cut's up; mean and radius of its merged splat; then, as integers (`nodeInts`,
 * the same memory), its splat count, first child (−1: leaf), number of children and first splat.
 */
let nodeData = new Float32Array(0);
let nodeInts = new Int32Array(0);
const NODE = 16;
const LOW = 5, HIGH = 6, MEAN = 7, RADIUS = 10, SIZE = 11, CHILD = 12, CHILDREN = 13, FIRST = 14;
/** Merge size (px) the splat budget settled on last sort: the next one starts its walk just below it. */
let budgetPx = 0;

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
/** Budget count per merge size, as differences between bins (see HIST_STEPS). */
const histogram = new Int32Array(HIST_BINS + 1);
const REVEAL_SAMPLES = 4096;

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

/** Parses whole records in `bytes` into the per-splat arrays (opacity under `alphaThreshold` is dropped). */
function parseRecords(bytes: Uint8Array, alphaThreshold: number, affine: Affine | null) {
  const records = Math.floor(bytes.byteLength / SPLAT_FILE_RECORD_BYTES);
  const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, records * 8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  ensureCapacity(splatCount + records);
  const r = new Float64Array(9);
  const c = new Float64Array(6);
  for (let rec = 0; rec < records; rec++) {
    const at = rec * SPLAT_FILE_RECORD_BYTES;
    const alpha = bytes[at + 27];
    if (alpha < alphaThreshold) continue;
    const i = splatCount++;
    let x = f32[rec * 8], y = f32[rec * 8 + 1], z = f32[rec * 8 + 2];
    const sx = Math.abs(f32[rec * 8 + 3]), sy = Math.abs(f32[rec * 8 + 4]), sz = Math.abs(f32[rec * 8 + 5]);
    // Quaternion stored as (w, x, y, z) bytes mapped from [-1, 1]: kept as the file has it.
    let quat = view.getUint32(at + 28, true);
    // Σ = R S² Rᵀ, for the radius (and the scene transform).
    quatMatrix(quat, r);
    const xx = sx * sx, yy = sy * sy, zz = sz * sz;
    c[0] = r[0] * r[0] * xx + r[1] * r[1] * yy + r[2] * r[2] * zz;
    c[1] = r[0] * r[3] * xx + r[1] * r[4] * yy + r[2] * r[5] * zz;
    c[2] = r[0] * r[6] * xx + r[1] * r[7] * yy + r[2] * r[8] * zz;
    c[3] = r[3] * r[3] * xx + r[4] * r[4] * yy + r[5] * r[5] * zz;
    c[4] = r[3] * r[6] * xx + r[4] * r[7] * yy + r[5] * r[8] * zz;
    c[5] = r[6] * r[6] * xx + r[7] * r[7] * yy + r[8] * r[8] * zz;
    scales[i * 3] = sx; scales[i * 3 + 1] = sy; scales[i * 3 + 2] = sz;
    if (affine) {
      const a = affine.m;
      [x, y, z] = [
        a[0] * x + a[1] * y + a[2] * z + affine.t[0],
        a[3] * x + a[4] * y + a[5] * z + affine.t[1],
        a[6] * x + a[7] * y + a[8] * z + affine.t[2],
      ];
      // Σ' = A Σ Aᵀ, back to scales + rotation (any transform, also a non-uniform scale).
      const s = [c[0], c[1], c[2], c[1], c[3], c[4], c[2], c[4], c[5]];
      const as = new Float64Array(9);
      for (let p = 0; p < 3; p++) {
        for (let q = 0; q < 3; q++) as[p * 3 + q] = a[p * 3] * s[q] + a[p * 3 + 1] * s[3 + q] + a[p * 3 + 2] * s[6 + q];
      }
      const out = (p: number, q: number) => as[p * 3] * a[q * 3] + as[p * 3 + 1] * a[q * 3 + 1] + as[p * 3 + 2] * a[q * 3 + 2];
      c[0] = out(0, 0); c[1] = out(0, 1); c[2] = out(0, 2); c[3] = out(1, 1); c[4] = out(1, 2); c[5] = out(2, 2);
      quat = decompose(c[0], c[1], c[2], c[3], c[4], c[5], scales, i * 3);
    }
    quats[i] = quat;
    colors[i] = view.getUint32(at + 24, true);
    alphas[i] = alpha;
    radii[i] = Math.sqrt(Math.max(c[0], c[3], c[5]));
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
  }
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
  post({ type: 'chunk', first, count, data, boxes, revealQuantiles: reveal ? revealQuantiles() : undefined }, [data.buffer, boxes.buffer]);
}

/** Sends the whole blocks parsed so far (or everything, at the end). */
function sendParsed(final: boolean) {
  const to = final ? splatCount : splatCount - (splatCount % BLOCK_SPLATS);
  sendSplats(packedCount, packedCount, to, positions, scales, quats, colors, true);
  packedCount = Math.max(packedCount, to);
}

/** Sampled distance-from-origin quantiles (see protocol.ts). */
function revealQuantiles() {
  const stride = Math.max(1, Math.floor(splatCount / REVEAL_SAMPLES));
  const dist = new Float32Array(Math.ceil(splatCount / stride));
  for (let i = 0, k = 0; i < splatCount; i += stride, k++) {
    dist[k] = Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  dist.sort();
  const out = new Float32Array(REVEAL_QUANTILE_STEPS + 1);
  for (let i = 0; i <= REVEAL_QUANTILE_STEPS; i++) {
    out[i] = dist[Math.round((i / REVEAL_QUANTILE_STEPS) * (dist.length - 1))];
  }
  return out;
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
  tree = null;
  nodeData = new Float32Array(0);
  nodeInts = new Int32Array(0);
  budgetPx = 0;
  listNode = new Uint32Array(0);
  listUntil = new Uint8Array(0);
  runScratch = new Uint32Array(0);
  singleScratch = new Uint32Array(0);
  openNode = new Uint32Array(0);
  openFrom = new Uint8Array(0);
  openTo = new Uint8Array(0);
}

async function load(url: string, alphaThreshold: number, transform: SceneTransform | undefined, token: number) {
  abortController?.abort();
  abortController = new AbortController();
  reset();
  const affine = buildAffine(transform);

  const response = await fetch(url, { signal: abortController.signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} al descargar la escena`);
  const totalBytes = Number(response.headers.get('content-length')) || 0;
  const capacity = Math.floor(totalBytes / SPLAT_FILE_RECORD_BYTES);
  ensureCapacity(Math.max(capacity, 1));
  post({ type: 'begin', capacity });

  const flush = (bytes: Uint8Array) => {
    parseRecords(bytes, alphaThreshold, affine);
    sendParsed(false);
  };

  const reader = response.body?.getReader();
  if (!reader) {
    const all = new Uint8Array(await response.arrayBuffer());
    if (token !== loadToken) return;
    flush(all.subarray(0, all.byteLength - (all.byteLength % SPLAT_FILE_RECORD_BYTES)));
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
        const whole = used - (used % SPLAT_FILE_RECORD_BYTES);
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
  if (splatCount === 0) throw new Error('El archivo no contiene splats válidos (.splat)');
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
  tree = buildLod(positions, scales, quats, colors, radii, splatCount, origin, size);
  mergedBase = Math.ceil(splatCount / BLOCK_SPLATS) * BLOCK_SPLATS;
  sendSplats(mergedBase, 0, tree.nodes, tree.mean, tree.scales, tree.quats, tree.colors, false);
  // The tree's nodes are runs of splats in Morton order: put them in that order, here and on the GPU.
  const perm = tree.perm;
  const reorder = <T extends Float32Array | Uint32Array | Uint8Array>(old: T, per: number, make: (n: number) => T) => {
    const next = make(splatCount * per);
    for (let j = 0; j < splatCount; j++) for (let a = 0; a < per; a++) next[j * per + a] = old[perm[j] * per + a];
    return next;
  };
  positions = reorder(positions, 3, (n) => new Float32Array(n));
  radii = reorder(radii, 1, (n) => new Float32Array(n));
  alphas = reorder(alphas, 1, (n) => new Uint8Array(n));
  scales = reorder(scales, 3, (n) => new Float32Array(n));
  quats = reorder(quats, 1, (n) => new Uint32Array(n));
  colors = reorder(colors, 1, (n) => new Uint32Array(n));
  // One message: with only part of the splats replaced, the scene would be drawn with holes.
  sendSplats(0, 0, splatCount, positions, scales, quats, colors, false);
  tree.perm = new Uint32Array(0);
  nodeData = new Float32Array(tree.nodes * NODE);
  nodeInts = new Int32Array(nodeData.buffer);
  for (let k = 0; k < tree.nodes; k++) {
    const lo = tree.lo, hi = tree.hi;
    const hx = (hi[k * 3] - lo[k * 3]) * 0.5, hy = (hi[k * 3 + 1] - lo[k * 3 + 1]) * 0.5, hz = (hi[k * 3 + 2] - lo[k * 3 + 2]) * 0.5;
    nodeData.set([
      lo[k * 3] + hx, lo[k * 3 + 1] + hy, lo[k * 3 + 2] + hz, Math.sqrt(hx * hx + hy * hy + hz * hz), tree.maxRadius[k],
      0, 0, tree.mean[k * 3], tree.mean[k * 3 + 1], tree.mean[k * 3 + 2], tree.radius[k],
    ], k * NODE);
    nodeInts.set([tree.size[k], tree.child[k], tree.children[k], tree.first[k]], k * NODE + SIZE);
  }
  // Packed and merged: what is left of the load-only data can go.
  scales = new Float32Array(0);
  quats = new Uint32Array(0);
  colors = new Uint32Array(0);
  tree.scales = new Float32Array(0);
  tree.quats = new Uint32Array(0);
  tree.colors = new Uint32Array(0);
  tree.mean = tree.radius = tree.maxRadius = new Float32Array(0);
  tree.first = tree.size = new Uint32Array(0);
  tree.child = new Int32Array(0);
  tree.children = new Uint8Array(0);
  post({ type: 'done', count: splatCount, total: mergedBase + tree.nodes });
  runPendingSort();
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
function sort(t: LodTree, viewProj: Float32Array, view: Float32Array, lod: LodParams, frustum: FrustumParams | null) {
  const start = performance.now();
  if (listNode.length < t.nodes) {
    listNode = new Uint32Array(t.nodes);
    listUntil = new Uint8Array(t.nodes);
    openNode = new Uint32Array(t.nodes);
    openFrom = new Uint8Array(t.nodes);
    openTo = new Uint8Array(t.nodes);
    runScratch = new Uint32Array(t.nodes + Math.ceil(splatCount / RUN));
    singleScratch = new Uint32Array(t.nodes);
  }
  const counting = lod.budget > 0;
  const vp = viewProj;
  const dz0 = view[2], dz1 = view[6], dz2 = view[10], dz3 = view[14];
  const cut = lod.cutBelow;
  const cutAxis = cut ? cut.axis : 0, cutSign = cut ? cut.sign : 0;
  let cutHeight = 0;
  if (cut) {
    const key = `${cut.axis},${cut.sign},${cut.floor},${cut.voxel}`;
    if (floorCut?.key !== key) {
      floorCut = { key, height: floorCutHeight(positions, splatCount, cut.axis, cut.sign, cut.floor, cut.voxel) };
      for (let k = 0; k < t.nodes; k++) {
        const lo = cutSign * t.lo[k * 3 + cutAxis], hi = cutSign * t.hi[k * 3 + cutAxis];
        nodeData[k * NODE + LOW] = Math.min(lo, hi);
        nodeData[k * NODE + HIGH] = Math.max(lo, hi);
      }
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
   * ancestors', and its splats (or children) are listed below that.
   */
  const walk = (px: number) => {
    listed = splats = offscreen = underground = occluded = merged = opened = 0;
    if (counting) histogram.fill(0);
    const s = nodeData, ints = nodeInts;
    let sp = 1;
    nodeStack[0] = 0;
    parentBin[0] = HIST_BINS;
    while (sp > 0) {
      const k = nodeStack[--sp], upBin = parentBin[sp];
      const n = k * NODE, count = ints[n + SIZE];
      const bx = s[n], by = s[n + 1], bz = s[n + 2], half = s[n + 3], maxRadius = s[n + 4];
      const world = half + maxRadius * FOOTPRINT;
      const d = dz0 * bx + dz1 * by + dz2 * bz + dz3; // view-space z (more negative = farther)
      if (d - world > -NEAR_CULL) continue; // all of it behind the eye
      const ahead = d + world < -NEAR_CULL;
      const leaf = ints[n + CHILD] < 0;
      if (ahead) {
        const cw = vp[3] * bx + vp[7] * by + vp[11] * bz + vp[15];
        const cx = vp[0] * bx + vp[4] * by + vp[8] * bz + vp[12];
        const cy = vp[1] * bx + vp[5] * by + vp[9] * bz + vp[13];
        if (test && !nodeReachesScreen(cx, cy, cw, half, maxRadius, test)) {
          offscreen += count;
          continue;
        }
        if (occ && count >= OCCLUSION_NODE && nodeOccluded(occ, cx, cy, cw, half, maxRadius)) {
          occluded += count;
          continue;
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
        for (let c = first + ints[n + CHILDREN] - 1; c >= first; c--) {
          nodeStack[sp] = c;
          parentBin[sp] = bin;
          sp++;
        }
      }
    }
  };

  // With a budget the walk starts just below last sort's merge size: walking down to a small one costs as much
  // as drawing everything.
  let px = counting ? Math.max(lod.minPx, budgetPx * 0.9) : lod.minPx;
  walk(px);
  while (px > lod.minPx && splats < lod.budget * 0.8) {
    // Well under budget: the size it needs dropped (the camera came closer, the budget grew).
    px = Math.max(lod.minPx, px < 2 * HIST_MIN ? 0 : px * 0.6);
    walk(px);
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
  budgetPx = counting ? px : 0;

  // Leaves next to each other join into one stretch of splats, cut into runs.
  let runs = 0, singles = 0, from = 0, to = 0;
  const flush = () => {
    for (; from < to; from += RUN) runScratch[runs++] = (from | ((Math.min(RUN, to - from) - 1) << 27)) >>> 0;
  };
  for (let i = 0; i < listed; i++) {
    const node = listNode[i];
    if (node >= MERGED) {
      singleScratch[singles++] = mergedBase + (node & ~MERGED);
      continue;
    }
    const first = nodeInts[node * NODE + FIRST];
    if (first !== to) {
      flush();
      from = first;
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
    list: { entries, runs, singles, mergedBase, giant, cut: cut && { axis: cutAxis, sign: cutSign, height: cutHeight }, occlusion },
    splats, trimmed: px > lod.minPx, sortMs: performance.now() - start, lodCulled: merged, offscreen, occluded, underground,
  }, occlusion ? [entries.buffer, occlusion.cells.buffer] : [entries.buffer]);
}

function runPendingSort() {
  if (!pendingSort || !tree) return;
  const { viewProj, view, lod, frustum } = pendingSort;
  pendingSort = null;
  sort(tree, viewProj, view, lod, frustum);
}

// ─── Picking ──────────────────────────────────────────────────────────────────
function pick(origin: [number, number, number], dir: [number, number, number], coneTan: number, coneRadius: number, near: number) {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;
  const p = positions;
  let bestT = Infinity;
  let best = -1;
  for (let i = 0; i < splatCount; i++) {
    if (alphas[i] < PICK_MIN_ALPHA) continue;
    const vx = p[i * 3] - ox, vy = p[i * 3 + 1] - oy, vz = p[i * 3 + 2] - oz;
    const t = vx * dx + vy * dy + vz * dz;
    if (t <= near || t >= bestT) continue;
    const perp2 = vx * vx + vy * vy + vz * vz - t * t;
    const r = coneRadius + coneTan * t;
    if (perp2 <= r * r) {
      bestT = t;
      best = i;
    }
  }
  if (best < 0) return null;
  return [p[best * 3], p[best * 3 + 1], p[best * 3 + 2]] as [number, number, number];
}

// ─── Messages ─────────────────────────────────────────────────────────────────
ctx.onmessage = (event: MessageEvent<MainToWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'load': {
      const token = ++loadToken;
      load(msg.url, msg.alphaThreshold, msg.transform, token).catch((error: unknown) => {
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
