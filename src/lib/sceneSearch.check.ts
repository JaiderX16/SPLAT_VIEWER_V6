/**
 * Autoverificación de la búsqueda de escenas: ignora mayúsculas, tildes y espacios alrededor.
 * Ejecutar: node src/lib/sceneSearch.check.ts
 */
import { matchesSceneSearch } from './sceneSearch.ts';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

check(matchesSceneSearch('Constitución', 'constitucion'), 'sin tilde encuentra el nombre con tilde');
check(matchesSceneSearch('Constitucion', 'Constitución'), 'con tilde encuentra el nombre sin tilde');
check(matchesSceneSearch('Lago Azul', '  AZUL '), 'ignora mayúsculas y espacios alrededor');
check(matchesSceneSearch('Taza', ''), 'una búsqueda vacía lo muestra todo');
check(!matchesSceneSearch('Taza', 'torre'), 'lo que no coincide queda fuera');
