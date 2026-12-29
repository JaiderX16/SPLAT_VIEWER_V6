import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { MobileDock, type MobileDockItem } from "../src";

const items: MobileDockItem[] = [
  { id: "social", label: "Social" },
  { id: "map", label: "Mapa" },
  { id: "search", label: "Buscar", content: <div>Contenido de búsqueda</div> },
];

describe("MobileDock", () => {
  it("renders Glisse TabBar and marks the active tab", () => {
    render(<MobileDock items={items} defaultValue="map" aria-label="Navegación" />);
    expect(screen.getByRole("tablist", { name: "Navegación" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Mapa" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Social" }).getAttribute("aria-selected")).toBe("false");
  });

  it("switches tabs and calls onValueChange and onExpandedChange", () => {
    const onValueChange = vi.fn();
    const onExpandedChange = vi.fn();
    render(
      <MobileDock
        items={items}
        defaultValue="map"
        onValueChange={onValueChange}
        onExpandedChange={onExpandedChange}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Buscar" }));
    expect(onValueChange).toHaveBeenCalledWith("search");
    expect(onExpandedChange).toHaveBeenCalledWith(true);

    // Clicking the already-selected expandable tab toggles it closed
    fireEvent.click(screen.getByRole("tab", { name: "Buscar" }));
    expect(onExpandedChange).toHaveBeenLastCalledWith(false);
  });

  it("collapses when selecting a tab without content", () => {
    const onExpandedChange = vi.fn();
    render(
      <MobileDock
        items={items}
        defaultValue="search"
        defaultExpanded
        onExpandedChange={onExpandedChange}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Social" }));
    expect(onExpandedChange).toHaveBeenCalledWith(false);
  });

  it("fills the icon of a filled item, and only that one", () => {
    const icons = items.map((item) => ({ ...item, icon: <svg data-testid={item.id} />, filled: item.id === "map" }));
    const { container } = render(<MobileDock items={icons} defaultValue="map" />);
    // jsdom can't say what currentColor comes to, so ask which icons the rule that fills them takes.
    const rule = ":is(.lg-tab[data-selected], .lg-tab-tint) .lg-mobile-dock-icon[data-filled] > svg";
    expect(document.getElementById("glisse-styles")!.textContent).toContain(`${rule} {`);
    const filled = (id: string) => container.querySelector(`.lg-tab [data-testid="${id}"]`)!.matches(rule);
    expect(filled("map")).toBe(true);
    expect(filled("social")).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "Social" }));
    expect(filled("map")).toBe(false);
  });

  it("takes a ref and passes what else it's given to its wrapper", () => {
    const ref = createRef<HTMLDivElement>();
    render(<MobileDock ref={ref} items={items} hidden id="dock" className="mine" />);
    expect(ref.current!.className).toBe("lg-mobile-dock-wrap mine");
    expect(ref.current!.id).toBe("dock");
    expect(ref.current!.hasAttribute("data-hidden")).toBe(true);
  });
});
