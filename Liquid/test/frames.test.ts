import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Each test has the page's loops to itself, none of them stirred yet.
let nextFrame: typeof import("../src/internal/frames").nextFrame;
let stir: typeof import("../src/internal/frames").stir;
let looks = 0;
let stop: () => void;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ nextFrame, stir } = await import("../src/internal/frames"));
  looks = 0;
  stop = () => {};
});

afterEach(() => {
  stop();
  vi.useRealTimers();
});

function loop(live = false): void {
  const look = () => {
    looks++;
    stop = nextFrame(look, live);
  };
  stop = nextFrame(look, live);
}

/** How often the loop looks in so long, in ms. */
async function looksIn(time: number): Promise<number> {
  const had = looks;
  await vi.advanceTimersByTimeAsync(time);
  return looks - had;
}

test("a loop looks every frame while the page stirs, and now and then once it's still", async () => {
  stir();
  loop();
  expect(await looksIn(900)).toBeGreaterThan(50);
  await looksIn(300);
  const still = await looksIn(1000);
  expect(still).toBeGreaterThan(5);
  expect(still).toBeLessThanOrEqual(10);
});

test.each(["scroll", "pointerdown", "keydown", "transitionstart", "animationstart", "load", "play"])("a %s has it back by the next frame", async (type) => {
  loop();
  await looksIn(1500);
  document.body.dispatchEvent(new Event(type));
  expect(await looksIn(17)).toBeGreaterThan(0);
  expect(await looksIn(500)).toBeGreaterThan(25);
});

test("so does a change to the document, or a resize", async () => {
  loop();
  await looksIn(1500);
  document.body.style.top = "1px";
  await looksIn(17);
  expect(await looksIn(500)).toBeGreaterThan(25);
  await looksIn(1500);
  window.dispatchEvent(new Event("resize"));
  await looksIn(17);
  expect(await looksIn(500)).toBeGreaterThan(25);
});

test("what changes by itself is looked at every frame, however still the page", async () => {
  loop(true);
  await looksIn(3000);
  expect(await looksIn(1000)).toBeGreaterThan(55);
});

test("a loop called off never looks again, at rest or not", async () => {
  loop();
  await looksIn(1500);
  stop();
  expect(await looksIn(1000)).toBe(0);
  stir();
  expect(await looksIn(1000)).toBe(0);
});
