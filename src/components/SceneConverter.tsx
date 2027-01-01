import { useState } from 'react';
import { CircleAlert, Download, Eye, FileUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import ProgressRing from '@/components/ProgressRing';
import type { ConverterState } from '@/hooks/useSceneConverter';

interface SceneConverterProps {
  state: ConverterState;
  onConvert: (file: File) => void;
  /** Back to the drop zone; while converting, it cancels. */
  onReset: () => void;
  /** Opens the converted scene; null when this browser cannot (.lods needs WebGPU). */
  onView: ((file: File) => void) | null;
}

const megabytes = (bytes: number) => `${(bytes / 1048576).toLocaleString('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

function download(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const secondary = 'h-12 rounded-full px-5 has-[>svg]:px-5 bg-[color:var(--lg-within)] text-[color:var(--lg-foreground)] hover:bg-[color:var(--lg-selection)]';
const primary = 'h-12 rounded-full px-5 has-[>svg]:px-5 bg-[color:var(--lg-fill)] text-white hover:bg-[color:var(--lg-fill)] hover:brightness-95';

/** Turns a .splat or .spz into a .lods without leaving the browser. */
export default function SceneConverter({ state, onConvert, onReset, onView }: SceneConverterProps) {
  const [dragOver, setDragOver] = useState(false);

  if (state.status === 'working') {
    const percent = Math.round(state.fraction * 100);
    return (
      <div className="flex items-center gap-4 rounded-2xl bg-[color:var(--lg-within)] p-4">
        <ProgressRing value={state.fraction}>{percent}</ProgressRing>
        <div className="min-w-0 flex-1" role="progressbar" aria-label={`Convirtiendo ${state.name}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <p className="truncate font-medium text-[color:var(--lg-foreground)]">{state.name}</p>
          <p className="text-sm text-[color:var(--lg-muted)]">Convirtiendo… Puedes cerrar esta ventana mientras tanto.</p>
        </div>
        <Button type="button" onClick={onReset} className={secondary}>Cancelar</Button>
      </div>
    );
  }

  if (state.status === 'done') {
    const { file, bytesBefore, splats } = state;
    const saved = Math.round((1 - file.size / bytesBefore) * 100);
    return (
      <div className="space-y-5" role="status">
        <div className="rounded-2xl bg-[color:var(--lg-within)] p-5">
          <p className="truncate font-medium text-[color:var(--lg-foreground)]">{file.name}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[color:var(--lg-foreground)]">
            {megabytes(bytesBefore)} → {megabytes(file.size)}
          </p>
          <p className="mt-1 text-sm text-[color:var(--lg-muted)]">
            {saved > 0 && `${saved} % menos · `}{splats.toLocaleString('es')} splats
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => download(file)} className={primary}><Download /> Descargar</Button>
          {onView && <Button type="button" onClick={() => onView(file)} className={secondary}><Eye /> Ver en el visor</Button>}
          <Button type="button" onClick={onReset} className={secondary}>Convertir otro</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files[0];
          if (file) onConvert(file);
        }}
        className={`relative border-2 border-dashed rounded-2xl p-6 text-center transition-all duration-300 cursor-pointer focus-within:border-[color:var(--lg-fill)]
          ${dragOver ? 'border-[color:var(--lg-fill)] bg-[color:var(--lg-selection)] scale-[1.02]' : 'border-[color:var(--glass-border)] bg-[color:var(--lg-within)] hover:border-[color:var(--lg-muted)] hover:bg-[color:var(--lg-hover)]'}`}
      >
        <input
          type="file"
          accept=".splat,.spz"
          aria-label="Elegir un archivo .splat o .spz para convertir"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ''; // the same file can be chosen again
            if (file) onConvert(file);
          }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
        <FileUp className="w-10 h-10 mx-auto mb-3 text-[color:var(--lg-muted)]" />
        <p className="text-[color:var(--lg-foreground)] font-medium mb-1">Suelta aquí un archivo .splat o .spz</p>
        <p className="text-[color:var(--lg-muted)] text-sm">o pulsa para elegirlo</p>
      </div>
      {state.status === 'error' && (
        <p role="alert" className="flex items-start gap-2 text-sm text-[color:var(--ui-danger-text)]">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{state.name}: {state.message}</span>
        </p>
      )}
      <p className="text-sm text-[color:var(--lg-muted)]">
        Un .lods pesa menos y se ve antes: primero carga una versión sencilla y luego el detalle de lo que miras. El archivo no sale de tu dispositivo.
      </p>
    </div>
  );
}
