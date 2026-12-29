/**
 * Convierte una escena .splat o .spz en:
 *   .lods  escena por partes: el visor descarga primero una versión gruesa y luego el detalle que ve la cámara
 *   .spz   un solo archivo comprimido, que también abren otros visores
 * Uso: npm run convert -- escena.splat escena.lods [alfa mínima, 0–255; 8 por defecto, como el visor]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { convertScene } from '../src/lib/webgpu-splat/convert.ts';

const [input, output, alpha = '8'] = process.argv.slice(2);
if (!input || !/\.(splat|spz)$/i.test(input) || !/\.(lods|spz)$/i.test(output ?? '') || !(Number(alpha) >= 0)) {
  console.error('Uso: npm run convert -- escena.(splat|spz) salida.(lods|spz) [alfa mínima 0–255]');
  process.exit(1);
}
if (input === output) {
  console.error('La salida no puede ser el mismo archivo que la entrada');
  process.exit(1);
}

const format = (path: string) => path.split('.').pop()!.toLowerCase();
const file = new Uint8Array(await readFile(input));
try {
  const { splats, bytes } = await convertScene(file, format(input) as 'splat' | 'spz', format(output) as 'lods' | 'spz', Number(alpha));
  await writeFile(output, bytes);
  const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
  console.log(`${splats.toLocaleString('es')} splats: ${mb(file.length)} → ${mb(bytes.length)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
