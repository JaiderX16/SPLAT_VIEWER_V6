/**
 * SPZ (github.com/nianticlabs/spz), versions 2 and 3: a gzip of columns, 19–20 bytes per splat before
 * compression. Reads and writes what the renderer uses; spherical harmonics are skipped (it draws none).
 * Coordinates are taken as they come: no axis flip.
 */
const MAGIC = 0x5053474e; // "NGSP"
const HEADER = 16;
const SH_C0 = 0.28209479177387814;
/** SPZ stores colours as (SH coefficient × 0.15 + 0.5). */
const COLOR_SCALE = 0.15 / SH_C0;
const ROTATION_STEPS = 511;

/** Splats as the worker holds them: quaternions as `.splat` bytes (w, x, y, z), colours as rgba8. */
export interface SplatArrays {
  count: number;
  positions: Float32Array;
  scales: Float32Array;
  quats: Uint32Array;
  colors: Uint32Array;
}

async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream) {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(through);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export const gzip = (bytes: Uint8Array) => pipe(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes: Uint8Array) => pipe(bytes, new DecompressionStream('gzip'));

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

export async function decodeSpz(file: Uint8Array): Promise<SplatArrays> {
  if (file.length >= 4 && new DataView(file.buffer, file.byteOffset).getUint32(0, true) === MAGIC) {
    throw new Error('Este SPZ es de la versión 4 (zstd), que el visor no lee: expórtalo en la versión 2 o 3');
  }
  let raw: Uint8Array;
  try {
    raw = await gunzip(file);
  } catch {
    throw new Error('El archivo SPZ está dañado o incompleto');
  }
  const view = new DataView(raw.buffer);
  if (raw.length < HEADER || view.getUint32(0, true) !== MAGIC) throw new Error('El archivo no es un SPZ');
  const version = view.getUint32(4, true), count = view.getUint32(8, true), fraction = 2 ** -raw[13];
  if (version !== 2 && version !== 3) throw new Error(`Versión ${version} de SPZ no admitida (solo 2 y 3)`);
  const rotationBytes = version === 3 ? 4 : 3;
  if (raw.length < HEADER + count * (16 + rotationBytes)) throw new Error('El archivo SPZ está incompleto');

  const alphas = HEADER + count * 9, rgb = alphas + count, logs = rgb + count * 3, rotations = logs + count * 3;
  const out: SplatArrays = {
    count, positions: new Float32Array(count * 3), scales: new Float32Array(count * 3), quats: new Uint32Array(count), colors: new Uint32Array(count),
  };
  const scaleOf = Float32Array.from({ length: 256 }, (_, b) => Math.exp(b / 16 - 10));
  const colorOf = Uint8Array.from({ length: 256 }, (_, b) => byte(((b / 255 - 0.5) / COLOR_SCALE + 0.5) * 255));
  const q = [0, 0, 0, 0]; // x, y, z, w
  for (let i = 0; i < count; i++) {
    for (let a = 0; a < 3; a++) {
      const p = HEADER + (i * 3 + a) * 3;
      out.positions[i * 3 + a] = ((raw[p] << 8 | raw[p + 1] << 16 | raw[p + 2] << 24) >> 8) * fraction;
      out.scales[i * 3 + a] = scaleOf[raw[logs + i * 3 + a]];
    }
    out.colors[i] = (colorOf[raw[rgb + i * 3]] | colorOf[raw[rgb + i * 3 + 1]] << 8 | colorOf[raw[rgb + i * 3 + 2]] << 16 | raw[alphas + i] << 24) >>> 0;
    if (version === 3) {
      // Smallest three: index of the largest component, then the others in 10 bits (sign, magnitude), x first.
      let bits = view.getUint32(rotations + i * 4, true);
      const largest = bits >>> 30;
      let sum = 0;
      for (let c = 3; c >= 0; c--) {
        if (c === largest) continue;
        const v = ((bits & ROTATION_STEPS) / ROTATION_STEPS) * Math.SQRT1_2;
        q[c] = bits & 512 ? -v : v;
        sum += v * v;
        bits >>>= 10;
      }
      q[largest] = Math.sqrt(Math.max(0, 1 - sum));
    } else {
      let sum = 0;
      for (let c = 0; c < 3; c++) {
        q[c] = raw[rotations + i * 3 + c] / 127.5 - 1;
        sum += q[c] * q[c];
      }
      q[3] = Math.sqrt(Math.max(0, 1 - sum));
    }
    out.quats[i] = (byte(q[3] * 128 + 128) | byte(q[0] * 128 + 128) << 8 | byte(q[1] * 128 + 128) << 16 | byte(q[2] * 128 + 128) << 24) >>> 0;
  }
  return out;
}

/** Writes version 3. */
export function encodeSpz({ count, positions, scales, quats, colors }: SplatArrays): Promise<Uint8Array> {
  let reach = 1e-6;
  for (let i = 0; i < count * 3; i++) reach = Math.max(reach, Math.abs(positions[i]));
  // Positions are signed 24-bit fixed point: as many fractional bits as the farthest one allows, up to 1/65536.
  const fractionalBits = Math.max(0, Math.min(16, Math.floor(Math.log2((2 ** 23 - 1) / reach))));
  const raw = new Uint8Array(HEADER + count * 20);
  const view = new DataView(raw.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 3, true);
  view.setUint32(8, count, true);
  raw[13] = fractionalBits;
  const alphas = HEADER + count * 9, rgb = alphas + count, logs = rgb + count * 3, rotations = logs + count * 3;
  for (let i = 0; i < count; i++) {
    for (let a = 0; a < 3; a++) {
      const v = Math.round(positions[i * 3 + a] * 2 ** fractionalBits), p = HEADER + (i * 3 + a) * 3;
      raw[p] = v; raw[p + 1] = v >> 8; raw[p + 2] = v >> 16;
      raw[logs + i * 3 + a] = byte((Math.log(Math.max(scales[i * 3 + a], 1e-9)) + 10) * 16);
      raw[rgb + i * 3 + a] = byte(((((colors[i] >>> (a * 8)) & 255) / 255 - 0.5) * COLOR_SCALE + 0.5) * 255);
    }
    raw[alphas + i] = colors[i] >>> 24;
    const b = quats[i];
    const q = [((b >>> 8) & 255) - 128, ((b >>> 16) & 255) - 128, (b >>> 24) - 128, (b & 255) - 128];
    const length = Math.hypot(...q) || 1;
    let largest = 0;
    for (let c = 1; c < 4; c++) if (Math.abs(q[c]) > Math.abs(q[largest])) largest = c;
    let bits = largest;
    for (let c = 0; c < 4; c++) {
      if (c === largest) continue;
      const magnitude = Math.min(ROTATION_STEPS, Math.round((Math.abs(q[c]) / length / Math.SQRT1_2) * ROTATION_STEPS));
      bits = (bits << 10) | ((q[c] < 0) !== (q[largest] < 0) ? 512 : 0) | magnitude;
    }
    view.setUint32(rotations + i * 4, bits >>> 0, true);
  }
  return gzip(raw);
}
