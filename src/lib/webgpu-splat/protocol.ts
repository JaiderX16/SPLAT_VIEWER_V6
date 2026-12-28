/**
 * Message protocol between the main thread and `splat.worker.ts`. The GPU layout of a splat (20 bytes,
 * positions quantized per block of 256 splats) is in pack.ts. The LOD tree's merged splats follow the
 * originals in the same buffer, from the first whole block after them.
 */
import type { VoxelGridData } from './collision';
import type { FrustumParams } from './frustum';
import type { CullList } from './GpuSort';

export interface SceneTransform {
  position?: [number, number, number];
  /** Quaternion [x, y, z, w]. */
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
}

export type MainToWorker =
  | {
      type: 'load';
      url: string;
      format: 'splat' | 'spz' | 'lods';
      /** Splats whose alpha (0–255) is below this are dropped at parse time. */
      alphaThreshold: number;
      transform?: SceneTransform;
      /** GPU splats a scene in parts may take before parts out of view lose their detail. */
      room: number;
    }
  | { type: 'abort' }
  | {
      type: 'sort';
      /** Column-major view-projection matrix. */
      viewProj: Float32Array;
      /** Column-major view matrix (only the depth row is used). */
      view: Float32Array;
      lod: LodParams;
      /** Tight frustum culling (see frustum.ts); null keeps every splat centred within the loose margin. */
      frustum: FrustumParams | null;
    }
  /**
   * Ray pick: first sufficiently opaque splat inside a cone around the ray.
   * `coneTan` is the cone half-angle tangent (perspective) and `coneRadius`
   * a constant radius (orthographic / minimum), both in world units.
   */
  | {
      type: 'pick';
      id: number;
      origin: [number, number, number];
      dir: [number, number, number];
      coneTan: number;
      coneRadius: number;
      /** Hits closer than this are ignored (default: the render near cull). */
      near?: number;
    };

/**
 * LOD (lod.ts): a tree node whose merged splat is under `minPx` pixels on screen is drawn as that one splat
 * instead of the splats under it; a budget raises that size until what is drawn fits.
 */
export interface LodParams {
  /** Pixels per world unit at depth 1 (perspective) or per world unit (orthographic). */
  focalPx: number;
  ortho: boolean;
  /** Merge size: radius (px) under which a node's merged splat stands in for it; 0 merges only for the budget. */
  minPx: number;
  /** Most splats to list (0 = no limit). */
  budget: number;
  /** The camera is moving and one more sort follows once it rests: near the budget is near enough until then. */
  moving: boolean;
  /** Skip what lies under the floor (collision.ts floorCutHeight: height along up = sign × position[axis]); null keeps it. */
  cutBelow: { axis: number; sign: number; floor: number; voxel: number } | null;
}

export type WorkerToMain =
  /** `capacity` is an upper bound (file size / 32) or 0 when unknown. */
  | { type: 'begin'; capacity: number }
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  /**
   * Packed splats `[first, first + count)` ready to upload (pack.ts), `first` a whole block, with the boxes of
   * their blocks. `revealQuantiles[i]`: distance from the origin within which `i / REVEAL_QUANTILE_STEPS` of
   * the splats loaded so far lie, so the reveal waves can advance by splat count (absent for merged splats, and
   * when the whole scene is sent again in the tree's order, just before 'done').
   */
  | { type: 'chunk'; first: number; count: number; data: Uint32Array; boxes: Float32Array; revealQuantiles?: Float32Array }
  /** `count` splats in the scene; `total` GPU splats with the merged ones. */
  /** A scene in parts is done once its coarse version is in, and gives its `revealQuantiles` here. */
  | { type: 'done'; count: number; total: number; revealQuantiles?: Float32Array }
  /** More detail of a scene in parts is on the GPU: list again. */
  | { type: 'detail'; loadedBytes: number }
  /** What to draw for a `sort` request: the GPU culls it splat by splat and sorts it (GpuSort.ts). */
  | {
      type: 'sorted';
      list: CullList;
      /** Splats in the list. */
      splats: number;
      /** The budget raised the merge size over the preset's. */
      trimmed: boolean;
      sortMs: number;
      /** Splats saved by the LOD: drawn as part of merged splats. */
      lodCulled: number;
      /** Splats of whole tree nodes dropped: they cannot reach the screen (0 when tight culling is off)… */
      offscreen: number;
      /** …are hidden behind the first layer the camera sees (occlusion.ts)… */
      occluded: number;
      /** …or lie under the floor cut. */
      underground: number;
    }
  | { type: 'picked'; id: number; point: [number, number, number] | null }
  /** Rejilla de colisión de la escena completa; llega justo antes de 'done'. */
  | { type: 'grid'; grid: VoxelGridData }
  | { type: 'error'; message: string };
