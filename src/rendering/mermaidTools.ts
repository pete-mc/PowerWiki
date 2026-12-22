// Hover toolbar (zoom / download) for rendered Mermaid diagrams, plus the SVG
// export helper. The zoom action is handled by MarkdownPreview (it opens a
// pan/zoom overlay); the SVG download is handled here.
//
// PNG export was removed: rasterizing the SVG via canvas taints the canvas
// whenever a diagram uses <foreignObject> labels (a browser security
// restriction), so it failed for most real diagrams. SVG download always works,
// and users can screenshot for a raster copy.

/** Adds a toolbar to each rendered Mermaid diagram that doesn't have one yet. */
export function addMermaidToolbars(container: HTMLElement): void {
  for (const node of Array.from(container.querySelectorAll<HTMLElement>("pre.mermaid-rendered"))) {
    if (node.dataset.tools || !node.querySelector("svg")) {
      continue;
    }
    node.dataset.tools = "yes";

    const toolbar = document.createElement("div");
    toolbar.className = "powerwiki-mermaid-tools";
    toolbar.innerHTML =
      '<button type="button" data-mermaid-action="zoom" aria-label="Zoom diagram" title="Zoom">⤢</button>' +
      '<button type="button" data-mermaid-action="svg" aria-label="Download as SVG" title="Download SVG">SVG</button>';
    node.appendChild(toolbar);
  }
}

export function downloadMermaidSvg(svg: SVGElement): void {
  const blob = new Blob([serialize(svg)], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, "diagram.svg");
  URL.revokeObjectURL(url);
}

function serialize(svg: SVGElement): string {
  return new XMLSerializer().serializeToString(svg);
}

function triggerDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * The smallest a diagram is shrunk to fit the page, as a share of its natural
 * size: Mermaid's 16 px labels stay about 11 px. Below that the diagram keeps
 * this size and scrolls sideways inside its own frame instead.
 */
export const MIN_DIAGRAM_SCALE = 0.7;

/**
 * The narrowest a diagram of `naturalWidth` CSS pixels may be drawn, or
 * undefined when the width is unknown.
 */
export function minimumDiagramWidth(naturalWidth: number, scale = MIN_DIAGRAM_SCALE): number | undefined {
  return Number.isFinite(naturalWidth) && naturalWidth > 0 ? Math.round(naturalWidth * scale) : undefined;
}

/**
 * The width Mermaid drew a diagram at: the `max-width` it puts on a diagram it
 * scales to fit, else the viewBox.
 */
export function naturalDiagramWidth(svg: SVGSVGElement): number {
  const maxWidth = Number.parseFloat(svg.style.maxWidth);
  if (Number.isFinite(maxWidth) && maxWidth > 0) {
    return maxWidth;
  }
  const viewBox = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  return viewBox.length === 4 ? viewBox[2] : NaN;
}

/**
 * Stops every rendered diagram in the container shrinking below
 * {@link MIN_DIAGRAM_SCALE}: a `min-width` beats the `max-width: 100%` that
 * fits a diagram to the page, and the diagram's frame scrolls sideways
 * (`overflow-x: auto`), never the page. Run after each Mermaid pass.
 *
 * In the narrow layout a diagram fits the width instead, however small, and a
 * tap opens it full screen to pinch and pan: a frame that scrolls sideways
 * under a finger is hard to tell from the page (AB#1980).
 */
export function keepDiagramsReadable(container: HTMLElement, narrow = false): void {
  for (const svg of Array.from(container.querySelectorAll<SVGSVGElement>("pre.mermaid-rendered > svg"))) {
    if (narrow) {
      svg.style.removeProperty("min-width");
      continue;
    }
    const width = minimumDiagramWidth(naturalDiagramWidth(svg));
    if (width !== undefined) {
      svg.style.minWidth = `${width}px`;
    }
  }
}
