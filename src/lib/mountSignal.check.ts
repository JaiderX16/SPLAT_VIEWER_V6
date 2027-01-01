/**
 * Autoverificación de createMountSignal: una llamada que llega antes que el montaje espera; sin montaje, falla.
 * Ejecutar: node src/lib/mountSignal.check.ts
 */
import { createMountSignal } from './mountSignal.ts';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

const early = createMountSignal<string>(200, 'no listo');
const waiting = early.get();
early.set('visor');
check((await waiting) === 'visor', 'una llamada anterior al montaje recibe el valor al montar');
check((await early.get()) === 'visor', 'con el valor ya puesto se resuelve enseguida');

early.set(null);
const afterUnmount = early.get();
early.set('otro visor');
check((await afterUnmount) === 'otro visor', 'tras desmontar espera al siguiente montaje');

const never = createMountSignal<string>(30, 'no listo');
const failed = await never.get().then(() => null, (error: Error) => error.message);
check(failed === 'no listo', 'sin montaje falla con el mensaje dado al vencer el plazo');
