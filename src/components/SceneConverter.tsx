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

const secondary = 'h-12 rounded-full px-5 has-[>svg]:px-5 text-neutral-900 dark:text-white bg-black/[0.06] hover:bg-black/[0.10] dark:bg-white/[0.12] dark:hover:bg-white/[0.20]';
const primary = 'h-12 rounded-full px-5 has-[>svg]:px-5 bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-white dark:text-black/85 dark:hover:bg-white/90';

/** Turns a .splat or .spz into a .lods without leaving the browser. */
export default function SceneConverter({ state, onConvert, onReset, onView }: SceneConverterProps) {
  const [dragOver, setDragOver] = useState(false);

  if (state.status === 'working') {
    const percent = Math.round(state.fraction * 100);
    return (
      <div className="flex items-center gap-4 rounded-2xl bg-black/[0.04] dark:bg-black/[0.20] p-4">
        <ProgressRing value={state.fraction}>{percent}</ProgressRing>
        <div className="min-w-0 flex-1" role="progressbar" aria-label={`Convirtiendo ${state.name}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <p className="truncate font-medium text-neutral-800 dark:text-white">{state.name}</p>
          <p className="text-sm text-[#46464b] dark:text-white/85">Convirtiendo… Puedes cerrar esta ventana mientras tanto.</p>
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
        <div className="rounded-2xl bg-black/[0.04] dark:bg-black/[0.20] p-5">
          <p className="truncate font-medium text-neutral-800 dark:text-white">{file.name}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-neutral-900 dark:text-white">
            {megabytes(bytesBefore)} → {megabytes(file.size)}
          </p>
          <p className="mt-1 text-sm text-[#46464b] dark:text-white/85">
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
        className={`relative border-2 border-dashed rounded-2xl p-6 text-center transition-all duration-300 cursor-pointer focus-within:border-sky-700 dark:focus-within:border-sky-200
          ${dragOver ? 'border-sky-700 dark:border-sky-200 bg-black/[0.05] dark:bg-black/[0.20] scale-[1.02]' : 'border-black/[0.10] dark:border-white/[0.18] bg-black/[0.04] dark:bg-black/[0.20] hover:border-black/[0.16] dark:hover:border-white/[0.28]'}`}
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
        <FileUp className="w-10 h-10 mx-auto mb-3 text-neutral-800 dark:text-white/85" />
        <p className="text-neutral-800 dark:text-white font-medium mb-1">Suelta aquí un archivo .splat o .spz</p>
        <p className="text-[#46464b] dark:text-white/85 text-sm">o pulsa para elegirlo</p>
      </div>
      {state.status === 'error' && (
        <p role="alert" className="flex items-start gap-2 text-sm text-red-800 dark:text-red-300">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{state.name}: {state.message}</span>
        </p>
      )}
      <p className="text-sm text-[#46464b] dark:text-white/85">
        Un .lods pesa menos y se ve antes: primero carga una versión sencilla y luego el detalle de lo que miras. El archivo no sale de tu dispositivo.
      </p>
    </div>
  );
}
