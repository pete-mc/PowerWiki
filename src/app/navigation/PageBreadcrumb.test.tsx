import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageBreadcrumb } from "./PageBreadcrumb";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function render(pagePath: string, onOpen: (path: string) => void, collapse = true) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<PageBreadcrumb collapse={collapse} onOpen={onOpen} pagePath={pagePath} />));
  return container;
}

const steps = (element: HTMLElement) => [...element.querySelectorAll("li")].map((item) => item.textContent?.trim());

describe("PageBreadcrumb", () => {
  it("shows nothing for a top-level page", () => {
    expect(render("/Home", vi.fn()).querySelector("nav")).toBeNull();
  });

  it("opens a page above on a tap, and marks the page itself as current", () => {
    const onOpen = vi.fn();
    const element = render("/Guides/Diagrams", onOpen);
    expect(steps(element)).toEqual(["Guides", "Diagrams"]);
    expect(element.querySelector('[aria-current="page"]')?.textContent).toBe("Diagrams");
    act(() => element.querySelector<HTMLButtonElement>(".powerwiki-breadcrumb-link")?.click());
    expect(onOpen).toHaveBeenCalledWith("/Guides");
  });

  it("collapses a long trail on a narrow screen, and … shows the rest", () => {
    const element = render("/A/B/C/D", vi.fn());
    expect(steps(element)).toEqual(["…", "C", "D"]);
    act(() => element.querySelector<HTMLButtonElement>(".powerwiki-breadcrumb-more")?.click());
    expect(steps(element)).toEqual(["A", "B", "C", "D"]);
  });

  it("keeps the whole trail where there is room", () => {
    expect(steps(render("/A/B/C/D", vi.fn(), false))).toEqual(["A", "B", "C", "D"]);
  });
});
