/**
 * Autoverificación de ranges.ts: miles de repartos y devoluciones al azar.
 * Ejecutar: node src/lib/webgpu-splat/ranges.check.ts
 */
import { Ranges } from './ranges.ts';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

const ranges = new Ranges(), owner = new Int32Array(200_000).fill(-1), live: [number, number, number][] = [];
let seed = 7, total = 0, clean = true, counted = true;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
for (let id = 0; id < 5000; id++) {
  if (live.length > 40 || (live.length > 0 && random(3) === 0)) {
    const [who, start, length] = live.splice(random(live.length), 1)[0];
    for (let i = start; i < start + length; i++) clean &&= owner[i] === who;
    owner.fill(-1, start, start + length);
    ranges.give(start, length);
  } else {
    const length = 1 + random(500), start = ranges.take(length);
    for (let i = start; i < start + length; i++) clean &&= owner[i] === -1;
    owner.fill(id, start, start + length);
    live.push([id, start, length]);
    total += length;
  }
  counted &&= ranges.used === live.reduce((sum, r) => sum + r[2], 0);
}
check(clean, 'nunca entrega dos veces el mismo hueco');
check(counted, 'lleva la cuenta de lo ocupado');
check(ranges.end < total / 20, 'reutiliza lo liberado');
for (const [, start, length] of live) ranges.give(start, length);
check(ranges.used === 0 && ranges.take(ranges.end) === 0, 'al liberarlo todo queda un solo hueco');
