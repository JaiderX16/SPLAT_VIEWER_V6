/**
 * A value a component creates in its mount effect, for calls that can arrive first: the app gets a viewer's
 * handle when React attaches the ref, which for a lazily loaded viewer can be before its effects have run.
 * `get()` resolves at once when the value exists, else once `set()` gives it, or rejects after `timeoutMs`.
 */
export function createMountSignal<T>(timeoutMs: number, timeoutMessage: string) {
  let value: T | null = null;
  let waiters: Array<(value: T) => void> = [];
  return {
    set(next: T | null) {
      value = next;
      if (next === null) return;
      const ready = waiters;
      waiters = [];
      ready.forEach((resolve) => resolve(next));
    },
    get(): Promise<T> {
      if (value !== null) return Promise.resolve(value);
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters = waiters.filter((waiter) => waiter !== onReady);
          reject(new Error(timeoutMessage));
        }, timeoutMs);
        const onReady = (ready: T) => {
          clearTimeout(timer);
          resolve(ready);
        };
        waiters.push(onReady);
      });
    },
  };
}
