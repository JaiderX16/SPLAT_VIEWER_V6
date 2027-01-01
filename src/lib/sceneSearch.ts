/** Folds case and accents, so "constitucion" finds "Constitución". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Whether a scene name matches what was typed in the search field; an empty search matches everything. */
export function matchesSceneSearch(name: string, search: string): boolean {
  const query = fold(search);
  return !query || fold(name).includes(query);
}
