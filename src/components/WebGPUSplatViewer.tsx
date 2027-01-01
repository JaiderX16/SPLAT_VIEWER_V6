import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { SplatRenderer } from '@/lib/webgpu-splat/SplatRenderer';
import { createMountSignal } from '@/lib/mountSignal';
import { prefersReducedMotion } from '@/lib/motion';
import {
  CAMERA,
  DEFAULT_ALPHA_THRESHOLD,
  INTRO,
  VIEW_DIRECTIONS,
  framingFromPose,
  framingPose,
  isAbortError,
  resolveFormat,
  type CameraFraming,
  type SceneLoadOptions,
  type SplatViewerHandle,
  type SplatViewerProps,
} from '@/lib/viewerHandle';

/** Por canvas: promesa que se cumple cuando su último renderer terminó de crearse (o de descartarse). */
const canvasesOcupados = new WeakMap<HTMLCanvasElement, Promise<void>>();

interface WebGPUSplatViewerProps extends SplatViewerProps {
  /** Called when WebGPU cannot start, so the host can fall back to WebGL. */
  onUnsupported?: (error: Error) => void;
  /** Called when the GPU fails once running (phones take it away from pages, or a driver rejects something). */
  onGpuFailure?: (error: Error) => void;
}

/**
 * React shell around `SplatRenderer` (vgpu). Owns the canvas and the
 * renderer's lifetime; everything performance-sensitive lives outside React.
 */
const WebGPUSplatViewer = forwardRef<SplatViewerHandle, WebGPUSplatViewerProps>(
  ({ className = '', onProgress, onLoadStart, onLoadComplete, onError, onUnsupported, onGpuFailure, onMotion, background = '#000000', theme = 'dark' }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rendererRef = useRef<SplatRenderer | null>(null);
    // The renderer being created; calls that arrive before the mount effect (the handle can be attached first) wait for it.
    const [readyPromise] = useState(() => createMountSignal<Promise<SplatRenderer>>(10_000, 'El visor aún no está listo'));
    const hasSceneRef = useRef(false);
    /** Encuadre de la escena cargada: la entrada y «restablecer cámara» vuelven a él. */
    const framingRef = useRef<CameraFraming | null>(null);
    const callbacks = useRef({ onProgress, onLoadStart, onLoadComplete, onError, onUnsupported, onGpuFailure, onMotion });
    // Latest look, read when the renderer finishes initializing.
    const lookRef = useRef({ background, theme });
    // Click-to-navigate feedback rings (CSS only, they never touch the GPU).
    const [markers, setMarkers] = useState<Array<{ id: number; x: number; y: number; kind: 'scene' | 'map' }>>([]);
    const markerIdRef = useRef(0);

    useEffect(() => {
      callbacks.current = { onProgress, onLoadStart, onLoadComplete, onError, onUnsupported, onGpuFailure, onMotion };
    }, [onProgress, onLoadStart, onLoadComplete, onError, onUnsupported, onGpuFailure, onMotion]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      let disposed = false;

      // Un renderer anterior sobre este canvas (React lo monta dos veces en desarrollo, o un remontaje
      // rápido) se descarta al terminar de crearse y desconfigura el contexto WebGPU del canvas: el nuevo
      // espera a que ese termine para no quedarse con un contexto muerto.
      const anterior = canvasesOcupados.get(canvas) ?? Promise.resolve();
      const ready = anterior.then(() => {
        if (disposed) throw new DOMException('unmounted', 'AbortError');
        return SplatRenderer.create(canvas, {
        up: CAMERA.UP,
        limits: {
          minDistance: CAMERA.MIN_DISTANCE,
          maxDistance: CAMERA.MAX_DISTANCE,
          minPolarAngle: CAMERA.MIN_POLAR_ANGLE,
          maxPolarAngle: CAMERA.MAX_POLAR_ANGLE,
        },
        fovDeg: 50,
        background: lookRef.current.background,
        onError: (error) => {
          if (!disposed) callbacks.current.onGpuFailure?.(error);
        },
        onMotion: (moving) => callbacks.current.onMotion?.(moving),
        onNavigate: ({ x, y, kind }) => {
          const id = ++markerIdRef.current;
          setMarkers((m) => [...m.slice(-3), { id, x, y, kind }]);
          window.setTimeout(() => setMarkers((m) => m.filter((marker) => marker.id !== id)), 700);
        },
      });
      }).then(async (renderer) => {
        if (disposed) {
          renderer.dispose();
          throw new DOMException('unmounted', 'AbortError');
        }
        renderer.controls.setPose(CAMERA.INITIAL_POSITION, CAMERA.LOOK_AT);
        renderer.setBackground(lookRef.current.background);
        renderer.setTheme(lookRef.current.theme);
        await renderer.start();
        rendererRef.current = renderer;
        // Solo en desarrollo: para inspeccionar la cámara desde la consola (encuadres por modelo).
        if (import.meta.env.DEV) (window as unknown as { __splat?: SplatRenderer }).__splat = renderer;
        return renderer;
      });
      ready.catch((error: unknown) => {
        if (isAbortError(error)) return;
        callbacks.current.onUnsupported?.(error instanceof Error ? error : new Error(String(error)));
      });
      canvasesOcupados.set(canvas, ready.then(() => undefined, () => undefined));
      readyPromise.set(ready);

      return () => {
        disposed = true;
        readyPromise.set(null);
        rendererRef.current?.dispose();
        rendererRef.current = null;
        hasSceneRef.current = false;
      };
    }, [readyPromise]);

    useEffect(() => {
      lookRef.current = { background, theme };
      rendererRef.current?.setBackground(background);
      rendererRef.current?.setTheme(theme);
    }, [background, theme]);

    useImperativeHandle(ref, (): SplatViewerHandle => ({
      backend: 'webgpu',
      supportsSphericalHarmonics: false,
      supportsLod: true,
      setLodQuality: (quality) => rendererRef.current?.setLodQuality(quality),
      setHideUnseen: (enabled) => rendererRef.current?.setHideUnseen(enabled),
      setSplatBudget: (budget) => rendererRef.current?.setSplatBudget(budget),
      setHideNoise: (enabled) => rendererRef.current?.setHideNoise(enabled),
      getHideNoise: () => rendererRef.current?.getHideNoise() ?? false,
      setCutUnderground: (enabled) => rendererRef.current?.setCutUnderground(enabled),
      getCutUnderground: () => rendererRef.current?.getCutUnderground() ?? false,
      setAdaptiveQuality: (enabled) => rendererRef.current?.setAdaptiveQuality(enabled),
      getAdaptiveQuality: () => rendererRef.current?.getAdaptiveQuality() ?? true,
      getSplatBudget: () => rendererRef.current?.getSplatBudget() ?? 0,
      getHideUnseen: () => rendererRef.current?.getHideUnseen() ?? true,
      getLodQuality: () => rendererRef.current?.getLodQuality() ?? 'balanced',
      addSplatScene: async (path: string, options: SceneLoadOptions = {}) => {
        const renderer = await readyPromise.get();
        const format = resolveFormat(options.format, path);
        if (format === 'ply' || format === 'ksplat') {
          throw new Error(`El renderizador WebGPU solo admite .splat, .spz y .lods (recibido: .${format})`);
        }

        callbacks.current.onLoadStart?.();
        hasSceneRef.current = true;
        framingRef.current = options.framing ?? null;
        const pose = framingPose(framingRef.current);
        try {
          await renderer.load(path, {
            format: format === 'auto' ? 'splat' : format,
            alphaThreshold: options.splatAlphaRemovalThreshold ?? DEFAULT_ALPHA_THRESHOLD,
            transform: { position: options.position, rotation: options.rotation, scale: options.scale },
            onProgress: (percent, label, status) => callbacks.current.onProgress?.(percent, label, status),
            // Start the cinematic entrance as soon as the first splats stream in.
            // Exterior (con encuadre o el de por defecto): parte cerca y bajo, y orbita despacio mientras
            // sube y se aleja hasta posarse en el encuadre; luego sigue girando despacio desde ahí.
            // Interior con encuadre: sin vuelo ni giro, ya desde donde se quedará la cámara.
            onFirstSplats: () => {
              const f = framingRef.current;
              // Sin encuadre, `pose.position` es la posición inicial: la entrada se posa a `pose.distance` en esa dirección.
              const d = pose.position.map((v, i) => v - pose.target[i]);
              const k = pose.distance / (Math.hypot(d[0], d[1], d[2]) || 1);
              const end: [number, number, number] = [pose.target[0] + d[0] * k, pose.target[1] + d[1] * k, pose.target[2] + d[2] * k];
              if (prefersReducedMotion()) {
                // Menos movimiento: directamente en el encuadre final, sin vuelo ni giro.
                renderer.controls.autoRotate = false;
                renderer.controls.setPose(end, pose.target);
                return;
              }
              if (!f?.eye) {
                renderer.playFramedIntro(end, pose.target, pose.distance * INTRO.ORBIT_START, INTRO.ORBIT_MS, Math.max(0, f?.speed ?? INTRO.SPEED_SLOW));
                return;
              }
              renderer.playIntro(
                pose.position,
                pose.target,
                pose.startDistance,
                pose.distance,
                INTRO.DURATION_MS,
                0,
                0,
              );
            },
          });
          callbacks.current.onLoadComplete?.();
        } catch (e) {
          if (isAbortError(e)) return;
          hasSceneRef.current = false;
          const error = e instanceof Error ? e : new Error(String(e));
          callbacks.current.onError?.(error);
          throw error;
        }
      },
      removeSplatScene: async () => {
        rendererRef.current?.clear();
        hasSceneRef.current = false;
      },
      getSceneCount: () => (hasSceneRef.current ? 1 : 0),
      getStats: () => {
        const renderer = rendererRef.current;
        if (!renderer) return null;
        const s = renderer.getStats();
        return {
          backend: 'webgpu',
          splatCount: s.splatCount,
          renderCount: s.visibleCount,
          lodCulled: s.lodCulled,
          offscreenCulled: renderer.getHideUnseen() ? s.offscreen : null,
          occlusionCulled: renderer.getHideUnseen() ? s.occluded : null,
          undergroundCulled: renderer.getCutUnderground() ? s.underground : null,
          noiseCulled: renderer.getHideNoise() ? s.noisy : null,
          gpuMs: s.gpuMs === null ? null : s.gpuMs + (s.gpuSortMs ?? 0),
          fps: s.fps,
          sortTimeMs: s.sortMs,
          drawCalls: s.drawCalls,
          renderWidth: s.canvasWidth,
          renderHeight: s.canvasHeight,
          renderPixelRatio: Math.round(s.dpr * 10) / 10,
          gpuBufferMB: s.gpuBufferMB,
          cameraPosition: s.cameraPosition,
          cameraTarget: s.cameraTarget,
          cameraUp: s.cameraUp,
          splatScale: renderer.getSplatScale(),
          pointCloudMode: renderer.getPointCloud(),
        };
      },
      setPointCloudMode: (enabled) => rendererRef.current?.setPointCloud(enabled),
      setSplatScale: (scale) => rendererRef.current?.setSplatScale(scale),
      setActiveSphericalHarmonicsDegrees: () => {
        // `.splat` files carry no spherical harmonics, and those of `.spz` are not drawn.
      },
      resetCamera: () => {
        const controls = rendererRef.current?.controls;
        if (!controls) return;
        const pose = framingPose(framingRef.current);
        const d = [pose.position[0] - pose.target[0], pose.position[1] - pose.target[1], pose.position[2] - pose.target[2]] as [number, number, number];
        controls.cancelFly();
        controls.focus(pose.target);
        controls.lookFrom(d, pose.initialDistance);
      },
      setOrthographicMode: (enabled) => rendererRef.current?.setOrthographic(enabled),
      getOrthographicMode: () => rendererRef.current?.getOrthographic() ?? false,
      setFov: (fov) => rendererRef.current?.setFov(fov),
      getFov: () => rendererRef.current?.getFov() ?? 50,
      setBackgroundColor: (color) => rendererRef.current?.setBackground(color),
      setGridVisible: (visible) => rendererRef.current?.setGridVisible(visible),
      setAxesVisible: (visible) => rendererRef.current?.setAxesVisible(visible),
      setCameraView: (view) => {
        const controls = rendererRef.current?.controls;
        if (!controls) return;
        controls.autoRotate = false;
        controls.cancelFly();
        if (view === 'reset') {
          const pose = framingPose(framingRef.current);
          controls.focus(pose.target);
          controls.lookFrom([pose.position[0] - pose.target[0], pose.position[1] - pose.target[1], pose.position[2] - pose.target[2]], pose.initialDistance);
          return;
        }
        controls.lookFrom(VIEW_DIRECTIONS[view], Math.max(controls.distance, 2.5));
      },
      setEditorViewVisible: (visible) => rendererRef.current?.setEditorViewVisible(visible),
      setNavigation: (settings) => rendererRef.current?.setNavigation(settings),
      getCameraFraming: () => {
        const c = rendererRef.current?.controls;
        return c ? framingFromPose(c.getPosition(), c.getTarget(), c.mode !== 'orbit') : null;
      },
      standAt: (eye, target) => rendererRef.current?.standAt(eye, target),
      setSpinSpeed: (rpm) => rendererRef.current?.setSpinSpeed(rpm),
    }), [readyPromise]);

    return (
      <div className={`relative w-full h-full overflow-hidden ${className}`} style={{ background }}>
        <canvas ref={canvasRef} className="block w-full h-full outline-none" />
        {markers.map((m) => (
          <span
            key={m.id}
            aria-hidden
            className={`nav-ripple ${m.kind === 'map' ? 'nav-ripple--map' : ''}`}
            style={{ left: m.x, top: m.y }}
          />
        ))}
      </div>
    );
  },
);

WebGPUSplatViewer.displayName = 'WebGPUSplatViewer';

export default WebGPUSplatViewer;
