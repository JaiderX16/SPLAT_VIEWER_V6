import {
  forwardRef,
  useId,
  type ForwardRefExoticComponent,
  type HTMLAttributes,
  type ReactNode,
  type RefAttributes,
} from "react";

import { Button } from "./button";
import { Glass } from "./glass";
import { useControllable } from "./internal/controllable";
import { cx } from "./internal/cx";

export interface SplatViewerToolbarItem {
  id: string;
  /** Names the button. */
  label: string;
  /** Its tooltip: its label, if there's none. */
  title?: string;
  icon?: ReactNode;
  onSelect: () => void;
  pressed?: boolean;
  disabled?: boolean;
  destructive?: boolean;
}

export type SplatViewerToolbarSection = SplatViewerToolbarItem[];

export interface SplatViewerToolbarProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  /** Its buttons, in sections with a line between. */
  items: SplatViewerToolbarSection[];
  /** The toggle's icon while the controls are hidden. */
  openIcon: ReactNode;
  /** The toggle's icon while the controls are showing. */
  closeIcon: ReactNode;
  /** Which way the controls open from the toggle. */
  direction?: "up" | "down";
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  openLabel?: string;
  closeLabel?: string;
  /** The controls' `id`; one of its own if there's none. */
  panelId?: string;
}

/** A vertical glass dock for the controls of a splat viewer. */
export const SplatViewerToolbar: ForwardRefExoticComponent<SplatViewerToolbarProps & RefAttributes<HTMLElement>> = /* @__PURE__ */ forwardRef<
  HTMLElement,
  SplatViewerToolbarProps
>(function SplatViewerToolbar(
  {
    items,
    openIcon,
    closeIcon,
    direction = "down",
    open: openProp,
    defaultOpen = false,
    onOpenChange,
    openLabel = "Show viewer tools",
    closeLabel = "Hide viewer tools",
    panelId,
    "aria-label": label = "Viewer tools",
    className,
    ...props
  },
  ref,
) {
  const [open, setOpen] = useControllable(openProp, defaultOpen, onOpenChange);
  const generatedId = useId();
  const resolvedPanelId = panelId ?? `lg-splat-viewer-toolbar-${generatedId}`;
  const sections = items.filter((section) => section.length > 0);

  return (
    <nav ref={ref} className={cx("lg-splat-viewer-tools", className)} aria-label={label} {...props}>
      <Glass className="lg-splat-viewer-toolbar" data-direction={direction}>
        <Button
          className="lg-splat-viewer-toolbar-toggle"
          size="lg"
          icon={open ? closeIcon : openIcon}
          aria-label={open ? closeLabel : openLabel}
          title={open ? closeLabel : openLabel}
          aria-controls={resolvedPanelId}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        />
        <div
          id={resolvedPanelId}
          className="lg-splat-viewer-toolbar-panel"
          data-open={open ? "" : undefined}
          aria-hidden={!open}
          inert={!open}
        >
          <span className="lg-splat-viewer-toolbar-separator" aria-hidden="true" />
          {sections.map((section, sectionIndex) => (
            <div className="lg-splat-viewer-toolbar-section" key={sectionIndex}>
              {sectionIndex > 0 && <span className="lg-splat-viewer-toolbar-separator" aria-hidden="true" />}
              {section.map((item) => (
                <Button
                  key={item.id}
                  className="lg-splat-viewer-toolbar-item"
                  size="lg"
                  icon={item.icon}
                  aria-label={item.label}
                  aria-pressed={item.pressed}
                  title={item.title ?? item.label}
                  disabled={item.disabled}
                  destructive={item.destructive}
                  onClick={item.onSelect}
                />
              ))}
            </div>
          ))}
        </div>
      </Glass>
    </nav>
  );
});
