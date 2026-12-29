// What's drawn for a glass is kept by its size, its corners and its settings,
// to be used again by the next glass like it. Glass that's dragged from size
// to size, or tuned by a slider, asks for a new one at every step, so only so
// many are kept: those last asked for.

/** What's kept under `key`, which counts as asking for it. */
export function recall<Key, Value>(kept: Map<Key, Value>, key: Key): Value | undefined {
  const value = kept.get(key);
  if (value === undefined) return;
  kept.delete(key);
  kept.set(key, value);
  return value;
}

/**
 * Keeps `value` under `key`, letting go of those asked for longest ago past
 * the `most` there may be. `release` is called with each before it goes, and
 * has it kept after all by returning false.
 */
export function keep<Key, Value>(kept: Map<Key, Value>, key: Key, value: Value, most: number, release?: (value: Value) => boolean): void {
  kept.set(key, value);
  for (const [old, held] of kept) {
    if (kept.size <= most) return;
    if (old !== key && release?.(held) !== false) kept.delete(old);
  }
}

/** A filter that glass names in its `--lg-filter`, and the glass that has. */
export interface Worn {
  name: string;
  filter: SVGElement;
  by: Set<WeakRef<HTMLElement>>;
}

// One reference to each glass, so that a set of them holds it once.
const references = new WeakMap<HTMLElement, WeakRef<HTMLElement>>();

/** Notes that `glass` has been given the filter. */
export function wear(worn: Worn, glass: HTMLElement): void {
  let reference = references.get(glass);
  if (!reference) references.set(glass, (reference = new WeakRef(glass)));
  worn.by.add(reference);
}

/** Takes the filter out of the page, unless some glass still has it: whether it did. */
export function shed({ name, filter, by }: Worn): boolean {
  for (const reference of by) {
    if (reference.deref()?.style.getPropertyValue("--lg-filter").includes(`"#${name}"`)) return false;
    by.delete(reference);
  }
  filter.remove();
  return true;
}
