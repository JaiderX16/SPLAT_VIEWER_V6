/**
 * Autoverificación de los mensajes de error de carga (viewerHandle.ts).
 * Ejecutar: node src/lib/loadErrors.check.ts
 */
import { describeLoadError, isAbortError } from './viewerHandle.ts';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

const network = 'No se pudo descargar la escena. Revisa tu conexión y vuelve a intentarlo.';
check(describeLoadError(new TypeError('Failed to fetch')) === network, 'Chrome sin red');
check(describeLoadError(new TypeError('NetworkError when attempting to fetch resource.')) === network, 'Firefox sin red');
check(describeLoadError(new TypeError('Load failed')) === network, 'Safari sin red');
// GaussianSplats3D envuelve el fallo en un error genérico: cuenta la causa.
const wrapped = new Error('Viewer::addSplatScene -> Could not load one or more scenes', { cause: new TypeError('Failed to fetch') });
check(describeLoadError(wrapped) === network, 'fallo de red envuelto por GaussianSplats3D');
check(describeLoadError(new Error('HTTP 404 al descargar la escena')).includes('404'), 'HTTP 404 del worker WebGPU');
check(describeLoadError(new Error('Fetch failed: 503 Service Unavailable ')).includes('error 503'), 'HTTP 503 de GaussianSplats3D');
check(describeLoadError(new Error('Viewer::addSplatScene -> Could not load file x')) === 'No se pudo cargar la escena.', 'texto interno en inglés no llega al usuario');
const ours = 'Las escenas por partes (.lods) necesitan un navegador con WebGPU';
check(describeLoadError(new Error(ours)) === ours, 'los mensajes propios se muestran tal cual');

const cancel = new Error('AbortError: cancelado');
cancel.name = 'AbortError';
check(isAbortError(cancel), 'cancelación de GaussianSplats3D');
check(isAbortError(new DOMException('x', 'AbortError')), 'cancelación de fetch');
check(!isAbortError(new TypeError('Failed to fetch')), 'un fallo de red no es una cancelación');
