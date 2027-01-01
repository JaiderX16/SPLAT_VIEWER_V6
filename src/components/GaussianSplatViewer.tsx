import { useRef, useEffect, useState, forwardRef, useImperativeHandle } from 'react';
import * as THREE from 'three';
import * as GaussianSplats3D from '@mkkellogg/gaussian-splats-3d';
import { EditorOverlay, type OverlayViewerHost } from '@/lib/editorOverlay';
import { createMountSignal } from '@/lib/mountSignal';
import { prefersReducedMotion } from '@/lib/motion';
import {
  CAMERA,
  DEFAULT_ALPHA_THRESHOLD,
  INTRO,
  VIEW_DIRECTIONS,
  framingPose,
  isAbortError,
  type CameraFraming,
  type CameraView,
  type SceneLoadOptions,
  type SplatViewerHandle,
  type SplatViewerProps,
  type ViewerStats,
} from '@/lib/viewerHandle';

const VIEW_UPS: Record<Exclude<CameraView, 'reset'>, [number, number, number]> = {
  front: [0, -1, 0],
  back: [0, -1, 0],
  left: [0, -1, 0],
  right: [0, -1, 0],
  top: [0, 0, -1],
  bottom: [0, 0, 1],
};

const ROTATION = {
  SPEED_INTRO: INTRO.SPEED_INTRO,
  SPEED_SLOW: INTRO.SPEED_SLOW,
};

const DAMPING = {
  FACTOR: 0.04,
  ENABLED: true,
};

const SCENE_FORMATS: Record<string, GaussianSplats3D.SceneFormat | undefined> = {
  ply: GaussianSplats3D.SceneFormat.Ply,
  splat: GaussianSplats3D.SceneFormat.Splat,
  ksplat: GaussianSplats3D.SceneFormat.KSplat,
  spz: GaussianSplats3D.SceneFormat.Spz,
};

interface ViewerControlsLike {
  enableDamping: boolean;
  dampingFactor: number;
  minPolarAngle: number;
  maxPolarAngle: number;
  minDistance: number;
  maxDistance: number;
  autoRotate: boolean;
  autoRotateSpeed: number;
  target: THREE.Vector3;
  update: () => void;
  addEventListener: (event: string, listener: () => void) => void;
}

interface ViewerInternalLike {
  controls?: ViewerControlsLike;
  camera?: THREE.Camera & {
    isOrthographicCamera?: boolean;
    position: THREE.Vector3;
    up: THREE.Vector3;
    lookAt: (target: THREE.Vector3 | [number, number, number]) => void;
  };
  perspectiveCamera?: THREE.PerspectiveCamera;
  renderer?: THREE.WebGLRenderer;
  threeScene?: THREE.Scene;
  splatMesh?: {
    scenes?: unknown[];
    setPointCloudModeEnabled: (enabled: boolean) => void;
    setSplatScale: (scale: number) => void;
  };
  forceRenderNextFrame?: () => void;
  setOrthographicMode?: (enabled: boolean) => void;
  isLoadingOrUnloading?: () => boolean;
  splatSceneDownloadPromises?: Record<string, { abort: (reason?: string) => void }>;
}

/** How long a call may wait for the viewer to be created: the app can get the handle before the mount effect runs. */
const MOUNT_TIMEOUT_MS = 10_000;

/** How long a replaced scene may take to let go of the viewer before the new load is tried anyway. */
const RELEASE_TIMEOUT_MS = 10_000;

/**
 * GaussianSplats3D refuses to add or remove a scene while one is still loading (a progressive load is on
 * screen before it has finished). Cancel its downloads, as the viewer's own dispose() does, and wait
 * until it is free.
 */
async function releasePendingLoad(viewer: GaussianSplats3D.Viewer) {
  const internal = viewer as unknown as ViewerInternalLike;
  if (!internal.isLoadingOrUnloading?.()) return;
  Object.values(internal.splatSceneDownloadPromises ?? {}).forEach((download) => download.abort('Scene replaced'));
  const deadline = performance.now() + RELEASE_TIMEOUT_MS;
  while (internal.isLoadingOrUnloading() && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

interface RawStatsLike {
  splatMesh?: {
    getSplatCount?: () => number;
    getSplatScale?: () => number;
    getPointCloudModeEnabled?: () => boolean;
  };
  renderer?: { domElement?: unknown; getPixelRatio?: () => number; info?: { render?: { calls?: number } } };
  camera?: { position?: THREE.Vector3; up?: THREE.Vector3 };
  controls?: { target?: THREE.Vector3 };
  currentFPS?: number | null;
  lastSortTime?: number;
  splatRenderCount?: number;
}

const toTuple = (v?: { x: number; y: number; z: number }): [number, number, number] | null =>
  v ? [v.x, v.y, v.z] : null;

function readStats(viewer: GaussianSplats3D.Viewer): ViewerStats | null {
  const raw = viewer as unknown as RawStatsLike;
  const mesh = raw.splatMesh;
  if (!mesh || !raw.camera) return null;
  const canvas = raw.renderer?.domElement instanceof HTMLCanvasElement ? raw.renderer.domElement : null;
  const calls = raw.renderer?.info?.render?.calls;
  return {
    backend: 'webgl',
    splatCount: mesh.getSplatCount?.() || 0,
    renderCount: raw.splatRenderCount || 0,
    lodCulled: 0,
    offscreenCulled: null,
    occlusionCulled: null,
    undergroundCulled: null,
    noiseCulled: null,
    gpuMs: null,
    fps: typeof raw.currentFPS === 'number' ? raw.currentFPS : null,
    sortTimeMs: typeof raw.lastSortTime === 'number' ? raw.lastSortTime : 0,
    drawCalls: typeof calls === 'number' ? calls : null,
    renderWidth: canvas?.width ?? null,
    renderHeight: canvas?.height ?? null,
    renderPixelRatio: canvas && canvas.clientWidth > 0
      ? Math.round((canvas.width / canvas.clientWidth) * 10) / 10
      : raw.renderer?.getPixelRatio?.() ?? null,
    gpuBufferMB: null,
    cameraPosition: toTuple(raw.camera.position),
    cameraTarget: toTuple(raw.controls?.target),
    cameraUp: toTuple(raw.camera.up),
    splatScale: mesh.getSplatScale?.() || 1,
    pointCloudMode: mesh.getPointCloudModeEnabled?.() || false,
  };
}

interface GaussianSplatViewerProps extends SplatViewerProps {
  cameraUp?: [number, number, number];
  initialCameraPosition?: [number, number, number];
  initialCameraLookAt?: [number, number, number];
  logLevel?: GaussianSplats3D.LogLevel;
  sphericalHarmonicsDegree?: number;
  enableVR?: boolean;
  onVRSessionChange?: (active: boolean) => void;
}

const GaussianSplatViewer = forwardRef<SplatViewerHandle, GaussianSplatViewerProps>(
  ({
    className = '',
    onProgress,
    onLoadStart,
    onLoadComplete,
    onError,
    background = '#000000',
    cameraUp = CAMERA.UP,
    initialCameraPosition = CAMERA.INITIAL_POSITION,
    initialCameraLookAt = CAMERA.LOOK_AT,
    logLevel = GaussianSplats3D.LogLevel.None,
    sphericalHarmonicsDegree = 0,
    enableVR = false,
    onVRSessionChange,
  }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const viewerRef = useRef<GaussianSplats3D.Viewer | null>(null);
    const [mounted] = useState(() => createMountSignal<GaussianSplats3D.Viewer>(MOUNT_TIMEOUT_MS, 'El visor aún no está listo'));
    const editorOverlayRef = useRef<EditorOverlay | null>(null);
    const gridHelperRef = useRef<THREE.GridHelper | null>(null);
    const axesHelperRef = useRef<THREE.AxesHelper | null>(null);
    const isRunningRef = useRef(false);
    const onProgressRef = useRef(onProgress);
    const onLoadStartRef = useRef(onLoadStart);
    const onLoadCompleteRef = useRef(onLoadComplete);
    const onErrorRef = useRef(onError);
    const onVRSessionChangeRef = useRef(onVRSessionChange);
    const introRafRef = useRef<number | null>(null);
    /** Encuadre de la escena cargada: la entrada y «restablecer cámara» vuelven a él. */
    const framingRef = useRef<CameraFraming | null>(null);

    const initPropsRef = useRef({
      cameraUp,
      initialCameraPosition,
      initialCameraLookAt,
      logLevel,
      sphericalHarmonicsDegree,
      enableVR,
    });

    useEffect(() => {
      onProgressRef.current = onProgress;
      onLoadStartRef.current = onLoadStart;
      onLoadCompleteRef.current = onLoadComplete;
      onErrorRef.current = onError;
      onVRSessionChangeRef.current = onVRSessionChange;
    }, [onProgress, onLoadStart, onLoadComplete, onError, onVRSessionChange]);

    useEffect(() => {
      if (!containerRef.current) return;

      const initProps = initPropsRef.current;
      const viewer = new GaussianSplats3D.Viewer({
        rootElement: containerRef.current,
        cameraUp: initProps.cameraUp,
        initialCameraPosition: initProps.initialCameraPosition,
        initialCameraLookAt: initProps.initialCameraLookAt,
        selfDrivenMode: true,
        useBuiltInControls: true,
        sceneRevealMode: GaussianSplats3D.SceneRevealMode.Instant,
        gpuAcceleratedSort: false,
        // Splatting is fill-rate bound: like the WebGPU renderer, fewer pixels on phones and tablets.
        maxDevicePixelRatio: window.matchMedia?.('(pointer: coarse)').matches ? 1.5 : 2,
        // Copy-based worker sorting (matches the fast reference build).
        sharedMemoryForWorkers: false,
        integerBasedSort: true,
        halfPrecisionCovariancesOnGPU: false,
        antialiased: false,
        splatRenderMode: GaussianSplats3D.SplatRenderMode.ThreeD,
        renderMode: GaussianSplats3D.RenderMode.Always,
        webXRMode: initProps.enableVR ? GaussianSplats3D.WebXRMode.VR : GaussianSplats3D.WebXRMode.None,
        logLevel: initProps.logLevel,
        sphericalHarmonicsDegree: initProps.sphericalHarmonicsDegree,
        enableOptionalEffects: false,
        inMemoryCompressionLevel: 0,
        freeIntermediateSplatData: false,
      });

      viewerRef.current = viewer;
      mounted.set(viewer);
      const xrRenderer = (viewer as unknown as ViewerInternalLike).renderer;
      const onVRSessionStart = () => onVRSessionChangeRef.current?.(true);
      const onVRSessionEnd = () => onVRSessionChangeRef.current?.(false);
      xrRenderer?.xr.addEventListener('sessionstart', onVRSessionStart);
      xrRenderer?.xr.addEventListener('sessionend', onVRSessionEnd);

      // ── Controls configuration (replicado exactamente) ─────────────────────
      const internalControls = (viewer as unknown as ViewerInternalLike).controls;
      if (internalControls) {
        internalControls.enableDamping = DAMPING.ENABLED;
        internalControls.dampingFactor = DAMPING.FACTOR;
        internalControls.minPolarAngle = CAMERA.MIN_POLAR_ANGLE;
        internalControls.maxPolarAngle = CAMERA.MAX_POLAR_ANGLE;
        internalControls.minDistance = CAMERA.MIN_DISTANCE;
        internalControls.maxDistance = CAMERA.MAX_DISTANCE;
        internalControls.autoRotate = !prefersReducedMotion();
        internalControls.autoRotateSpeed = ROTATION.SPEED_INTRO;
        // Stop the auto-orbit (and cancel the entrance) the moment the user
        // grabs the scene, so it never fights the user's input.
        internalControls.addEventListener('start', () => {
          internalControls.autoRotate = false;
          if (introRafRef.current !== null) {
            cancelAnimationFrame(introRafRef.current);
            introRafRef.current = null;
          }
          internalControls.minDistance = CAMERA.MIN_DISTANCE;
          internalControls.maxDistance = CAMERA.MAX_DISTANCE;
        });
      }

      // ── Editor view overlay (picture-in-picture debug view) ────────────────
      const editorOverlay = new EditorOverlay(viewer as unknown as OverlayViewerHost);
      editorOverlay.enable();
      editorOverlayRef.current = editorOverlay;

      if (!isRunningRef.current) {
        viewer.start();
        isRunningRef.current = true;
      }

      return () => {
        if (introRafRef.current) {
          cancelAnimationFrame(introRafRef.current);
          introRafRef.current = null;
        }
        const disposeHelper = (obj: THREE.Object3D | null) => {
          if (!obj) return;
          if ('geometry' in obj && obj.geometry instanceof THREE.BufferGeometry) {
            obj.geometry.dispose();
          }
          if ('material' in obj) {
            const raw = (obj as { material: unknown }).material;
            const materials = Array.isArray(raw) ? raw : [raw];
            materials.forEach((m) => {
              if (m && typeof m === 'object' && 'dispose' in m && typeof (m as { dispose: () => void }).dispose === 'function') {
                (m as { dispose: () => void }).dispose();
              }
            });
          }
        };
        disposeHelper(gridHelperRef.current);
        disposeHelper(axesHelperRef.current);
        gridHelperRef.current = null;
        axesHelperRef.current = null;
        editorOverlayRef.current?.dispose();
        editorOverlayRef.current = null;
        xrRenderer?.xr.removeEventListener('sessionstart', onVRSessionStart);
        xrRenderer?.xr.removeEventListener('sessionend', onVRSessionEnd);
        // dispose() is async – its .finally() may try removeChild on a node
        // that React already unmounted (StrictMode double-invoke).
        viewer.dispose().catch(() => {});
        viewerRef.current = null;
        mounted.set(null);
        isRunningRef.current = false;
      };
    }, [mounted]);

    // Declared after the creation effect so it runs once the viewer exists.
    useEffect(() => {
      const v = viewerRef.current as unknown as ViewerInternalLike | null;
      if (!v?.renderer) return;
      v.renderer.setClearColor(new THREE.Color(background), 1);
      v.forceRenderNextFrame?.();
    }, [background]);

    const runIntroAnimation = (viewer: GaussianSplats3D.Viewer) => {
      const v = viewer as unknown as ViewerInternalLike;
      const controls = v.controls;
      const camera = v.camera;
      if (!controls || !camera) return;

      if (introRafRef.current !== null) {
        cancelAnimationFrame(introRafRef.current);
        introRafRef.current = null;
      }

      // Start the cinematic entrance from a far vantage point, then glide in
      // while slowly orbiting, to showcase the place.
      const pose = framingPose(framingRef.current);
      controls.target.set(...pose.target);
      const viewDir = new THREE.Vector3(...pose.position).sub(controls.target).normalize();
      camera.position.copy(controls.target).addScaledVector(viewDir, pose.startDistance);
      camera.lookAt(controls.target);
      if (framingRef.current?.eye || prefersReducedMotion()) {
        // Interior, o el sistema pide menos movimiento: sin vuelo ni giro, ya desde donde se quedará la cámara.
        if (!framingRef.current?.eye) camera.position.copy(controls.target).addScaledVector(viewDir, pose.distance);
        camera.lookAt(controls.target);
        controls.autoRotate = false;
        controls.update();
        return;
      }
      controls.autoRotate = true;
      controls.autoRotateSpeed = ROTATION.SPEED_INTRO;

      const introStart = performance.now();
      const tick = () => {
        if (!controls) return;
        const t = Math.min((performance.now() - introStart) / INTRO.DURATION_MS, 1);
        // ease-in-out cubic for a clean, cinematic motion.
        const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const dist = pose.startDistance + (pose.distance - pose.startDistance) * ease;
        controls.minDistance = dist;
        controls.maxDistance = dist;
        if (t < 1) {
          introRafRef.current = requestAnimationFrame(tick);
        } else {
          // Entrance finished: settle into a slow, smooth orbit.
          controls.minDistance = CAMERA.MIN_DISTANCE;
          controls.maxDistance = CAMERA.MAX_DISTANCE;
          controls.autoRotateSpeed = framingRef.current?.speed ?? ROTATION.SPEED_SLOW;
          controls.update();
          introRafRef.current = null;
        }
      };
      introRafRef.current = requestAnimationFrame(tick);
    };

    useImperativeHandle(ref, () => ({
      backend: 'webgl' as const,
      toggleVR: async () => {
        if (!initPropsRef.current.enableVR) {
          throw new Error('WebXR no está disponible en este navegador.');
        }
        const viewer = viewerRef.current;
        const renderer = viewer ? (viewer as unknown as ViewerInternalLike).renderer : null;
        if (!renderer) throw new Error('El renderizador VR todavía no está listo.');

        const currentSession = renderer.xr.getSession();
        if (currentSession) {
          await currentSession.end();
          return;
        }
        if (!navigator.xr) throw new Error('WebXR no está disponible en este navegador.');

        const session = await navigator.xr.requestSession('immersive-vr', {
          optionalFeatures: ['local-floor', 'bounded-floor', 'layers'],
        });
        try {
          await renderer.xr.setSession(session);
        } catch (error) {
          await session.end();
          throw error;
        }
      },
      supportsSphericalHarmonics: true,
      supportsLod: false,
      setLodQuality: () => {},
      getLodQuality: () => 'high' as const,
      addSplatScene: async (path: string, options: SceneLoadOptions = {}) => {
        const viewer = await mounted.get();
        if (options.format === 'lods') throw new Error('Las escenas por partes (.lods) necesitan un navegador con WebGPU');

        onLoadStartRef.current?.();
        framingRef.current = options.framing ?? null;

        try {
          await releasePendingLoad(viewer);
          const loadOptions = {
            splatAlphaRemovalThreshold: options.splatAlphaRemovalThreshold ?? DEFAULT_ALPHA_THRESHOLD,
            position: options.position,
            rotation: options.rotation,
            scale: options.scale,
            format: options.format ? SCENE_FORMATS[options.format] : undefined,
            showLoadingUI: false,
            progressiveLoad: options.progressiveLoad ?? true,
            onProgress: (percent: number, percentLabel: string, loaderStatus: number) => {
              onProgressRef.current?.(percent, percentLabel, loaderStatus);
            },
          };

          await viewer.addSplatScene(path, loadOptions);

          if (!isRunningRef.current) {
            viewer.start();
            isRunningRef.current = true;
          }

          runIntroAnimation(viewer);
          onLoadCompleteRef.current?.();
        } catch (e) {
          if (isAbortError(e)) return;
          const error = e instanceof Error ? e : new Error(String(e));
          onErrorRef.current?.(error);
          throw error;
        }
      },
      getStats: () => (viewerRef.current ? readStats(viewerRef.current) : null),
      removeSplatScene: async (index: number) => {
        const viewer = await mounted.get();
        await releasePendingLoad(viewer);
        return viewer.removeSplatScene(index);
      },
      setPointCloudMode: (enabled: boolean) => {
        const viewer = viewerRef.current as unknown as ViewerInternalLike;
        if (viewer?.splatMesh) {
          viewer.splatMesh.setPointCloudModeEnabled(enabled);
        }
      },
      setSplatScale: (scale: number) => {
        const viewer = viewerRef.current as unknown as ViewerInternalLike;
        if (viewer?.splatMesh) {
          viewer.splatMesh.setSplatScale(scale);
        }
      },
      setActiveSphericalHarmonicsDegrees: (degree: number) => {
        viewerRef.current?.setActiveSphericalHarmonicsDegrees(degree);
      },
      getSceneCount: () => {
        const viewer = viewerRef.current as unknown as ViewerInternalLike;
        return viewer?.splatMesh?.scenes?.length || 0;
      },
      resetCamera: () => {
        if (introRafRef.current !== null) {
          cancelAnimationFrame(introRafRef.current);
          introRafRef.current = null;
        }
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (!v || !v.controls || !v.camera) return;
        const pose = framingPose(framingRef.current);
        v.controls.target.set(...pose.target);
        v.camera.position.set(...pose.position);
        v.camera.lookAt(v.controls.target);
        v.camera.up.set(CAMERA.UP[0], CAMERA.UP[1], CAMERA.UP[2]);
        v.controls.minDistance = CAMERA.MIN_DISTANCE;
        v.controls.maxDistance = CAMERA.MAX_DISTANCE;
        v.controls.update();
        v.forceRenderNextFrame?.();
      },
      setOrthographicMode: (enabled: boolean) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (!v) return;
        v.setOrthographicMode?.(enabled);
        v.forceRenderNextFrame?.();
      },
      getOrthographicMode: () => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        return v?.camera?.isOrthographicCamera ?? false;
      },
      setFov: (fov: number) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        const cam = v?.perspectiveCamera;
        if (!cam) return;
        cam.fov = THREE.MathUtils.clamp(fov, 10, 120);
        cam.updateProjectionMatrix();
        v.forceRenderNextFrame?.();
      },
      getFov: () => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        return v?.perspectiveCamera?.fov ?? 50;
      },
      setBackgroundColor: (color: string) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (v?.renderer) {
          v.renderer.setClearColor(new THREE.Color(color), 1);
          v.forceRenderNextFrame?.();
        }
      },
      setGridVisible: (visible: boolean) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (!v?.threeScene) return;
        if (!gridHelperRef.current) {
          gridHelperRef.current = new THREE.GridHelper(10, 20, 0x888888, 0x2a2a2a);
          gridHelperRef.current.position.y = 0;
          v.threeScene.add(gridHelperRef.current);
        }
        gridHelperRef.current.visible = visible;
        v.forceRenderNextFrame?.();
      },
      setAxesVisible: (visible: boolean) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (!v?.threeScene) return;
        if (!axesHelperRef.current) {
          axesHelperRef.current = new THREE.AxesHelper(1);
          v.threeScene.add(axesHelperRef.current);
        }
        axesHelperRef.current.visible = visible;
        v.forceRenderNextFrame?.();
      },
      setCameraView: (view: CameraView) => {
        const v = viewerRef.current as unknown as ViewerInternalLike;
        if (!v?.camera || !v?.controls) return;
        const controls = v.controls;
        const target = controls.target;

        if (view === 'reset') {
          const pose = framingPose(framingRef.current);
          target.set(...pose.target);
          v.camera.position.set(...pose.position);
          v.camera.up.set(CAMERA.UP[0], CAMERA.UP[1], CAMERA.UP[2]);
        } else {
          const distance = Math.max(v.camera.position.distanceTo(target), 2.5);
          const dir = VIEW_DIRECTIONS[view];
          const up = VIEW_UPS[view];
          v.camera.position.set(
            target.x + dir[0] * distance,
            target.y + dir[1] * distance,
            target.z + dir[2] * distance,
          );
          v.camera.up.set(up[0], up[1], up[2]);
        }

        v.camera.lookAt(target);
        controls.update();
        v.forceRenderNextFrame?.();
      },
      setEditorViewVisible: (visible: boolean) => {
        editorOverlayRef.current?.setVisible(visible);
      },
    }), [mounted]);

    return (
      <div
        ref={containerRef}
        className={`relative w-full h-full overflow-hidden ${className}`}
        style={{ background, minWidth: '100%', minHeight: '100%' }}
      />
    );
  }
);

GaussianSplatViewer.displayName = 'GaussianSplatViewer';

export default GaussianSplatViewer;
