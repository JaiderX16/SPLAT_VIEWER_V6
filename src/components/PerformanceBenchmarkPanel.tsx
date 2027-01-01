import { useState, type ReactNode } from 'react';
import { Activity, Cpu, Gauge, Layers3, Minimize2, MonitorSmartphone, Workflow, Zap } from 'lucide-react';
import { Button, Glass, SplatPerformanceBadge } from 'glisse';
import type { BenchmarkScore, BenchmarkStatus } from '@/lib/performanceBenchmark';
import { formatCompactNumber } from '@/lib/performanceBenchmark';

export interface PerformanceBenchmarkInfo {
  fps: number | null;
  estimatedVramMB: number | null;
  jsHeapMB: number | null;
  totalSplats: number;
  activeSplats: number;
  /** Splats hidden because the camera does not see them (null when the option is off or unsupported). */
  offscreenCulled: number | null;
  /** Splats hidden behind walls and objects the camera sees first (null when off or unsupported). */
  occlusionCulled: number | null;
  /** Splats under the floor, cut (null when off or unsupported). */
  undergroundCulled: number | null;
  /** Splats thinned by distance LOD and the splat budget. */
  lodCulled: number;
  /** In-view giant and needle splats hidden as noise (null when off or unsupported). */
  noiseCulled: number | null;
  drawCalls: number | null;
  sortTimeMs: number;
  /** GPU time of the splat pass, ms (null without timestamp queries). */
  gpuMs: number | null;
  devicePixelRatio: number;
  renderPixelRatio: number | null;
  renderSize: string;
  webgl2: boolean;
  webgpu: boolean;
  backend: 'webgpu' | 'webgl';
  score: BenchmarkScore;
}

interface PerformanceBenchmarkPanelProps {
  info: PerformanceBenchmarkInfo | null;
  visible: boolean;
  /** Phones: open the full benchmark in the bottom sheet instead of over the scene. */
  onExpand?: () => void;
}

interface MetricRowProps {
  icon: ReactNode;
  label: string;
  value: string;
  /** Line under the label, in the status colour (omitted in the compact card). */
  detail?: string;
  /** Dot beside the value; none for plain readings. */
  status?: BenchmarkStatus;
}

const statusDotClass: Record<BenchmarkStatus, string> = {
  ideal: 'bg-[color:var(--lg-on)]',
  safe: 'bg-[color:var(--lg-on)]',
  ok: 'bg-[color:var(--lg-fill)]',
  warn: 'bg-[color:var(--lg-muted)]',
  danger: 'bg-[color:var(--lg-destructive)]',
  unknown: 'bg-[color:var(--lg-rail)]',
};

const statusTextClass: Record<BenchmarkStatus, string> = {
  ideal: 'text-[color:var(--ui-success-text)]',
  safe: 'text-[color:var(--ui-success-text)]',
  ok: 'text-[color:var(--ui-accent-text)]',
  warn: 'text-[color:var(--lg-muted)]',
  danger: 'text-[color:var(--ui-danger-text)]',
  unknown: 'text-[color:var(--lg-muted)]',
};

function MetricRow({ icon, label, value, detail, status }: MetricRowProps) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--lg-within)] text-[color:var(--lg-muted)]">
          {icon}
        </span>
        <div className="min-w-0">
          <div className="truncate text-[11px] font-semibold uppercase tracking-[0.12em] text-[color:var(--lg-muted)]">
            {label}
          </div>
          {detail && <div className={`truncate text-xs ${statusTextClass[status ?? 'unknown']}`}>{detail}</div>}
        </div>
      </div>
      <div className="flex items-center gap-2 font-mono text-sm tabular-nums text-[color:var(--lg-foreground)]">
        {status && <span className={`h-2 w-2 rounded-full ${statusDotClass[status]}`} />}
        {value}
      </div>
    </div>
  );
}

function formatFps(fps: number | null): string {
  return fps === null ? 'N/A' : String(Math.round(fps));
}

function formatMB(value: number | null): string {
  return value === null ? 'N/A' : `${Math.round(value)} MB`;
}

function formatDrawCalls(value: number | null): string {
  return value === null ? 'N/A' : value.toLocaleString();
}

function formatRenderRatio(value: number | null): string {
  return value === null ? 'N/A' : `${value.toFixed(1)}x`;
}

function apiName(info: PerformanceBenchmarkInfo): string {
  return info.backend === 'webgpu' ? 'WebGPU' : info.webgl2 ? 'WebGL2' : 'WebGL';
}

const statusBadgeClass = 'shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold';

export default function PerformanceBenchmarkPanel({ info, visible, onExpand }: PerformanceBenchmarkPanelProps) {
  // The compact pill by default; the full benchmark on demand.
  const [expanded, setExpanded] = useState(false);
  if (!visible) return null;

  if (!expanded) {
    return (
      <SplatPerformanceBadge
        splats={info?.activeSplats ?? null}
        totalSplats={info?.totalSplats ?? 0}
        fps={info?.fps ?? null}
        label="Rendimiento"
        expandLabel="Ver benchmark completo"
        splatsLabel="splats activos"
        onExpand={() => (onExpand ? onExpand() : setExpanded(true))}
        className="beside-tools absolute left-1/2 top-4 z-[240] -translate-x-1/2 md:top-6 md:right-[6.5rem] md:left-auto md:translate-x-0"
      />
    );
  }

  return (
    <section
      aria-label="Benchmark de rendimiento Web 3D 2026"
      className="beside-tools absolute left-3 right-[5.5rem] top-4 z-[240] glass panel isolate text-[color:var(--lg-foreground)] md:left-auto md:top-6 md:right-[6.5rem] md:w-[360px]"
    >
      <div className="mb-3 flex items-start justify-between gap-3 px-2 pt-1">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[color:var(--lg-fill)]" />
            <h2 className="truncate text-sm font-semibold">Benchmark 2026</h2>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-[color:var(--lg-muted)]">
            iPhone 13/14, A54/A55, Pixel 7a
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Glass className={`${statusBadgeClass} ${statusTextClass[info?.score.overall.status ?? 'unknown']}`}>
            {info?.score.overall.label ?? 'Sin escena'}
          </Glass>
          <Button
            onClick={() => setExpanded(false)}
            size="md"
            title="Vista compacta"
            aria-label="Vista compacta"
            icon={<Minimize2 className="h-4 w-4" />}
            className="!h-8 !w-8 !p-0 shrink-0 rounded-full text-[color:var(--lg-muted)]"
          />
        </div>
      </div>

      <BenchmarkDetails info={info} />
    </section>
  );
}

/** The full benchmark: metric rows and timing chips. The floating panel's body, or the mobile sheet's (embedded). */
export function BenchmarkDetails({ info, embedded = false }: { info: PerformanceBenchmarkInfo | null; embedded?: boolean }) {
  return (
    <>
      {/* The floating panel shows the target and the verdict in its header; the sheet has only a title there */}
      {embedded && (
        <div className="mb-3 flex items-center justify-between gap-3 px-1">
          <p className="min-w-0 truncate text-[11px] text-[color:var(--lg-muted)]">iPhone 13/14, A54/A55, Pixel 7a</p>
          <Glass className={`${statusBadgeClass} ${statusTextClass[info?.score.overall.status ?? 'unknown']}`}>
            {info?.score.overall.label ?? 'Sin escena'}
          </Glass>
        </div>
      )}
      {info ? (
        <div className="panel-inner bg-[color:var(--lg-within)] p-2 space-y-2.5">
          <MetricRow
            icon={<Zap className="h-3.5 w-3.5" />}
            label="FPS"
            value={formatFps(info.fps)}
            detail={info.score.fps.label}
            status={info.score.fps.status}
          />
          <MetricRow
            icon={<Cpu className="h-3.5 w-3.5" />}
            label="VRAM est."
            value={formatMB(info.estimatedVramMB)}
            detail={info.score.vram.label}
            status={info.score.vram.status}
          />
          <MetricRow
            icon={<Layers3 className="h-3.5 w-3.5" />}
            label="Splats activos"
            value={formatCompactNumber(info.activeSplats)}
            detail={`${formatCompactNumber(info.totalSplats)} totales${info.offscreenCulled !== null ? ` · ${formatCompactNumber(info.offscreenCulled)} fuera` : ''}${info.occlusionCulled ? ` · ${formatCompactNumber(info.occlusionCulled)} tapados` : ''}${info.lodCulled > 0 ? ` · ${formatCompactNumber(info.lodCulled)} fusionados` : ''}${info.noiseCulled ? ` · ${formatCompactNumber(info.noiseCulled)} ruido` : ''}${info.undergroundCulled ? ` · ${formatCompactNumber(info.undergroundCulled)} bajo el suelo` : ''}`}
            status={info.score.splats.status}
          />
          <MetricRow
            icon={<Workflow className="h-3.5 w-3.5" />}
            label="Draw calls"
            value={formatDrawCalls(info.drawCalls)}
            detail={info.score.drawCalls.label}
            status={info.score.drawCalls.status}
          />
          <MetricRow
            icon={<MonitorSmartphone className="h-3.5 w-3.5" />}
            label="DPR render"
            value={`${info.devicePixelRatio.toFixed(1)} -> ${formatRenderRatio(info.renderPixelRatio)}`}
            detail={`${info.renderSize} interno`}
            status={info.score.resolution.status}
          />

          <div className="grid grid-cols-4 gap-2 border-t border-[color:var(--lg-separator)] pt-2 text-[11px]">
            <div className="panel-chip bg-[color:var(--lg-within)] px-2 py-1.5">
              <div className="text-[color:var(--lg-muted)]">Sort</div>
              <div className="font-mono text-[color:var(--lg-foreground)]">{info.sortTimeMs.toFixed(1)} ms</div>
            </div>
            <div className="panel-chip bg-[color:var(--lg-within)] px-2 py-1.5" title="Tiempo de GPU del último fotograma dibujado">
              <div className="text-[color:var(--lg-muted)]">GPU</div>
              <div className="font-mono text-[color:var(--lg-foreground)]">{info.gpuMs === null ? 'N/A' : `${info.gpuMs.toFixed(1)} ms`}</div>
            </div>
            <div className="panel-chip bg-[color:var(--lg-within)] px-2 py-1.5">
              <div className="text-[color:var(--lg-muted)]">Heap JS</div>
              <div className="font-mono text-[color:var(--lg-foreground)]">{formatMB(info.jsHeapMB)}</div>
            </div>
            <div className="panel-chip bg-[color:var(--lg-within)] px-2 py-1.5">
              <div className="text-[color:var(--lg-muted)]">API</div>
              <div className="font-mono text-[color:var(--lg-foreground)]">{apiName(info)}</div>
            </div>
          </div>
        </div>
      ) : (
        <Glass className="panel-inner flex items-center gap-2 px-3 py-3 text-sm text-[color:var(--lg-muted)]">
          <Gauge className="h-4 w-4 text-[color:var(--lg-muted)]" />
          Carga una escena para medir el objetivo movil.
        </Glass>
      )}
    </>
  );
}
