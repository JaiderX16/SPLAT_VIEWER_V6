import { forwardRef, type ForwardRefExoticComponent, type HTMLAttributes, type ReactNode, type RefAttributes } from "react";

import { Button } from "./button";
import { Glass } from "./glass";
import { cx } from "./internal/cx";

export interface SplatPerformanceBadgeProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** Splats currently drawn; null shows an empty reading. */
  splats: number | null;
  /** Total splats in the scene, used to fill the ring. */
  totalSplats?: number;
  /** Frames per second; null shows an empty reading. */
  fps: number | null;
  /** Adds a button that shows the details. */
  onExpand?: () => void;
  /** Names the badge; what it reads is said after it. */
  label?: string;
  /** Names the button that shows the details. */
  expandLabel?: string;
  /** What the splat count is called when read out, after the number ("12K active splats"). */
  splatsLabel?: string;
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return Math.round(value).toLocaleString();
}

const expandIcon: ReactNode = (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4M2.5 5.5l4-4m7 9-4 4m-7-1 4-4m7-7-4 4" />
  </svg>
);

/** A compact glass HUD for active splats and frame rate. */
export const SplatPerformanceBadge: ForwardRefExoticComponent<SplatPerformanceBadgeProps & RefAttributes<HTMLDivElement>> = /* @__PURE__ */ forwardRef<
  HTMLDivElement,
  SplatPerformanceBadgeProps
>(function SplatPerformanceBadge({
  splats,
  totalSplats = 0,
  fps,
  onExpand,
  label = "Rendering performance",
  expandLabel = "Show performance details",
  splatsLabel = "active splats",
  className,
  ...props
}, ref) {
  const share =
    splats !== null && Number.isFinite(splats) && Number.isFinite(totalSplats) && totalSplats > 0
      ? Math.min(1, Math.max(0, splats / totalSplats))
      : 0;
  const displaySplats = splats !== null && Number.isFinite(splats) ? compact(Math.max(0, splats)) : "—";
  const displayFps = fps !== null && Number.isFinite(fps) ? String(Math.round(fps)) : "—";
  const accessibleLabel = `${label}: ${displaySplats} ${splatsLabel}, ${displayFps} FPS`;
  const circumference = 2 * Math.PI * 20.5;

  return (
    <Glass ref={ref} className={cx("lg-splat-performance", className)} role="group" aria-label={accessibleLabel} {...props}>
      <span className="lg-splat-performance-ring" role="img" aria-label={`${displaySplats} ${splatsLabel}`}>
        <svg viewBox="0 0 44 44" aria-hidden="true">
          <circle className="lg-splat-performance-track" cx="22" cy="22" r="20.5" />
          {share > 0 && (
            <circle
              className="lg-splat-performance-arc"
              cx="22"
              cy="22"
              r="20.5"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - share)}
            />
          )}
        </svg>
        <span aria-hidden="true">{displaySplats}</span>
      </span>
      <p className="lg-splat-performance-fps">
        <span>{displayFps}</span>
        <span>FPS</span>
      </p>
      {onExpand && (
        <Button
          className="lg-splat-performance-action"
          aria-label={expandLabel}
          title={expandLabel}
          icon={expandIcon}
          onClick={onExpand}
        />
      )}
    </Glass>
  );
});
