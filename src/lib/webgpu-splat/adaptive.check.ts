/**
 * Autoverificación de adaptive.ts: una GPU simulada cuyo coste depende de los píxeles y los splats.
 * Ejecutar: node src/lib/webgpu-splat/adaptive.check.ts
 */
import { AdaptiveQuality, QUALITY_LEVELS, REST_MS } from './adaptive.ts';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

let now = 0;
/** Mueve la cámara `frames` fotogramas con una GPU de `fullMs` a calidad completa; devuelve los cambios de nivel. */
function move(q: AdaptiveQuality, fullMs: number, frames = 600, gpuTimed = true) {
  let changes = 0, last = q.scale;
  for (let i = 0; i < frames; i++) {
    const cost = fullMs * q.scale.resolution ** 2 * q.scale.budget;
    now += gpuTimed ? 16.7 : Math.max(16.7, cost);
    q.frame(now, true);
    if (gpuTimed) q.gpuTime(cost, now);
    if (i > 0 && q.scale !== last) changes++;
    last = q.scale;
  }
  return changes;
}
function rest(q: AdaptiveQuality) {
  for (let t = 0; t <= REST_MS + 40; t += 16.7) q.frame((now += 16.7), false);
}

const fast = new AdaptiveQuality(true);
check(move(fast, 8) === 0 && fast.scale === QUALITY_LEVELS[0], 'una GPU holgada nunca baja la calidad');

const slow = new AdaptiveQuality(true);
move(slow, 18);
check(slow.scale === QUALITY_LEVELS[1], 'a 18 ms baja un nivel y le basta');
check(move(slow, 18) === 0, 'y se queda ahí, sin oscilar');
rest(slow);
check(slow.scale === QUALITY_LEVELS[0], 'al parar vuelve a la calidad completa');
now += 16.7;
slow.frame(now, true);
check(slow.scale === QUALITY_LEVELS[1], 'al moverse de nuevo recuerda el nivel');
move(slow, 200);
check(slow.scale === QUALITY_LEVELS[3], 'una GPU desbordada llega al último nivel y no lo pasa');
move(slow, 5);
check(slow.scale === QUALITY_LEVELS[0], 'si la escena se aligera, recupera la calidad en movimiento');
for (let ms = 1; ms <= 160; ms++) {
  const q = new AdaptiveQuality(true);
  q.dense = ms > 80;
  const cost = q.dense ? ms - 80 : ms;
  move(q, cost);
  if (move(q, cost) !== 0) throw new Error(`FALLA: oscila con ${cost} ms`);
}
console.log('ok  estable con cualquier GPU de 1 a 80 ms, en pantallas normales y densas');

const dense = new AdaptiveQuality(true);
dense.dense = true;
check(move(dense, 9) === 0 && dense.scale === QUALITY_LEVELS[0], 'en una pantalla densa, a 9 ms sigue a calidad completa');
move(dense, 12);
check(dense.scale === QUALITY_LEVELS[1], 'en una pantalla densa baja la resolución ya a 12 ms');

const untimed = new AdaptiveQuality(false);
move(untimed, 60, 600, false);
check(untimed.scale !== QUALITY_LEVELS[0], 'sin tiempos de GPU, los fotogramas lentos también bajan la calidad');
rest(untimed);
check(untimed.scale === QUALITY_LEVELS[0], 'sin tiempos de GPU, también la recupera al parar');
move(untimed, 10, 600, false);
rest(untimed);
move(untimed, 10, 60, false);
rest(untimed);
move(untimed, 10, 60, false);
check(untimed.scale === QUALITY_LEVELS[0], 'sin tiempos de GPU, reintenta un nivel mejor en cada movimiento');

slow.enabled = false;
move(slow, 200);
check(slow.scale === QUALITY_LEVELS[0], 'desactivada, siempre calidad completa');
