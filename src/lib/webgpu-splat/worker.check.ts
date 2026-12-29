/**
 * Autoverificación de splat.worker.ts: cambiar de escena no deja nada de la anterior. El worker de verdad carga una
 * escena pequeña, otra grande y otra vez la pequeña, y la lista de lo que hay que dibujar tiene que salir igual.
 * Ejecutar: node src/lib/webgpu-splat/worker.check.ts
 */
import { registerHooks } from 'node:module';
import { lookAt, multiply, perspective } from './math.ts';
import { RECORD_BYTES } from './records.ts';

// The worker's own imports leave out the extension (Vite adds it).
registerHooks({
  resolve: (name, context, next) => next(name.startsWith('./') && !name.endsWith('.ts') ? `${name}.ts` : name, context),
});

let seed = 11;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
/** A `.splat` file: `n` small opaque splats around the origin. */
function splatFile(n: number) {
  const bytes = new Uint8Array(n * RECORD_BYTES), f32 = new Float32Array(bytes.buffer);
  for (let i = 0; i < n; i++) {
    f32.set([rand() * 8 - 4, rand() * 3, rand() * 8 - 4, 0.01 + rand() * 0.02, 0.01 + rand() * 0.02, 0.005], i * 8);
    bytes.set([rand() * 256, rand() * 256, rand() * 256, 100 + rand() * 155, 255, 128, 128, 128], i * RECORD_BYTES + 24);
  }
  return bytes;
}

/** What is read of the worker's answers (protocol.ts, whose types need the browser's). */
interface Answer { type: string; message: string; splats: number; trimmed: boolean; list: { entries: Uint32Array } }
let messages: Answer[] = [];
const scope = { postMessage: (m: Answer) => messages.push(m), onmessage: null as ((e: { data: object }) => void) | null };
let file = new Uint8Array(0);
Object.assign(globalThis, { self: scope, fetch: async () => new Response(file) });
// Not a literal: type-checked with the app, not here (it needs the browser's types).
const worker = './splat.worker.ts';
await import(worker);

const proj = perspective(0.9, 1.6, 0.05, 1000, new Float32Array(16));
const view = lookAt([0, 1.5, 0], [3, 1.2, 1], [0, 1, 0], new Float32Array(16));
const found = (type: string) => messages.find((m) => m.type === type);

/** Loads `bytes` and lists what to draw from a fixed view. */
async function listed(bytes: Uint8Array<ArrayBuffer>, budget: number) {
  file = bytes;
  messages = [];
  scope.onmessage!({ data: { type: 'load', url: 'x', format: 'splat', alphaThreshold: 8, room: 1e6 } });
  while (!found('done')) {
    const error = found('error');
    if (error) throw new Error(`FALLA: el worker no pudo cargar la escena: ${error.message}`);
    await new Promise((r) => setTimeout(r, 1));
  }
  scope.onmessage!({
    data: {
      type: 'sort', viewProj: multiply(proj, view, new Float32Array(16)), view: view.slice(),
      lod: { focalPx: proj[5] * 450, ortho: false, minPx: 1, budget, moving: false, cutBelow: null },
      frustum: { margin: 0.05, travel: 0, scaleX: proj[0], scaleY: proj[5] },
    },
  });
  return found('sorted')!;
}

const small = splatFile(5_000), big = splatFile(60_000);
const before = await listed(small, 4_000);
const between = await listed(big, 4_000); // over budget: leaves a merge size behind
const after = await listed(small, 4_000);
if (!between.trimmed || before.splats === 0) throw new Error('FALLA: la prueba no llega al presupuesto o no ve nada');
if (before.list.entries.join() !== after.list.entries.join()) {
  throw new Error(`FALLA: la misma escena da otra lista tras cargar una mayor (${before.splats} y ${after.splats} splats)`);
}
console.log(`ok  la escena pequeña da la misma lista antes y después de una mayor (${after.splats} splats)`);
