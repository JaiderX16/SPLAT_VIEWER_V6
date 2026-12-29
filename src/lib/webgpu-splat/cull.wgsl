// Per-splat culling (GpuSort.ts): expands the worker's list of runs and merged splats, drops what the camera
// does not see and gives the rest a depth key. The per-splat rules are those of frustum.ts, noise.ts and
// occlusion.ts (`isOccluded`): keep them in step.

struct Cull {
  viewProj: mat4x4f,
  // The camera the occluder map was made for: the worker's, a few frames behind.
  occViewProj: mat4x4f,
  // Row of the view matrix that gives view-space z.
  viewZ: vec4f,
  // x, y: proj[0] and proj[5]; z: splat scale; w: size above which a splat is a giant.
  scale: vec4f,
  // Floor cut: splats with dot(xyz, position) under w go.
  cut: vec4f,
  // Lanes, runs, unused, FLAG_* bits.
  counts: vec4u,
  // x: share of the splats kept (streaming budget); y: OcclusionMap.front; z: nearest; w: stretch.
  misc: vec4f,
  occTile: vec4f, // OcclusionMap.tileScaleX, tileScaleY, tileOffsetX, tileOffsetY
  occReach: vec4f, // OcclusionMap.reachX, reachY, scaleX, scaleY
  occSize: vec4u, // tw, th, levels
  occLevels: array<vec4u, 12>, // offset in occ, w, h
}

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> splats: array<u32>;
@group(0) @binding(2) var<storage, read> blocks: array<vec4f>;
// Runs of up to 16 consecutive splats, then single merged splats: first index | (length − 1) << 27,
// and bit 31 when they are merged splats themselves (never noise, never cut).
@group(0) @binding(3) var<storage, read> entries: array<u32>;
// Occluder depths: OcclusionMap.quad, then its pyramid levels.
@group(0) @binding(4) var<storage, read> occ: array<f32>;
@group(0) @binding(5) var<storage, read_write> keys: array<u32>;
@group(0) @binding(6) var<storage, read_write> values: array<u32>;
@group(0) @binding(7) var<storage, read_write> counters: array<atomic<u32>, 6>;

const RUN: u32 = 16u;
const FLAG_TIGHT: u32 = 1u;
const FLAG_NOISE: u32 = 2u;
const FLAG_OCCLUSION: u32 = 4u;

const DRAWN: u32 = 0u;
const OFFSCREEN: u32 = 1u;
const NOISY: u32 = 2u;
const UNDERGROUND: u32 = 3u;
const OCCLUDED: u32 = 4u;
const THINNED: u32 = 5u;
const SKIPPED: u32 = 6u;

const INVALID: u32 = 0xffffffffu;
const NEAR_CULL: f32 = 0.05;
// splat.wgsl draws nothing centred past this NDC; and the loose rule's limit.
const SHADER_NDC_LIMIT: f32 = 1.5;
const LOOSE_LIMIT: f32 = 1.4;
const FOOTPRINT: f32 = 4.898979486; // frustum.ts
const NEEDLE_RATIO: f32 = 20.0; // noise.ts
const MAX_FOOTPRINT_CELLS: i32 = 64; // occlusion.ts
const SCALE_UNPACK: f32 = 1.0 / 64.0;

var<workgroup> tally: array<atomic<u32>, 6>;

/** occlusion.ts `farthest`: 1e30 stands for "hides nothing". */
fn farthest(a: vec2i, b: vec2i) -> f32 {
  if (any(a < vec2i(0)) || any(b >= vec2i(cull.occSize.xy))) {
    return 1e30;
  }
  var lo = a;
  var hi = b;
  for (var l = 0u; l < cull.occSize.z; l++) {
    let size = hi - lo + 1;
    if (size.x * size.y <= MAX_FOOTPRINT_CELLS) {
      let level = cull.occLevels[l];
      var d = 0.0;
      for (var v = lo.y; v <= hi.y; v++) {
        for (var u = lo.x; u <= hi.x; u++) {
          d = max(d, occ[level.x + u32(v) * level.y + u32(u)]);
        }
      }
      return d;
    }
    lo = lo >> vec2u(1u);
    hi = hi >> vec2u(1u);
  }
  return 1e30;
}

/** occlusion.ts `isOccluded`. */
fn isOccluded(clip: vec4f, radius: f32) -> bool {
  let depth = clip.w - radius * cull.misc.y;
  if (depth <= cull.misc.z) {
    return false;
  }
  let ndc = clip.xy / clip.w;
  let tile = ndc * cull.occTile.xy + cull.occTile.zw;
  let small = radius / clip.w * cull.misc.w * cull.occReach.xy;
  if (all(small <= vec2f(0.5))) {
    if (any(tile < vec2f(0.0)) || any(tile >= vec2f(cull.occSize.xy))) {
      return false;
    }
    let corner = vec2u(tile + 0.5);
    return depth > occ[corner.y * (cull.occSize.x + 1u) + corner.x];
  }
  let t = ndc / cull.occReach.zw;
  let reach = radius / clip.w * sqrt(1.0 + dot(t, t)) * cull.occReach.xy;
  // Clamped before the conversion: a huge footprint must stay a valid i32.
  let lo = vec2i(floor(max(tile - reach, vec2f(-1.0))));
  let hi = vec2i(floor(min(tile + reach, vec2f(cull.occSize.xy))));
  return depth > farthest(lo, hi);
}

/** Stable random number in [0, 1) per splat (murmur3 finalizer): which ones a streaming budget keeps. */
fn hash01(i: u32) -> f32 {
  var h = (i ^ 0x9e3779b9u) * 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return f32(h >> 8u) / 16777216.0;
}

/** What becomes of splat `index`; writes its key when drawn. */
fn judge(index: u32, lane: u32, merged: bool) -> u32 {
  let w0 = splats[index * 5u];
  let w1 = splats[index * 5u + 1u];
  let block = (index >> 8u) * 2u;
  let quantized = vec3f(f32(w0 & 0xFFFFu), f32(w0 >> 16u), f32(w1 & 0xFFFFu));
  let center = vec4f(blocks[block].xyz + blocks[block + 1u].xyz * quantized / 65535.0, 1.0);
  let z = -dot(cull.viewZ, center);
  let clip = cull.viewProj * center;
  if (z < NEAR_CULL || clip.w <= 1e-4) {
    return SKIPPED;
  }
  let flags = cull.counts.w;
  let tight = (flags & FLAG_TIGHT) != 0u;
  let ndc = abs(clip.xy / clip.w);
  if (any(ndc > vec2f(select(LOOSE_LIMIT, SHADER_NDC_LIMIT, tight)))) {
    return select(SKIPPED, OFFSCREEN, tight);
  }

  // World radius (√ largest diagonal of Σ), scaled to how far its opacity lets it show.
  let w2 = splats[index * 5u + 2u];
  let sigma = vec3f(unpack2x16float(w1).y, unpack2x16float(w2)) * SCALE_UNPACK;
  let q = normalize((unpack4x8unorm(splats[index * 5u + 4u]) * 255.0 - 128.0) / 128.0); // w, x, y, z
  let r0 = vec3f(1.0 - 2.0 * (q.z * q.z + q.w * q.w), 2.0 * (q.y * q.z - q.x * q.w), 2.0 * (q.y * q.w + q.x * q.z)) * sigma;
  let r1 = vec3f(2.0 * (q.y * q.z + q.x * q.w), 1.0 - 2.0 * (q.y * q.y + q.w * q.w), 2.0 * (q.z * q.w - q.x * q.y)) * sigma;
  let r2 = vec3f(2.0 * (q.y * q.w - q.x * q.z), 2.0 * (q.z * q.w + q.x * q.y), 1.0 - 2.0 * (q.y * q.y + q.z * q.z)) * sigma;
  let radius = sqrt(max(dot(r0, r0), max(dot(r1, r1), dot(r2, r2))));
  let alpha = f32(splats[index * 5u + 3u] >> 24u);
  let shown = radius * min(2.0, sqrt(max(log(max(alpha, 1.0)), 0.0)) * 1.01 + 0.01) * 0.5;

  if (tight && any(ndc > vec2f(1.0))) {
    let t = ndc / cull.scale.xy;
    let reach = shown * cull.scale.z * FOOTPRINT * sqrt(1.0 + dot(t, t)) / clip.w;
    // + a pixel or so: the shader's low-pass filter widens every splat a little.
    if (any(ndc > 1.0 + cull.scale.xy * reach + 0.004)) {
      return OFFSCREEN;
    }
  }
  if (!merged) {
    if ((flags & FLAG_NOISE) != 0u) {
      let longest = max(sigma.x, max(sigma.y, sigma.z));
      let middle = max(min(sigma.x, sigma.y), min(max(sigma.x, sigma.y), sigma.z));
      if (longest > NEEDLE_RATIO * middle || radius > cull.scale.w) {
        return NOISY;
      }
    }
    if (dot(cull.cut.xyz, center.xyz) < cull.cut.w) {
      return UNDERGROUND;
    }
  }
  if ((flags & FLAG_OCCLUSION) != 0u) {
    let seen = cull.occViewProj * center;
    if (seen.w > 1e-4 && isOccluded(seen, shown)) {
      return OCCLUDED;
    }
  }
  if (cull.misc.x < 1.0 && hash01(index) >= cull.misc.x) {
    return THINNED;
  }
  // Farthest first. Logarithmic: the same 0.017 % step at any depth, 0.05 to 3000 units, with no need for the range.
  keys[lane] = 65535u - u32(clamp((log2(z) + 4.33) * 4096.0, 0.0, 65535.0));
  values[lane] = index;
  return DRAWN;
}

@compute @workgroup_size(256)
fn cs_main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let lane = group.x * 256u + local;
  if (lane < cull.counts.x) {
    let runLanes = cull.counts.y * RUN;
    var fate = SKIPPED;
    if (lane < runLanes) {
      let entry = entries[lane / RUN];
      if (lane % RUN <= ((entry >> 27u) & 15u)) {
        fate = judge((entry & 0x7ffffffu) + lane % RUN, lane, (entry >> 31u) != 0u);
      }
    } else {
      fate = judge(entries[cull.counts.y + lane - runLanes], lane, true);
    }
    if (fate != DRAWN) {
      keys[lane] = INVALID;
    }
    if (fate < SKIPPED) {
      atomicAdd(&tally[fate], 1u);
    }
  }
  workgroupBarrier();
  if (local < 6u) {
    atomicAdd(&counters[local], atomicLoad(&tally[local]));
  }
}
