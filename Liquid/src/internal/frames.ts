// Glass over marked content, and what draws it, look each frame at where the
// two stand, as either can be moved from under the other without a word. On a
// page where nothing has moved for a while that's a frame's work, sixty times
// a second or more, to find that out again: it keeps the page from ever going
// idle. So once the page has been still for REST, its loops rest too, until
// something that may move it: a scroll, a press, a key, a transition or
// animation beginning, a change to the document. All of these are told ahead
// of the frame they're first seen in, so the loops are back in time for it.
// What moves without any of them, as an animation begun by a timer through
// `element.animate`, is found by a glance every GLANCE, and keeps them going.

/** How long nothing has stirred before the page is taken to be still, in ms. */
const REST = 1000;
/** How often a still page is looked at all the same, in ms. */
const GLANCE = 100;

let stirred = -Infinity;
/** When a loop last asked for a frame. */
let asked = -Infinity;
let glance: ReturnType<typeof setTimeout> | undefined;
/** The loops at rest, each to be begun again. */
const resting = new Set<() => void>();
let changes: MutationObserver | undefined;
let listening = false;

const wake = (): void => {
  clearTimeout(glance);
  glance = undefined;
  for (const go of [...resting]) go();
};

/** Says that something has moved, or may be about to: loops at rest go on from the next frame. */
export function stir(): void {
  stirred = performance.now();
  if (resting.size) wake();
}

const still = (): boolean => performance.now() - stirred >= REST;

function listen(): void {
  if (!changes) {
    changes = new MutationObserver(() => {
      // No loop has asked for a frame in a while, nor waits to: there's none left to wake.
      if (!resting.size && performance.now() - asked >= REST) {
        changes?.disconnect();
        changes = undefined;
      }
      stir();
    });
    changes.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  if (listening) return;
  listening = true;
  const options = { capture: true, passive: true };
  // Those of the document and what's in it. A load, a toggle and a video's don't bubble, but are captured.
  for (const type of ["scroll", "pointerdown", "pointerup", "pointerover", "keydown", "keyup", "input", "focusin", "transitionstart", "animationstart", "toggle", "load", "play", "seeked"]) {
    document.addEventListener(type, stir, options);
  }
  window.addEventListener("resize", stir, options);
}

/**
 * Calls back on the next frame, as `requestAnimationFrame` does, or on a page
 * that's still, once it stirs. `live` never rests: for what changes by itself,
 * as a canvas does. The function returned calls it off.
 */
export function nextFrame(callback: () => void, live = false): () => void {
  asked = performance.now();
  let frame = 0;
  const go = () => {
    resting.delete(go);
    frame = requestAnimationFrame(callback);
  };
  listen();
  if (live || !still()) go();
  else {
    resting.add(go);
    glance ??= setTimeout(wake, GLANCE);
  }
  return () => {
    resting.delete(go);
    cancelAnimationFrame(frame);
  };
}
