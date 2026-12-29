import { expect, test } from "vitest";

import { keep, recall, shed, wear, type Worn } from "../src/internal/recent";

const worn = (name: string): Worn => {
  const filter = document.createElementNS("http://www.w3.org/2000/svg", "filter");
  document.body.append(filter);
  return { name, filter, by: new Set() };
};

test("keeps only so many, letting go of what was asked for longest ago", () => {
  const kept = new Map<string, number>();
  keep(kept, "a", 1, 2);
  keep(kept, "b", 2, 2);
  expect(recall(kept, "a")).toBe(1);
  keep(kept, "c", 3, 2);
  expect([...kept.keys()]).toEqual(["a", "c"]);
  expect(recall(kept, "b")).toBeUndefined();
});

test("a filter some glass still has stays in the page, and one that none has is taken out", () => {
  const kept = new Map<string, Worn>();
  const [first, second, third] = [worn("lens-1"), worn("lens-2"), worn("lens-12")];
  const glass = document.createElement("div");
  wear(first, glass);
  glass.style.setProperty("--lg-filter", 'url("#lens-1")');
  keep(kept, "first", first, 1, shed);
  keep(kept, "second", second, 1, shed);
  expect([...kept.keys()]).toEqual(["first", "second"]);

  // Given another, whose name starts with the first's, it no longer holds on to the first.
  wear(third, glass);
  glass.style.setProperty("--lg-filter", 'url("#lens-12")');
  keep(kept, "third", third, 1, shed);
  expect([...kept.keys()]).toEqual(["third"]);
  expect([first, second, third].map(({ filter }) => filter.isConnected)).toEqual([false, false, true]);
});
