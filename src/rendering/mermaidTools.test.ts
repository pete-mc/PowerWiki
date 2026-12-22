import { describe, expect, it } from "vitest";

import { keepDiagramsReadable, MIN_DIAGRAM_SCALE, minimumDiagramWidth, naturalDiagramWidth } from "./mermaidTools";

function diagram(svgAttributes: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = `<pre class="mermaid-rendered"><svg ${svgAttributes}></svg></pre>`;
  return container;
}

describe("minimum diagram scale", () => {
  it("keeps Mermaid's 16 px labels at about 11 px", () => {
    expect(16 * MIN_DIAGRAM_SCALE).toBeGreaterThanOrEqual(11);
    expect(minimumDiagramWidth(2000)).toBe(1400);
    expect(minimumDiagramWidth(0)).toBeUndefined();
    expect(minimumDiagramWidth(Number.NaN)).toBeUndefined();
  });

  it("reads the natural width from Mermaid's max-width, else the viewBox", () => {
    const fitted = diagram('width="100%" style="max-width: 1234.5px;" viewBox="0 0 999 400"');
    expect(naturalDiagramWidth(fitted.querySelector("svg")!)).toBe(1234.5);
    const sized = diagram('viewBox="-8 -8 640 300"');
    expect(naturalDiagramWidth(sized.querySelector("svg")!)).toBe(640);
    expect(naturalDiagramWidth(diagram("").querySelector("svg")!)).toBeNaN();
  });

  it("gives each rendered diagram a min-width, so it scrolls in its frame instead of shrinking further", () => {
    const container = diagram('width="100%" style="max-width: 3000px;" viewBox="0 0 3000 400"');
    container.insertAdjacentHTML("beforeend", '<pre class="mermaid">graph TD</pre><svg style="max-width: 900px"></svg>');
    keepDiagramsReadable(container);
    expect(container.querySelector<SVGSVGElement>("pre.mermaid-rendered svg")!.style.minWidth).toBe("2100px");
    // Only rendered Mermaid diagrams.
    expect(container.querySelector<SVGSVGElement>(":scope > svg")!.style.minWidth).toBe("");
  });

  it("lets a diagram fit the width in the narrow layout, where a tap opens it full screen", () => {
    const container = diagram('width="100%" style="max-width: 3000px;" viewBox="0 0 3000 400"');
    keepDiagramsReadable(container);
    keepDiagramsReadable(container, true);
    expect(container.querySelector<SVGSVGElement>("pre.mermaid-rendered svg")!.style.minWidth).toBe("");
  });
});
