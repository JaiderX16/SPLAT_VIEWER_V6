import { writeParts } from './parts.ts';
import { distanceQuantiles, readRecords, RECORD_BYTES, splatRadius } from './records.ts';
import { decodeSpz, encodeSpz } from './spz.ts';

/** Scene conversion, shared by the viewer's converter (convert.worker.ts) and `npm run convert` (scripts/convert.ts). */
export interface Converted {
  splats: number;
  bytes: Uint8Array;
}

export async function convertScene(
  file: Uint8Array, from: 'splat' | 'spz', to: 'lods' | 'spz', alphaThreshold: number, onProgress?: (fraction: number) => void,
): Promise<Converted> {
  if (from === 'splat' && (file.length === 0 || file.length % RECORD_BYTES !== 0)) throw new Error('El archivo .splat está dañado o incompleto');
  const scene = from === 'spz' ? await decodeSpz(file) : readRecords(file, alphaThreshold);
  if (scene.count === 0) throw new Error('El archivo no contiene splats válidos');
  if (to === 'spz') return { splats: scene.count, bytes: await encodeSpz(scene) };
  onProgress?.(0.05);
  const radii = Float32Array.from({ length: scene.count }, (_, i) => splatRadius(scene, i));
  const quantiles = Array.from(distanceQuantiles(scene.positions, scene.count));
  // The tree over the whole scene takes about a third of the time, in one go; the parts report as they come.
  const bytes = await writeParts(scene, radii, quantiles, (done) => onProgress?.(0.35 + 0.65 * done));
  return { splats: scene.count, bytes };
}
