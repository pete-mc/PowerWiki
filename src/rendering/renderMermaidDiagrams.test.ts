import { beforeEach, describe, expect, it, vi } from "vitest";

import { MERMAID_SOURCE_ATTR } from "./renderMermaidDiagrams";

const initialize = vi.fn();
const registerPlugins = vi.fn(async (_plugins: unknown[]) => undefined);
const render = vi.fn(async (id: string, _source: string) => ({
  svg: `<svg id="${id}"><text>node</text></svg>`,
  warnings: [],
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: (config: unknown) => initialize(config),
    registerPlugins: (plugins: unknown[]) => registerPlugins(plugins),
    parse: async () => true,
    render: (id: string, source: string) => render(id, source),
  },
}));
vi.mock("@mermaid-js/layout-elk", () => ({ elkLayouts: ["elk-layouts"] }));
vi.mock("@mermaid-js/plugin-math", () => ({ math: "math-plugin" }));
vi.mock("@mermaid-js/plugin-hand-drawn/loader", () => ({ handDrawnLoader: "hand-drawn-loader" }));

// The module memoizes the loaded mermaid singleton and the config it last
// applied, so each test starts from a fresh copy of the module.
let renderMermaidDiagrams: typeof import("./renderMermaidDiagrams").renderMermaidDiagrams;

beforeEach(async () => {
  initialize.mockClear();
  registerPlugins.mockReset();
  registerPlugins.mockResolvedValue(undefined);
  render.mockClear();
  vi.resetModules();
  ({ renderMermaidDiagrams } = await import("./renderMermaidDiagrams"));
});

function containerWith(source: string): HTMLElement {
  const container = document.createElement("div");
  const pre = document.createElement("pre");
  pre.className = "mermaid";
  pre.textContent = source;
  container.appendChild(pre);
  return container;
}

describe("renderMermaidDiagrams", () => {
  it("renders a diagram into the node", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(container, "light");

    const node = container.querySelector("pre")!;
    expect(node.querySelector("svg")).not.toBeNull();
    expect(node.classList.contains("mermaid-rendered")).toBe(true);
  });

  it("keeps the diagram source on the node for exporters to fall back to", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(container, "light");

    expect(container.querySelector("pre")!.getAttribute(MERMAID_SOURCE_ATTR)).toBe("flowchart LR\n A --> B");
  });

  // Mermaid 12 drew ELK layouts, $$maths$$ and the hand-drawn look itself;
  // Mermaid 13 needs plugins for them, and existing pages use all three.
  it("registers the plugins that keep Mermaid 12 diagrams rendering, once", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "dark");

    expect(registerPlugins).toHaveBeenCalledTimes(1);
    expect(registerPlugins).toHaveBeenCalledWith([["elk-layouts"], "math-plugin", "hand-drawn-loader"]);
  });

  it("tries loading Mermaid again after a failed load", async () => {
    registerPlugins.mockRejectedValueOnce(new Error("chunk failed"));
    const first = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(first, "light");
    expect(first.querySelector("pre")!.classList.contains("mermaid-error")).toBe(true);

    const second = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(second, "light");
    expect(second.querySelector("pre")!.classList.contains("mermaid-rendered")).toBe(true);
  });

  // Mermaid 12 moved these diagrams to ELK; existing pages keep the dagre
  // layout unless their front matter opts in.
  it("keeps the dagre layout that existing diagrams were drawn with", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");

    const config = initialize.mock.calls[0][0] as Record<string, unknown>;
    for (const type of ["flowchart", "class", "state", "er", "requirement"]) {
      expect(config[type]).toEqual({ layout: "dagre" });
    }
  });

  // Keys Mermaid 13 removed are ignored with a warning on every render.
  it("sets no config keys that Mermaid 13 removed", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");

    const config = initialize.mock.calls[0][0] as Record<string, unknown>;
    for (const key of ["htmlLabels", "look", "themeCSS", "dompurifyConfig"]) {
      expect(config).not.toHaveProperty(key);
    }
  });

  // A root-level layout would count as user-defined and take mindmaps off
  // cose-bilkent and swimlanes off their own engine.
  it("does not set a global layout", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");
    expect(initialize.mock.calls[0][0]).not.toHaveProperty("layout");
  });

  it("re-initializes when the theme changes", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "dark");

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "dark" }));
  });

  it("does not re-initialize for an unchanged theme", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "dark");
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "dark");

    expect(initialize).toHaveBeenCalledTimes(1);
  });

  // The preview re-runs the render on the same container when the Azure DevOps
  // theme changes; diagrams already on the page must follow it.
  it("redraws diagrams already on the page when the theme changes", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(container, "light");
    const node = container.querySelector("pre")!;
    node.dataset.tools = "yes";

    await renderMermaidDiagrams(container, "dark");

    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1][1]).toBe("flowchart LR\n A --> B");
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "dark" }));
    expect(node.classList.contains("mermaid-rendered")).toBe(true);
    expect(node.querySelector("svg")).not.toBeNull();
    // Cleared so the diagram toolbar is added to the redrawn node again.
    expect(node.dataset.tools).toBeUndefined();
  });

  it("does not redraw diagrams when the theme is unchanged", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(container, "dark");
    await renderMermaidDiagrams(container, "dark");

    expect(render).toHaveBeenCalledTimes(1);
  });

  it("skips nodes that are already processed", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    await renderMermaidDiagrams(container, "light");
    await renderMermaidDiagrams(container, "light");

    expect(render).toHaveBeenCalledTimes(1);
  });
});

// AB#1983: a diagram's placeholder keeps the room the diagram took last time,
// so the text below it does not move when it is drawn.
describe("the room a diagram keeps until it is drawn", () => {
  function drawnAt(height: number) {
    return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height } as DOMRect);
  }

  it("is the height the same diagram was last drawn at", async () => {
    const measured = drawnAt(321);
    await renderMermaidDiagrams(containerWith("flowchart LR\n A --> B"), "light");
    measured.mockRestore();

    const again = containerWith("flowchart LR\n A --> B");
    const drawing = renderMermaidDiagrams(again, "light");
    expect(again.querySelector("pre")!.style.getPropertyValue("--pw-diagram-height")).toBe("321px");
    await drawing;
  });

  it("is the height of the diagram in the same place when its source has just changed", async () => {
    const container = containerWith("flowchart LR\n A --> B");
    const measured = drawnAt(200);
    await renderMermaidDiagrams(container, "light");
    measured.mockRestore();

    // The editor's preview writes the page again on a keystroke.
    container.innerHTML = '<pre class="mermaid">flowchart LR\n A --> C</pre>';
    const drawing = renderMermaidDiagrams(container, "light");
    expect(container.querySelector("pre")!.style.getPropertyValue("--pw-diagram-height")).toBe("200px");
    await drawing;
  });

  it("is left to the stylesheet for a diagram never drawn, or drawn while hidden", async () => {
    await renderMermaidDiagrams(containerWith("flowchart LR\n X --> Y"), "light");

    const again = containerWith("flowchart LR\n X --> Y");
    const drawing = renderMermaidDiagrams(again, "light");
    expect(again.querySelector("pre")!.style.getPropertyValue("--pw-diagram-height")).toBe("");
    await drawing;
  });
});
