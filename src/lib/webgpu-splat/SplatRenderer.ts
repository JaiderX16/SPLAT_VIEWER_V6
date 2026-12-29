import { draw, frameLoop, initFromDevice, sampler, storage, surface, target, timer } from 'vgpu';
import type { Draw, Frame, FrameLoopHandle, FramePass, Gpu, StorageBuffer, Surface, Target, TimerSpan } from 'vgpu';
import splatShader from './splat.wgsl';
import helpersShader from './helpers.wgsl';
import upscaleShader from './upscale.wgsl';
import { cameraRay, intersectPlane, lookAt, multiply, orthographic, perspective, vec3, type Ray, type Vec3 } from './math';
import { EditorView, type PixelRect } from './EditorView';
import { OrbitControls, type OrbitLimits } from './orbitControls';
import { CollisionGrid } from './collision';
import { LOOSE_MARGIN, type FrustumParams } from './frustum';
import type { LodQuality, NavigationMode, NavigationSettings } from '../viewerHandle';
import type { LodParams, MainToWorker, SceneTransform, WorkerToMain } from './protocol';
import { REVEAL_QUANTILE_STEPS } from './records';
import { BLOCK_FLOATS, BLOCK_SPLATS, SPLAT_BYTES } from './pack';
import { AdaptiveQuality } from './adaptive';
import { createQuadGeometry, type QuadGeometry } from './quads';
import { GpuSort, type CullStats } from './GpuSort';
import { LAYERED_FORMAT, LayeredPass } from './LayeredPass';

/**
 * LOD presets: merge size, the radius (px) under which a tree node's merged splat (lod.ts) is drawn instead of
 * the splats under it. 0 merges only to fit the splat budget.
 */
const LOD_MERGE_PX: Record<LodQuality, number> = { high: 0, balanced: 1, performance: 2 };

export interface SplatRendererOptions {
  up: Vec3;
  limits: OrbitLimits;
  fovDeg?: number;
  background?: string;
  onError?: (error: Error) => void;
  /** Fired when a click starts a camera move; `x`/`y` are CSS px relative to the canvas. */
  onNavigate?: (event: { x: number; y: number; kind: 'scene' | 'map' }) => void;
  /** The view starts or stops moving (the intro and auto-rotation count). */
  onMotion?: (moving: boolean) => void;
}

export interface SplatLoadOptions {
  /** 'splat' by default. */
  format?: 'splat' | 'spz' | 'lods';
  alphaThreshold?: number;
  transform?: SceneTransform;
  /** status: 0 downloading, 1 processing, 2 done (same contract as GaussianSplats3D). */
  onProgress?: (percent: number, label: string, status: number) => void;
  /** Fired once, when the first splats are on the GPU. */
  onFirstSplats?: () => void;
}

export interface SplatRendererStats {
  splatCount: number;
  visibleCount: number;
  /** Splats the LOD saved in the last sort: drawn merged into fewer, bigger splats (or, while streaming, left out by the budget). */
  lodCulled: number;
  /** Splats hidden because no part of them reaches the screen (hide-unseen on). */
  offscreen: number;
  /** In-view giant and needle splats skipped (hide-noise on). */
  noisy: number;
  /** Splats hidden behind the first layer the camera sees: walls hide the room behind (hide-unseen on). */
  occluded: number;
  /** In-view splats under the floor, dropped (floor cut on). */
  underground: number;
  fps: number | null;
  /** GPU time of the last timed splat pass, ms (null without timestamp queries). */
  gpuMs: number | null;
  /** GPU time of the last timed culling and sort, ms. */
  gpuSortMs: number | null;
  frameMs: number;
  sortMs: number;
  drawCalls: number;
  canvasWidth: number;
  canvasHeight: number;
  dpr: number;
  gpuBufferMB: number;
  /** Downloaded so far of a scene in parts (.lods); 0 for whole files. */
  streamedMB: number;
  cameraPosition: Vec3;
  cameraTarget: Vec3;
  cameraUp: Vec3;
}

/** One sort's reach: 65 535 workgroups of 256 splats. */
const MAX_SPLATS = 65_535 * 256;
const GRID_DIVISIONS = 20;
const GRID_HALF_SIZE = 5;
/** With the camera still, how many more sorts may correct the estimate of what the budget lets through. */
const BUDGET_TRIES = 3;
/**
 * Load reveal, centred on the origin: a point wave lights the splats up as dots
 * (it runs while the file streams in), then once the download is done a splat
 * wave grows each dot into its Gaussian.
 */
const REVEAL = {
  POINTS_MS: 1200,
  HOLD_MS: 80,
  SPLATS_MS: 1800,
  /**
   * Fade-in and dot-to-splat grow band widths, as fractions of the splat count: the waves
   * advance by splat count, not distance, so the dense core of a big scene doesn't flash by.
   */
  FADE_BAND: 0.04,
  /** Narrow, so the splat front reads as a line between the revealed scene and the dots still ahead. */
  GROW_BAND: 0.04,
  /** The splat wave lasts longer on heavier scenes (x sqrt(splats / reference), capped). */
  REFERENCE_SPLATS: 200_000,
  MAX_SLOWDOWN: 1.3,
  /** Auto-rotation eases from the intro speed to the resting speed after the reveal. */
  SLOWDOWN_MS: 2000,
};
const easeOutReveal = (t: number) => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 2.5);
/** The splat wave starts and lands gently, so its front reads as one sweep across the scene. */
const easeInOutReveal = (t: number) => { const x = Math.min(Math.max(t, 0), 1); return x * x * (3 - 2 * x); };
/** View-projection change (max abs element delta) that triggers a re-sort. */
const SORT_EPSILON = 1e-3;
/** Slowest camera motion adaptive quality treats as such: radians, or scene sizes, per second. */
const VISIBLE_MOTION = 0.01;
/** A press counts as a click (not a drag) under these thresholds; fingers jitter more than a mouse. */
const CLICK_MAX_MOVE_PX = 5;
const TAP_MAX_MOVE_PX = 10;
const CLICK_MAX_MS = 500;
/** Clicks go through what is closer to the eye than this (a blur against the camera): there is nowhere to fly to. */
const CLICK_NEAR = 0.25;
/** Interior without a collision grid: how often the ground under the eye is re-probed while moving. */
const GROUND_PROBE_MS = 150;
/** Entering interior from orbit lands this far (x scene scale) back from the pivot, facing it. */
const STAND_BACK = 0.6;
/** Cuánto orbita la entrada antes de posarse en el encuadre (60°): un giro decidido, no una vuelta. */
const INTRO_SWEEP = (60 * Math.PI) / 180;
/** Click-to-travel lands at this fraction of the distance to the clicked point. */
const TRAVEL_DISTANCE_FACTOR = 0.45;
const TRAVEL_MS = 900;
const MAP_TRAVEL_MS = 1100;
/** Hide-unseen: screen fraction kept past each edge with a still camera, and how many sorts a list stays on screen. */
const FRUSTUM_MIN_MARGIN = 0.05;
const FRUSTUM_LAG = 2;
/** Interior on a portrait screen: a 50° view is a tunnel, so it widens while in the mode. */
const INTERIOR_PORTRAIT_FOV = 70;

/** True when the browser exposes a usable WebGPU adapter. */
export async function isWebGPUAvailable(): Promise<boolean> {
  const nav = navigator as Navigator & { gpu?: GPU };
  if (!nav.gpu) return false;
  try {
    return (await nav.gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

function hexToClear(hex: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0, 1];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1];
}

/**
 * WebGPU Gaussian-splat renderer built on vgpu.
 *
 * GPU memory: one storage buffer of packed 20-byte splats (pack.ts: positions
 * quantized per block of 256 splats, whose boxes are in a small block buffer),
 * with the LOD tree's merged splats after the scene's, and the order buffers
 * of GpuSort.ts, sized to what is in view. The first two are raw `GPUBuffer`s bound through vgpu's raw-range bindings, so
 * chunks stream in with `queue.writeBuffer` at an offset and the buffers grow
 * geometrically without re-uploading from the CPU (`copyBufferToBuffer`).
 *
 * Frame cost: culling and sorting on the GPU when the view changes, and one
 * indexed indirect draw (4 vertices × visible splats, see quads.ts). The frame
 * loop renders on demand — when the camera, data, sort or settings change —
 * so an idle scene costs ~0 GPU.
 */
export class SplatRenderer {
  readonly controls: OrbitControls;

  private readonly gpu: Gpu;
  private readonly device: GPUDevice;
  private readonly surf: Surface;
  private readonly splatDraw: Draw;
  /** Draws the splats when there is neither reveal nor point cloud: nearly always. */
  private readonly layered: LayeredPass;
  /** Take an offscreen frame to the canvas: at the same resolution, or enlarged. */
  private readonly copyDraw: Draw;
  private readonly upscaleDraw: Draw;
  /** Where `layered` draws, and where `splatDraw` does a frame under full resolution. */
  private layeredTarget: Target | null = null;
  private lowTarget: Target | null = null;
  private readonly gridDraw: Draw;
  private readonly axesDraw: Draw;
  private readonly worker: Worker;
  private readonly editor: EditorView;
  private readonly canvas: HTMLCanvasElement;
  private readonly onNavigate?: SplatRendererOptions['onNavigate'];
  private readonly onMotion?: SplatRendererOptions['onMotion'];
  private inMotion = false;
  private loop: FrameLoopHandle | null = null;

  private press: { id: number; x: number; y: number; t: number; inMap: boolean; maxMove: number; lastX: number; lastY: number } | null = null;
  private activePointers = 0;
  private navToken = 0;
  private groundProbing = false;
  private lastGroundProbe = 0;
  private lastProbeEye: Vec3 | null = null;
  /** A portrait interior widens the field of view; the user's FOV comes back when leaving it. */
  private fovBefore: number | null = null;
  private pickId = 0;
  private readonly pendingPicks = new Map<number, (point: Vec3 | null) => void>();

  private readonly quads: QuadGeometry;
  private splatBuffer: GPUBuffer;
  private blockBuffer: GPUBuffer;
  /** Indirect arguments of the splat draw, written by the GPU sort. */
  private readonly drawArgs: StorageBuffer;
  private readonly gpuSort: GpuSort;
  private capacity = 1;
  /** GPU splats uploaded: the scene's, then (once loaded) the LOD's merged ones. */
  private loadedCount = 0;
  /** Splats in the scene. */
  private splatCount = 0;
  private visibleCount = 0;
  /** The LOD tree is in: the worker lists what to draw. Until then the whole scene is listed here. */
  private treeReady = false;
  /** Splats in the whole-scene list. */
  private listedAll = 0;
  /** What the worker's walk behind the current list dropped or merged (whole nodes); null for the whole-scene list. */
  private walked: { splats: number; trimmed: boolean; lodCulled: number; offscreen: number; occluded: number; underground: number } | null = null;
  /** Share of the listed splats the GPU ends up drawing: the budget is for drawn splats, the worker counts listed ones. */
  private survival = 1;
  /** Extra sorts left to close in on the budget while the camera rests. */
  private budgetTries = 0;
  /** In-view splats while streaming, before the budget thins them. */
  private candidates = 0;
  /** Of a scene in parts, what has been downloaded so far. */
  private downloadedBytes = 0;
  private cullDirty = true;
  private readonly lastCullViewProj = new Float32Array(16);
  private gpuSortMs: number | null = null;
  private generation = 0;
  private sortInFlight = false;
  private sortGeneration = 0;
  private dataSinceSort = false;
  private lastSortMs = 0;
  private lodQuality: LodQuality = 'balanced';
  /** Most splats drawn per view (0 = no limit); phones by default stay near what they can draw smoothly. */
  private splatBudget: number;
  /** Skip giant and needle splats: capture noise that smears and streaks across the view (noise.ts). On by default (the user's choice); it also softens some detail. */
  private hideNoise = true;
  private noisy = 0;
  private occluded = 0;
  /** Drop what lies under the scene's floor (scan noise), from any angle. On by default (the user's choice); it changes the image where the floor is see-through. */
  private cutUnderground = true;
  private underground = 0;
  /** The scene's collision grid, for its floor. */
  private ground: CollisionGrid | null = null;
  /** Reveal timeline: starts with the first streamed splats; `loadedAt`/`splatsAt` once known. */
  private reveal: { start: number; quantiles: Float32Array; loadedAt: number | null; splatsAt: number | null } | null = null;
  private slowdown: { from: number; start: number } | null = null;
  private lodCulled = 0;
  /** Hide splats the camera does not see: only those whose footprint can reach the screen are drawn. */
  private hideUnseen = true;
  private offscreen = 0;
  private lastSortPose: { eye: Vec3; forward: Vec3; scale: number } | null = null;
  /** The last sort widened its margins for camera motion: once the camera rests, one more sort tightens them. */
  private sortWidened = false;
  private forceSort = false;
  private readonly lastSortViewProj = new Float32Array(16);

  private readonly view = new Float32Array(16);
  private readonly proj = new Float32Array(16);
  private readonly viewProj = new Float32Array(16);
  /** The view of the previous tick. */
  private readonly lastView = new Float32Array(16);

  private needsRender = true;
  private lastTick = performance.now();
  private lastRenderAt = 0;
  private framesThisSecond = 0;
  private fpsWindowStart = performance.now();
  private fps: number | null = null;
  /** GPU time of the splat pass (timestamp queries), when the device has them. */
  private gpuSpan: TimerSpan | undefined;
  private gpuMs: number | null = null;
  /** Lowers resolution and splat budget while the camera moves, if the GPU cannot keep up. */
  private readonly adaptive: AdaptiveQuality;
  private readonly maxDpr: number;
  /** Splats of a scene in parts kept on the GPU (protocol.ts `room`): phones close pages that take too much memory. */
  private readonly partsRoom: number;
  /** Physical pixels per CSS pixel of the canvas. */
  private dpr = 1;
  /** Pixels the scene is drawn with: the canvas's, or fewer while adaptive quality lowers them. */
  private renderSize: [number, number] = [1, 1];
  private frameMs = 0;

  private fovDeg: number;
  private ortho = false;
  private splatScale = 1;
  private pointCloud = false;
  private gridVisible = false;
  private axesVisible = false;
  private clearColor: [number, number, number, number];
  private flyEndSpeed: number | null = null;

  private pendingLoad: {
    resolve: () => void;
    reject: (e: Error) => void;
    options: SplatLoadOptions;
    firstSplatsSent: boolean;
  } | null = null;

  static async create(canvas: HTMLCanvasElement, options: SplatRendererOptions): Promise<SplatRenderer> {
    const nav = navigator as Navigator & { gpu?: GPU };
    if (!nav.gpu) throw new Error('WebGPU no está disponible en este navegador');
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No se encontró un adaptador WebGPU');
    // Ask for the adapter's real buffer limits: the defaults (128 MB binding /
    // 256 MB buffer) cap scenes at ~4M splats.
    const device = await adapter.requestDevice({
      label: 'splat-viewer',
      // Optional: GPU time of the splat pass (benchmark panel, adaptive quality), and lighter shaders (LayeredPass.ts).
      requiredFeatures: (['timestamp-query', 'shader-f16'] as const).filter((feature) => adapter.features.has(feature)),
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    });
    const gpu = await initFromDevice(device);
    return new SplatRenderer(canvas, gpu, device, options);
  }

  private constructor(canvas: HTMLCanvasElement, gpu: Gpu, device: GPUDevice, options: SplatRendererOptions) {
    this.gpu = gpu;
    this.device = device;
    this.canvas = canvas;
    this.onNavigate = options.onNavigate;
    this.onMotion = options.onMotion;
    this.fovDeg = options.fovDeg ?? 50;
    this.clearColor = hexToClear(options.background ?? '#000000');

    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    this.splatBudget = coarsePointer ? 300_000 : 1_000_000;
    // Splatting is fill-rate bound: cap DPR lower on phones/tablets.
    this.maxDpr = coarsePointer ? 1.5 : 2;
    this.partsRoom = coarsePointer ? 2_000_000 : 8_000_000;
    this.adaptive = new AdaptiveQuality(device.features.has('timestamp-query'));
    // Sized by fitCanvas.
    this.surf = surface(gpu, canvas, { autoResize: false, alphaMode: 'opaque' });
    this.fitCanvas();
    this.surf.onResize(() => {
      this.needsRender = true;
    });

    this.splatBuffer = this.createBuffer('splats', SPLAT_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    this.blockBuffer = this.createBuffer('blocks', BLOCK_FLOATS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    this.drawArgs = storage(gpu, 24, { access: 'read', indirect: true });
    // vgpu wants its own buffer for indirect draws; the sort is plain WebGPU.
    const { gpu: drawArgs } = this.drawArgs as unknown as { gpu: GPUBuffer };
    this.gpuSort = new GpuSort(device, drawArgs, () => this.bindSplats());
    this.gpuSort.bindScene(this.splatBuffer, this.blockBuffer);

    this.quads = createQuadGeometry(device);
    this.splatDraw = draw(gpu, {
      label: 'splats',
      shader: splatShader,
      geometry: this.quads,
      instances: 0,
      blend: 'premultiplied',
    });
    this.layered = new LayeredPass(device, this.quads, drawArgs);
    this.copyDraw = draw(gpu, { label: 'copy', shader: upscaleShader, entry: { fragment: 'fs_copy' }, vertices: 3, blend: 'premultiplied' });
    this.upscaleDraw = draw(gpu, { label: 'upscale', shader: upscaleShader, entry: { fragment: 'fs_main' }, vertices: 3, blend: 'premultiplied' });
    this.upscaleDraw.set({ linear: sampler(gpu, { magFilter: 'linear', minFilter: 'linear' }) });

    this.gridDraw = draw(gpu, {
      label: 'grid',
      shader: helpersShader,
      entry: { vertex: 'vs_grid' },
      geometry: { topology: 'line-list', vertexCount: (GRID_DIVISIONS + 1) * 2 * 2 },
      blend: 'premultiplied',
    });
    this.axesDraw = draw(gpu, {
      label: 'axes',
      shader: helpersShader,
      entry: { vertex: 'vs_axes' },
      geometry: { topology: 'line-list', vertexCount: 6 },
      blend: 'premultiplied',
    });

    this.editor = new EditorView(gpu, options.up, this.quads);
    this.bindSplats();

    // Click navigation listens in the capture phase and is registered before
    // the orbit controls, so presses inside the editor view never orbit.
    canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    canvas.addEventListener('pointermove', this.onPointerMove, { capture: true });
    canvas.addEventListener('pointerup', this.onPointerUp, { capture: true });
    canvas.addEventListener('pointercancel', this.onPointerCancel, { capture: true });
    canvas.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    canvas.style.cursor = 'grab';

    this.controls = new OrbitControls(options.up, options.limits);
    this.controls.fovY = (this.fovDeg * Math.PI) / 180;
    this.controls.attach(canvas);
    this.controls.onStart(() => {
      this.flyEndSpeed = null;
    });

    this.worker = new Worker(new URL('./splat.worker.ts', import.meta.url), { type: 'module', name: 'splat-worker' });
    this.worker.onmessage = (e: MessageEvent<WorkerToMain>) => this.onWorkerMessage(e.data);
    this.worker.onerror = (e) => this.failLoad(new Error(e.message || 'Error en el worker de splats'));

    if (device.features.has('timestamp-query')) {
      const gpuTimer = timer(gpu);
      this.gpuSpan = gpuTimer.span('splats');
      gpuTimer.onResults((spans) => {
        if (spans.splats === undefined) return;
        this.onSplatTime(spans.splats);
      });
    }
    gpu.onError((error) => options.onError?.(error instanceof Error ? error : new Error(String(error))));
    void gpu.lost.then(() => options.onError?.(new Error('Se perdió el dispositivo WebGPU')));
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────
  async start() {
    if (this.loop) return;
    await Promise.all([
      this.splatDraw.compile(this.surf),
      this.layered.compile(),
      this.copyDraw.compile(this.surf),
      this.upscaleDraw.compile(this.surf),
      this.gridDraw.compile(this.surf),
      this.axesDraw.compile(this.surf),
      this.editor.compile(this.surf),
      this.gpuSort.compile(),
    ]);
    if (this.gpu.disposed || this.loop) return;
    this.lastTick = performance.now();
    this.loop = frameLoop(this.gpu, (frame) => this.tick(frame));
  }

  stop() {
    this.loop?.stop();
    this.loop = null;
  }

  dispose() {
    this.stop();
    this.failLoad(new DOMException('Visor destruido', 'AbortError'));
    this.worker.terminate();
    this.pendingPicks.forEach((resolve) => resolve(null));
    this.pendingPicks.clear();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    this.canvas.removeEventListener('pointerup', this.onPointerUp, { capture: true });
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel, { capture: true });
    this.canvas.removeEventListener('wheel', this.onWheel, { capture: true });
    this.controls.detach();
    this.editor.dispose();
    this.splatDraw.dispose();
    this.layered.dispose();
    this.copyDraw.dispose();
    this.upscaleDraw.dispose();
    for (const t of [this.layeredTarget, this.lowTarget]) (t as { destroy?: () => void } | null)?.destroy?.();
    this.setMotion(false);
    this.gridDraw.dispose();
    this.axesDraw.dispose();
    this.gpu.dispose();
    this.splatBuffer.destroy();
    this.blockBuffer.destroy();
    this.gpuSort.dispose();
    this.quads.indexBuffer.destroy();
    // initFromDevice never destroys a borrowed device; we created it.
    this.device.destroy();
  }

  // ─── Scene loading ─────────────────────────────────────────────────────────
  load(url: string, options: SplatLoadOptions = {}): Promise<void> {
    this.clear();
    return new Promise<void>((resolve, reject) => {
      this.pendingLoad = { resolve, reject, options, firstSplatsSent: false };
      options.onProgress?.(0, '0%', 0);
      this.post({
        type: 'load',
        url: new URL(url, window.location.href).href,
        format: options.format ?? 'splat',
        alphaThreshold: options.alphaThreshold ?? 1,
        transform: options.transform,
        room: this.partsRoom,
      });
    });
  }

  clear() {
    this.failLoad(new DOMException('Carga cancelada', 'AbortError'));
    this.post({ type: 'abort' });
    this.generation++;
    this.loadedCount = this.splatCount = 0;
    this.visibleCount = this.listedAll = this.candidates = 0;
    this.treeReady = false;
    this.walked = null;
    this.survival = 1;
    this.downloadedBytes = 0;
    this.gpuSort.clear();
    this.dataSinceSort = false;
    this.reveal = null;
    this.controls.setCollider(null);
    this.ground = null;
    this.needsRender = true;
  }

  // ─── Settings ──────────────────────────────────────────────────────────────
  setSplatScale(scale: number) {
    this.splatScale = scale;
    this.cullDirty = true;
    this.needsRender = true;
  }

  getSplatScale() {
    return this.splatScale;
  }

  setPointCloud(enabled: boolean) {
    this.pointCloud = enabled;
    this.forceSort = true;
    this.needsRender = true;
  }

  getPointCloud() {
    return this.pointCloud;
  }

  setFov(fovDeg: number) {
    this.fovDeg = Math.max(10, Math.min(120, fovDeg));
    this.controls.fovY = (this.fovDeg * Math.PI) / 180;
    this.needsRender = true;
  }

  getFov() {
    return this.fovDeg;
  }

  /** Navigation style, first-person speed and gyroscope look. */
  setNavigation({ mode, speed, gyro }: NavigationSettings) {
    const c = this.controls;
    c.speed = speed;
    c.setGyro(gyro);
    if (mode === c.mode) return;
    const from = c.mode;
    const pivot = c.getTarget();
    this.flyEndSpeed = null;
    this.lastProbeEye = null;
    if (this.fovBefore !== null) this.setFov(this.fovBefore);
    const [w, h] = this.surf.size;
    const portraitInterior = mode === 'interior' && h > w;
    this.fovBefore = portraitInterior ? this.fovDeg : null;
    if (portraitInterior) this.setFov(INTERIOR_PORTRAIT_FOV);
    c.setMode(mode);
    if (from === 'orbit' && c.followsGround) void this.descendToGround(pivot, mode);
    this.needsRender = true;
  }

  setOrthographic(enabled: boolean) {
    this.ortho = enabled;
    this.needsRender = true;
  }

  getOrthographic() {
    return this.ortho;
  }

  setBackground(hex: string) {
    this.clearColor = hexToClear(hex);
    this.needsRender = true;
  }

  setGridVisible(visible: boolean) {
    this.gridVisible = visible;
    this.needsRender = true;
  }

  setAxesVisible(visible: boolean) {
    this.axesVisible = visible;
    this.needsRender = true;
  }

  setLodQuality(quality: LodQuality) {
    this.lodQuality = quality;
    this.forceSort = true;
    this.needsRender = true;
  }

  /** Hide splats the camera does not see (tight frustum culling); off keeps the loose 40 % margin. */
  setHideUnseen(enabled: boolean) {
    this.hideUnseen = enabled;
    this.forceSort = true;
    this.needsRender = true;
  }

  getHideUnseen() {
    return this.hideUnseen;
  }

  /** Most splats drawn per view (0 = no limit): smaller splats are thinned first, growing the rest. */
  setSplatBudget(budget: number) {
    this.splatBudget = Math.max(0, budget);
    this.forceSort = true;
    this.needsRender = true;
  }

  getSplatBudget() {
    return this.splatBudget;
  }

  /** Skip giant and needle splats (capture noise); off draws every splat. */
  setHideNoise(enabled: boolean) {
    this.hideNoise = enabled;
    this.forceSort = true;
    this.needsRender = true;
  }

  getHideNoise() {
    return this.hideNoise;
  }

  /** Drop the splats under the floor (needs a detected floor); off draws them. */
  setCutUnderground(enabled: boolean) {
    this.cutUnderground = enabled;
    this.forceSort = true;
    this.needsRender = true;
  }

  getCutUnderground() {
    return this.cutUnderground;
  }

  /** Lower resolution and splat budget while the camera moves, only if the GPU cannot keep up. */
  setAdaptiveQuality(enabled: boolean) {
    this.adaptive.enabled = enabled;
    this.forceSort = true;
    this.needsRender = true;
  }

  getAdaptiveQuality() {
    return this.adaptive.enabled;
  }

  getLodQuality() {
    return this.lodQuality;
  }

  /** UI theme for chrome drawn by the renderer (editor picture-in-picture). */
  setTheme(theme: 'light' | 'dark') {
    this.editor.theme = theme;
    this.needsRender = true;
  }

  setEditorViewVisible(visible: boolean) {
    this.editor.visible = visible;
    this.needsRender = true;
  }


  /** Primera persona: cámara en `eye` mirando a `target`, tal cual (sin bajarla al suelo). */
  standAt(eye: Vec3, target: Vec3) {
    this.navToken++; // anula una bajada al suelo pendiente
    this.flyEndSpeed = null;
    this.controls.autoRotate = false;
    this.controls.setPose(eye, target);
    this.lastProbeEye = [...eye]; // no recolocar la altura hasta que se mueva
    this.needsRender = true;
  }

  /**
   * Entrada que gira y se acerca hasta pasar por el encuadre guardado y sigue girando despacio a
   * `endSpeed` (vueltas por minuto) sin pausa: llega al encuadre ya a esa velocidad. Mientras dura la
   * entrada manda ella; al acabar, el giro automático continúa. Si la persona toca la escena, se para.
   */
  playFramedIntro(position: Vec3, target: Vec3, fromDistance: number, durationMs: number, endSpeed: number) {
    this.navToken++;
    this.slowdown = null;
    this.flyEndSpeed = null;
    this.controls.introTo(target, position, fromDistance, INTRO_SWEEP, durationMs, (endSpeed * 2 * Math.PI) / 60);
    // Con velocidad 0 la entrada frena hasta posarse y la cámara se queda quieta en el encuadre.
    this.controls.autoRotate = endSpeed > 0;
    this.controls.autoRotateSpeed = endSpeed;
    this.needsRender = true;
  }

  /** Giro automático en órbita a `rpm` vueltas por minuto (0 lo para). No toca una entrada en curso más que su velocidad final. */
  setSpinSpeed(rpm: number) {
    const v = Math.max(0, rpm);
    this.flyEndSpeed = null;
    this.slowdown = null;
    this.controls.autoRotateSpeed = v;
    this.controls.autoRotate = v > 0 && this.controls.mode === 'orbit';
    this.needsRender = true;
  }

  /** Auto-rotate at `speed` during a dolly fly-in, then settle to `endSpeed`. */
  playIntro(position: Vec3, target: Vec3, fromDistance: number, toDistance: number, durationMs: number, introSpeed: number, endSpeed: number) {
    const dir = [position[0] - target[0], position[1] - target[1], position[2] - target[2]] as Vec3;
    const len = Math.hypot(...dir) || 1;
    this.controls.setPose(
      [target[0] + (dir[0] / len) * fromDistance, target[1] + (dir[1] / len) * fromDistance, target[2] + (dir[2] / len) * fromDistance],
      target,
    );
    this.controls.flyRadius(fromDistance, toDistance, durationMs);
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = introSpeed;
    this.flyEndSpeed = endSpeed;
    this.slowdown = null;
  }

  getStats(): SplatRendererStats {
    const [w, h] = this.renderSize;
    return {
      splatCount: this.splatCount,
      visibleCount: this.visibleCount,
      lodCulled: this.lodCulled,
      offscreen: this.offscreen,
      noisy: this.noisy,
      occluded: this.occluded,
      underground: this.underground,
      fps: this.fps,
      gpuMs: this.gpuMs,
      gpuSortMs: this.gpuSortMs,
      frameMs: this.frameMs,
      sortMs: this.lastSortMs,
      drawCalls:
        (this.visibleCount > 0 ? 1 : 0) + (this.gridVisible ? 1 : 0) + (this.axesVisible ? 1 : 0) +
        (this.editor.visible ? 4 + (this.visibleCount > 0 ? 1 : 0) : 0),
      canvasWidth: w,
      canvasHeight: h,
      dpr: this.dpr * this.adaptive.scale.resolution,
      gpuBufferMB: (this.splatBuffer.size + this.blockBuffer.size + this.gpuSort.bytes + this.layered.bytes) / (1024 * 1024),
      streamedMB: this.downloadedBytes / (1024 * 1024),
      cameraPosition: this.controls.getPosition(),
      cameraTarget: this.controls.getTarget(),
      cameraUp: [...this.controls.up],
    };
  }

  // ─── Reveal ────────────────────────────────────────────────────────────────
  /** Advances the reveal timeline; returns the shader's wave radii, or null when it is over. */
  private updateReveal(now: number): [number, number, number, number] | null {
    const r = this.reveal;
    if (!r) return null;
    const pointsT = (now - r.start) / REVEAL.POINTS_MS;
    // The splat wave waits for both the download and the point wave.
    if (r.splatsAt === null && r.loadedAt !== null && pointsT >= 1) r.splatsAt = now + REVEAL.HOLD_MS;
    const slowdown = Math.min(Math.max(Math.sqrt(this.splatCount / REVEAL.REFERENCE_SPLATS), 1), REVEAL.MAX_SLOWDOWN);
    const splatsT = r.splatsAt === null ? 0 : (now - r.splatsAt) / (REVEAL.SPLATS_MS * slowdown);
    if (splatsT >= 1) {
      this.reveal = null;
      this.needsRender = true;
      return null;
    }
    this.needsRender = true;
    // A front at fraction f has passed the f nearest splats; its band spans the splats just behind
    // it. Fronts run one band past the end so every splat fully crosses them.
    const front = (t: number, band: number, ease = easeOutReveal) => {
      const f = ease(t) * (1 + band);
      const radius = this.revealQuantile(r.quantiles, f);
      return [radius, Math.max(radius - this.revealQuantile(r.quantiles, f - band), 1e-4)];
    };
    // Once a front has passed the scene it goes to infinity so late or far splats aren't held back.
    const [pointR, fadeBand] = pointsT >= 1 ? [1e30, 1] : front(pointsT, REVEAL.FADE_BAND);
    const [splatR, growBand] = r.splatsAt === null || now < r.splatsAt ? [-1, 1] : front(splatsT, REVEAL.GROW_BAND, easeInOutReveal);
    return [pointR, splatR, fadeBand, growBand];
  }

  /** How the splats spread from the origin; `begin` starts the reveal if it is not under way. */
  private setQuantiles(quantiles: Float32Array, begin: boolean) {
    // Median splat distance from the origin: the scene's size for first-person speed and eye height.
    this.controls.sceneScale = Math.max(quantiles[REVEAL_QUANTILE_STEPS / 2], 1e-3);
    if (this.reveal) this.reveal.quantiles = quantiles;
    else if (begin) this.reveal = { start: performance.now(), quantiles, loadedAt: null, splatsAt: null };
  }

  /** Distance from the origin within which `fraction` of the splats lie (interpolated; extrapolated past the end). */
  private revealQuantile(quantiles: Float32Array, fraction: number) {
    if (fraction >= 1) {
      // Past the end the front keeps the last segment's pace instead of jumping away, so the outermost
      // splats cross the band like the rest and the reveal lands without a pop.
      const last = quantiles[REVEAL_QUANTILE_STEPS];
      return last + (fraction - 1) * REVEAL_QUANTILE_STEPS * (last - quantiles[REVEAL_QUANTILE_STEPS - 1]);
    }
    const x = Math.max(fraction, 0) * REVEAL_QUANTILE_STEPS;
    const i = Math.floor(x);
    return quantiles[i] + (quantiles[i + 1] - quantiles[i]) * (x - i);
  }

  /** After the intro fly-in and the reveal, eases auto-rotation down to the resting speed. */
  private updateIntroSlowdown(now: number) {
    const end = this.flyEndSpeed;
    if (end === null) {
      this.slowdown = null;
      return;
    }
    // Espera a que termine la entrada (y la aparición) para pasar del giro de entrada al de reposo.
    if (this.controls.isFlying || this.controls.isOrbitTravelling || this.reveal) return;
    this.slowdown ??= { from: this.controls.autoRotateSpeed, start: now };
    const t = Math.min((now - this.slowdown.start) / REVEAL.SLOWDOWN_MS, 1);
    this.controls.autoRotateSpeed = this.slowdown.from + (end - this.slowdown.from) * (1 - (1 - t) * (1 - t));
    if (t >= 1) this.flyEndSpeed = null;
  }

  // ─── Frame ─────────────────────────────────────────────────────────────────
  private tick(frame: Frame) {
    const now = performance.now();
    const dt = (now - this.lastTick) / 1000;
    this.lastTick = now;

    const moved = this.controls.update(dt);
    this.probeGround(now);
    const revealUniform = this.updateReveal(now);
    this.updateIntroSlowdown(now);

    this.updateMatrices();
    const quality = this.adaptive.scale;
    this.adaptive.frame(now, this.viewMoving(dt) || this.controls.autoRotate || revealUniform !== null);
    this.setMotion(this.adaptive.inMotion);
    // The budget, the LOD's merge size (in pixels) and the resolution change with it.
    if (this.adaptive.scale !== quality) this.forceSort = this.needsRender = true;
    if (this.fitCanvas()) this.updateMatrices(); // rounding moves the aspect a hair
    this.maybeSort();

    if (!moved && !this.needsRender) {
      return; // nothing changed: the canvas keeps showing the last frame
    }
    this.needsRender = false;
    this.cullAndSort();
    // FPS is measured over consecutive rendered frames only; after an idle gap
    // start a new window and keep reporting the last active rate.
    if (now - this.lastRenderAt > 250) {
      this.framesThisSecond = 0;
      this.fpsWindowStart = now;
    }
    this.lastRenderAt = now;

    const [w, h] = this.renderSize;
    const tanHalf = Math.tan((this.fovDeg * Math.PI) / 360);
    const clampTan = tanHalf * Math.max(1, w / Math.max(h, 1));
    const layered = !revealUniform && !this.pointCloud && this.layered.fits(this.gpuSort.order);
    if (!layered) {
      this.splatDraw.set({
        camera: {
          view: this.view,
          proj: this.proj,
          viewport: [w, h],
          focal: [(this.proj[0] * w) / 2, (this.proj[5] * h) / 2],
          params: [this.splatScale, this.pointCloud ? 1 : 0, this.ortho ? 1 : 0, clampTan],
          lod: [0, 0, 0, revealUniform ? 1 : 0],
          reveal: revealUniform ?? [0, 0, 1, 1],
          mainView: this.view, // unused here (lod.x = 0): only the editor view mirrors the main camera
          mainProj: this.proj,
        },
      });
    }
    // Dark grid lines on a light scene background, light lines on a dark one.
    const [cr, cg, cb] = this.clearColor;
    const lightScene = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb > 0.5 ? 1 : 0;
    const helperParams = { viewProj: this.viewProj, params: [GRID_HALF_SIZE, GRID_DIVISIONS, 1, lightScene] };
    if (this.gridVisible) this.gridDraw.set({ helpers: helperParams });
    if (this.axesVisible) this.axesDraw.set({ helpers: helperParams });

    const helpers = (pass: FramePass) => {
      if (this.gridVisible) pass.draw(this.gridDraw);
      if (this.axesVisible) pass.draw(this.axesDraw);
    };
    const reduced = this.adaptive.scale.resolution < 1;
    const toCanvas = reduced ? this.upscaleDraw : this.copyDraw;
    if (layered) {
      const drawn = this.gpuSort.lanes > 0;
      if (drawn) {
        this.layeredTarget = this.fitTarget(this.layeredTarget, LAYERED_FORMAT);
        this.layered.run(this.layeredTarget.color.gpu, {
          view: this.view, proj: this.proj, size: this.renderSize, splatScale: this.splatScale, ortho: this.ortho, clampTan,
        }, this.onSplatTime);
        toCanvas.set({ source: this.layeredTarget.color });
      }
      frame.pass({ target: this.surf, clear: this.clearColor }, (pass) => {
        helpers(pass);
        if (drawn) pass.draw(toCanvas);
      });
    } else {
      if (reduced) this.lowTarget = this.fitTarget(this.lowTarget, this.surf.format);
      frame.pass({ target: reduced ? this.lowTarget! : this.surf, clear: this.clearColor, timer: this.gpuSpan }, (pass) => {
        helpers(pass);
        if (this.gpuSort.lanes > 0) pass.draw(this.splatDraw, { indirect: this.drawArgs });
      });
      if (reduced) {
        toCanvas.set({ source: this.lowTarget!.color });
        frame.pass({ target: this.surf, clear: this.clearColor }, (pass) => pass.draw(toCanvas));
      }
    }

    if (this.editor.visible) {
      this.editor.render(frame, this.surf, this.editorRect(), {
        view: this.view,
        proj: this.proj,
        fovDeg: this.fovDeg,
        aspect: w / Math.max(h, 1),
        ortho: this.ortho,
        distance: this.controls.distance,
        splatScale: this.splatScale,
        pointCloud: this.pointCloud,
        drawArgs: this.gpuSort.lanes > 0 ? this.drawArgs : null,
      });
    }

    this.frameMs = performance.now() - now;
    this.framesThisSecond++;
    const elapsed = now - this.fpsWindowStart;
    if (elapsed >= 500) {
      this.fps = Math.round((this.framesThisSecond * 1000) / elapsed);
      this.framesThisSecond = 0;
      this.fpsWindowStart = now;
    }
  }

  private onSplatTime = (ms: number) => {
    this.gpuMs = ms;
    this.adaptive.gpuTime(ms + (this.gpuSortMs ?? 0), performance.now());
  };

  private setMotion(moving: boolean) {
    if (moving === this.inMotion) return;
    this.inMotion = moving;
    this.onMotion?.(moving);
  }

  /** `current`, or a new target, at the size the scene is drawn with. */
  private fitTarget(current: Target | null, format: GPUTextureFormat): Target {
    const [w, h] = this.renderSize;
    if (!current) return target(this.gpu, { size: [w, h], format, label: 'splats-offscreen' });
    if (current.size[0] !== w || current.size[1] !== h) current.resize([w, h]);
    return current;
  }

  /** Sizes the canvas to its layout box, and the scene to the adaptive quality's resolution; true if the canvas changed. */
  private fitCanvas(): boolean {
    this.dpr = Math.min(this.maxDpr, Math.max(1, window.devicePixelRatio || 1));
    this.adaptive.dense = this.dpr >= 1.75;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * this.dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * this.dpr));
    const { resolution } = this.adaptive.scale;
    this.renderSize = [Math.max(1, Math.round(w * resolution)), Math.max(1, Math.round(h * resolution))];
    const [width, height] = this.surf.size;
    if (w === width && h === height) return false;
    this.surf.resize([w, h]);
    return true;
  }

  /** Whether the view moves enough to notice: the damped controls keep creeping for about a second after a gesture. */
  private viewMoving(dt: number): boolean {
    const size = Math.max(Math.min(this.controls.distance, this.controls.sceneScale), 1e-3);
    let change = 0;
    for (let i = 0; i < 15; i++) {
      change = Math.max(change, Math.abs(this.view[i] - this.lastView[i]) / (i < 12 ? 1 : size));
    }
    this.lastView.set(this.view);
    return change > VISIBLE_MOTION * Math.max(dt, 1e-3);
  }

  private updateMatrices() {
    const [w, h] = this.surf.size;
    const aspect = w / Math.max(h, 1);
    const eye = this.controls.getPosition();
    lookAt(eye, this.controls.getTarget(), this.controls.up, this.view);
    if (this.ortho) {
      orthographic(this.controls.distance * Math.tan((this.fovDeg * Math.PI) / 360), aspect, 0.05, 1000, this.proj);
    } else {
      perspective((this.fovDeg * Math.PI) / 180, aspect, 0.05, 1000, this.proj);
    }
    multiply(this.proj, this.view, this.viewProj);
  }

  /** Culls and sorts for the current view, if it or what there is to draw changed. */
  private cullAndSort() {
    if (!this.treeReady && this.splatCount !== this.listedAll) {
      this.listedAll = this.splatCount;
      this.walked = null;
      this.gpuSort.setAll(this.splatCount);
      this.cullDirty = true;
    }
    if (!this.cullDirty && this.viewProj.every((v, i) => v === this.lastCullViewProj[i])) return;
    const walked = this.walked;
    const budget = this.budget();
    const generation = this.generation;
    const ran = this.gpuSort.run({
      viewProj: this.viewProj,
      view: this.view,
      scaleX: this.proj[0],
      scaleY: this.proj[5],
      splatScale: this.splatScale,
      tight: this.hideUnseen && !this.ortho,
      hideNoise: this.hideNoise,
      keep: !walked && budget > 0 && this.candidates > budget ? budget / this.candidates : 1,
    }, (stats) => {
      if (generation === this.generation && walked === this.walked) this.onCullStats(stats);
    });
    if (!ran) return;
    this.cullDirty = false;
    this.lastCullViewProj.set(this.viewProj);
  }

  private onCullStats(stats: CullStats) {
    const walked = this.walked;
    this.visibleCount = stats.drawn;
    this.lodCulled = stats.thinned + (walked?.lodCulled ?? 0);
    this.offscreen = stats.offscreen + (walked?.offscreen ?? 0);
    this.occluded = stats.occluded + (walked?.occluded ?? 0);
    this.underground = stats.underground + (walked?.underground ?? 0);
    this.noisy = stats.noisy;
    if (stats.ms !== null) this.gpuSortMs = stats.ms;
    const budget = this.budget();
    if (!walked) {
      // Settle how many to thin out: the first pass over a view did not know how many it has.
      const before = this.candidates;
      this.candidates = stats.drawn + stats.thinned;
      if (budget > 0 && Math.abs(this.candidates - before) > 0.05 * budget && Math.max(this.candidates, before) > budget) {
        this.cullDirty = this.needsRender = true;
      }
      return;
    }
    if (walked.splats === 0) return;
    // Averaged: while the camera moves it jumps with the margins of each list.
    this.survival = Math.min(1, Math.max(0.1, (this.survival + stats.drawn / walked.splats) / 2));
    const off = budget > 0 && (stats.drawn > budget * 1.03 || (walked.trimmed && stats.drawn < budget * 0.9));
    if (off && this.budgetTries > 0 && !this.sortInFlight) {
      this.budgetTries--;
      this.forceSort = this.needsRender = true;
    }
  }

  /** Most splats to draw right now (0 = no limit). */
  private budget() {
    return Math.round(this.splatBudget * this.adaptive.scale.budget);
  }

  private maybeSort() {
    if (this.forceSort) this.cullDirty = true;
    if (this.sortInFlight || !this.treeReady) return;
    let viewChanged = false;
    for (let i = 0; i < 16; i++) {
      if (Math.abs(this.viewProj[i] - this.lastSortViewProj[i]) > SORT_EPSILON) {
        viewChanged = true;
        break;
      }
    }
    // Once the camera rests, one more sort drops the margins its motion added.
    const settle = this.sortWidened && !viewChanged;
    if (!viewChanged && !this.dataSinceSort && !this.forceSort && !settle) return;
    if (viewChanged || this.dataSinceSort) this.budgetTries = BUDGET_TRIES;
    this.forceSort = false;
    this.lastSortViewProj.set(this.viewProj);
    this.dataSinceSort = false;
    this.sortInFlight = true;
    this.sortGeneration = this.generation;
    const [, h] = this.renderSize;
    const frustum = this.frustumParams();
    const lod: LodParams = {
      focalPx: (this.proj[5] * h) / 2,
      ortho: this.ortho,
      // Point-cloud dots have a fixed size, so merging would only lose points.
      minPx: this.pointCloud ? 0 : LOD_MERGE_PX[this.lodQuality],
      budget: Math.round(this.budget() / this.survival), // 0 stays 0: no limit
      moving: this.sortWidened,
      cutBelow: this.floorCut(),
    };
    if (settle) this.sortWidened = false; // one per rest, even if the camera still drifts a hair
    this.post({ type: 'sort', viewProj: this.viewProj.slice(), view: this.view.slice(), lod, frustum });
  }

  /** The floor the cut starts from, or null when it is off or the scene has no floor. */
  private floorCut(): LodParams['cutBelow'] {
    const g = this.ground;
    if (!this.cutUnderground || !g || g.floor === null) return null;
    return { axis: g.axis, sign: g.sign, floor: g.floor, voxel: g.voxel };
  }

  /**
   * Hide-unseen culling margins from the camera motion since the previous sort: the list this sort
   * returns stays on screen for about FRUSTUM_LAG sorts while the camera keeps moving.
   */
  private frustumParams(): FrustumParams | null {
    const eye = this.controls.getPosition();
    const forward = vec3.normalize(vec3.sub(this.controls.getTarget(), eye));
    const last = this.lastSortPose;
    this.lastSortPose = { eye, forward, scale: this.proj[5] };
    this.sortWidened = false;
    // Orthographic turns move content by the orbit distance, not an angle: keep the loose margin there.
    if (!this.hideUnseen || this.ortho) return null;
    let margin = FRUSTUM_MIN_MARGIN;
    let travel = 0;
    if (last) {
      // A turn shifts the image by tan(turn) / tan(fov/2) of the half screen (narrower axis); widening the FOV pulls content in.
      const turn = Math.acos(Math.min(1, vec3.dot(forward, last.forward)));
      margin += FRUSTUM_LAG * (Math.tan(Math.min(turn, 1)) * Math.max(this.proj[0], this.proj[5]) + Math.max(0, last.scale / this.proj[5] - 1));
      travel = FRUSTUM_LAG * vec3.length(vec3.sub(eye, last.eye));
    }
    // Moving widens both margins (occlusion most: a near wall slides over what is behind it).
    this.sortWidened = margin > FRUSTUM_MIN_MARGIN || travel > 0;
    return { margin: Math.min(margin, LOOSE_MARGIN), travel, scaleX: this.proj[0], scaleY: this.proj[5] };
  }

  // ─── Worker / GPU memory ───────────────────────────────────────────────────
  private post(msg: MainToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(msg, transfer);
  }

  private onWorkerMessage(msg: WorkerToMain) {
    switch (msg.type) {
      case 'begin':
        if (msg.capacity > 0) this.ensureCapacity(msg.capacity);
        break;
      case 'progress': {
        const total = msg.totalBytes;
        const percent = total > 0 ? Math.min(99, Math.round((msg.loadedBytes / total) * 100)) : 0;
        const label = total > 0 ? `${percent}%` : `${(msg.loadedBytes / 1048576).toFixed(1)} MB`;
        this.pendingLoad?.options.onProgress?.(percent, label, 0);
        break;
      }
      case 'chunk': {
        this.ensureCapacity(msg.first + msg.count);
        this.device.queue.writeBuffer(this.splatBuffer, msg.first * SPLAT_BYTES, msg.data.buffer, msg.data.byteOffset, msg.data.byteLength);
        this.device.queue.writeBuffer(this.blockBuffer, (msg.first / BLOCK_SPLATS) * BLOCK_FLOATS * 4, msg.boxes.buffer, msg.boxes.byteOffset, msg.boxes.byteLength);
        this.loadedCount = Math.max(this.loadedCount, msg.first + msg.count);
        this.cullDirty = this.needsRender = true;
        // Scene splats carry the reveal quantiles; the LOD's merged ones (after them) do not.
        if (msg.revealQuantiles) {
          this.splatCount = Math.max(this.splatCount, msg.first + msg.count);
          this.setQuantiles(msg.revealQuantiles, msg.first === 0);
        }
        const pending = this.pendingLoad;
        if (pending && !pending.firstSplatsSent) {
          pending.firstSplatsSent = true;
          pending.options.onFirstSplats?.();
        }
        break;
      }
      case 'done': {
        this.splatCount = msg.count;
        this.loadedCount = msg.total;
        this.shrinkToFit();
        this.treeReady = this.dataSinceSort = true;
        if (msg.revealQuantiles) this.setQuantiles(msg.revealQuantiles, true);
        if (this.reveal) this.reveal.loadedAt = performance.now();
        const pending = this.pendingLoad;
        this.pendingLoad = null;
        pending?.options.onProgress?.(100, '100%', 2);
        pending?.resolve();
        break;
      }
      case 'detail':
        this.downloadedBytes = msg.loadedBytes;
        this.dataSinceSort = this.needsRender = true;
        break;
      case 'sorted': {
        this.sortInFlight = false;
        if (this.sortGeneration === this.generation) {
          const { splats, trimmed, lodCulled, offscreen, occluded, underground } = msg;
          this.gpuSort.setList(msg.list);
          this.walked = { splats, trimmed, lodCulled, offscreen, occluded, underground };
          this.cullDirty = true;
          this.lastSortMs = msg.sortMs;
          this.needsRender = true;
        }
        break;
      }
      case 'picked': {
        const resolve = this.pendingPicks.get(msg.id);
        this.pendingPicks.delete(msg.id);
        resolve?.(msg.point);
        break;
      }
      case 'grid':
        // Only for the load still in flight: a cleared scene's grid is stale.
        if (this.pendingLoad) {
          this.ground = CollisionGrid.create(msg.grid, this.controls.up);
          this.controls.setCollider(this.ground);
          if (this.cutUnderground) this.forceSort = true;
        }
        break;
      case 'error':
        this.failLoad(new Error(msg.message));
        break;
    }
  }

  // ─── Click navigation ──────────────────────────────────────────────────────
  private pick(ray: Ray): Promise<Vec3 | null> {
    if (this.loadedCount === 0) return Promise.resolve(null);
    const id = ++this.pickId;
    return new Promise((resolve) => {
      this.pendingPicks.set(id, resolve);
      this.post({ type: 'pick', id, origin: ray.origin, dir: ray.dir, coneTan: ray.coneTan, coneRadius: ray.coneRadius, near: ray.near });
    });
  }

  private editorRect(): PixelRect {
    const [w, h] = this.surf.size;
    return this.editor.rect(w, h, this.dpr);
  }

  /** CSS client coordinates -> physical canvas pixels. */
  private toCanvasPx(e: { clientX: number; clientY: number }) {
    const bounds = this.canvas.getBoundingClientRect();
    const [w, h] = this.surf.size;
    return {
      cssX: e.clientX - bounds.left,
      cssY: e.clientY - bounds.top,
      px: ((e.clientX - bounds.left) / Math.max(bounds.width, 1)) * w,
      py: ((e.clientY - bounds.top) / Math.max(bounds.height, 1)) * h,
    };
  }

  private inEditor(e: { clientX: number; clientY: number }) {
    if (!this.editor.visible) return false;
    const { px, py } = this.toCanvasPx(e);
    const r = this.editorRect();
    return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.activePointers++;
    this.navToken++; // any new press supersedes a pending click-pick
    if (e.pointerType === 'mouse' && e.button !== 0) {
      this.press = null;
      return;
    }
    const inMap = this.inEditor(e);
    this.press = this.activePointers === 1
      ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), inMap, maxMove: e.pointerType === 'mouse' ? CLICK_MAX_MOVE_PX : TAP_MAX_MOVE_PX, lastX: e.clientX, lastY: e.clientY }
      : null;
    if (inMap) {
      e.stopImmediatePropagation(); // the editor view is a minimap, not an orbit surface
      e.preventDefault();
    } else {
      this.canvas.style.cursor = 'grabbing';
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.press?.inMap && this.press.id === e.pointerId) {
      // Dragging inside the editor view orbits its camera (a short click still navigates).
      e.stopImmediatePropagation();
      this.editor.orbit(e.clientX - this.press.lastX, e.clientY - this.press.lastY);
      this.press.lastX = e.clientX;
      this.press.lastY = e.clientY;
      this.needsRender = true;
      return;
    }
    if (this.activePointers === 0 && e.pointerType === 'mouse') {
      this.canvas.style.cursor = this.inEditor(e) ? 'crosshair' : 'grab';
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    this.activePointers = Math.max(0, this.activePointers - 1);
    const press = this.press;
    this.press = null;
    this.canvas.style.cursor = this.inEditor(e) ? 'crosshair' : 'grab';
    if (!press || press.id !== e.pointerId) return;
    if (press.inMap) e.stopImmediatePropagation();
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (moved > press.maxMove || performance.now() - press.t > CLICK_MAX_MS) return;
    if (press.inMap) void this.navigateFromMap(e);
    else void this.navigateFromScene(e);
  };

  private onPointerCancel = () => {
    this.activePointers = Math.max(0, this.activePointers - 1);
    this.press = null;
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.inEditor(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    this.editor.zoom(Math.exp(Math.max(-200, Math.min(200, e.deltaY * unit)) * 0.0015));
    this.needsRender = true;
  };

  /** Click in the scene: fly toward the clicked surface, like the WebGL viewer. */
  private async navigateFromScene(e: PointerEvent) {
    const token = this.navToken;
    const { cssX, cssY, px, py } = this.toCanvasPx(e);
    const [w, h] = this.surf.size;
    const aspect = w / Math.max(h, 1);
    const tan = Math.tan((this.fovDeg * Math.PI) / 360);
    const ray = cameraRay(
      this.view,
      (px / w) * 2 - 1,
      1 - (py / h) * 2,
      aspect,
      this.ortho ? this.controls.distance * tan : tan,
      this.ortho,
      8,
      h,
    );
    // Interior taps hit the collision grid (also semi-transparent floors); otherwise the splat pick.
    const point = this.controls.raycast(ray.origin, ray.dir) ?? this.surfaceAt(ray, await this.pick({ ...ray, near: CLICK_NEAR }));
    if (!point || token !== this.navToken) return;
    if (this.controls.mode !== 'orbit') {
      this.controls.walkTo(point);
      this.onNavigate?.({ x: cssX, y: cssY, kind: 'scene' });
      return;
    }
    const eye = this.controls.getPosition();
    const toEye = vec3.sub(eye, point);
    const dist = vec3.length(toEye);
    const end = Math.max(dist * TRAVEL_DISTANCE_FACTOR, this.controls.limits.minDistance);
    this.controls.travelTo(point, vec3.add(point, vec3.scale(toEye, end / dist)), TRAVEL_MS);
    this.onNavigate?.({ x: cssX, y: cssY, kind: 'scene' });
  }

  /** What a click hits, given the splat picked along it: the pick alone misses smooth walls and tables (collision.ts). */
  private surfaceAt(ray: Ray, picked: Vec3 | null): Vec3 | null {
    return this.ground ? this.ground.surface(ray.origin, ray.dir, CLICK_NEAR, picked) : picked;
  }

  /** Click in the editor view: glide the orbit pivot there, keeping the view angle. */
  private async navigateFromMap(e: PointerEvent) {
    const token = this.navToken;
    const { cssX, cssY, px, py } = this.toCanvasPx(e);
    const ray = this.editor.ray(px, py, this.editorRect());
    // Prefer the splat under the cursor; over empty space, slide along the
    // horizontal plane at the current pivot height (like a game minimap).
    const point = (await this.pick(ray)) ?? intersectPlane(ray, this.controls.up, this.controls.getTarget());
    if (!point || token !== this.navToken) return;
    this.controls.travelPivotTo(point, MAP_TRAVEL_MS);
    this.onNavigate?.({ x: cssX, y: cssY, kind: 'map' });
  }

  // ─── First-person ground ───────────────────────────────────────────────────
  /** Interior from orbit: glide down to eye height, standing back from the pivot and facing it. */
  private async descendToGround(pivot: Vec3, mode: NavigationMode) {
    const c = this.controls;
    const token = ++this.navToken;
    const up = c.up;
    const eye = c.getPosition();
    const toPivot = vec3.sub(pivot, eye);
    const flat = vec3.sub(toPivot, vec3.scale(up, vec3.dot(toPivot, up)));
    const len = vec3.length(flat);
    const stand = len > 1e-6 ? vec3.add(pivot, vec3.scale(flat, (-STAND_BACK * c.sceneScale) / len)) : pivot;
    if (c.landNear(stand, pivot)) return; // interior with a collision grid: the nearest spot where a person fits
    // Probe straight down from above the standing spot (at least the camera's altitude).
    const altitude = Math.max(vec3.dot(eye, up), vec3.dot(stand, up) + c.sceneScale);
    const origin = vec3.add(stand, vec3.scale(up, altitude - vec3.dot(stand, up)));
    const hit = await this.pick({ origin, dir: vec3.scale(up, -1), coneTan: 0.02, coneRadius: c.eyeHeight * 0.3 });
    if (!hit || token !== this.navToken || c.mode !== mode) return;
    c.landAt(hit, pivot);
  }

  /** Interior without a collision grid: keep sampling the ground under the eye so the camera rides terrain and steps. */
  private probeGround(now: number) {
    const c = this.controls;
    if (!c.needsGroundProbe || c.isTravelling || this.groundProbing || now - this.lastGroundProbe < GROUND_PROBE_MS) return;
    const eye = c.eyeGoal;
    const last = this.lastProbeEye;
    if (last && vec3.length(vec3.sub(eye, last)) < c.eyeHeight * 0.05) return; // standing still
    this.lastGroundProbe = now;
    this.lastProbeEye = eye;
    this.groundProbing = true;
    const down = vec3.scale(c.up, -1);
    void this.pick({ origin: eye, dir: down, coneTan: 0.03, coneRadius: c.eyeHeight * 0.25, near: 1e-4 }).then((hit) => {
      this.groundProbing = false;
      if (hit && c.needsGroundProbe) c.setGround(vec3.dot(hit, c.up));
    });
  }

  private failLoad(error: Error) {
    const pending = this.pendingLoad;
    this.pendingLoad = null;
    pending?.reject(error);
  }

  private createBuffer(label: string, size: number, usage: number) {
    return this.device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 4) * 4), usage });
  }

  /** Grows the splat buffer geometrically, preserving already-uploaded splats on the GPU. */
  private ensureCapacity(splats: number) {
    if (splats <= this.capacity) return;
    const maxSplats = Math.min(MAX_SPLATS, Math.floor(this.device.limits.maxStorageBufferBindingSize / SPLAT_BYTES));
    if (splats > maxSplats) {
      this.failLoad(new Error(`La escena excede la memoria de la GPU (${maxSplats.toLocaleString()} splats máx.)`));
      this.post({ type: 'abort' });
      return;
    }
    this.resizeSplats(Math.min(maxSplats, Math.max(splats, Math.ceil(this.capacity * 1.5))));
  }

  /** Re-creates the splat and block buffers for `count` splats, copying the uploaded ones over on the GPU. */
  private resizeSplats(count: number) {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const splats = this.createBuffer('splats', count * SPLAT_BYTES, usage);
    const blocks = this.createBuffer('blocks', Math.ceil(count / BLOCK_SPLATS) * BLOCK_FLOATS * 4, usage);
    const kept = Math.min(this.loadedCount, count);
    if (kept > 0) {
      const encoder = this.device.createCommandEncoder({ label: 'resize-splats' });
      encoder.copyBufferToBuffer(this.splatBuffer, 0, splats, 0, kept * SPLAT_BYTES);
      encoder.copyBufferToBuffer(this.blockBuffer, 0, blocks, 0, Math.ceil(kept / BLOCK_SPLATS) * BLOCK_FLOATS * 4);
      this.device.queue.submit([encoder.finish()]);
    }
    this.splatBuffer.destroy(); // deferred by WebGPU until the copies have executed
    this.blockBuffer.destroy();
    this.splatBuffer = splats;
    this.blockBuffer = blocks;
    this.capacity = count;
    this.gpuSort.bindScene(splats, blocks);
    this.bindSplats();
  }

  private bindSplats() {
    const { splatBuffer: splats, blockBuffer: blocks, drawArgs } = this;
    this.splatDraw.set({ splats, order: this.gpuSort.order, blocks, drawArgs });
    this.layered.bindScene(splats, this.gpuSort.order, blocks);
    this.editor.bindBuffers(splats, this.gpuSort.order, blocks, drawArgs);
  }

  /**
   * The buffer is sized from the file before faint splats are dropped while parsing: once loaded, trim
   * it to what actually loaded (about a third less GPU memory at the default alpha threshold).
   */
  private shrinkToFit() {
    const count = Math.max(1, this.loadedCount);
    if (count < this.capacity * 0.9) this.resizeSplats(count);
  }
}
