/// <reference lib="webworker" />
import { convertScene } from './convert';

export interface ConvertRequest {
  file: File;
  from: 'splat' | 'spz';
  alphaThreshold: number;
}
export type ConvertReply =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; splats: number; blob: Blob }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const reply = (message: ConvertReply) => ctx.postMessage(message);

ctx.onmessage = async ({ data }: MessageEvent<ConvertRequest>) => {
  try {
    const bytes = new Uint8Array(await data.file.arrayBuffer());
    const result = await convertScene(bytes, data.from, 'lods', data.alphaThreshold, (fraction) => reply({ type: 'progress', fraction }));
    reply({ type: 'done', splats: result.splats, blob: new Blob([result.bytes as Uint8Array<ArrayBuffer>]) });
  } catch (error) {
    reply({
      type: 'error',
      message: error instanceof RangeError
        ? 'No hay memoria suficiente para esta escena: prueba en un ordenador'
        : error instanceof Error ? error.message : String(error),
    });
  }
};
