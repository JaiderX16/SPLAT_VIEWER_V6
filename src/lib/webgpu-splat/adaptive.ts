/**
 * Adaptive quality: while the camera moves and the GPU cannot keep up, fewer pixels first (enlarged by
 * upscale.wgsl) and then fewer splats; once it rests, everything back to full. A device that keeps up never
 * leaves full quality.
 */
export interface QualityScale {
  /** Of the canvas resolution, per axis. */
  resolution: number;
  /** Of the splat budget. */
  budget: number;
}

const FULL: QualityScale = { resolution: 1, budget: 1 };
export const QUALITY_LEVELS: readonly QualityScale[] = [
  FULL,
  { resolution: 0.75, budget: 1 },
  { resolution: 0.65, budget: 0.75 },
  { resolution: 0.55, budget: 0.5 },
];
/** Splat pass over this (ms) misses 60 fps once the rest of the frame is added: one level down. */
const GPU_SLOW_MS = 14;
/** One level up only if it is expected to stay under this: the gap to GPU_SLOW_MS avoids flipping back and forth. */
const GPU_ROOM_MS = 10;
/**
 * The same two, between full resolution and the first level, on a dense screen (`dense`): 2 → 1.5 pixels per CSS
 * pixel hardly shows in motion, so it is worth taking sooner, to go past 60 fps.
 */
const DENSE_SLOW_MS = 10;
const DENSE_ROOM_MS = 7;
/** Without GPU timing: frame interval (ms) that counts as slow (under ~42 fps). */
const FRAME_SLOW_MS = 24;
/** A longer gap between frames is a pause, not a slow frame. */
const FRAME_GAP_MS = 250;
/** Camera still for this long: back to full quality. */
export const REST_MS = 180;
/** Samples per decision (their median), and how long after a change they still belong to the previous level. */
const SAMPLES = 12;
const IGNORE_MS = 150;

export class AdaptiveQuality {
  /** Level for a moving camera, kept between moves. */
  private level = 0;
  private moving = false;
  private lastMotion = -Infinity;
  private lastFrame = -Infinity;
  private sampleFrom = 0;
  private samples: number[] = [];
  private on = true;
  /** The canvas has pixels to spare (about 2 per CSS pixel). */
  dense = false;
  private readonly gpuTimed: boolean;

  /** `gpuTimed`: `gpuTime` will be called; otherwise frame intervals decide. */
  constructor(gpuTimed: boolean) {
    this.gpuTimed = gpuTimed;
  }

  get enabled() {
    return this.on;
  }

  set enabled(enabled: boolean) {
    this.on = enabled;
    this.level = 0;
    this.samples.length = 0;
  }

  get inMotion() {
    return this.moving;
  }

  get scale(): QualityScale {
    return this.on && this.moving ? QUALITY_LEVELS[this.level] : FULL;
  }

  /** Once per tick, before drawing; `moving` also covers other continuous animation. */
  frame(now: number, moving: boolean) {
    const interval = now - this.lastFrame;
    this.lastFrame = now;
    if (moving) {
      this.lastMotion = now;
      if (!this.moving) {
        this.moving = true;
        // Frame intervals tell when a level is too slow, not when there is room to spare: retry on each move.
        if (!this.gpuTimed) this.level = Math.max(0, this.level - 1);
        this.restart(now);
      } else if (!this.gpuTimed && interval < FRAME_GAP_MS) {
        this.sample(interval, now);
      }
    } else if (this.moving && now - this.lastMotion > REST_MS) {
      this.moving = false;
    }
  }

  /** GPU time of a splat pass (it arrives a few frames late). */
  gpuTime(ms: number, now: number) {
    if (this.gpuTimed) this.sample(ms, now);
  }

  private restart(now: number) {
    this.samples.length = 0;
    this.sampleFrom = now + IGNORE_MS;
  }

  private sample(ms: number, now: number) {
    if (!this.on || !this.moving || now < this.sampleFrom) return;
    this.samples.push(ms);
    if (this.samples.length < SAMPLES) return;
    const median = this.samples.sort((a, b) => a - b)[SAMPLES >> 1];
    this.samples.length = 0;
    const slow = this.dense && this.level === 0 ? DENSE_SLOW_MS : GPU_SLOW_MS;
    if (median > (this.gpuTimed ? slow : FRAME_SLOW_MS)) {
      if (this.level === QUALITY_LEVELS.length - 1) return;
      this.level++;
      this.restart(now);
    } else if (this.gpuTimed && this.level > 0) {
      // At worst the cost grows with both the pixels and the splats.
      const here = QUALITY_LEVELS[this.level], up = QUALITY_LEVELS[this.level - 1];
      const room = this.dense && this.level === 1 ? DENSE_ROOM_MS : GPU_ROOM_MS;
      if (median * (up.resolution / here.resolution) ** 2 * (up.budget / here.budget) >= room) return;
      this.level--;
      this.restart(now);
    }
  }
}
