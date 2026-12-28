/**
 * Autoverificación de spz.ts y parts.ts: un SPZ devuelve cada splat dentro de la precisión del formato, y una escena
 * por partes (.lods) se lee entera a trozos, también si el servidor no admite rangos.
 * Ejecutar: node src/lib/webgpu-splat/parts.check.ts
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { quatMatrix } from './pack.ts';
import { PartsFile, wantedLevel, writeParts } from './parts.ts';
import { distanceQuantiles, readRecords, RECORD_BYTES, splatRadius } from './records.ts';
import { decodeSpz, encodeSpz, gzip } from './spz.ts';

let seed = 5;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

// Una sala de 6 × 3 × 6 con splats en el suelo y en las paredes, y uno muy lejano.
const COUNT = 120_000;
const bytes = new Uint8Array(COUNT * RECORD_BYTES);
const f32 = new Float32Array(bytes.buffer);
for (let i = 0; i < COUNT; i++) {
  const wall = i % 3;
  f32.set([wall === 1 ? 3 : rand() * 6 - 3, wall === 0 ? 0 : -rand() * 3, wall === 2 ? 3 : rand() * 6 - 3], i * 8);
  f32.set([0.002 + rand() * 0.02, 0.002 + rand() * 0.02, 0.001], i * 8 + 3);
  bytes.set([rand() * 256, rand() * 256, rand() * 256, i % 10 === 0 ? 3 : 60 + rand() * 195, rand() * 256, rand() * 256, rand() * 256, rand() * 256], i * RECORD_BYTES + 24);
}
f32.set([-400, 20, 90], 8);

const scene = readRecords(bytes, 8);
check(scene.count === COUNT * 0.9, 'los splats por debajo del alfa mínimo se descartan al leer');

const back = await decodeSpz(await encodeSpz(scene));
let position = 0, scale = 0, color = 0, angle = 0;
const a = new Float64Array(9), b = new Float64Array(9);
for (let i = 0; i < scene.count; i++) {
  for (let k = 0; k < 3; k++) {
    position = Math.max(position, Math.abs(scene.positions[i * 3 + k] - back.positions[i * 3 + k]));
    scale = Math.max(scale, Math.abs(Math.log(scene.scales[i * 3 + k] / back.scales[i * 3 + k])));
    color = Math.max(color, Math.abs(((scene.colors[i] >>> (k * 8)) & 255) - ((back.colors[i] >>> (k * 8)) & 255)));
  }
  quatMatrix(scene.quats[i], a);
  quatMatrix(back.quats[i], b);
  angle = Math.max(angle, Math.acos(Math.min(1, (a.reduce((sum, v, k) => sum + v * b[k], 0) - 1) / 2)));
}
check(back.count === scene.count && position < 2 ** -14, `posiciones a ${(position * 1000).toFixed(3)} mm como mucho, con un splat a 400 unidades`);
check(scale < 0.032, `escalas con error del ${(scale * 100).toFixed(1)} % como mucho (el paso del SPZ)`);
check(color <= 1 && back.colors.every((c, i) => c >>> 24 === scene.colors[i] >>> 24), 'color a ±1 y opacidad exacta');
check((angle * 180) / Math.PI < 2, `rotación a ${((angle * 180) / Math.PI).toFixed(2)}° como mucho`);

for (const [what, data] of [['un archivo cualquiera', new Uint8Array(100)], ['un SPZ cortado', (await encodeSpz(scene)).slice(0, 5000)], ['un gzip que no es SPZ', await gzip(new Uint8Array(64))]] as const) {
  check(await decodeSpz(data).then(() => false, (e: Error) => /SPZ/.test(e.message)), `${what} da un error claro`);
}

const radii = Float32Array.from({ length: scene.count }, (_, i) => splatRadius(scene, i));
const file = await writeParts(scene, radii, Array.from(distanceQuantiles(scene.positions, scene.count)));

for (const ranges of [true, false]) {
  let sent = 0;
  const server = createServer((req, res) => {
    const range = ranges && /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '');
    const body = range ? file.subarray(Number(range[1]), Number(range[2]) + 1) : file;
    sent += body.length;
    res.writeHead(range ? 206 : 200).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { signal } = new AbortController();
  const parts = await PartsFile.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, signal);
  const { header } = parts;
  const overview = await decodeSpz(await parts.read(header.overview, signal));
  const coarseBytes = sent;
  check(overview.count === header.parts.reduce((sum, p) => sum + p.levels[0].count, 0), 'la versión gruesa trae la primera capa de todas las partes');
  let splats = 0, wrong = 0;
  for (const { levels, center, half } of header.parts) {
    for (const level of levels.slice(1)) {
      const s = await decodeSpz(await parts.read(level.blob!, signal));
      if (s.count !== level.count) wrong++;
      if (level !== levels.at(-1)) continue;
      splats += s.count;
      for (let i = 0; i < s.count; i++) if (Math.hypot(...center.map((c, k) => s.positions[i * 3 + k] - c)) > half + 1e-3) wrong++;
    }
  }
  check(splats === scene.count && wrong === 0, 'el último nivel de las partes suma la escena entera, cada una en su sitio');
  const grid = await parts.grid(signal);
  check(!!grid && grid.occluders.density.length === grid.voxels.dims.reduce((n, d) => n * d, 1), 'la rejilla de colisión y de oclusión llega completa');
  check(header.cut !== null && Math.abs(header.cut.height) < 0.2, 'el corte del suelo queda junto al suelo');
  if (ranges) check(coarseBytes < file.length / 2, `la primera imagen pide ${Math.round((100 * coarseBytes) / file.length)} % del archivo`);
  else check(sent === file.length, 'sin rangos el archivo se descarga una sola vez');
  server.close();
  server.closeAllConnections();
}

const levels = [0.1, 0.03, 0.01].map((radius) => ({ blob: null, count: 1, radius }));
check(wantedLevel(levels, 0, 5, 1) === 0 && wantedLevel(levels, 0, 20, 1) === 1 && wantedLevel(levels, 0, 1000, 1) === 2, 'cuanto más cerca, más detalle');
check(wantedLevel(levels, 2, 5, 1) === 2, 'una parte no pierde el detalle que ya tiene');
