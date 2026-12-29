import React from 'react';
import { X, Camera, Target, ArrowUp, Zap, Clock, Layers, Grid3X3, Maximize2, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface SceneInfo {
  splatCount: number;
  splatRenderCount: number;
  fps: number | null;
  cameraPosition: string;
  cameraLookAt: string;
  cameraUp: string;
  sortTime: number;
  splatScale: number;
  pointCloudMode: boolean;
  backend?: 'webgpu' | 'webgl';
  lodCulled?: number;
}

interface InfoPanelProps {
  info: SceneInfo | null;
  visible: boolean;
  onToggle: () => void;
  /** Only the contents, for the mobile sheet (which brings its own title and back button). */
  embedded?: boolean;
}

const InfoPanel: React.FC<InfoPanelProps> = ({ info, visible, onToggle, embedded = false }) => {
  if (!visible) return null;

  if (!info) {
    if (embedded) return <p className="px-1 text-sm text-[color:var(--lg-muted)]">No hay escena cargada</p>;
    return (
      <div className="beside-tools absolute top-4 right-[5.5rem] md:top-6 md:right-[6.5rem] z-40 glass panel isolate text-[color:var(--lg-muted)] text-sm min-w-[280px]">
        <div className="flex items-center justify-between mb-2 pl-2">
          <span className="font-semibold text-[color:var(--lg-foreground)]">Escena</span>
          <Button onClick={onToggle} variant="ghost" size="icon" className="h-8 w-8 rounded-full text-[color:var(--lg-muted)] hover:text-[color:var(--lg-foreground)] hover:bg-[color:var(--lg-hover)]">
            <X className="w-4 h-4" />
          </Button>
        </div>
        <p className="pl-2 pb-1">No hay escena cargada</p>
      </div>
    );
  }

  const splatRenderPct = info.splatCount > 0 ? (info.splatRenderCount / info.splatCount * 100).toFixed(1) : '0.0';
  const backendName = info.backend === 'webgpu' ? 'WebGPU' : 'WebGL';

  const rows = (
      <div className={`panel-inner bg-[color:var(--lg-within)] p-3 space-y-2.5 ${embedded ? 'text-sm text-[color:var(--lg-foreground)]' : ''}`}>
        {/* The floating panel shows the renderer as a badge in its header; the sheet has no room there */}
        {embedded && info.backend && (
          <div className="flex items-center justify-between">
            <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" /> Motor
            </span>
            <span className="font-mono text-xs">{backendName}</span>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Camera className="w-3.5 h-3.5" /> Position
          </span>
          <span className="font-mono text-xs">{info.cameraPosition}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5" /> Look At
          </span>
          <span className="font-mono text-xs">{info.cameraLookAt}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <ArrowUp className="w-3.5 h-3.5" /> Up
          </span>
          <span className="font-mono text-xs">{info.cameraUp}</span>
        </div>

        <div className="border-t border-[color:var(--lg-separator)] my-2" />

        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5" /> FPS
          </span>
          <span className="font-mono text-xs">{info.fps ?? 'N/A'}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" /> Splats
          </span>
          <span className="font-mono text-xs">{info.splatCount.toLocaleString()}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Maximize2 className="w-3.5 h-3.5" /> Rendered
          </span>
          <span className="font-mono text-xs">{info.splatRenderCount.toLocaleString()} ({splatRenderPct}%)</span>
        </div>
        {info.lodCulled !== undefined && info.lodCulled > 0 && (
          <div className="flex items-center justify-between">
            <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" /> LOD (fusionados)
            </span>
            <span className="font-mono text-xs">{info.lodCulled.toLocaleString()}</span>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)] flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" /> Sort Time
          </span>
          <span className="font-mono text-xs">{info.sortTime.toFixed(2)} ms</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)]">Splat Scale</span>
          <span className="font-mono text-xs">{info.splatScale.toFixed(2)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[color:var(--lg-muted)]">Point Cloud Mode</span>
          <span className="font-mono text-xs">{info.pointCloudMode ? 'On' : 'Off'}</span>
        </div>
      </div>
  );

  if (embedded) return rows;

  return (
    <div className="beside-tools absolute top-4 right-[5.5rem] md:top-6 md:right-[6.5rem] z-40 glass panel isolate text-[color:var(--lg-foreground)] text-sm min-w-[280px]">
      <div className="flex items-center justify-between mb-2 pl-2">
        <span className="font-semibold text-[color:var(--lg-foreground)] flex items-center gap-2">
          <Grid3X3 className="w-4 h-4 text-[color:var(--lg-fill)]" />
          Escena
          {info.backend && (
            <span className="rounded-full bg-[color:var(--lg-within)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[color:var(--lg-muted)]">
              {backendName}
            </span>
          )}
        </span>
        <Button onClick={onToggle} variant="ghost" size="icon" className="h-8 w-8 rounded-full text-[color:var(--lg-muted)] hover:text-[color:var(--lg-foreground)] hover:bg-[color:var(--lg-hover)]">
          <X className="w-4 h-4" />
        </Button>
      </div>
      {rows}
    </div>
  );
};

export default InfoPanel;
