import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ForwardRefExoticComponent,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefAttributes,
} from "react";

import { Glass } from "./glass";
import { cx } from "./internal/cx";

export interface ScenePickerItem {
  id: string;
  name: string;
  /** What kind of scene it is, such as its format: a small line under its name. */
  type?: string;
  description?: string;
}

export interface ScenePickerProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onSelect" | "title"> {
  items: ScenePickerItem[];
  /** The `id` of the scene that's showing. */
  value?: string;
  onSelect?: (item: ScenePickerItem) => void;
  /** Names the picker to those who can't see it. */
  title?: string;
  /** The search field's placeholder, and its name. */
  searchPlaceholder?: string;
  /** Names the capsule it's opened from. */
  triggerLabel?: string;
  /** What it says when no scene matches. */
  emptyMessage?: string;
  /** The heading over the scenes. */
  sectionLabel?: string;
  /** Names the button that closes the search. */
  closeLabel?: string;
  /** Names the button that empties the search field. */
  clearLabel?: string;
  /** What lies under the scenes, such as a button that uploads one. */
  footer?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

type SheetState = "idle" | "half" | "full";

/** The capsule it opens from, and its corners: half that. */
const IDLE_HEIGHT = 56;
const IDLE_RADIUS = IDLE_HEIGHT / 2;
/** Open, its corners are concentric with the search field and the footer's button: 44px, 16px in from its edges. */
const OPEN_RADIUS = 44 / 2 + 16;
const lerp = (from: number, to: number, amount: number): number =>
  from + (to - from) * Math.max(0, Math.min(1, amount));

function SearchIcon(): ReactElement {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
      <circle cx="10.8" cy="10.8" r="6.8" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

function BackIcon(): ReactElement {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
      <path d="M19 12H5m0 0 6.5-6.5M5 12l6.5 6.5" />
    </svg>
  );
}

function ClearIcon(): ReactElement {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
      <path d="m7 7 10 10M17 7 7 17" />
    </svg>
  );
}

interface SearchBarProps {
  expanded: boolean;
  value: string;
  placeholder: string;
  triggerLabel: string;
  closeLabel: string;
  clearLabel: string;
  onChange: (value: string) => void;
  onExpand: () => void;
  onCollapse: () => void;
}

function SearchBar({
  expanded,
  value,
  placeholder,
  triggerLabel,
  closeLabel,
  clearLabel,
  onChange,
  onExpand,
  onCollapse,
}: SearchBarProps): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);
  const controlRef = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(expanded);

  useEffect(() => {
    if (wasExpanded.current === expanded) return;
    wasExpanded.current = expanded;
    (expanded ? inputRef.current : controlRef.current)?.focus({ preventScroll: true });
  }, [expanded]);

  const handleContainerClick = () => {
    if (!expanded) onExpand();
  };

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!expanded && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onExpand();
    }
  };

  const handleClear = () => {
    onChange("");
    inputRef.current?.focus();
  };

  return (
    <div className="lg-scene-picker-search">
      <div
        ref={controlRef}
        className="lg-scene-picker-search-control"
        role={expanded ? undefined : "button"}
        aria-label={expanded ? undefined : triggerLabel}
        aria-expanded={expanded}
        tabIndex={expanded ? undefined : 0}
        onClick={handleContainerClick}
        onKeyDown={handleContainerKeyDown}
      >
        {expanded ? (
          <button
            type="button"
            className="lg-scene-picker-search-back"
            aria-label={closeLabel}
            onClick={onCollapse}
          >
            <BackIcon />
          </button>
        ) : (
          <span className="lg-scene-picker-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
        )}
        <input
          ref={inputRef}
          type="search"
          role="searchbox"
          aria-label={placeholder}
          placeholder={placeholder}
          value={value}
          readOnly={!expanded}
          tabIndex={expanded ? 0 : -1}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
        <div className="lg-scene-picker-search-end">
          {value && expanded ? (
            <button type="button" aria-label={clearLabel} onClick={handleClear}>
              <ClearIcon />
            </button>
          ) : (
            <span className="lg-scene-picker-search-icon" aria-hidden="true">
              <SearchIcon />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

interface DragHandleProps {
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
}

function DragHandle(props: DragHandleProps): ReactElement {
  return (
    <div
      className="lg-scene-picker-drag-handle"
      aria-hidden="true"
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
    >
      <span />
    </div>
  );
}

function getSheetHeight(state: SheetState, containerHeight: number): number {
  if (state === "idle") return IDLE_HEIGHT;
  if (state === "half") {
    const desired = Math.max(260, Math.round(containerHeight * 0.52));
    return Math.max(IDLE_HEIGHT + 1, Math.min(desired, Math.max(IDLE_HEIGHT + 1, containerHeight - 24)));
  }
  const half = getSheetHeight("half", containerHeight);
  const desired = Math.round(containerHeight * 0.82);
  return Math.max(half + 1, Math.min(desired, Math.max(half + 1, containerHeight - 16)));
}

/**
 * A library of scenes that opens out of one capsule of glass: a search field
 * over a list, which a drag on its grabber raises to the whole height or puts
 * away again.
 */
export const ScenePicker: ForwardRefExoticComponent<ScenePickerProps & RefAttributes<HTMLDivElement>> = /* @__PURE__ */ forwardRef<
  HTMLDivElement,
  ScenePickerProps
>(function ScenePicker({
  items,
  value,
  onSelect,
  title = "Scenes",
  searchPlaceholder = "Search scenes…",
  triggerLabel = "Browse scenes…",
  emptyMessage = "No scenes match your search.",
  sectionLabel = "Scene library",
  closeLabel = "Close search",
  clearLabel = "Clear search",
  footer,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  className,
  style,
  ...props
}, forwardedRef) {
  const [ownState, setOwnState] = useState<SheetState>(defaultOpen ? "half" : "idle");
  const [query, setQuery] = useState("");
  const [viewport, setViewport] = useState(() => ({
    width: typeof window === "undefined" ? 390 : window.innerWidth,
    height: typeof window === "undefined" ? 844 : window.innerHeight,
  }));
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(forwardedRef, () => panelRef.current!);
  const startY = useRef(0);
  const startHeight = useRef(IDLE_HEIGHT);
  const liveDragHeight = useRef(IDLE_HEIGHT);

  useEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent instanceof HTMLElement ? panel.offsetParent : null;
    const measure = () => {
      if (parent && parent.clientWidth > 0 && parent.clientHeight > 0) {
        setViewport({ width: parent.clientWidth, height: parent.clientHeight });
      } else {
        setViewport({ width: window.innerWidth, height: window.innerHeight });
      }
    };
    measure();
    if (parent && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(parent);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const isOpen = controlledOpen ?? ownState !== "idle";
  const state: SheetState = isOpen ? (ownState === "full" ? "full" : "half") : "idle";
  const halfHeight = getSheetHeight("half", viewport.height);
  const fullHeight = Math.max(halfHeight + 1, getSheetHeight("full", viewport.height));
  const currentHeight = dragHeight ?? getSheetHeight(state, viewport.height);
  const expanded = currentHeight > IDLE_HEIGHT + 4;

  useEffect(() => {
    if (!isOpen) setQuery("");
  }, [isOpen]);

  const filteredItems = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return items;
    return items.filter((item) =>
      `${item.name} ${item.description ?? ""}`.toLocaleLowerCase().includes(normalizedQuery),
    );
  }, [items, query]);

  const geometry = useMemo(() => {
    const width = Math.max(0, viewport.width);
    const idleWidth = Math.min(320, Math.max(0, width - 32));
    const halfWidth = Math.min(580, Math.max(0, width - 24));
    if (currentHeight <= IDLE_HEIGHT) {
      return {
        width: idleWidth,
        bottom: 16,
        topRadius: IDLE_RADIUS,
        bottomRadius: IDLE_RADIUS,
      };
    }
    if (currentHeight <= halfHeight) {
      const progress = (currentHeight - IDLE_HEIGHT) / (halfHeight - IDLE_HEIGHT);
      return {
        width: lerp(idleWidth, halfWidth, progress),
        bottom: lerp(16, 12, progress),
        topRadius: lerp(IDLE_RADIUS, OPEN_RADIUS, progress),
        bottomRadius: lerp(IDLE_RADIUS, OPEN_RADIUS, progress),
      };
    }
    const progress = (currentHeight - halfHeight) / (fullHeight - halfHeight);
    return {
      width: lerp(halfWidth, width, progress),
      bottom: lerp(12, 0, progress),
      topRadius: OPEN_RADIUS,
      bottomRadius: lerp(OPEN_RADIUS, 0, progress),
    };
  }, [currentHeight, fullHeight, halfHeight, viewport.width]);

  const changeState = (next: SheetState) => {
    const wasOpen = state !== "idle";
    setOwnState(next);
    if (next === "idle") setQuery("");
    if (next === "idle" && wasOpen) onOpenChange?.(false);
    if (next !== "idle" && !wasOpen) onOpenChange?.(true);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    startY.current = event.clientY;
    startHeight.current = getSheetHeight(state, viewport.height);
    liveDragHeight.current = startHeight.current;
    setDragHeight(startHeight.current);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const nextHeight = Math.max(
      IDLE_HEIGHT,
      Math.min(fullHeight, startHeight.current + startY.current - event.clientY),
    );
    liveDragHeight.current = nextHeight;
    setDragHeight(nextHeight);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const height = liveDragHeight.current;
    setDragHeight(null);
    if (height <= (IDLE_HEIGHT + halfHeight) / 2) {
      changeState("idle");
    } else if (height <= (halfHeight + fullHeight) / 2) {
      changeState("half");
    } else {
      changeState("full");
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragHeight(null);
  };

  // Read as a scene is chosen, so that the list below needn't be drawn again for a new one.
  const select = useRef<(item: ScenePickerItem) => void>(() => {});
  useEffect(() => {
    select.current = (item) => {
      onSelect?.(item);
      changeState("idle");
    };
  });

  // The panel renders at every step of a drag: its scenes are the same throughout.
  const list = useMemo(() => {
    if (filteredItems.length === 0) return <p className="lg-scene-picker-empty" role="status">{emptyMessage}</p>;
    const places = new Map(items.map((item, index) => [item, index + 1]));
    return filteredItems.map((item) => {
      const number = String(places.get(item)).padStart(2, "0");
      const accessibleName = `${number} ${item.name}${item.type ? ` ${item.type}` : ""}`;
      return (
        <button
          type="button"
          className="lg-scene-picker-item"
          aria-label={accessibleName}
          aria-pressed={item.id === value}
          data-selected={item.id === value ? "" : undefined}
          key={item.id}
          onClick={() => select.current(item)}
        >
          <span className="lg-scene-picker-item-index">{number}</span>
          <span className="lg-scene-picker-item-copy">
            <span className="lg-scene-picker-item-name">{item.name}</span>
            {item.type && <span className="lg-scene-picker-item-type">{item.type}</span>}
            {item.description && (
              <span className="lg-scene-picker-item-description">{item.description}</span>
            )}
          </span>
          <span className="lg-scene-picker-item-active" aria-hidden="true" />
        </button>
      );
    });
  }, [items, filteredItems, value, emptyMessage]);

  return (
    <Glass
      ref={panelRef}
      className={cx("lg-scene-picker-panel", className)}
      role={expanded ? "dialog" : "group"}
      aria-label={title}
      aria-modal={expanded ? false : undefined}
      data-expanded={expanded ? "" : undefined}
      style={{
        ...style,
        bottom: `${geometry.bottom}px`,
        height: `${currentHeight}px`,
        width: `${geometry.width}px`,
        borderTopLeftRadius: `${geometry.topRadius}px`,
        borderTopRightRadius: `${geometry.topRadius}px`,
        borderBottomLeftRadius: `${geometry.bottomRadius}px`,
        borderBottomRightRadius: `${geometry.bottomRadius}px`,
        transition: dragHeight === null ? undefined : "none",
      }}
      {...props}
    >
      <DragHandle
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />
      <SearchBar
        expanded={expanded}
        value={query}
        placeholder={searchPlaceholder}
        triggerLabel={triggerLabel}
        closeLabel={closeLabel}
        clearLabel={clearLabel}
        onChange={setQuery}
        onExpand={() => changeState("half")}
        onCollapse={() => changeState("idle")}
      />
      <div
        className="lg-scene-picker-content"
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div className="lg-scene-picker-heading">{sectionLabel}</div>
        <div className="lg-scene-picker-list">
          {list}
        </div>
        {footer != null && <div className="lg-scene-picker-footer">{footer}</div>}
      </div>
    </Glass>
  );
});
