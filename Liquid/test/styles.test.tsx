import { render } from "@testing-library/react";
import { expect, test } from "vitest";

import { Button, Input, SegmentedControl, Select, Stepper } from "../src";
import css from "../src/styles.css?inline";

test("inserts its stylesheet once, first in the head", () => {
  const styles = document.querySelectorAll("style#glisse-styles");
  expect(styles).toHaveLength(1);
  expect(document.head.firstElementChild).toBe(styles[0]);
  expect(styles[0]!.textContent).toContain(".lg-button");
});

test("sm, md and lg are one height each, whatever the control", () => {
  const items = [{ value: "a", label: "A" }];
  for (const [size, height] of [["sm", "28px"], ["md", "32px"], ["lg", "44px"]] as const) {
    const { container, unmount } = render(
      <>
        <Button size={size}>A</Button>
        <Input size={size} aria-label="A" />
        <Select size={size} aria-label="A" items={items} />
        <Stepper size={size} aria-label="A" />
        <SegmentedControl size={size} aria-label="A" items={items} />
      </>,
    );
    const heights = [...container.children].map((control) => getComputedStyle(control).getPropertyValue("--lg-control-size").trim());
    expect(heights).toEqual(Array(5).fill(height));
    unmount();
  }
});

test("a control with no size is 44px high, and a stepper 32px", () => {
  const own = new Set([...css.matchAll(/--lg-control-size, (\d+px)/g)].map((match) => match[1]));
  expect([...own].sort()).toEqual(["32px", "44px"]);
  const stepper = css.slice(css.indexOf(".lg-stepper.lg-glass"), css.indexOf(".lg-stepper-value"));
  expect(css.replace(stepper, "")).not.toContain("--lg-control-size, 32px");
});

test("what the keyboard is on has a ring where contrast is asked for", () => {
  expect(css).toMatch(/outline: var\(--lg-focus-outline, none\)/);
  for (const asked of ["prefers-contrast: more", "forced-colors: active"])
    expect(css).toMatch(new RegExp(`@media \\(${asked}\\) \\{\\s*:where\\(:root\\) \\{\\s*--lg-focus-outline: 2px solid`));
});
