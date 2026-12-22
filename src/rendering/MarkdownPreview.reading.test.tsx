// Reading on a phone (AB#1980): "On this page", tables as cards, and a tap on
// a diagram opening it full screen - all in the narrow layout only.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { collectPageOutline } from "./pageOutline";

vi.mock("./renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async (container: HTMLElement) => {
    for (const pre of Array.from(container.querySelectorAll<HTMLElement>("pre.mermaid"))) {
      pre.className = "mermaid-rendered";
      pre.innerHTML = '<svg viewBox="0 0 900 300" style="max-width: 900px"><g class="node"><text>A</text></g></svg>';
    }
  },
}));

const { MarkdownPreview } = await import("./MarkdownPreview");
const { LayoutModeContext } = await import("../app/layout/layoutMode");

const PAGE = `# Release notes

Intro.

## Install

\`\`\`bash
npm ci
\`\`\`

### From source

## Wide table

| Name | Owner | State | Due |
| --- | --- | --- | --- |
| Alpha | Ana | Active | Monday |

## Diagram

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`
`;

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

function render(props: { markdown?: string; layout?: "narrow" | "wide"; onHeadingLinkActivated?: (slug: string) => void }) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <LayoutModeContext.Provider value={props.layout ?? "narrow"}>
        <MarkdownPreview
          markdown={props.markdown ?? PAGE}
          onHeadingLinkActivated={props.onHeadingLinkActivated}
          onThisPage
        />
      </LayoutModeContext.Provider>
    );
  });
  return container;
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
}

describe("collectPageOutline", () => {
  it("lists h1 to h4 with their slugs and text, without the permalink", () => {
    const element = document.createElement("div");
    element.innerHTML =
      '<h1 id="a">Alpha <a class="powerwiki-heading-anchor" href="#a">#</a></h1>' +
      '<h2 id="b">Bravo <code>x</code></h2><h5 id="e">Too deep</h5><h3>No id</h3>' +
      '<div class="powerwiki-query-table"><h2 id="q">Query</h2></div><h4 id="d">Delta</h4>';
    expect(collectPageOutline(element)).toEqual([
      { slug: "a", text: "Alpha", level: 1 },
      { slug: "b", text: "Bravo x", level: 2 },
      { slug: "d", text: "Delta", level: 4 },
    ]);
  });
});

describe("On this page", () => {
  it("lists the headings in a sheet, and a tap jumps to one and reports its slug", () => {
    const activated = vi.fn();
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    const view = render({ onHeadingLinkActivated: activated });
    const button = view.querySelector<HTMLButtonElement>(".powerwiki-outline-button")!;
    expect(button.textContent).toBe("On this page");
    expect(button.getAttribute("aria-expanded")).toBe("false");

    click(button);
    const items = Array.from(view.querySelectorAll<HTMLButtonElement>(".powerwiki-outline-item"));
    expect(items.map((item) => item.textContent)).toEqual(["Release notes", "Install", "From source", "Wide table", "Diagram"]);
    expect(document.activeElement).toBe(items[0]);

    click(items[2]);
    expect(activated).toHaveBeenCalledWith("from-source");
    expect(scrolled).toContain("from-source");
    expect(view.querySelector(".powerwiki-outline-sheet")).toBeNull();
  });

  it("closes on Escape and gives focus back to its button", () => {
    const view = render({});
    const button = view.querySelector<HTMLButtonElement>(".powerwiki-outline-button")!;
    click(button);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(view.querySelector(".powerwiki-outline-sheet")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("is not offered for a page with fewer than two headings", () => {
    const view = render({ markdown: "# Only one\n\nText." });
    expect(view.querySelector(".powerwiki-outline-button")).toBeNull();
  });

  it("is not offered in the wide layout", () => {
    const view = render({ layout: "wide" });
    expect(view.querySelector(".powerwiki-outline-button")).toBeNull();
  });
});

describe("tables as cards", () => {
  it("shows a wide table as cards, and the toggle switches it back", () => {
    const view = render({});
    const table = view.querySelector("table")!;
    expect(table.getAttribute("data-pw-view")).toBe("cards");
    const toggle = view.querySelector<HTMLButtonElement>(".powerwiki-table-view-toggle")!;
    click(toggle);
    expect(table.getAttribute("data-pw-view")).toBe("table");
    expect(toggle.textContent).toBe("Show as cards");
  });

  it("leaves the table alone in the wide layout", () => {
    const view = render({ layout: "wide" });
    expect(view.querySelector("table")!.hasAttribute("data-pw-view")).toBe(false);
    expect(view.querySelector(".powerwiki-table-view-toggle")).toBeNull();
  });
});

describe("diagrams on a phone", () => {
  it("fit the width, and a tap opens the full-screen viewer", async () => {
    const view = render({});
    await vi.waitFor(() => expect(view.querySelector("pre.mermaid-rendered svg")).not.toBeNull());
    const svg = view.querySelector<SVGSVGElement>("pre.mermaid-rendered svg")!;
    expect(svg.style.minWidth).toBe("");
    click(svg.querySelector("text")!);
    const overlay = document.querySelector(".powerwiki-mermaid-zoom");
    expect(overlay).not.toBeNull();
    click(overlay!.querySelector('[aria-label="Close"]')!);
    expect(document.querySelector(".powerwiki-mermaid-zoom")).toBeNull();
  });

  it("keep their hover toolbar and readable width in the wide layout", async () => {
    const view = render({ layout: "wide" });
    await vi.waitFor(() => expect(view.querySelector("pre.mermaid-rendered svg")).not.toBeNull());
    await vi.waitFor(() => expect(view.querySelector<SVGSVGElement>("pre.mermaid-rendered svg")!.style.minWidth).toBe("630px"));
    click(view.querySelector("pre.mermaid-rendered text")!);
    expect(document.querySelector(".powerwiki-mermaid-zoom")).toBeNull();
  });
});
