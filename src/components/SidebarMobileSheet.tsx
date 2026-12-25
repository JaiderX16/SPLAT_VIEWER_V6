import React, {
  useState,
  useRef,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
} from 'react';
import { Search, ArrowLeft, X, Upload } from 'lucide-react';
import { Button, Glass, SearchField } from 'glisse';
import { type SceneModelItem } from './Sidebar';

export type SheetState = 'idle' | 'half' | 'full';

// ============================================================================
// CONSTANTES
// ============================================================================

const IDLE_HEIGHT = 56;
// Solo dos tamaños abierta: media (45 % de la pantalla) y grande (80 %, pegada al borde inferior, sin redondeo abajo).
const HALF_RATIO = 0.45;
const FULL_RATIO = 0.8;
const IDLE_MAX_WIDTH = 320;
const HALF_WIDTH_RATIO = 0.94;
const SHEET_HEADER_BUTTON_SIZE = 44;
const SHEET_HEADER_INSET = 16;
const SHEET_CORNER_RADIUS = SHEET_HEADER_BUTTON_SIZE / 2 + SHEET_HEADER_INSET;

// ============================================================================
// HOOKS
// ============================================================================

interface WindowSize {
  w: number;
  h: number;
}

/** Escucha cambios de tamaño de ventana con throttle via RAF */
function useWindowSize(): WindowSize {
  const [size, setSize] = useState<WindowSize>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? window.innerHeight : 844,
  }));

  useEffect(() => {
    let rafId: number | null = null;
    const onResize = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() =>
        setSize({ w: window.innerWidth, h: window.innerHeight })
      );
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  return size;
}

interface SnapHeights {
  idle: number;
  half: number;
  full: number;
}

/** Calcula las alturas de snap en función de la altura de pantalla */
function useSnapHeights(screenH: number): SnapHeights {
  return useMemo(
    () => ({
      idle: IDLE_HEIGHT,
      half: Math.round(screenH * HALF_RATIO),
      full: Math.round(screenH * FULL_RATIO),
    }),
    [screenH]
  );
}

// ============================================================================
// HELPERS
// ============================================================================

/** Interpola linealmente entre a y b con factor t ∈ [0,1] */
const lerp = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

interface SheetGeometry {
  width: number;
  bottom: number;
  radTop: number;
  radBottom: number;
}

/** Calcula geometría del sheet a partir de la altura actual */
function computeSheetGeometry(currentH: number, snapHeights: SnapHeights, screenW: number): SheetGeometry {
  const { idle: idleH, half: halfH, full: fullH } = snapHeights;

  const idleW = Math.min(IDLE_MAX_WIDTH, Math.max(0, screenW - 48));
  const halfW = screenW * HALF_WIDTH_RATIO;
  const fullW = screenW;

  let width: number;
  let radTop: number;
  let radBottom: number;
  let bottom: number;

  if (currentH <= idleH) {
    width = idleW;
    radTop = SHEET_CORNER_RADIUS;
    radBottom = SHEET_CORNER_RADIUS;
    bottom = 22;
  } else if (currentH <= halfH) {
    const t = (currentH - idleH) / (halfH - idleH);
    width = lerp(idleW, halfW, t);
    radTop = SHEET_CORNER_RADIUS;
    radBottom = SHEET_CORNER_RADIUS;
    bottom = lerp(22, (screenW - halfW) / 2, t);
  } else {
    const t = (currentH - halfH) / (fullH - halfH);
    width = lerp(halfW, fullW, t);
    radTop = SHEET_CORNER_RADIUS;
    radBottom = lerp(SHEET_CORNER_RADIUS, 0, t); // reaches the screen's bottom edge: square corners there
    bottom = lerp((screenW - halfW) / 2, 0, t);
  }

  return { width, bottom, radTop, radBottom };
}

/** Determina el estado de snap más cercano dada la altura de arrastre */
function resolveSnapState(currentH: number, snapHeights: SnapHeights): SheetState {
  const { idle, half, full } = snapHeights;
  if (currentH < (idle + half) / 2) return 'idle';
  if (currentH > (half + full) / 2) return 'full';
  return 'half';
}

// ============================================================================
// SUB-COMPONENTES
// ============================================================================

const ClearButton = ({ onClear }: { onClear: (e: React.MouseEvent) => void }) => (
  <button
    type="button"
    aria-label="Limpiar búsqueda"
    onClick={onClear}
    className="p-1 rounded-full hover:bg-[color:var(--lg-hover)] text-[color:var(--lg-muted)] transition-colors"
  >
    <X size={16} />
  </button>
);

interface SearchBarProps {
  isExpanded: boolean;
  placeholder: string;
  onExpand: () => void;
  onCollapse: () => void;
  value: string;
  onChange: (value: string) => void;
}

const SearchBar = ({
  isExpanded,
  placeholder,
  onExpand,
  onCollapse,
  value,
  onChange,
}: SearchBarProps) => {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleContainerClick = useCallback(() => {
    if (!isExpanded) onExpand();
  }, [isExpanded, onExpand]);

  const handleBackClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isExpanded) onCollapse();
    },
    [isExpanded, onCollapse]
  );

  const handleClear = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onChange('');
      inputRef.current?.focus();
    },
    [onChange]
  );

  return (
    <div
      className={`shrink-0 transition-all duration-700 ${
        isExpanded ? 'px-4' : 'px-0 py-0'
      }`}
    >
      {isExpanded ? (
        <SearchField
          ref={inputRef}
          size="lg"
          placeholder={placeholder}
          value={value}
          onValueChange={onChange}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={placeholder}
          icon={
            <button
              type="button"
              aria-label="Cerrar búsqueda"
              title="Cerrar búsqueda"
              onClick={handleBackClick}
              className="grid h-5 w-5 place-items-center text-[color:var(--lg-muted)]"
            >
              <ArrowLeft size={20} />
            </button>
          }
          trailing={
            value ? (
              <ClearButton onClear={handleClear} />
            ) : (
              <Search size={18} className="text-[color:var(--lg-muted)]" aria-hidden />
            )
          }
          clearable={false}
          className="w-full max-w-none rounded-full bg-[color:var(--lg-field-glass)]"
        />
      ) : (
        <div
          role="button"
          aria-label="Abrir búsqueda"
          tabIndex={0}
          onClick={handleContainerClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') onExpand();
          }}
          className="flex h-14 cursor-pointer items-center overflow-hidden rounded-full bg-transparent px-6 transition-all duration-700"
        >
          <Search size={22} className="shrink-0 text-[color:var(--lg-muted)]" aria-hidden />
          <span className="ml-3 truncate text-[16px] text-[color:var(--lg-muted)]">
            {placeholder}
          </span>
        </div>
      )}
    </div>
  );
};

interface DragHandleProps {
  isVisible: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
}

const DragHandle = ({ isVisible, onPointerDown, onPointerMove, onPointerUp }: DragHandleProps) => (
  <div
    role="separator"
    aria-hidden="true"
    className={`w-full flex items-center justify-center cursor-grab active:cursor-grabbing shrink-0 touch-none transition-all duration-300 ${
      // 16px, the same as the bottom margin: the grabber sits in the gap above the search pill
      isVisible ? 'h-4 opacity-100' : 'h-0 opacity-0 pointer-events-none'
    }`}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={onPointerUp}
  >
    <div className="w-12 h-[5px] bg-[color:var(--lg-rail)] rounded-full pointer-events-none" />
  </div>
);

/** Elemento de modelo individual en la lista */
interface ModelItemProps {
  model: SceneModelItem;
  index: number;
  isActive: boolean;
  onSelect: (name: string) => void;
}

const ModelItem = ({ model, index, isActive, onSelect }: ModelItemProps) => {
  const num = String(index + 1).padStart(2, '0');
  return (
    <button
      onClick={() => onSelect(model.name)}
      className={`
        w-full flex items-center gap-3 px-3 py-3 rounded-2xl transition-all duration-200 text-left
        ${isActive
          ? 'bg-[color:var(--lg-selection)] border border-[color:var(--lg-edge)]'
          : 'hover:bg-[color:var(--lg-hover)] border border-transparent'
        }
      `}
    >
      <div
        className={`
          w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold
          ${isActive ? 'bg-[color:var(--lg-within-active)] text-[color:var(--lg-foreground)]' : 'bg-[color:var(--lg-within)] text-[color:var(--lg-muted)]'}
        `}
      >
        {num}
      </div>
      <div className="flex-1 min-w-0">
        <div
          className={`text-sm font-medium truncate ${isActive ? 'text-[color:var(--lg-foreground)]' : 'text-[color:var(--lg-muted)]'}`}
        >
          {model.name}
        </div>
        <div className="text-[10px] text-[color:var(--lg-muted)] font-medium uppercase tracking-wider mt-0.5">
          Splat
        </div>
      </div>
      <div
        className={`
          w-1.5 h-1.5 rounded-full
          ${isActive ? 'bg-[color:var(--lg-fill)]' : 'bg-[color:var(--lg-within)]'}
        `}
      />
    </button>
  );
};

// ============================================================================
// COMPONENTE PRINCIPAL
// ============================================================================

export interface SidebarMobileSheetProps {
  sheetState: SheetState;
  onSheetStateChange: (state: SheetState) => void;
  models?: SceneModelItem[];
  activeId?: string;
  onSelectModel?: (name: string) => void;
  /** Scene uploader shown inside the sheet, in place of the list, after "Cargar escena". */
  uploader?: React.ReactNode;
  /** A panel opened from the dock (scene info, navigation…), shown in place of the list: nothing floats over the scene. */
  panel?: { title: string; content: React.ReactNode } | null;
  /** The panel's back button. */
  onPanelClose?: () => void;
  searchPlaceholder?: string;
  className?: string;
}

const SidebarMobileSheet = ({
  sheetState,
  onSheetStateChange,
  models = [],
  activeId,
  onSelectModel,
  uploader,
  panel,
  onPanelClose,
  searchPlaceholder = 'Buscar escenas…',
  className = '',
}: SidebarMobileSheetProps) => {
  const { w: screenW, h: screenH } = useWindowSize();
  const isMobile = screenW < 768;

  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [uploading, setUploading] = useState(false);
  // Back to the list whenever the sheet closes, however it was closed.
  if (uploading && sheetState === 'idle') setUploading(false);

  const isDragging = useRef(false);
  const startYRef = useRef(0);
  const startHeightRef = useRef(0);
  // Latest drag height for pointer-up (the state can lag a move behind).
  const dragHeightRef = useRef<number | null>(null);

  const snapHeights = useSnapHeights(screenH);

  // What the sheet shows: the scene list, the uploader, or a panel from the dock.
  const view = panel ? `panel:${panel.title}` : uploading ? 'upload' : 'list';
  const fitted = view !== 'list';

  // The uploader and the panels open at the size nearest to their content (as a drag snaps): a little over the medium
  // size scrolls there instead of leaving the large one half empty. Decided once per view; dragging is the user's call.
  const sheetRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<HTMLDivElement>(null);
  const sizedView = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sheet = sheetRef.current, content = contentRef.current, inner = fitRef.current;
    if (!fitted) sizedView.current = null;
    if (!fitted || !sheet || !content || !inner || sizedView.current === view) return;
    sizedView.current = view;
    // The sheet's own chrome (grabber, header, gap, borders) plus the content's height.
    const needed = sheet.offsetHeight - content.clientHeight + inner.offsetHeight;
    if (sheetState === 'half' && needed > (snapHeights.half + snapHeights.full) / 2) onSheetStateChange('full');
  }, [fitted, view, sheetState, snapHeights.half, snapHeights.full, onSheetStateChange]);

  // Altura final aplicada al sheet
  const currentH = dragHeight !== null ? dragHeight : snapHeights[sheetState];

  // Sin transición mientras arrastra
  const transitionClass =
    dragHeight !== null
      ? ''
      : 'transition-all duration-500 ease-out';

  // Geometría derivada
  const geometry = useMemo(
    () => computeSheetGeometry(currentH, snapHeights, screenW),
    [currentH, snapHeights, screenW]
  );

  const isExpanded = currentH > IDLE_HEIGHT + 4;

  // ── Filtrado memoizado ──────────────────────────────────────────────────────
  const q = busqueda.trim().toLowerCase();

  const filteredModels = useMemo(
    () =>
      q
        ? models.filter((m) => m.name.toLowerCase().includes(q))
        : models,
    [models, q]
  );

  // ── Handlers ────────────────────────────────────────────────────────────────
  const handleExpand = useCallback(
    () => onSheetStateChange('half'),
    [onSheetStateChange]
  );

  const handleCollapse = useCallback(() => {
    onSheetStateChange('idle');
    setBusqueda('');
  }, [onSheetStateChange]);

  const handleModelClick = useCallback(
    (sceneName: string) => {
      onSelectModel?.(sceneName);
      onSheetStateChange('idle');
      setBusqueda('');
    },
    [onSelectModel, onSheetStateChange]
  );

  // ── Drag handlers ───────────────────────────────────────────────────────────
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      isDragging.current = true;
      startYRef.current = e.clientY;
      startHeightRef.current = snapHeights[sheetState];
    },
    [sheetState, snapHeights]
  );

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging.current) return;
    const deltaY = startYRef.current - e.clientY;
    const newH = startHeightRef.current + deltaY;
    const clamped = Math.max(
      IDLE_HEIGHT,
      Math.min(snapHeights.full + 24, newH)
    );
    dragHeightRef.current = clamped;
    setDragHeight(clamped);
  }, [snapHeights.full]);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDragging.current) return;
      isDragging.current = false;
      e.currentTarget.releasePointerCapture(e.pointerId);

      // Outside a state updater: those run while rendering, where updating Home is not allowed.
      const h = dragHeightRef.current;
      dragHeightRef.current = null;
      setDragHeight(null);
      if (h === null) return;
      const nextState = resolveSnapState(h, snapHeights);
      onSheetStateChange(nextState);
      if (nextState === 'idle') setBusqueda('');
    },
    [snapHeights, onSheetStateChange]
  );

  if (!isMobile) return null;

  return (
    <Glass
      ref={sheetRef}
      role="dialog"
      aria-label="Biblioteca de escenas"
      className={`absolute left-1/2 z-[900] flex flex-col pointer-events-auto lg-sheet-glass ${transitionClass} ${className}`}
      style={{
        bottom: `${geometry.bottom}px`,
        height: `${currentH}px`,
        width: `${geometry.width}px`,
        borderTopLeftRadius: `${geometry.radTop}px`,
        borderTopRightRadius: `${geometry.radTop}px`,
        borderBottomLeftRadius: `${geometry.radBottom}px`,
        borderBottomRightRadius: `${geometry.radBottom}px`,
        willChange: 'height, width, border-radius, transform',
        transform: 'translate(-50%, 0px)',
      }}
    >
      {/* Manija */}
      <DragHandle
        isVisible={isExpanded}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      />

      {/* Barra de búsqueda, o título con flecha de vuelta (cargador y paneles) */}
      {fitted ? (
        <div className="shrink-0 px-4">
          {/* Circle and title right on the sheet; equal 44px columns either side keep the title centered */}
          <div className="grid grid-cols-[2.75rem_1fr_2.75rem] items-center">
            <Button
              aria-label={panel ? 'Volver' : 'Volver a las escenas'}
              title={panel ? 'Volver' : 'Volver a las escenas'}
              onClick={panel ? onPanelClose : () => setUploading(false)}
              size="md"
              icon={<ArrowLeft className="h-4 w-4" />}
              className="!h-11 !w-11 !p-0 rounded-full text-[color:var(--lg-muted)]"
            />
            <h2 className="truncate text-center text-[16px] font-semibold text-[color:var(--lg-foreground)]">
              {panel ? panel.title : 'Cargar escena'}
            </h2>
          </div>
        </div>
      ) : (
        <SearchBar
          isExpanded={isExpanded}
          placeholder={searchPlaceholder}
          value={busqueda}
          onChange={setBusqueda}
          onExpand={handleExpand}
          onCollapse={handleCollapse}
        />
      )}

      {/* Contenido – lista de modelos, cargador o panel */}
      <div
        ref={contentRef}
        key={view} // each view starts scrolled to the top
        inert={!isExpanded ? true : undefined}
        className={`flex-1 overflow-y-auto mt-2 px-4 transition-[opacity,transform] duration-300 delay-75
          [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]
          ${
            isExpanded
              ? 'opacity-100 translate-y-0 pointer-events-auto'
              : 'opacity-0 translate-y-4 pointer-events-none'
          }`}
      >
        {fitted ? (
          // 16px under the content, like every other edge of the sheet
          <div ref={fitRef} className="pb-4">{panel ? panel.content : uploader}</div>
        ) : (
          <>
            {/* Header */}
            <div className="mb-3 px-1">
              <span className="text-[10px] font-bold tracking-[0.15em] uppercase text-[color:var(--lg-muted)]">
                Biblioteca de escenas
              </span>
            </div>

            {/* Model list */}
            <div className="space-y-1.5">
              {filteredModels.map((model, index) => (
                <ModelItem
                  key={model.name}
                  model={model}
                  index={index}
                  isActive={activeId === model.url}
                  onSelect={handleModelClick}
                />
              ))}
              {q && filteredModels.length === 0 && (
                <div className="text-center py-8 text-[color:var(--lg-muted)] text-sm">
                  Ninguna escena coincide
                </div>
              )}
            </div>

            {/* Upload button */}
            {uploader && (
              <div className="mt-4 mb-4">
                <Button
                  onClick={() => {
                    setUploading(true);
                    onSheetStateChange('half'); // the uploader (drop zone + URL) fits at half height
                  }}
                  size="lg"
                  icon={<Upload className="w-4 h-4" />}
                  className="w-full !h-11 rounded-full text-xs font-semibold tracking-wider uppercase text-[color:var(--lg-muted)] hover:text-[color:var(--lg-foreground)]"
                >
                  Cargar escena
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Glass>
  );
};

export default SidebarMobileSheet;
