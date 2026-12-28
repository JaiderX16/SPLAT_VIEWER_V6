import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_ALPHA_THRESHOLD } from '@/lib/viewerHandle';
import type { ConvertReply, ConvertRequest } from '@/lib/webgpu-splat/convert.worker';

export type ConverterState =
  | { status: 'idle' }
  | { status: 'working'; name: string; fraction: number }
  | { status: 'done'; name: string; file: File; splats: number; bytesBefore: number }
  | { status: 'error'; name: string; message: string };

/** Converts a scene to `.lods` in a worker. It lives outside the panel, so closing the panel does not stop it. */
export function useSceneConverter() {
  const [state, setState] = useState<ConverterState>({ status: 'idle' });
  const workerRef = useRef<Worker | null>(null);

  const stop = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const reset = useCallback(() => {
    stop();
    setState({ status: 'idle' });
  }, [stop]);

  const convert = useCallback((file: File) => {
    stop();
    const { name } = file;
    const from = /\.(splat|spz)$/i.exec(name)?.[1].toLowerCase() as ConvertRequest['from'] | undefined;
    if (!from) {
      const message = /\.lods$/i.test(name) ? 'Este archivo ya es .lods: ábrelo desde «Cargar escena»' : 'Solo se pueden convertir archivos .splat y .spz';
      setState({ status: 'error', name, message });
      return;
    }
    setState({ status: 'working', name, fraction: 0 });
    const worker = new Worker(new URL('../lib/webgpu-splat/convert.worker.ts', import.meta.url), { type: 'module', name: 'convert-worker' });
    workerRef.current = worker;
    worker.onmessage = ({ data }: MessageEvent<ConvertReply>) => {
      if (data.type === 'progress') {
        setState({ status: 'working', name, fraction: data.fraction });
        return;
      }
      stop();
      if (data.type === 'error') {
        setState({ status: 'error', name, message: data.message });
        return;
      }
      const converted = new File([data.blob], name.replace(/\.[^.]+$/, '.lods'));
      setState({ status: 'done', name, file: converted, splats: data.splats, bytesBefore: file.size });
    };
    worker.onerror = (e) => {
      stop();
      setState({ status: 'error', name, message: e.message || 'La conversión falló' });
    };
    worker.postMessage({ file, from, alphaThreshold: DEFAULT_ALPHA_THRESHOLD } satisfies ConvertRequest);
  }, [stop]);

  return { state, convert, reset };
}
