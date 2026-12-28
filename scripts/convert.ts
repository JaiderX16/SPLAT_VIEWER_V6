/**
 * Convierte una escena .splat o .spz en:
 *   .lods  escena por partes: el visor descarga primero una versión gruesa y luego el detalle que ve la cámara
 *   .spz   un solo archivo comprimido, que también abren otros visores
 * Uso: npm run convert -- escena.splat escena.lods [alfa mínima, 0–255; 8 por defecto, como el visor]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { writeParts } from '../src/lib/webgpu-splat/parts.ts';
import { distanceQuantiles, readRecords, splatRadius } from '../src/lib/webgpu-splat/records.ts';
import { decodeSpz, encodeSpz } from '../src/lib/webgpu-splat/spz.ts';

const [input, output, alpha = '8'] = process.argv.slice(2);
if (!input || !/\.(splat|spz)$/i.test(input) || !/\.(lods|spz)$/i.test(output ?? '') || !(Number(alpha) >= 0)) {
  console.error('Uso: npm run convert -- escena.(splat|spz) salida.(lods|spz) [alfa mínima 0–255]');
  process.exit(1);
}
if (input === output) {
  console.error('La salida no puede ser el mismo archivo que la entrada');
  process.exit(1);
}

const file = new Uint8Array(await readFile(input));
const scene = /\.spz$/i.test(input) ? await decodeSpz(file) : readRecords(file, Number(alpha));
if (scene.count === 0) {
  console.error('El archivo no contiene splats válidos');
  process.exit(1);
}
let result: Uint8Array;
if (/\.spz$/i.test(output)) {
  result = await encodeSpz(scene);
} else {
  const radii = Float32Array.from({ length: scene.count }, (_, i) => splatRadius(scene, i));
  result = await writeParts(scene, radii, Array.from(distanceQuantiles(scene.positions, scene.count)));
}
await writeFile(output, result);
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
console.log(`${scene.count.toLocaleString('es')} splats: ${mb(file.length)} → ${mb(result.length)}`);
