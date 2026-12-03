import { afterEach, describe, expect, it, vi } from "vitest";

import { withMermaidLabelWrapFix } from "./mermaidLabelWrap";

const SVG_NS = "http://www.w3.org/2000/svg";

/** A label as Mermaid builds it: <foreignObject><div style="..."> on one line. */
function mermaidLabel(maxWidth = "120px"): { container: HTMLElement; label: HTMLElement } {
  const container = document.createElement("div");
  const svg = document.createElementNS(SVG_NS, "svg");
  const foreignObject = document.createElementNS(SVG_NS, "foreignObject");
  const label = document.createElement("div");
  label.style.whiteSpace = "nowrap";
  label.style.maxWidth = maxWidth;
  foreignObject.appendChild(label);
  svg.appendChild(foreignObject);
  container.appendChild(svg);
  return { container, label };
}

function measuring(width: number): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 24,
    right: width,
    width,
    height: 24,
    toJSON: () => ({}),
  } as DOMRect);
}

/** Lets the MutationObserver callback (a microtask) run, as a frame would. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("withMermaidLabelWrapFix", () => {
  it("reports a label just under its max-width as reaching it, so Mermaid wraps it", async () => {
    measuring(119.99999237060547);
    const width = await withMermaidLabelWrapFix(async () => {
      const { container, label } = mermaidLabel();
      document.body.appendChild(container);
      await settle();
      return label.getBoundingClientRect().width;
    });
    expect(width).toBe(120);
  });

  it("reports a label measured over its max-width as reaching it", async () => {
    measuring(122.5);
    const width = await withMermaidLabelWrapFix(async () => {
      const { container, label } = mermaidLabel();
      document.body.appendChild(container);
      await settle();
      return label.getBoundingClientRect().width;
    });
    expect(width).toBe(120);
  });

  it("leaves a label that fits on one line alone", async () => {
    measuring(96.5);
    const width = await withMermaidLabelWrapFix(async () => {
      const { container, label } = mermaidLabel();
      document.body.appendChild(container);
      await settle();
      return label.getBoundingClientRect().width;
    });
    expect(width).toBe(96.5);
  });

  it("reports the real width once Mermaid has switched the label to wrapping", async () => {
    measuring(119.99);
    const width = await withMermaidLabelWrapFix(async () => {
      const { container, label } = mermaidLabel();
      document.body.appendChild(container);
      await settle();
      label.style.whiteSpace = "break-spaces";
      return label.getBoundingClientRect().width;
    });
    expect(width).toBe(119.99);
  });

  it("finds labels added inside a subtree that is attached later", async () => {
    measuring(119.99);
    const width = await withMermaidLabelWrapFix(async () => {
      const outer = document.createElement("div");
      document.body.appendChild(outer);
      const { container, label } = mermaidLabel();
      outer.appendChild(container);
      await settle();
      return label.getBoundingClientRect().width;
    });
    expect(width).toBe(120);
  });

  it("does not touch elements outside a render or that are not labels", async () => {
    measuring(119.99);
    let plain!: HTMLElement;
    await withMermaidLabelWrapFix(async () => {
      plain = document.createElement("div");
      plain.style.whiteSpace = "nowrap";
      plain.style.maxWidth = "120px";
      document.body.appendChild(plain);
      await settle();
    });
    const { container, label } = mermaidLabel();
    document.body.appendChild(container);
    await settle();

    expect(plain.getBoundingClientRect().width).toBe(119.99);
    expect(label.getBoundingClientRect().width).toBe(119.99);
  });

  it("returns what the render returns, and passes its errors through", async () => {
    await expect(withMermaidLabelWrapFix(async () => "svg")).resolves.toBe("svg");
    await expect(
      withMermaidLabelWrapFix(async () => {
        throw new Error("bad diagram");
      })
    ).rejects.toThrow("bad diagram");
  });
});
