type Range = [start: number, length: number];

/**
 * Room inside a buffer that only grows: hands out stretches of it, first those given back.
 * Freed neighbours are joined, so parts of different sizes keep fitting.
 */
export class Ranges {
  /** One past the last item ever handed out. */
  end = 0;
  /** Items handed out and not given back. */
  used = 0;
  /** In order, never touching each other. */
  private free: Range[] = [];

  take(length: number): number {
    this.used += length;
    const i = this.free.findIndex((r) => r[1] >= length);
    if (i >= 0) {
      const range = this.free[i], start = range[0];
      range[0] += length;
      range[1] -= length;
      if (range[1] === 0) this.free.splice(i, 1);
      return start;
    }
    // A free stretch at the very end counts towards what is needed.
    const last = this.free.at(-1);
    const start = last && last[0] + last[1] === this.end ? this.free.pop()![0] : this.end;
    this.end = start + length;
    return start;
  }

  give(start: number, length: number) {
    if (length === 0) return;
    this.used -= length;
    let i = this.free.findIndex((r) => r[0] > start);
    if (i < 0) i = this.free.length;
    this.free.splice(i, 0, [start, length]);
    for (const j of [i, i - 1]) {
      const a = this.free[j], b = this.free[j + 1];
      if (a && b && a[0] + a[1] === b[0]) {
        a[1] += b[1];
        this.free.splice(j + 1, 1);
      }
    }
  }
}
