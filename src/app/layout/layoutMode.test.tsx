import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { layoutModeForWidth, useElementLayoutMode } from "./layoutMode";

describe("layoutModeForWidth", () => {
  it("splits at 760 and 1100", () => {
    expect(layoutModeForWidth(390)).toBe("narrow");
    expect(layoutModeForWidth(759)).toBe("narrow");
    expect(layoutModeForWidth(760)).toBe("medium");
    expect(layoutModeForWidth(1099)).toBe("medium");
    expect(layoutModeForWidth(1100)).toBe("wide");
    expect(layoutModeForWidth(1600)).toBe("wide");
  });

  it("treats an element that has not been laid out as wide", () => {
    expect(layoutModeForWidth(0)).toBe("wide");
    expect(layoutModeForWidth(Number.NaN)).toBe("wide");
  });
});

describe("useElementLayoutMode", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    vi.unstubAllGlobals();
  });

  it("follows the element's own width as it is resized", () => {
    const observers: { callback: ResizeObserverCallback; target?: Element }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry: { callback: ResizeObserverCallback; target?: Element };
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback };
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.target = target;
        }
        disconnect() {}
        unobserve() {}
      }
    );

    const seen: string[] = [];
    function Probe() {
      const ref = useRef<HTMLDivElement>(null);
      const mode = useElementLayoutMode(ref);
      seen.push(mode);
      return <div data-mode={mode} ref={ref} />;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<Probe />));
    const probe = container.firstElementChild as HTMLElement;
    expect(probe.dataset.mode).toBe("wide");

    const resize = (width: number) =>
      act(() => {
        const [observer] = observers;
        observer.callback(
          [{ contentRect: { width } as DOMRectReadOnly, target: observer.target! } as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });

    resize(390);
    expect(probe.dataset.mode).toBe("narrow");
    resize(900);
    expect(probe.dataset.mode).toBe("medium");
    resize(1366);
    expect(probe.dataset.mode).toBe("wide");
  });
});
