import { forwardRef, lazy, Suspense, useImperativeHandle, useRef, useState, useCallback, useEffect } from 'react';
import WebGPUSplatViewer from '@/components/WebGPUSplatViewer';
import ProgressiveLoader, { type ProgressiveLoadState } from '@/components/ProgressiveLoader';
import SceneUploader, { DEFAULT_LOAD_OPTIONS, type LoadOptions } from '@/components/SceneUploader';
import SceneConverter from '@/components/SceneConverter';
import { useSceneConverter } from '@/hooks/useSceneConverter';
import InfoPanel, { type SceneInfo } from '@/components/InfoPanel';
import PerformanceBenchmarkPanel, { BenchmarkDetails, type PerformanceBenchmarkInfo } from '@/components/PerformanceBenchmarkPanel';
import AdvancedControlsPanel from '@/components/AdvancedControlsPanel';
import NavigationPanel from '@/components/NavigationPanel';
import { estimateGaussianSplatVramMB, scoreBenchmark } from '@/lib/performanceBenchmark';
import { isWebGPUAvailable } from '@/lib/webgpu-splat/SplatRenderer';
import { useTheme } from '@/hooks/useTheme';
import { useLiquidGlass } from '@/hooks/useLiquidGlass';
import {
  resolveFormat,
  type CameraView,
  type NavigationSettings,
  NAVIGATION_CYCLE,
  type NavigationMode,
  type RenderBackend,
  type SplatViewerHandle,
  type ViewerStats,
  type CameraFraming,
  type LodQuality,
  DEFAULT_ALPHA_THRESHOLD,
} from '@/lib/viewerHandle';
import Sidebar from '@/components/Sidebar';
import SidebarMobileSheet, { type SheetState } from '@/components/SidebarMobileSheet';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SplatViewerToolbar, type SplatViewerToolbarSection } from 'glisse';
import {
  Trash2,
  Eye,
  EyeOff,
  Info,
  Crosshair,
  Activity,
  SlidersHorizontal,
  Camera,
  Compass,
  Sun,
  Moon,
  Maximize,
  Minimize,
  Menu,
  X,
  Glasses,
  Layers,
} from 'lucide-react';

// The WebGL fallback (three.js + GaussianSplats3D, ~1 MB) is only downloaded
// when WebGPU is unavailable or a non-.splat format is opened.
const GaussianSplatViewer = lazy(() => import('@/components/GaussianSplatViewer'));

// Escena local (carpeta model/): no está en git ni en la build, así que solo sale en desarrollo.
export const DEFAULT_SCENE_URL = 'model/scene.splat';

/** La escena con la que se abre la página (App.tsx). */
export const START_SCENE_URL = 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/constitucion.splat';

const DEMO_SCENES: Array<{ name: string; url: string; format: LoadOptions['format'] }> = [
  ...(import.meta.env.DEV ? [{ name: 'Scene', url: DEFAULT_SCENE_URL, format: 'splat' as const }] : []),
  {
    name: 'APATA FUENTE',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/APATA-FUENTEt.splat',
    format: 'splat',
  },
  {
    name: 'APATA FUENTE HD',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/APATA-FUENTE.splat',
    format: 'splat',
  },
  {
    name: 'Constitucion',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/Constitucion.splat',
    format: 'splat',
  },
  {
    name: 'Huamanmarca',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/Huamanmarca.splat',
    format: 'splat',
  },
  {
    name: 'Lago Azul',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/LAGO-AZUL.splat',
    format: 'splat',
  },
  {
    name: 'Taza',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/TAZA.splat',
    format: 'splat',
  },
  {
    name: 'Torre',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/Torre.splat',
    format: 'splat',
  },
  {
    name: 'Nike Shoe',
    url: 'https://huggingface.co/cakewalk/splat-data/resolve/main/nike.splat',
    format: 'splat',
  },
  {
    name: 'Train',
    url: 'https://huggingface.co/cakewalk/splat-data/resolve/main/train.splat',
    format: 'splat',
  },
  {
    name: 'Plush Toy',
    url: 'https://huggingface.co/cakewalk/splat-data/resolve/main/plush.splat',
    format: 'splat',
  },
  {
    name: 'parque-constitucion',
    url: START_SCENE_URL,
    format: 'splat',
  },
  {
    name: 'Oficina',
    url: 'https://huggingface.co/datasets/JaiderX16/MemorIA/resolve/main/oficina.splat',
    format: 'splat',
  },
];

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize?: number;
  };
}

function readJSHeapMB(): number | null {
  const bytes = (performance as PerformanceWithMemory).memory?.usedJSHeapSize;
  return typeof bytes === 'number' ? Math.round((bytes / 1024 / 1024) * 10) / 10 : null;
}

const hasWebGL2 = (() => {
  let cached: boolean | null = null;
  return () => (cached ??= Boolean(document.createElement('canvas').getContext('webgl2')));
})();

async function isImmersiveVRAvailable(): Promise<boolean> {
  if (!navigator.xr) return false;
  try {
    return await navigator.xr.isSessionSupported('immersive-vr');
  } catch (error) {
    console.warn('No se pudo comprobar la compatibilidad con WebXR.', error);
    return false;
  }
}

const fmt3 = (v: [number, number, number] | null) => (v ? v.map((n) => n.toFixed(2)).join(', ') : 'N/A');

/** `?renderer=webgl` forces the fallback (handy for A/B benchmarking). */
function forcedBackend(): RenderBackend | null {
  const value = new URLSearchParams(window.location.search).get('renderer');
  return value === 'webgl' || value === 'webgpu' ? value : null;
}

type BackendState = RenderBackend | 'detecting';

/** What `loadScene` was last asked for. */
interface SceneRequest {
  url: string;
  options?: Partial<LoadOptions> & { framing?: CameraFraming };
  nameHint: string;
}

/** A GPU that fails again this soon after a fresh start is not worth another one: WebGL takes over. */
const GPU_RETRY_MS = 60_000;

/** Dock panels that phones show inside the bottom sheet. */
type MobilePanel = 'info' | 'navigation' | 'advanced' | 'benchmark' | 'convert';

interface SplatViewerProps {
  /** Show the sidebar, dock and panels (default). Off: just the scene; keyboard shortcuts still work. */
  showUI?: boolean;
  /** Scene to load on mount (e.g. an embedded viewer with `showUI={false}`). */
  src?: string;
  /** Navigation once `src` has loaded: 'orbit' circles an exterior, 'interior' walks it at head height. */
  initialNavigation?: NavigationMode;
  /** Encuadre de `src`: punto que rodea la cámara, distancia y ángulos. */
  framing?: CameraFraming;
  /**
   * Calidad por distancia. Por defecto 'high' sin UI (visor incrustado pequeño: el aclarado de
   * splats lejanos lo deja borroso y su coste es bajo) y 'balanced' con UI.
   */
  quality?: LodQuality;
}

/** Lo que el host puede pedirle al visor por `ref`. */
export interface SplatViewerRef {
  /** Encuadre actual de la cámara (órbita u ojo en primera persona), para guardarlo; null sin escena WebGPU. */
  getFraming: () => CameraFraming | null;
  /** Vuelve al encuadre con que se cargó la escena. */
  resetCamera: () => void;
  /** Velocidad del giro automático en vueltas por minuto (0 lo para); para previsualizarla. */
  setSpinSpeed: (rpm: number) => void;
}

const Home = forwardRef<SplatViewerRef, SplatViewerProps>(function Home({ showUI = true, src, initialNavigation = 'orbit', framing, quality }, ref) {
  const appRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<SplatViewerHandle | null>(null);
  const viewerWaitersRef = useRef<Array<{ backend: RenderBackend; resolve: (h: SplatViewerHandle) => void }>>([]);
  const activeObjectUrlRef = useRef<string | null>(null);
  const webgpuAvailableRef = useRef(false);
  /** VR was asked for: it needs the WebGL viewer. Android Chrome offers VR on any phone, so just having it is no reason. */
  const vrWantedRef = useRef(false);
  const lastRequestRef = useRef<SceneRequest | null>(null);
  const lastGpuFailureRef = useRef(-Infinity);
  /** The scene to open again after changing viewer. */
  const [reopen, setReopen] = useState<SceneRequest | null>(null);
  /** Changes to mount a new WebGPU viewer. */
  const [gpuViewerKey, setGpuViewerKey] = useState(0);

  const [backend, setBackend] = useState<BackendState>('detecting');
  const [progressiveState, setProgressiveState] = useState<ProgressiveLoadState>({
    percent: 0,
    percentLabel: '0%',
    status: 'idle',
    message: '',
  });
  const [isLoading, setIsLoading] = useState(false);
  const [hasScene, setHasScene] = useState(false);
  const [sceneInfo, setSceneInfo] = useState<SceneInfo | null>(null);
  const [infoVisible, setInfoVisible] = useState(false);
  const [benchmarkInfo, setBenchmarkInfo] = useState<PerformanceBenchmarkInfo | null>(null);
  const [benchmarkVisible, setBenchmarkVisible] = useState(true);
  const [showUploader, setShowUploader] = useState(false);
  const [showConverter, setShowConverter] = useState(false);
  const converter = useSceneConverter();
  const [pointCloudMode, setPointCloudMode] = useState(false);
  const [activeScene, setActiveScene] = useState<string>('');
  const [sceneInParts, setSceneInParts] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileSheetState, setMobileSheetState] = useState<SheetState>('idle');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Phones: the dock's panels open inside the bottom sheet instead of floating over the scene.
  const [mobilePanel, setMobilePanel] = useState<MobilePanel | null>(null);
  // The sheet closed (dragged down, a scene picked, the dock opened): its panel goes with it.
  if (mobilePanel && mobileSheetState === 'idle') setMobilePanel(null);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [navigation, setNavigation] = useState<NavigationSettings>({ mode: 'orbit', speed: 1, gyro: false });
  const navigationRef = useRef(navigation);
  const applyNavigation = useCallback((patch: Partial<NavigationSettings>) => {
    const next = { ...navigationRef.current, ...patch };
    navigationRef.current = next;
    setNavigation(next);
    viewerRef.current?.setNavigation?.(next);
  }, []);
  useImperativeHandle(ref, () => ({
    getFraming: () => viewerRef.current?.getCameraFraming?.() ?? null,
    resetCamera: () => viewerRef.current?.resetCamera(),
    setSpinSpeed: (rpm: number) => viewerRef.current?.setSpinSpeed?.(rpm),
  }), []);
  const [editorView, setEditorView] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isFallbackFullscreen, setIsFallbackFullscreen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [vrSupported, setVrSupported] = useState(false);
  const [isVRActive, setIsVRActive] = useState(false);
  const [vrError, setVrError] = useState<string | null>(null);

  const isMobile = useIsMobile();
  const { theme, toggleTheme } = useTheme();
  const { liquidGlass, toggleLiquidGlass } = useLiquidGlass();
  // The 3D scene background follows the UI theme (palette field colors) until
  // the user flips it from the advanced panel; then it stays as chosen.
  const [sceneBgOverride, setSceneBgOverride] = useState<'light' | 'dark' | null>(null);
  const sceneLight = (sceneBgOverride ?? theme) === 'light';
  const sceneBackground = sceneLight ? '#c8c8cd' : '#000000';

  useEffect(() => {
    const syncFullscreen = () => {
      const active = document.fullscreenElement === appRef.current;
      setIsFullscreen(active);
      if (active) setIsFallbackFullscreen(false);
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;

    if (document.fullscreenElement === app) {
      try {
        await document.exitFullscreen();
      } catch (error) {
        console.error('No se pudo salir de pantalla completa.', error);
      }
      return;
    }

    if (isFallbackFullscreen) {
      setIsFallbackFullscreen(false);
      return;
    }

    if (!document.fullscreenEnabled) {
      setIsFallbackFullscreen(true);
      return;
    }

    try {
      await app.requestFullscreen();
    } catch (error) {
      console.error('No se pudo cambiar el modo de pantalla completa.', error);
      setIsFallbackFullscreen(true);
    }
  }, [isFallbackFullscreen]);

  // ─── Backend selection ─────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    void Promise.all([isWebGPUAvailable(), isImmersiveVRAvailable()]).then(([available, immersiveVR]) => {
      if (cancelled) return;
      webgpuAvailableRef.current = available;
      const forced = forcedBackend();
      const canUseVR = forced !== 'webgpu' && immersiveVR;
      setVrSupported(canUseVR);
      setBackend(forced === 'webgl' || !available ? 'webgl' : 'webgpu');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Opens the scene on screen again, in the viewer it needs now. */
  const reopenScene = useCallback(() => {
    setIsLoading(false); // a load under way went with its viewer
    setReopen(lastRequestRef.current);
  }, []);

  const handleVRSessionChange = useCallback((active: boolean) => {
    setIsVRActive(active);
    if (active) {
      setVrError(null);
    } else if (vrWantedRef.current) {
      vrWantedRef.current = false;
      if (webgpuAvailableRef.current) reopenScene(); // back to the fast viewer
    }
  }, [reopenScene]);

  const handleToggleVR = useCallback(async () => {
    if (viewerRef.current && !viewerRef.current.toggleVR) {
      // Browsers only start VR right after a tap, and the scene takes longer than that to open: a second tap enters.
      vrWantedRef.current = true;
      setVrError('Preparando la escena para VR. Cuando termine de cargar, toca «Entrar en modo VR».');
      reopenScene();
      return;
    }
    vrWantedRef.current = true;
    try {
      await viewerRef.current?.toggleVR?.();
      setVrError(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('No se pudo cambiar el modo VR.', error);
      setVrError(message);
    }
  }, [reopenScene]);

  /** Callback ref: resolves anyone waiting for a viewer of a given backend. */
  const attachViewer = useCallback((handle: SplatViewerHandle | null) => {
    viewerRef.current = handle;
    if (!handle) return;
    const waiters = viewerWaitersRef.current;
    viewerWaitersRef.current = waiters.filter((w) => {
      if (w.backend !== handle.backend) return true;
      // Let the viewer's mount effect run before it is used.
      requestAnimationFrame(() => w.resolve(handle));
      return false;
    });
  }, []);

  const getViewer = useCallback((wanted: RenderBackend): Promise<SplatViewerHandle> => {
    const current = viewerRef.current;
    if (current?.backend === wanted) return Promise.resolve(current);
    return new Promise((resolve) => {
      viewerWaitersRef.current.push({ backend: wanted, resolve });
      setBackend(wanted);
    });
  }, []);

  const handleWebGPUUnsupported = useCallback((error: Error) => {
    console.warn('WebGPU no disponible, usando WebGL:', error);
    webgpuAvailableRef.current = false;
    setBackend('webgl');
    reopenScene();
  }, [reopenScene]);

  const handleGpuFailure = useCallback((error: Error) => {
    console.warn('Falló la GPU:', error);
    const again = performance.now() - lastGpuFailureRef.current < GPU_RETRY_MS;
    lastGpuFailureRef.current = performance.now();
    if (again) {
      handleWebGPUUnsupported(error);
      return;
    }
    setGpuViewerKey((key) => key + 1);
    reopenScene();
  }, [handleWebGPUUnsupported, reopenScene]);

  const revokeActiveObjectUrl = useCallback(() => {
    if (!activeObjectUrlRef.current) return;
    URL.revokeObjectURL(activeObjectUrlRef.current);
    activeObjectUrlRef.current = null;
  }, []);

  // ─── Metrics ───────────────────────────────────────────────────────────────
  const updateSceneInfo = useCallback(() => {
    const stats: ViewerStats | null = viewerRef.current?.getStats() ?? null;
    if (!stats) return;

    // WebGPU's count is exact (0 = nothing in view); GaussianSplats3D reports 0 until its first sort.
    const activeSplats = stats.backend === 'webgpu' || stats.renderCount > 0 ? stats.renderCount : stats.splatCount;
    const canvasPixels = stats.renderWidth && stats.renderHeight ? stats.renderWidth * stats.renderHeight : null;
    // WebGPU reports its exact buffer sizes; add color target + swapchain (≈8 B/px).
    const estimatedVramMB = stats.gpuBufferMB !== null
      ? Math.round((stats.gpuBufferMB + ((canvasPixels ?? 0) * 8) / 1048576) * 10) / 10
      : estimateGaussianSplatVramMB({ totalSplats: stats.splatCount, activeSplats, canvasPixels });

    setSceneInfo({
      splatCount: stats.splatCount,
      splatRenderCount: stats.renderCount,
      lodCulled: stats.lodCulled,
      fps: stats.fps,
      cameraPosition: fmt3(stats.cameraPosition),
      cameraLookAt: fmt3(stats.cameraTarget),
      cameraUp: fmt3(stats.cameraUp),
      sortTime: stats.sortTimeMs,
      splatScale: stats.splatScale,
      pointCloudMode: stats.pointCloudMode,
      backend: stats.backend,
    });

    setBenchmarkInfo({
      fps: stats.fps,
      estimatedVramMB,
      jsHeapMB: readJSHeapMB(),
      totalSplats: stats.splatCount,
      activeSplats,
      offscreenCulled: stats.offscreenCulled,
      occlusionCulled: stats.occlusionCulled,
      undergroundCulled: stats.undergroundCulled,
      lodCulled: stats.lodCulled,
      noiseCulled: stats.noiseCulled,
      gpuMs: stats.gpuMs,
      drawCalls: stats.drawCalls,
      sortTimeMs: stats.sortTimeMs,
      devicePixelRatio: window.devicePixelRatio || 1,
      renderPixelRatio: stats.renderPixelRatio,
      renderSize: stats.renderWidth ? `${stats.renderWidth}x${stats.renderHeight}` : 'N/A',
      webgl2: hasWebGL2(),
      webgpu: webgpuAvailableRef.current,
      backend: stats.backend,
      score: scoreBenchmark({
        fps: stats.fps,
        estimatedVramMB,
        activeSplats,
        drawCalls: stats.drawCalls,
        renderPixelRatio: stats.renderPixelRatio,
      }),
    });
  }, []);

  // Metric polling only runs when a scene is loaded and a panel is visible.
  const panelsVisible = infoVisible || benchmarkVisible || mobilePanel === 'info' || mobilePanel === 'benchmark';
  useEffect(() => {
    if (!hasScene || !panelsVisible) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the stats of the viewer, outside React
    updateSceneInfo();
    const interval = setInterval(updateSceneInfo, 250);
    return () => clearInterval(interval);
  }, [hasScene, panelsVisible, updateSceneInfo]);

  useEffect(() => revokeActiveObjectUrl, [revokeActiveObjectUrl]);

  // ─── Loading callbacks ─────────────────────────────────────────────────────
  const handleProgress = useCallback((percent: number, percentLabel: string, status: number) => {
    let stateStatus: ProgressiveLoadState['status'] = 'downloading';
    let message = `Descargando: ${percentLabel}`;

    if (status === 1) {
      stateStatus = 'processing';
      message = 'Procesando splats...';
    } else if (status === 2) {
      stateStatus = 'done';
      message = '¡Listo!';
    }
    if (percent >= 100 && status === 0) {
      message = 'Descarga completa';
    }

    setProgressiveState({ percent, percentLabel, status: stateStatus, message });
  }, []);

  const handleLoadStart = useCallback(() => {
    setIsLoading(true);
    setHasScene(true);
    setProgressiveState({ percent: 0, percentLabel: '0%', status: 'downloading', message: 'Iniciando descarga...' });
  }, []);

  const handleLoadComplete = useCallback(() => {
    setIsLoading(false);
    setHasScene(true);
    setProgressiveState({ percent: 100, percentLabel: '100%', status: 'done', message: 'Escena cargada' });
    setTimeout(() => {
      setProgressiveState((prev) => (prev.status === 'done' ? { ...prev, status: 'idle', message: '' } : prev));
    }, 2000);
  }, []);

  const handleError = useCallback((error: Error) => {
    console.error('Load error:', error);
    setIsLoading(false);
    setActiveScene('');
    setBenchmarkInfo(null);
    setProgressiveState({
      percent: 0,
      percentLabel: '0%',
      status: 'error',
      message: error.message || 'No se pudo cargar la escena',
    });
  }, []);

  // Encuadre y calidad del visor incrustado: se leen al cargar. Este efecto va antes que el que carga `src`.
  const lodQuality = quality ?? (showUI ? undefined : 'high');
  const framingRef = useRef(framing);
  const lodQualityRef = useRef<LodQuality | undefined>(lodQuality);
  useEffect(() => {
    framingRef.current = framing;
    lodQualityRef.current = lodQuality;
  }, [framing, lodQuality]);

  /** No scene can be opened now. WebGPU drops the one it is loading for the next; WebGL has to finish it. */
  const busy = backend === 'detecting' || (isLoading && backend !== 'webgpu');

  const loadScene = useCallback(async (url: string, options?: SceneRequest['options'], nameHint = url) => {
    if (busy || (isLoading && lastRequestRef.current?.url === url)) return;
    if (lastRequestRef.current?.url !== url) {
      vrWantedRef.current = false; // asked for with the previous scene
      setVrError(null);
    }
    lastRequestRef.current = { url, options, nameHint };
    setSceneInParts(resolveFormat(options?.format, nameHint) === 'lods');

    // The WebGPU renderer handles .splat, .spz and .lods; other formats use the WebGL fallback.
    const format = resolveFormat(options?.format, nameHint);
    const wanted: RenderBackend =
      webgpuAvailableRef.current && forcedBackend() !== 'webgl' && format !== 'ply' && format !== 'ksplat'
        // VR needs the WebGL viewer, which cannot read scenes in parts.
        && (!vrWantedRef.current || format === 'lods')
        ? 'webgpu'
        : 'webgl';

    try {
      const previous = viewerRef.current;
      if (previous && previous.getSceneCount() > 0) {
        await previous.removeSplatScene(0);
      }
    } catch (e) {
      console.error('Error removing previous scene:', e);
    }
    // The previous local file: a .lods keeps reading its file while it is on screen, so it is only released here.
    if (activeObjectUrlRef.current !== url) revokeActiveObjectUrl();
    setHasScene(false);
    setSceneInfo(null);
    setBenchmarkInfo(null);
    setActiveScene(url);

    try {
      const viewer = await getViewer(wanted);
      // Frame the camera first: the viewer's cinematic entrance (an orbit) starts from here.
      applyNavigation({ mode: 'orbit' });
      viewer.resetCamera();
      viewer.setEditorViewVisible(editorView);
      if (lodQualityRef.current) viewer.setLodQuality(lodQualityRef.current);
      await viewer.addSplatScene(url, {
        framing: options?.framing,
        splatAlphaRemovalThreshold: options?.splatAlphaRemovalThreshold ?? DEFAULT_ALPHA_THRESHOLD,
        progressiveLoad: options?.progressiveLoad ?? true,
        position: options?.position,
        rotation: options?.rotation,
        scale: options?.scale,
        format,
      });
      // GaussianSplats3D only accepts these once a scene exists.
      if (pointCloudMode) viewer.setPointCloudMode(true);
    } catch (e) {
      handleError(e instanceof Error ? e : new Error(String(e)));
    }
  }, [applyNavigation, busy, editorView, getViewer, handleError, isLoading, pointCloudMode, revokeActiveObjectUrl]);

  useEffect(() => {
    if (!reopen || isLoading || backend === 'detecting') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- done once per request
    setReopen(null);
    void loadScene(reopen.url, reopen.options, reopen.nameHint);
  }, [reopen, isLoading, backend, loadScene]);

  const handleLoadFile = useCallback(async (file: File, options: LoadOptions) => {
    if (busy) return;
    revokeActiveObjectUrl();
    const url = URL.createObjectURL(file);
    activeObjectUrlRef.current = url;
    setShowUploader(false);
    setMobileSheetState('idle');
    await loadScene(url, options, file.name);
  }, [busy, loadScene, revokeActiveObjectUrl]);

  const handleLoadURL = useCallback(async (url: string, options: LoadOptions) => {
    setShowUploader(false);
    setMobileSheetState('idle');
    await loadScene(url, options);
  }, [loadScene]);

  const handleRemoveScene = useCallback(async () => {
    if (!viewerRef.current) return;
    lastRequestRef.current = null;
    await viewerRef.current.removeSplatScene(0);
    setHasScene(false);
    setIsLoading(false);
    setSceneInfo(null);
    setBenchmarkInfo(null);
    setProgressiveState((prev) => ({ ...prev, status: 'idle', message: '' }));
    revokeActiveObjectUrl();
    setActiveScene('');
  }, [revokeActiveObjectUrl]);

  const handleTogglePointCloud = useCallback(() => {
    const next = !pointCloudMode;
    setPointCloudMode(next);
    viewerRef.current?.setPointCloudMode(next);
  }, [pointCloudMode]);

  const handleResetCamera = useCallback(() => {
    applyNavigation({ mode: 'orbit' });
    viewerRef.current?.resetCamera();
  }, [applyNavigation]);

  const autoLoadedRef = useRef<string | null>(null);
  useEffect(() => {
    // Mientras otra escena carga, espera: loadScene descarta cargas solapadas y este `src` se perdería.
    if (!src || backend === 'detecting' || isLoading || autoLoadedRef.current === src) return;
    autoLoadedRef.current = src;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the load `src` asks for
    void loadScene(src, { progressiveLoad: true, framing: framingRef.current ?? undefined }).then(() => {
      // First-person modes probe the ground, so they wait for the whole scene.
      if (initialNavigation === 'orbit' || autoLoadedRef.current !== src) return;
      applyNavigation({ mode: initialNavigation });
      // Interior con encuadre guardado: exactamente donde se dejó, sin buscar el suelo.
      const f = framingRef.current;
      if (f?.eye) viewerRef.current?.standAt?.(f.eye, f.target);
    });
  }, [src, backend, isLoading, loadScene, initialNavigation, applyNavigation]);

  // On phones the open sheet and the expanded dock overlap: opening one closes the other.
  const handleSheetStateChange = useCallback((state: SheetState) => {
    setMobileSheetState(state);
    if (state !== 'idle') setToolsOpen(false);
  }, []);

  const openMobilePanel = useCallback((panel: MobilePanel) => {
    setMobilePanel(panel);
    handleSheetStateChange('half'); // fits the panel's height, up to 85 % (then it scrolls)
  }, [handleSheetStateChange]);

  // The panel's back arrow: back to the scene, where the user opened it from.
  const closeMobilePanel = useCallback(() => {
    setMobilePanel(null);
    setMobileSheetState('idle');
  }, []);

  const handleDemoSelect = useCallback(async (sceneName: string) => {
    const scene = DEMO_SCENES.find((s) => s.name === sceneName);
    if (!scene) return;
    if (isMobile) setMobileSheetState('idle');
    await loadScene(scene.url, {
      progressiveLoad: true,
      splatAlphaRemovalThreshold: DEFAULT_ALPHA_THRESHOLD,
      format: scene.format,
    });
  }, [loadScene, isMobile]);

  // ─── Keyboard shortcuts for camera views (SuperSplat-style) ────────────────
  useEffect(() => {
    const viewByKey: Record<string, CameraView> = {
      '1': 'front',
      '2': 'back',
      '3': 'left',
      '4': 'right',
      '5': 'top',
      '6': 'bottom',
      '0': 'reset',
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'KeyV' && viewerRef.current?.setNavigation) {
        const i = NAVIGATION_CYCLE.indexOf(navigationRef.current.mode);
        applyNavigation({ mode: NAVIGATION_CYCLE[(i + 1) % NAVIGATION_CYCLE.length] });
        return;
      }
      const view = viewByKey[e.key];
      if (view) viewerRef.current?.setCameraView(view);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyNavigation]);

  // Straight to the DOM (index.css): the panels lose their blur while the view moves, with no React render.
  const handleMotion = useCallback((moving: boolean) => {
    appRef.current?.toggleAttribute('data-moving', moving);
  }, []);

  const viewerProps = {
    onMotion: handleMotion,
    onProgress: handleProgress,
    onLoadStart: handleLoadStart,
    onLoadComplete: handleLoadComplete,
    onError: handleError,
    background: sceneBackground,
    theme,
  };

  const sceneConverter = (
    <SceneConverter
      state={converter.state}
      onConvert={converter.convert}
      onReset={converter.reset}
      onView={backend === 'webgpu' ? (file) => {
        setShowConverter(false);
        void handleLoadFile(file, DEFAULT_LOAD_OPTIONS);
      } : null}
    />
  );

  const toggleSceneBackground = () => setSceneBgOverride(sceneLight ? 'dark' : 'light');

  // What each dock panel shows inside the phone's bottom sheet.
  const mobilePanels: Record<MobilePanel, { title: string; content: React.ReactNode }> = {
    info: { title: 'Escena', content: <InfoPanel info={sceneInfo} visible onToggle={closeMobilePanel} embedded /> },
    navigation: {
      title: 'Navegación',
      content: <NavigationPanel settings={navigation} onChange={applyNavigation} onClose={closeMobilePanel} embedded />,
    },
    advanced: {
      title: 'Controles avanzados',
      content: (
        <AdvancedControlsPanel
          viewerRef={viewerRef}
          visible
          onClose={closeMobilePanel}
          sceneLight={sceneLight}
          onToggleSceneBackground={toggleSceneBackground}
          liquidGlass={liquidGlass}
          onToggleLiquidGlass={toggleLiquidGlass}
          embedded
        />
      ),
    },
    benchmark: { title: 'Rendimiento', content: <BenchmarkDetails info={benchmarkInfo} embedded /> },
    convert: { title: 'Convertir a .lods', content: sceneConverter },
  };

  const viewerToolSections: SplatViewerToolbarSection[] = [
    [
      {
        id: 'theme',
        label: theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro',
        title: theme === 'dark' ? 'Modo claro' : 'Modo oscuro',
        icon: theme === 'dark' ? <Sun strokeWidth={1.5} /> : <Moon strokeWidth={1.5} />,
        onSelect: toggleTheme,
      },
      {
        id: 'fullscreen',
        label: isFullscreen || isFallbackFullscreen ? 'Salir de pantalla completa' : 'Poner en pantalla completa',
        icon: isFullscreen || isFallbackFullscreen ? <Minimize /> : <Maximize />,
        pressed: isFullscreen || isFallbackFullscreen,
        onSelect: () => { void handleToggleFullscreen(); },
      },
      ...(vrSupported && hasScene && !sceneInParts
        ? [{
            id: 'vr',
            label: isVRActive ? 'Salir del modo VR' : backend === 'webgl' ? 'Entrar en modo VR' : 'Preparar modo VR',
            icon: <Glasses />,
            pressed: isVRActive,
            onSelect: () => { void handleToggleVR(); },
          }]
        : []),
      {
        id: 'reset-camera',
        label: 'Enfocar escena',
        title: 'Enfocar escena (0)',
        icon: <Crosshair />,
        onSelect: handleResetCamera,
      },
      {
        id: 'point-cloud',
        label: 'Alternar modo puntos',
        title: pointCloudMode ? 'Modo splats' : 'Modo puntos',
        icon: pointCloudMode ? <Eye /> : <EyeOff />,
        pressed: pointCloudMode,
        onSelect: handleTogglePointCloud,
      },
      {
        id: 'advanced',
        label: 'Controles avanzados',
        icon: <SlidersHorizontal />,
        pressed: advancedOpen,
        onSelect: () => (isMobile ? openMobilePanel('advanced') : setAdvancedOpen((value) => !value)),
      },
      ...(backend !== 'detecting'
        ? [{
            id: 'editor-view',
            label: 'Modo editor',
            title: 'Vista editor: cámara, frustum y minimapa (clic para navegar)',
            icon: <Camera />,
            pressed: editorView,
            onSelect: () => {
              const next = !editorView;
              setEditorView(next);
              viewerRef.current?.setEditorViewVisible(next);
            },
          }]
        : []),
    ],
    [
      ...(backend === 'webgpu'
        ? [{
            id: 'navigation',
            label: 'Navegación',
            title: 'Navegación (V cambia de modo)',
            icon: <Compass />,
            pressed: navigationOpen,
            onSelect: () => {
              if (isMobile) {
                openMobilePanel('navigation');
                return;
              }
              const next = !navigationOpen;
              setNavigationOpen(next);
              if (next) {
                setBenchmarkVisible(false);
                setInfoVisible(false);
              }
            },
          }]
        : []),
      {
        id: 'performance',
        label: 'Rendimiento',
        icon: <Activity />,
        pressed: benchmarkVisible,
        onSelect: () => {
          const next = !benchmarkVisible;
          setBenchmarkVisible(next);
          if (next) {
            setInfoVisible(false);
            setNavigationOpen(false);
          }
        },
      },
      {
        id: 'info',
        label: 'Información de la escena',
        title: 'Información',
        icon: <Info />,
        pressed: infoVisible,
        onSelect: () => {
          if (isMobile) {
            openMobilePanel('info');
            return;
          }
          const next = !infoVisible;
          setInfoVisible(next);
          if (next) {
            setBenchmarkVisible(false);
            setNavigationOpen(false);
          }
        },
      },
      {
        id: 'convert',
        label: 'Convertir una escena a .lods',
        title: 'Convertir a .lods',
        icon: <Layers />,
        onSelect: () => (isMobile ? openMobilePanel('convert') : setShowConverter(true)),
      },
    ],
    ...(hasScene
      ? [[{
          id: 'remove-scene',
          label: 'Eliminar escena',
          icon: <Trash2 />,
          destructive: true,
          onSelect: () => { void handleRemoveScene(); },
        }]]
      : []),
  ];

  return (
    <div ref={appRef} className={`msv${isFallbackFullscreen ? ' msv--fullscreen-fallback' : ''}`} data-theme={theme} data-glisse-refraction={liquidGlass ? 'on' : 'off'}>

      {showUI && (
        <>
          {/* ── Sidebar (desktop) ── */}
          {!isMobile && (
            <Sidebar
              models={DEMO_SCENES}
              activeId={activeScene}
              onSelectModel={handleDemoSelect}
              onUpload={() => setShowUploader(true)}
              isOpen={sidebarOpen}
              setIsOpen={setSidebarOpen}
            />
          )}

          {/* ── Sidebar Mobile Sheet: scenes, uploader and dock panels ── */}
          {isMobile && (
            <SidebarMobileSheet
              sheetState={mobileSheetState}
              onSheetStateChange={handleSheetStateChange}
              models={DEMO_SCENES}
              activeId={activeScene}
              onSelectModel={handleDemoSelect}
              uploader={<SceneUploader onLoadFile={handleLoadFile} onLoadURL={handleLoadURL} isLoading={busy} />}
              panel={mobilePanel ? mobilePanels[mobilePanel] : null}
              onPanelClose={closeMobilePanel}
              searchPlaceholder="Buscar escenas…"
            />
          )}

          {/* ── Uploader Dialog ── */}
          <Dialog open={showUploader} onOpenChange={setShowUploader}>
            <DialogContent className="glass glass-strong panel isolate !rounded-[var(--ui-panel-radius)] text-[color:var(--lg-foreground)] max-w-2xl max-h-[90vh] overflow-y-auto p-6">
              <DialogHeader>
                <DialogTitle className="text-[color:var(--lg-foreground)] font-semibold tracking-tight">Cargar escena</DialogTitle>
              </DialogHeader>
              <SceneUploader onLoadFile={handleLoadFile} onLoadURL={handleLoadURL} isLoading={busy} />
            </DialogContent>
          </Dialog>

          {/* ── Converter Dialog ── */}
          <Dialog open={showConverter} onOpenChange={setShowConverter}>
            <DialogContent aria-describedby={undefined} className="glass glass-strong panel isolate !rounded-[var(--ui-panel-radius)] text-[color:var(--lg-foreground)] max-w-2xl max-h-[90vh] overflow-y-auto p-6">
              <DialogHeader>
                <DialogTitle className="text-[color:var(--lg-foreground)] font-semibold tracking-tight">Convertir a .lods</DialogTitle>
              </DialogHeader>
              {sceneConverter}
            </DialogContent>
          </Dialog>
        </>
      )}

      {/* ── Main Viewer ── */}
      <main className="absolute inset-0">
        {backend === 'webgpu' && (
          <WebGPUSplatViewer
            key={gpuViewerKey}
            ref={attachViewer}
            {...viewerProps}
            onUnsupported={handleWebGPUUnsupported}
            onGpuFailure={handleGpuFailure}
          />
        )}
        {backend === 'webgl' && (
          <Suspense fallback={null}>
            <GaussianSplatViewer
              ref={attachViewer}
              {...viewerProps}
              enableVR={vrSupported}
              onVRSessionChange={handleVRSessionChange}
            />
          </Suspense>
        )}

        <ProgressiveLoader state={progressiveState} compact={!showUI} />
        {showUI && (
          <>
            <InfoPanel info={sceneInfo} visible={infoVisible} onToggle={() => setInfoVisible((v) => !v)} />
            {navigationOpen && backend === 'webgpu' && (
              <NavigationPanel settings={navigation} onChange={applyNavigation} onClose={() => setNavigationOpen(false)} />
            )}
            <PerformanceBenchmarkPanel
              info={benchmarkInfo}
              visible={benchmarkVisible}
              onExpand={isMobile ? () => openMobilePanel('benchmark') : undefined}
            />
          </>
        )}
      </main>

      {showUI && (
        <>
          <SplatViewerToolbar
            id="viewer-tools"
            panelId="viewer-tools-panel"
            aria-label="Herramientas del visor"
            className="absolute top-4 right-4 md:top-6 md:right-6 z-[25000] isolate"
            direction="down"
            open={toolsOpen}
            onOpenChange={(open) => {
              if (open) setMobileSheetState('idle');
              setToolsOpen(open);
            }}
            openIcon={<Menu />}
            closeIcon={<X />}
            openLabel="Mostrar herramientas"
            closeLabel="Cerrar herramientas"
            items={viewerToolSections}
          />
          {vrError && (
            <div
              role="alert"
              className="absolute bottom-4 left-4 right-20 z-[25000] glass rounded-xl px-4 py-3 text-xs text-[color:var(--lg-foreground)]"
            >
              {vrError}
            </div>
          )}

          {/* ── Editor view frame: matches the GPU picture-in-picture rect (EDITOR_VIEW). Phones: bottom left, above
              the search pill and clear of the dock; desktop: bottom right ── */}
          {editorView && (
            <div className="absolute bottom-[94px] left-4 w-[30%] h-[30%] min-w-[120px] min-h-[120px] pointer-events-none border border-[color:var(--lg-fill)] rounded-[4px] z-[200] md:bottom-3 md:left-auto md:right-3">
              <span className="absolute -top-8 left-0 glass rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[color:var(--lg-fill)] whitespace-nowrap md:left-auto md:right-0">
                Vista editor
                {/* The how-to fits beside a desktop frame; on a phone it would run under the dock */}
                {backend === 'webgpu' && <span className="hidden md:inline"> · arrastra para girar · clic para ir</span>}
              </span>
            </div>
          )}

          <AdvancedControlsPanel
            viewerRef={viewerRef}
            visible={advancedOpen}
            onClose={() => setAdvancedOpen(false)}
            sceneLight={sceneLight}
            onToggleSceneBackground={toggleSceneBackground}
            liquidGlass={liquidGlass}
            onToggleLiquidGlass={toggleLiquidGlass}
          />
        </>
      )}
    </div>
  );
});

export default Home;
