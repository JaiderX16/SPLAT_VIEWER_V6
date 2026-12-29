import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { SplatViewerToolbar } from "../src";

const icon = <svg aria-hidden="true" />;

test("opens its controls, groups them with separators, and calls the selected action", () => {
  const onSelect = vi.fn();
  render(
    <SplatViewerToolbar
      direction="up"
      openIcon={icon}
      closeIcon={icon}
      panelId="viewer-tools"
      items={[
        [{ id: "theme", label: "Theme", icon, onSelect }],
        [{ id: "performance", label: "Performance", icon, pressed: true, onSelect }],
      ]}
    />,
  );

  const toggle = screen.getByRole("button", { name: "Show viewer tools" });
  const panel = document.getElementById("viewer-tools")!;
  expect(panel.parentElement?.getAttribute("data-direction")).toBe("up");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel.getAttribute("aria-hidden")).toBe("true");

  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Hide viewer tools" }).getAttribute("aria-expanded")).toBe("true");
  expect(panel.getAttribute("aria-hidden")).toBe("false");
  expect(panel.querySelectorAll(".lg-splat-viewer-toolbar-separator")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Performance", pressed: true })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Theme" }));
  expect(onSelect).toHaveBeenCalledOnce();
});

test("reports open changes when controlled", () => {
  const onOpenChange = vi.fn();
  render(
    <SplatViewerToolbar
      open={false}
      onOpenChange={onOpenChange}
      openIcon={icon}
      closeIcon={icon}
      items={[]}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Show viewer tools" }));
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(screen.getByRole("button", { name: "Show viewer tools" }).getAttribute("aria-expanded")).toBe("false");
});
