// Mermaid decides whether an HTML node label wraps by measuring it on one line
// (`white-space: nowrap`, `max-width: <wrapping width>px`) and testing the
// measured width for *exact* equality with the wrapping width:
//
//   const bbox = div.getBoundingClientRect();
//   if (bbox.width === width) { /* wrap the label at `width` */ }
//
// (`addHtmlSpan` in Mermaid 12.3 and 12.4.) At 100% zoom a long label measures
// exactly 120 and wraps. At a browser zoom or display scale where a CSS pixel is
// not a whole number of device pixels - 90% zoom, for one - the same label
// measures 119.99..., the test fails, the label stays on one line, and the
// <foreignObject> Mermaid sizes from that measurement cuts the text off. At
// 110% it can measure a little over the limit instead, and the label stays on
// one line in a wider box than at 100%.
//
// While Mermaid renders, this reports a one-line label that reached its
// max-width as exactly that max-width, so Mermaid makes the same wrapping
// decision at every zoom level. Only label elements Mermaid creates during the
// render are touched, and only for that measurement: once Mermaid switches a
// label to wrapping, or the render ends, the real geometry is reported again.

/** How far below the max-width a measurement still counts as reaching it. */
const REACHED_TOLERANCE_PX = 0.5;

const patched = new WeakSet<Element>();

export async function withMermaidLabelWrapFix<T>(render: () => Promise<T>): Promise<T> {
  if (typeof MutationObserver === "undefined" || !document.body) {
    return render();
  }

  // Mermaid builds each diagram in a temporary element on document.body and
  // measures a label after a frame (fastdom), so a MutationObserver callback -
  // a microtask - always runs before the measurement it needs to correct.
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof Element) {
          patchLabelsIn(node);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  try {
    return await render();
  } finally {
    observer.disconnect();
  }
}

function patchLabelsIn(root: Element): void {
  if (isMermaidLabel(root)) {
    patchLabel(root);
  }
  for (const label of Array.from(root.querySelectorAll<HTMLElement>("foreignObject > div"))) {
    patchLabel(label);
  }
}

function isMermaidLabel(element: Element): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.localName === "div" &&
    element.parentElement?.localName === "foreignObject"
  );
}

function patchLabel(label: HTMLElement): void {
  if (patched.has(label)) {
    return;
  }
  patched.add(label);

  Object.defineProperty(label, "getBoundingClientRect", {
    configurable: true,
    value: function getBoundingClientRect(this: HTMLElement): DOMRect {
      const rect = HTMLElement.prototype.getBoundingClientRect.call(this);
      const maxWidth = oneLineMaxWidth(this);
      if (maxWidth === undefined || rect.width === maxWidth || rect.width < maxWidth - REACHED_TOLERANCE_PX) {
        return rect;
      }
      return withWidth(rect, maxWidth);
    },
  });
}

/** The label's max-width while Mermaid is still measuring it on one line. */
function oneLineMaxWidth(label: HTMLElement): number | undefined {
  if (label.style.whiteSpace !== "nowrap" || !label.style.maxWidth.endsWith("px")) {
    return undefined;
  }
  const maxWidth = Number.parseFloat(label.style.maxWidth);
  return Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : undefined;
}

function withWidth(rect: DOMRect, width: number): DOMRect {
  if (typeof DOMRect === "function") {
    return new DOMRect(rect.x, rect.y, width, rect.height);
  }
  const { x, y, top, left, bottom, height } = rect;
  const resized = { x, y, top, left, bottom, height, width, right: left + width };
  return { ...resized, toJSON: () => resized } as DOMRect;
}
