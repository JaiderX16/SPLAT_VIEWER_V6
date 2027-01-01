import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi } from "vitest";

import { ScenePicker, SplatPerformanceBadge } from "../src";

const items = [
  { id: "scene", name: "Scene", type: "SPLAT" },
  { id: "source", name: "Apata Fuente", type: "SPLAT" },
];

test("filters the scene library and selects the matching item", () => {
  const onSelect = vi.fn();
  const onOpenChange = vi.fn();
  render(<ScenePicker items={items} value="scene" onSelect={onSelect} onOpenChange={onOpenChange} />);

  fireEvent.click(screen.getByRole("button", { name: "Browse scenes…" }));
  const search = screen.getByRole("searchbox", { name: "Search scenes…" });
  fireEvent.change(search, { target: { value: "apata" } });

  expect(screen.queryByRole("button", { name: /Scene/ })).toBeNull();
  const source = screen.getByRole("button", { name: "02 Apata Fuente SPLAT" });
  expect(source.getAttribute("aria-pressed")).toBe("false");
  fireEvent.change(search, { target: { value: "nothing" } });
  expect(screen.getByRole("status").textContent).toBe("No scenes match your search.");
  fireEvent.change(search, { target: { value: "apata" } });
  const matchingSource = screen.getByRole("button", { name: "02 Apata Fuente SPLAT" });
  fireEvent.click(matchingSource);
  expect(onSelect).toHaveBeenCalledWith(items[1]);
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

test("expands and collapses around one persistent search input", () => {
  render(<ScenePicker items={items} onSelect={vi.fn()} />);
  const search = screen.getByRole("searchbox", { name: "Search scenes…" });
  expect(screen.getAllByRole("searchbox")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Browse scenes…" }));
  expect(screen.getByRole("searchbox", { name: "Search scenes…" })).toBe(search);

  fireEvent.click(screen.getByRole("button", { name: "Close search" }));
  expect(screen.getByRole("searchbox", { name: "Search scenes…" })).toBe(search);
  expect(screen.getAllByRole("searchbox")).toHaveLength(1);
});

test("flattens its bottom corners progressively as it is dragged toward full height", () => {
  render(<ScenePicker items={items} defaultOpen />);
  const panel = screen.getByRole("dialog", { name: "Scenes" }) as HTMLElement;
  const handle = panel.querySelector<HTMLElement>(".lg-scene-picker-drag-handle")!;
  Object.defineProperties(handle, {
    setPointerCapture: { value: vi.fn() },
    hasPointerCapture: { value: () => true },
    releasePointerCapture: { value: vi.fn() },
  });

  const half = Number.parseFloat(panel.style.height);
  const full = Math.max(
    half + 1,
    Math.min(Math.round(window.innerHeight * 0.82), Math.max(half + 1, window.innerHeight - 16)),
  );
  const movement = (full - half) / 2;
  fireEvent.pointerDown(handle, { pointerId: 1, clientY: 400 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 400 - movement });

  // Open they're 38px, concentric with the 44px controls 16px in: half of that, half way.
  expect(panel.style.borderTopLeftRadius).toBe("38px");
  expect(panel.style.borderBottomLeftRadius).toBe("19px");
  expect(panel.style.borderBottomRightRadius).toBe("19px");
  fireEvent.pointerUp(handle, { pointerId: 1, clientY: 400 - movement });
});

test("marks the scene that's showing, and passes what else it's given to its panel", () => {
  const ref = createRef<HTMLDivElement>();
  render(<ScenePicker ref={ref} items={items} value="source" defaultOpen id="scenes" closeLabel="Cerrar" />);
  const showing = screen.getByRole("button", { name: "02 Apata Fuente SPLAT" });
  const other = screen.getByRole("button", { name: "01 Scene SPLAT" });
  const dot = (scene: HTMLElement) => getComputedStyle(scene.querySelector(".lg-scene-picker-item-active")!).background;
  expect(dot(showing)).toBe("var(--lg-fill)");
  expect(dot(other)).toBe("var(--lg-within)");
  expect(ref.current).toBe(screen.getByRole("dialog", { name: "Scenes" }));
  expect(ref.current!.id).toBe("scenes");
  expect(screen.getByRole("button", { name: "Cerrar" })).toBeTruthy();
});

test("shows the compact active-splat count and keeps unknown readings explicit", () => {
  const onExpand = vi.fn();
  const { rerender } = render(<SplatPerformanceBadge splats={406_000} totalSplats={500_000} fps={131} onExpand={onExpand} />);

  expect(screen.getByRole("group", { name: "Rendering performance: 406K active splats, 131 FPS" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show performance details" }));
  expect(onExpand).toHaveBeenCalledOnce();

  rerender(<SplatPerformanceBadge splats={null} fps={null} />);
  expect(screen.getByRole("group", { name: "Rendering performance: — active splats, — FPS" })).toBeTruthy();
});

test("reads the splat count with the page's own words", () => {
  render(<SplatPerformanceBadge splats={92_000} fps={60} label="Rendimiento" splatsLabel="splats activos" />);

  expect(screen.getByRole("group", { name: "Rendimiento: 92K splats activos, 60 FPS" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "92K splats activos" })).toBeTruthy();
});
