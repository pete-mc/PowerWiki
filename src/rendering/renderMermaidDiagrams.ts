// Mermaid is large (the biggest slice of the main bundle), so it's loaded as a
// separate async chunk the first time a diagram actually needs rendering, rather
// than up front on every hub load. The chunk is fetched from the extension's own
// CDN dist/ path via webpack's "auto" publicPath.
type MermaidApi = (typeof import("mermaid"))["default"];

let mermaidPromise: Promise<MermaidApi> | undefined;
// Mermaid is a singleton with global config, and both the live preview and the
// exporters drive it. Remember the last theme applied so a render never
// inherits another caller's settings.
let currentTheme: string | null = null;
let diagramId = 0;
// Nodes a render pass has claimed but not yet drawn. Passes can overlap (the
// preview starts one when a query chart arrives while another is still loading
// Mermaid), and a node drawn by both would be read back as SVG text the second
// time and turn into a parse error.
const claimedNodes = new WeakSet<HTMLElement>();

/** Kept on each rendered node so exporters can fall back to the source. */
export const MERMAID_SOURCE_ATTR = "data-mermaid-source";
/** The Mermaid theme a node was drawn with, so a host theme change can redraw it. */
const MERMAID_THEME_ATTR = "data-mermaid-theme";

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= Promise.all([
    import("mermaid"),
    import("@mermaid-js/layout-elk"),
    import("@mermaid-js/plugin-math"),
    import("@mermaid-js/plugin-hand-drawn/loader"),
  ]).then(async ([{ default: mermaid }, { elkLayouts }, { math }, { handDrawnLoader }]) => {
    // Mermaid 12 drew these out of the box; Mermaid 13 moved them into plugins.
    // Registering them keeps existing pages that use `layout: elk`, `$$…$$`
    // maths in a label, or `look: handDrawn` rendering as they did. Each one
    // fetches its heavy part (ELK, MathJax, Rough.js) only when a diagram uses it.
    await mermaid.registerPlugins([elkLayouts, math, handDrawnLoader]);
    return mermaid;
  });
  mermaidPromise.catch(() => {
    // A failed chunk download (flaky network) should not poison every later render.
    mermaidPromise = undefined;
  });
  return mermaidPromise;
}

/**
 * Renders every unprocessed <pre class="mermaid"> block inside the container.
 *
 *   1. markdown-it emits <pre class="mermaid">SOURCE</pre> for fenced blocks
 *   2. each node's .textContent is rendered to an SVG string by mermaid.render()
 *   3. the node's content is replaced by that SVG
 *
 * No post-render sanitization: Mermaid 13 draws every label as SVG <text> and
 * escapes it (HTML tags in a label are shown as written, apart from the <br>,
 * <b>, <i> and Markdown-string formatting it supports natively), refuses
 * `javascript:` links, and emits no author stylesheet. securityLevel "strict"
 * still applies on top.
 */
export async function renderMermaidDiagrams(
  container: HTMLElement,
  mode?: "dark" | "light"
): Promise<void> {
  normalizeMermaidCodeBlocks(container);
  const theme = resolveTheme(mode);
  resetDiagramsDrawnInAnotherTheme(container, theme);

  const nodes = Array.from(container.querySelectorAll<HTMLElement>(
    "pre.mermaid:not([data-processed='true'])"
  )).filter((node) => !claimedNodes.has(node));

  if (nodes.length === 0) {
    return;
  }
  for (const node of nodes) {
    claimedNodes.add(node);
  }

  try {
    const mermaid = await loadMermaid();
    ensureMermaidInitialized(mermaid, theme);

    for (const node of nodes) {
      await renderMermaidNode(mermaid, node);
      node.setAttribute(MERMAID_THEME_ATTR, theme);
      claimedNodes.delete(node);
    }
  } catch (error: unknown) {
    for (const node of nodes) {
      renderMermaidError(node, error);
    }
  } finally {
    for (const node of nodes) {
      claimedNodes.delete(node);
    }
  }
}

/**
 * Turns diagrams drawn with a different theme back into unprocessed source, so
 * the render that follows redraws them. A host theme change re-runs
 * renderMermaidDiagrams on the same container; without this every diagram
 * already on the page would keep the old theme's colours until the page was
 * reopened.
 */
function resetDiagramsDrawnInAnotherTheme(container: HTMLElement, theme: string): void {
  const drawn = container.querySelectorAll<HTMLElement>(`pre[${MERMAID_THEME_ATTR}]`);
  for (const node of Array.from(drawn)) {
    const source = node.getAttribute(MERMAID_SOURCE_ATTR);
    if (node.getAttribute(MERMAID_THEME_ATTR) === theme || source === null) {
      continue;
    }
    node.classList.remove("mermaid-rendered", "mermaid-error");
    node.classList.add("mermaid");
    node.removeAttribute("data-processed");
    node.removeAttribute(MERMAID_THEME_ATTR);
    // The diagram toolbar marks the node it was added to; a redrawn node needs a new one.
    delete node.dataset.tools;
    node.textContent = source;
  }
}

function resolveTheme(mode?: "dark" | "light"): string {
  // Prefer the explicit Azure DevOps theme mode passed by the caller; fall back
  // to the OS preference only when it isn't supplied.
  if (mode) {
    return mode === "dark" ? "dark" : "default";
  }

  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "default";
}

function ensureMermaidInitialized(mermaid: MermaidApi, theme: string): void {
  if (currentTheme === theme) {
    return;
  }

  mermaid.initialize({
    // Mermaid 12 switched these diagram types to the ELK layout. Keep dagre so
    // pages already in the wiki don't re-flow; front matter can still opt in
    // with `layout: elk`. Pinned per diagram type, not globally: a global
    // layout would also override the engines mindmaps and swimlanes choose.
    flowchart: { layout: "dagre" },
    class: { layout: "dagre" },
    state: { layout: "dagre" },
    er: { layout: "dagre" },
    requirement: { layout: "dagre" },
    logLevel: "error",
    securityLevel: "strict",
    startOnLoad: false,
    // While a diagram is being edited its source is briefly invalid on almost
    // every keystroke. renderMermaidNode shows a small inline message instead
    // of Mermaid's own error graphic.
    suppressErrorRendering: true,
    theme: theme as Parameters<typeof mermaid.initialize>[0]["theme"],
  });
  currentTheme = theme;
}

function normalizeMermaidCodeBlocks(container: HTMLElement): void {
  const codeBlocks = container.querySelectorAll<HTMLElement>(
    "pre > code.language-mermaid, pre > code.lang-mermaid"
  );

  for (const codeBlock of Array.from(codeBlocks)) {
    const pre = codeBlock.parentElement;
    if (!pre || pre.classList.contains("mermaid")) {
      continue;
    }

    pre.classList.add("mermaid");
    pre.textContent = codeBlock.textContent ?? "";
  }
}

async function renderMermaidNode(mermaid: MermaidApi, node: HTMLElement): Promise<void> {
  const source = node.textContent?.trim() ?? "";
  if (!source) {
    return;
  }

  node.setAttribute("data-processed", "true");
  // innerHTML is about to be replaced by the SVG, so stash the source: the Word
  // export falls back to it when a diagram can't be rasterized.
  node.setAttribute(MERMAID_SOURCE_ATTR, source);

  // Validate the source before rendering. While a diagram is edited it is
  // briefly invalid on almost every keystroke; mermaid.parse() with
  // suppressErrors returns false for bad input, so we can show a small inline
  // message and skip the render entirely.
  let parsed: unknown = false;
  try {
    parsed = await mermaid.parse(source, { suppressErrors: true });
  } catch {
    parsed = false;
  }
  if (!parsed) {
    renderMermaidError(node, new Error("The diagram source is not valid yet."));
    return;
  }

  const id = `powerwiki-mermaid-${++diagramId}`;
  try {
    const { svg } = await mermaid.render(id, source);
    node.classList.remove("mermaid");
    node.classList.add("mermaid-rendered");
    node.innerHTML = svg;
  } catch (error: unknown) {
    renderMermaidError(node, error);
  }
}

function renderMermaidError(node: HTMLElement, error: unknown): void {
  node.setAttribute("data-processed", "true");
  node.classList.remove("mermaid");
  node.classList.add("mermaid-error");
  node.textContent = formatMermaidError(error);
}

function formatMermaidError(error: unknown): string {
  if (error instanceof Error) {
    return `Unable to render Mermaid diagram: ${error.message}`;
  }

  return "Unable to render Mermaid diagram.";
}
