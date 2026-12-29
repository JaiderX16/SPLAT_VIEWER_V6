import { quatMatrix } from './pack.ts';
import type { SplatArrays } from './spz.ts';

/** `.splat` records (32 bytes: position, scales, rgba8, quaternion bytes) and what is worked out from splats. */
export const RECORD_BYTES = 32;

/** Reads the whole records of `bytes`, dropping those with alpha (0–255) under `alphaThreshold`. */
export function readRecords(bytes: Uint8Array, alphaThreshold: number): SplatArrays {
  const records = Math.floor(bytes.byteLength / RECORD_BYTES);
  // Aligned copy when needed: Float32Array wants a multiple of 4.
  if (bytes.byteOffset % 4 !== 0) bytes = bytes.slice();
  const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, records * 8), u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, records * 8);
  const out: SplatArrays = { count: 0, positions: new Float32Array(records * 3), scales: new Float32Array(records * 3), quats: new Uint32Array(records), colors: new Uint32Array(records) };
  for (let rec = 0; rec < records; rec++) {
    const at = rec * 8;
    if (u32[at + 6] >>> 24 < alphaThreshold) continue;
    const i = out.count++;
    for (let a = 0; a < 3; a++) {
      out.positions[i * 3 + a] = f32[at + a];
      out.scales[i * 3 + a] = Math.abs(f32[at + 3 + a]);
    }
    out.colors[i] = u32[at + 6];
    out.quats[i] = u32[at + 7];
  }
  return out;
}

const r = new Float64Array(9);
/** World radius of splat `i`: √ of the largest diagonal of Σ = R S² Rᵀ. */
export function splatRadius(s: Pick<SplatArrays, 'scales' | 'quats'>, i: number) {
  quatMatrix(s.quats[i], r);
  const xx = s.scales[i * 3] ** 2, yy = s.scales[i * 3 + 1] ** 2, zz = s.scales[i * 3 + 2] ** 2;
  return Math.sqrt(Math.max(
    r[0] * r[0] * xx + r[1] * r[1] * yy + r[2] * r[2] * zz,
    r[3] * r[3] * xx + r[4] * r[4] * yy + r[5] * r[5] * zz,
    r[6] * r[6] * xx + r[7] * r[7] * yy + r[8] * r[8] * zz,
  ));
}

export const REVEAL_QUANTILE_STEPS = 128;
const REVEAL_SAMPLES = 4096;
/** Distance from the origin within which i / REVEAL_QUANTILE_STEPS of the splats lie (from a sample). */
export function distanceQuantiles(positions: Float32Array, count: number) {
  const steps = REVEAL_QUANTILE_STEPS;
  const stride = Math.max(1, Math.floor(count / REVEAL_SAMPLES));
  const dist = new Float32Array(Math.ceil(count / stride));
  for (let i = 0, k = 0; i < count; i += stride, k++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    dist[k] = Math.sqrt(x * x + y * y + z * z);
  }
  dist.sort();
  return Float32Array.from({ length: steps + 1 }, (_, i) => dist[Math.round((i / steps) * (dist.length - 1))]);
}
