/**
 * Autoverificación de frustum.ts: ningún splat que dibuje algo en pantalla puede descartarse.
 * Para splats aleatorios (posición, escalas y rotación) se calcula el cuadrilátero exacto que dibuja
 * splat.wgsl (encogido a su opacidad, como hace el shader) y se comprueba que todo el que toca la pantalla
 * pasa `reachesScreen` con el radio que usa el worker, también si la cámara se ha movido `travel` desde el
 * sort. Ejecutar: node src/lib/webgpu-splat/frustum.check.ts
 */
import { alphaExtent, FOOTPRINT, footprintReaches, frustumTest, nodeInsideScreen, nodeReachesScreen, reachesScreen, type FrustumParams, type FrustumTest } from './frustum.ts';
import { lookAt, multiply, perspective, type Vec3 } from './math.ts';

let seed = 3;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/** NDC bounding box of the quad splat.wgsl draws, or null when it draws nothing. */
function drawnBox(pos: Vec3, m: number[], alpha: number, view: Float32Array, proj: Float32Array, w: number, h: number) {
  const [x, y, z] = pos;
  const vx = view[0] * x + view[4] * y + view[8] * z + view[12];
  const vy = view[1] * x + view[5] * y + view[9] * z + view[13];
  const vz = view[2] * x + view[6] * y + view[10] * z + view[14];
  if (vz > -0.05) return null;
  const d = -vz;
  const nx = (proj[0] * vx) / d, ny = (proj[5] * vy) / d;
  if (Math.abs(nx) > 1.5 || Math.abs(ny) > 1.5) return null;
  const fx = (proj[0] * w) / 2, fy = (proj[5] * h) / 2;
  const lim = 1.3 * (1 / proj[5]) * Math.max(1, w / h);
  const tx = Math.min(Math.max(vx / d, -lim), lim) * d, ty = Math.min(Math.max(vy / d, -lim), lim) * d;
  const J = [[fx / d, 0, (fx * tx) / (d * d)], [0, fy / d, (fy * ty) / (d * d)]];
  const R = [[view[0], view[4], view[8]], [view[1], view[5], view[9]], [view[2], view[6], view[10]]];
  const T = J.map((row) => [0, 1, 2].map((c) => row[0] * R[0][c] + row[1] * R[1][c] + row[2] * R[2][c]));
  const S = [0, 1, 2].map((r) => [0, 1, 2].map((c) => m[r * 3] * m[c * 3] + m[r * 3 + 1] * m[c * 3 + 1] + m[r * 3 + 2] * m[c * 3 + 2]));
  const q = (a: number[], b: number[]) => [0, 1, 2].reduce((s, i) => s + a[i] * [0, 1, 2].reduce((t, j) => t + S[i][j] * b[j], 0), 0);
  const ca = q(T[0], T[0]) + 0.3, cb = q(T[0], T[1]), cc = q(T[1], T[1]) + 0.3;
  const mid = (ca + cc) / 2, rad = Math.hypot((ca - cc) / 2, cb), l1 = mid + rad, l2 = mid - rad;
  const dl = Math.hypot(cb, l1 - ca), dg = dl > 1e-8 ? [cb / dl, (l1 - ca) / dl] : [1, 0];
  const a1 = Math.min(Math.sqrt(2 * l1), 1024), a2 = Math.min(Math.sqrt(2 * l2), 1024);
  const e = alphaExtent(alpha);
  const ex = e * (Math.abs(a1 * dg[0]) + Math.abs(a2 * dg[1])), ey = e * (Math.abs(a1 * dg[1]) + Math.abs(a2 * dg[0]));
  return [nx - (2 * ex) / w, ny - (2 * ey) / h, nx + (2 * ex) / w, ny + (2 * ey) / h];
}

/** A random splat shape as the worker sees it: M = R·S (Σ = M·Mᵀ), its radius and its opacity. */
function randomShape() {
  const s = [0.002 + rand() ** 3 * 0.4, 0.002 + rand() ** 3 * 0.4, 0.001 + rand() ** 4 * 0.1];
  let [qw, qx, qy, qz] = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
  const l = Math.hypot(qw, qx, qy, qz);
  qw /= l; qx /= l; qy /= l; qz /= l;
  const m = [
    (1 - 2 * (qy * qy + qz * qz)) * s[0], 2 * (qx * qy - qw * qz) * s[1], 2 * (qx * qz + qw * qy) * s[2],
    2 * (qx * qy + qw * qz) * s[0], (1 - 2 * (qx * qx + qz * qz)) * s[1], 2 * (qy * qz - qw * qx) * s[2],
    2 * (qx * qz - qw * qy) * s[0], 2 * (qy * qz + qw * qx) * s[1], (1 - 2 * (qx * qx + qy * qy)) * s[2],
  ];
  // The worker's radius: √ of the covariance's largest diagonal entry.
  const radius = Math.sqrt(Math.max(m[0] ** 2 + m[1] ** 2 + m[2] ** 2, m[3] ** 2 + m[4] ** 2 + m[5] ** 2, m[6] ** 2 + m[7] ** 2 + m[8] ** 2));
  return { m, radius, alpha: 1 + Math.floor(rand() * 255) };
}

let drawn = 0, dropped = 0, wrong = 0, total = 0;
for (const [w, h] of [[1920, 1080], [390, 844]]) {
  const proj = perspective((50 * Math.PI) / 180, w / h, 0.05, 1000, new Float32Array(16));
  for (let cam = 0; cam < 8; cam++) {
    const eye: Vec3 = [rand() * 4 - 2, rand() * 2 - 1, rand() * 4 - 2];
    const target: Vec3 = [eye[0] + rand() * 2 - 1, eye[1] + rand() - 0.5, eye[2] + rand() * 2 - 1];
    // Later pose the list must still cover: still, sideways, forward, backward.
    const travel = cam % 4 ? 0.15 : 0;
    const look = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const ll = Math.hypot(look[0], look[1], look[2]);
    const dir: Vec3 = cam % 4 === 1 ? [1, 0, 0] : [(look[0] / ll) * (cam % 4 === 2 ? 1 : -1), (look[1] / ll) * (cam % 4 === 2 ? 1 : -1), (look[2] / ll) * (cam % 4 === 2 ? 1 : -1)];
    const moved: Vec3 = [eye[0] + dir[0] * travel, eye[1] + dir[1] * travel, eye[2] + dir[2] * travel];
    const view = lookAt(eye, target, [0, 1, 0], new Float32Array(16));
    const later = lookAt(moved, [target[0] + dir[0] * travel, target[1] + dir[1] * travel, target[2] + dir[2] * travel], [0, 1, 0], new Float32Array(16));
    const vp = multiply(proj, view, new Float32Array(16));
    const params: FrustumParams = { margin: 0.05, travel, scaleX: proj[0], scaleY: proj[5] };
    for (let k = 0; k < 20000; k++) {
      const pos: Vec3 = [rand() * 12 - 6, rand() * 6 - 3, rand() * 12 - 6];
      const { m, radius, alpha } = randomShape();
      const box = drawnBox(pos, m, alpha, travel ? later : view, proj, w, h);
      const onScreen = !!box && box[0] < 1 && box[2] > -1 && box[1] < 1 && box[3] > -1;
      const [x, y, z] = pos;
      if (view[2] * x + view[6] * y + view[10] * z + view[14] > -0.05) continue; // the worker's near cull
      total++;
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      const kept = reachesScreen(vp[0] * x + vp[4] * y + vp[8] * z + vp[12], vp[1] * x + vp[5] * y + vp[9] * z + vp[13], cw, (radius * alphaExtent(alpha)) / 2, frustumTest(params));
      if (onScreen) drawn++;
      if (onScreen && !kept) wrong++;
      if (!kept) dropped++;
    }
  }
}
console.log(`splats delante de la cámara ${total}, con píxeles en pantalla ${drawn}, descartados ${dropped}, descartados con píxeles en pantalla ${wrong}`);
if (wrong > 0) throw new Error(`frustum.ts: ${wrong} splats visibles descartados`);
if (dropped === 0) throw new Error('frustum.ts: no descartó nada; la prueba no es sensible');

// Junto a una cámara que se mueve: splats casi en su plano (de 0,05 m a 2·travel de profundidad) y a cualquier distancia
// a los lados. reachesScreen los guardaba todos (cw ≤ travel): en movimientos rápidos, hasta un tercio del máximo de
// splats sin un píxel en pantalla. Ahora solo los que pueden entrar en el límite del shader (pastShaderLimit). Ninguno
// que se dibuje en alguna pose que la cámara puede alcanzar antes del siguiente sort (los 6 ejes a `travel` y 10
// desplazamientos al azar) puede descartarse.
/** reachesScreen before pastShaderLimit, to measure what the new bound drops. */
function oldReaches(cx: number, cy: number, cw: number, radius: number, k: FrustumTest) {
  const kx = Math.abs(cx) * (cw - k.travel), ky = Math.abs(cy) * (cw - k.travel);
  const inX = cw * (cw * k.inner + k.slideX), inY = cw * (cw * k.inner + k.slideY);
  if (kx <= inX && ky <= inY) return true;
  if (kx > cw * (cw * k.cap + k.slideX) || ky > cw * (cw * k.cap + k.slideY)) return false;
  return footprintReaches(cx, cy, cw, kx, ky, inX, inY, radius, k);
}
let band = 0, keptBefore = 0, keptNow = 0, bandWrong = 0;
for (const [w, h] of [[1920, 1080], [390, 844]]) {
  const proj = perspective((50 * Math.PI) / 180, w / h, 0.05, 1000, new Float32Array(16));
  for (let cam = 0; cam < 8; cam++) {
    const eye: Vec3 = [rand() * 4 - 2, rand() * 2 - 1, rand() * 4 - 2];
    const target: Vec3 = [eye[0] + rand() * 2 - 1, eye[1] + rand() - 0.5, eye[2] + rand() * 2 - 1];
    const view = lookAt(eye, target, [0, 1, 0], new Float32Array(16));
    const vp = multiply(proj, view, new Float32Array(16));
    const travel = 0.1 + rand() * 0.4;
    const test = frustumTest({ margin: 0.05, travel, scaleX: proj[0], scaleY: proj[5] });
    const right = [view[0], view[4], view[8]], up = [view[1], view[5], view[9]], forward = [-view[2], -view[6], -view[10]];
    const later = Array.from({ length: 16 }, (_, i) => {
      let dir = i < 6 ? [right, up, forward][i >> 1].map((v) => (i % 2 ? -v : v)) : [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
      const dl = Math.hypot(dir[0], dir[1], dir[2]);
      dir = dir.map((v) => (v / dl) * (i < 6 ? travel : travel * rand()));
      const at = (p: Vec3): Vec3 => [p[0] + dir[0], p[1] + dir[1], p[2] + dir[2]];
      return lookAt(at(eye), at(target), [0, 1, 0], new Float32Array(16));
    });
    for (let k = 0; k < 3000; k++) {
      const depth = 0.05 + rand() * 2 * travel;
      const lx = (rand() * 2 - 1) * 6 * rand() ** 2, ly = (rand() * 2 - 1) * 3 * rand() ** 2;
      const pos = [0, 1, 2].map((a) => eye[a] + right[a] * lx + up[a] * ly + forward[a] * depth) as Vec3;
      const { m, radius, alpha } = randomShape();
      const [x, y, z] = pos;
      const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12], cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      const r = (radius * alphaExtent(alpha)) / 2;
      band++;
      const now = reachesScreen(cx, cy, cw, r, test);
      if (now) keptNow++;
      if (oldReaches(cx, cy, cw, r, test)) keptBefore++;
      const draws = later.some((v) => {
        const box = drawnBox(pos, m, alpha, v, proj, w, h);
        return !!box && box[0] < 1 && box[2] > -1 && box[1] < 1 && box[3] > -1;
      });
      if (draws && !now) bandWrong++;
    }
  }
}
console.log(`junto a la cámara en movimiento: ${band} splats; se guardaban ${keptBefore}, ahora ${keptNow}; descartados que se dibujan ${bandWrong}`);
if (bandWrong > 0) throw new Error(`frustum.ts: ${bandWrong} splats visibles junto a la cámara descartados`);
if (keptNow >= keptBefore) throw new Error('frustum.ts: el límite del shader no descarta nada junto a la cámara; la prueba no es sensible');

// Nodos del árbol LOD: nodeReachesScreen descarta un grupo solo si reachesScreen descarta cada uno de sus splats.
// Grupos de 1 cm a 6 m alrededor de la cámara, también pegados a ella y a los bordes, con la cámara quieta y moviéndose.
// Con reachesScreen sobre la esfera del grupo (lo que hacía el recorrido) sí se pierden grupos que se ven.
let nodes = 0, culled = 0, nodeWrong = 0, oldWrong = 0;
for (const [w, h] of [[1920, 1080], [390, 844]]) {
  const proj = perspective((50 * Math.PI) / 180, w / h, 0.05, 1000, new Float32Array(16));
  for (let cam = 0; cam < 8; cam++) {
    const eye: Vec3 = [rand() * 4 - 2, rand() * 2 - 1, rand() * 4 - 2];
    const target: Vec3 = [eye[0] + rand() * 2 - 1, eye[1] + rand() - 0.5, eye[2] + rand() * 2 - 1];
    const view = lookAt(eye, target, [0, 1, 0], new Float32Array(16));
    const vp = multiply(proj, view, new Float32Array(16));
    const test = frustumTest({ margin: 0.05, travel: cam % 2 ? 0.15 : 0, scaleX: proj[0], scaleY: proj[5] });
    const clip = (x: number, y: number, z: number) => [vp[0] * x + vp[4] * y + vp[8] * z + vp[12], vp[1] * x + vp[5] * y + vp[9] * z + vp[13], vp[3] * x + vp[7] * y + vp[11] * z + vp[15]];
    for (let g = 0; g < 3000; g++) {
      const size = 0.01 * 600 ** rand();
      const c: Vec3 = [eye[0] + (rand() * 2 - 1) * 8, eye[1] + (rand() * 2 - 1) * 4, eye[2] + (rand() * 2 - 1) * 8];
      const pts: number[][] = [];
      let maxRadius = 0;
      for (let i = 0; i < 16; i++) {
        let dx, dy, dz;
        do [dx, dy, dz] = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]; while (dx * dx + dy * dy + dz * dz > 1);
        const radius = size * 0.2 * rand() ** 3, alpha = 1 + Math.floor(rand() * 255);
        pts.push([c[0] + dx * size, c[1] + dy * size, c[2] + dz * size, radius, alpha]);
        maxRadius = Math.max(maxRadius, radius);
      }
      // As the worker: the box of the centres, its centre and half diagonal; only nodes all ahead of the near plane.
      const lo = [0, 1, 2].map((a) => Math.min(...pts.map((p) => p[a]))), hi = [0, 1, 2].map((a) => Math.max(...pts.map((p) => p[a])));
      const mid = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2), half = Math.hypot(hi[0] - mid[0], hi[1] - mid[1], hi[2] - mid[2]);
      const [cx, cy, cw] = clip(mid[0], mid[1], mid[2]);
      if (cw - half - maxRadius * FOOTPRINT <= 0.05) continue;
      nodes++;
      const anyKept = pts.some((p) => {
        const [sx, sy, sw] = clip(p[0], p[1], p[2]);
        return reachesScreen(sx, sy, sw, (p[3] * alphaExtent(p[4])) / 2, test);
      });
      const kept = nodeReachesScreen(cx, cy, cw, half, maxRadius, test);
      if (!kept) culled++;
      if (anyKept && !kept) nodeWrong++;
      if (anyKept && !reachesScreen(cx, cy, cw, half / FOOTPRINT + maxRadius, test)) oldWrong++;
    }
  }
}
console.log(`nodos ${nodes}, descartados ${culled}, descartados con algún splat que se dibuja ${nodeWrong} (con la prueba de un splat: ${oldWrong})`);
if (nodeWrong > 0) throw new Error(`frustum.ts: ${nodeWrong} nodos visibles descartados`);
if (culled === 0 || oldWrong === 0) throw new Error('frustum.ts: la prueba de nodos no es sensible');
console.log('frustum.ts: todo bien');

// Un nodo dentro de la pantalla: ninguno de los que caben en su esfera puede darse por fuera (el recorrido ya no los prueba).
let insideNodes = 0, lost = 0;
{
  const proj = perspective((50 * Math.PI) / 180, 1.6, 0.05, 1000, new Float32Array(16));
  const view = lookAt([0, 0, 0], [0.3, -0.2, -1], [0, 1, 0], new Float32Array(16));
  const vp = multiply(proj, view, new Float32Array(16));
  const clip = (p: number[]) => [0, 1, 3].map((r) => vp[r] * p[0] + vp[r + 4] * p[1] + vp[r + 8] * p[2] + vp[r + 12]);
  for (let k = 0; k < 200000; k++) {
    const test = frustumTest({ margin: rand() * 0.4, travel: rand() < 0.5 ? 0 : rand() * 0.3, scaleX: proj[0], scaleY: proj[5] });
    const p = [rand() * 8 - 4, rand() * 6 - 3, -rand() * 9], half = rand() ** 2 * 2;
    const [cx, cy, cw] = clip(p);
    if (cw - 2 * half < 0.05 || !nodeInsideScreen(cx, cy, cw, half, test)) continue;
    insideNodes++;
    const dir = [rand() - 0.5, rand() - 0.5, rand() - 0.5], len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const [qx, qy, qw] = clip(p.map((v, a) => v + (dir[a] / len) * half * 0.9999));
    if (!nodeReachesScreen(qx, qy, qw, half * rand(), rand() ** 3 * 0.2, test)) lost++;
  }
}
console.log(`nodos dentro de la pantalla ${insideNodes}, con alguno de los suyos dado por fuera ${lost}`);
if (insideNodes < 1000 || lost > 0) throw new Error(`frustum.ts: nodeInsideScreen dejó fuera ${lost} de ${insideNodes}`);
