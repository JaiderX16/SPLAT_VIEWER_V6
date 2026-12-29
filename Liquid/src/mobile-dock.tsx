import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ForwardRefExoticComponent,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type RefAttributes,
} from "react";

import { Glass } from "./glass";
import { useControllable } from "./internal/controllable";
import { cx } from "./internal/cx";
import { prefersReducedMotion } from "./internal/spring";
import { TabBar } from "./tab-bar";

export interface MobileDockItem {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Fills its icon while its tab is active, as a solid glyph such as Home or Message is. */
  filled?: boolean;
  /** Content rendered inside the expandable sheet when this tab is active. */
  content?: ReactNode;
  /** Optional custom expanded sheet height when this tab is active. */
  height?: number | string;
}

export interface MobileDockProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue" | "onChange"> {
  items: MobileDockItem[];
  /** The active tab's `id`. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Optional header rendered above the sheet content when expanded. */
  header?: ReactNode;
  /** Optional custom sheet content (overrides `activeItem.content`). */
  children?: ReactNode;
  /** Slides the dock down out of view (e.g. while scrolling down a feed). */
  hidden?: boolean;
  /** Expanded sheet height override. Defaults to the active item's height or `min(360px, 70vh)`. */
  sheetHeight?: number | string;
}

const EXPAND_MS = 400;

const toCssSize = (value: number | string): string => (typeof value === "number" ? `${value}px` : value);

/**
 * A floating Liquid Glass bottom sheet powered by Glisse's `TabBar` dock.
 * The selection springs between tabs, follows drags, and lifts into a lens while held.
 */
export const MobileDock: ForwardRefExoticComponent<MobileDockProps & RefAttributes<HTMLDivElement>> = /* @__PURE__ */ forwardRef<
  HTMLDivElement,
  MobileDockProps
>(function MobileDock({
  items,
  value: valueProp,
  defaultValue,
  onValueChange,
  expanded: expandedProp,
  defaultExpanded = false,
  onExpandedChange,
  header,
  children,
  hidden = false,
  sheetHeight,
  "aria-label": ariaLabel = "Navigation",
  className,
  ...props
}, ref) {
  const [value, setValue] = useControllable(valueProp, defaultValue ?? items[0]?.id ?? "", onValueChange);
  const [expanded, setExpanded] = useControllable(expandedProp, defaultExpanded, onExpandedChange);
  const [contentReady, setContentReady] = useState(defaultExpanded);
  const clickedSelectedRef = useRef(false);

  const activeItem = items.find((item) => item.id === value) ?? items[0];
  const bodyOf = (item: MobileDockItem | undefined): ReactNode => children ?? item?.content;
  const sheetBody = bodyOf(activeItem);
  // With nothing to show there's no sheet to open.
  const isExpanded = expanded && sheetBody != null;

  useEffect(() => {
    if (!isExpanded) {
      setContentReady(false);
      return;
    }
    if (prefersReducedMotion()) {
      setContentReady(true);
      return;
    }
    const timer = window.setTimeout(() => setContentReady(true), EXPAND_MS);
    return () => window.clearTimeout(timer);
  }, [isExpanded]);

  const handleTabChange = (nextId: string) => {
    if (nextId !== value) setValue(nextId);
    const open = bodyOf(items.find((item) => item.id === nextId)) != null;
    if (open !== expanded) setExpanded(open);
  };

  // A press on the tab that's open already shows and hides its sheet. Which
  // that is is read on the way down, before the press selects another.
  const handleBarClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    const tab = (event.target as Element).closest(".lg-tab");
    clickedSelectedRef.current = !!tab?.hasAttribute("data-selected");
  };

  const handleBarClick = () => {
    const wasSelected = clickedSelectedRef.current;
    clickedSelectedRef.current = false;
    if (wasSelected && sheetBody != null) setExpanded(!isExpanded);
  };

  const height = isExpanded ? (sheetHeight ?? activeItem?.height) : undefined;

  return (
    <div ref={ref} className={cx("lg-mobile-dock-wrap", className)} data-hidden={hidden ? "" : undefined} {...props}>
      <Glass
        className="lg-mobile-dock"
        data-expanded={isExpanded ? "" : undefined}
        style={height == null ? undefined : ({ "--lg-mobile-dock-height": toCssSize(height) } as CSSProperties)}
      >
        <div
          className="lg-mobile-dock-content"
          data-ready={isExpanded && contentReady ? "" : undefined}
          aria-hidden={!isExpanded}
          inert={!isExpanded}
        >
          {contentReady && (
            <>
              {header != null && <div className="lg-mobile-dock-header">{header}</div>}
              <div className="lg-mobile-dock-body">{sheetBody}</div>
            </>
          )}
        </div>

        <div
          className="lg-mobile-dock-bar-wrap"
          onClickCapture={handleBarClickCapture}
          onClick={handleBarClick}
        >
          <TabBar
            aria-label={ariaLabel}
            className="lg-mobile-dock-bar"
            items={items.map((item) => ({
              value: item.id,
              label: item.label,
              icon: item.filled ? (
                <span className="lg-mobile-dock-icon" data-filled="">
                  {item.icon}
                </span>
              ) : (
                item.icon
              ),
            }))}
            value={activeItem?.id ?? null}
            onValueChange={handleTabChange}
          />
        </div>
      </Glass>
    </div>
  );
});
