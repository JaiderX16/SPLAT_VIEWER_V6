// Stable LSD radix sort of (key, value) pairs, 8 bits per pass, and the draw arguments (GpuSort.ts).
// Each group of 2048 items counts its digits; a three-level prefix sum over all the groups' counts gives where
// each digit of each group starts; then every item goes to its place, ranked among equal digits of its group
// with bit masks (the approach of Gaussian-Splat-Lite's RadixSort.js, Apache 2.0, written anew).

struct Pass {
  count: u32,
  groups: u32,
  shift: u32,
}

const INVALID: u32 = 0xffffffffu;
const ROUNDS: u32 = 8u;
const ITEMS: u32 = 2048u; // 256 threads × ROUNDS
const SPLATS_PER_INSTANCE: u32 = 128u; // quads.ts
const INDICES_PER_INSTANCE: u32 = 768u;

@group(0) @binding(0) var<storage, read> params: Pass;
@group(0) @binding(1) var<storage, read> keysIn: array<u32>;
@group(0) @binding(2) var<storage, read> valuesIn: array<u32>;
@group(0) @binding(3) var<storage, read_write> keysOut: array<u32>;
@group(0) @binding(4) var<storage, read_write> valuesOut: array<u32>;
// Digit counts of every group, by digit and then by group; then where each starts.
@group(0) @binding(5) var<storage, read_write> sums: array<u32>;

var<workgroup> counts: array<atomic<u32>, 256>;

@compute @workgroup_size(256)
fn histogram(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  for (var round = 0u; round < ROUNDS; round++) {
    let i = group.x * ITEMS + round * 256u + local;
    if (i < params.count) {
      let key = keysIn[i];
      if (key != INVALID) {
        atomicAdd(&counts[(key >> params.shift) & 255u], 1u);
      }
    }
  }
  workgroupBarrier();
  sums[local * params.groups + group.x] = atomicLoad(&counts[local]);
}

// ─── Prefix sum: `items` in groups of 256, whose totals are the items of the level above ───
// Slots past a level's last item hold leftovers: they only reach sums that nobody reads.

@group(0) @binding(0) var<storage, read_write> items: array<u32>;
@group(0) @binding(1) var<storage, read_write> above: array<u32>;

var<workgroup> total: atomic<u32>;
var<workgroup> scan: array<array<u32, 256>, 2>;

@compute @workgroup_size(256)
fn reduce(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  atomicAdd(&total, items[group.x * 256u + local]);
  workgroupBarrier();
  if (local == 0u) {
    above[group.x] = atomicLoad(&total);
  }
}

/** Exclusive prefix sum of the group's 256 values. */
fn scanGroup(local: u32, value: u32) -> u32 {
  scan[0][local] = value;
  for (var step = 0u; step < 8u; step++) {
    workgroupBarrier();
    let src = step & 1u;
    let reach = 1u << step;
    var sum = scan[src][local];
    if (local >= reach) {
      sum += scan[src][local - reach];
    }
    scan[1u - src][local] = sum;
  }
  workgroupBarrier();
  return scan[0][local] - value;
}

@compute @workgroup_size(256)
fn scanTop(@builtin(local_invocation_index) local: u32) {
  items[local] = scanGroup(local, items[local]);
}

@compute @workgroup_size(256)
fn scanDown(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let i = group.x * 256u + local;
  items[i] = scanGroup(local, items[i]) + above[group.x];
}

// ─── Reorder ───

/** Per digit, which of the round's 256 threads hold it (8 words of 32). */
var<workgroup> masks: array<atomic<u32>, 2048>;
var<workgroup> starts: array<u32, 256>;

@compute @workgroup_size(256)
fn reorder(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  starts[local] = sums[local * params.groups + group.x];
  let word = local >> 5u;
  let bit = 1u << (local & 31u);
  for (var round = 0u; round < ROUNDS; round++) {
    let i = group.x * ITEMS + round * 256u + local;
    var key = INVALID;
    if (i < params.count) {
      key = keysIn[i];
    }
    let digit = (key >> params.shift) & 255u;
    if (key != INVALID) {
      atomicOr(&masks[digit * 8u + word], bit);
    }
    workgroupBarrier();
    if (key != INVALID) {
      var at = starts[digit] + countOneBits(atomicLoad(&masks[digit * 8u + word]) & (bit - 1u));
      for (var w = 0u; w < word; w++) {
        at += countOneBits(atomicLoad(&masks[digit * 8u + w]));
      }
      keysOut[at] = key;
      valuesOut[at] = valuesIn[i];
    }
    workgroupBarrier();
    // Each thread moves one digit's start past this round's items, for the next one.
    var taken = 0u;
    for (var w = 0u; w < 8u; w++) {
      taken += countOneBits(atomicLoad(&masks[local * 8u + w]));
      atomicStore(&masks[local * 8u + w], 0u);
    }
    starts[local] += taken;
    workgroupBarrier();
  }
}

// ─── Between passes: the first one drops the culled items, so the second only covers what is left ───

@group(0) @binding(0) var<storage, read> counters: array<u32>;
@group(0) @binding(1) var<storage, read_write> second: Pass;
/** Workgroups of the second pass: per 2048 items, then per 256 of those. */
@group(0) @binding(2) var<storage, read_write> dispatch: array<u32, 6>;
/** drawIndexedIndirect arguments, then the number of splats. */
@group(0) @binding(3) var<storage, read_write> drawArgs: array<u32, 6>;

@compute @workgroup_size(1)
fn finish() {
  let count = counters[0];
  let groups = (count + ITEMS - 1u) / ITEMS;
  second = Pass(count, groups, 8u);
  dispatch = array<u32, 6>(groups, 1u, 1u, (groups + 255u) / 256u, 1u, 1u);
  drawArgs = array<u32, 6>(INDICES_PER_INSTANCE, (count + SPLATS_PER_INSTANCE - 1u) / SPLATS_PER_INSTANCE, 0u, 0u, 0u, count);
}
