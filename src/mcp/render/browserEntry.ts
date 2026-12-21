// The render worker's page: PowerWiki's own rendering and export code, run in
// a headless browser the MCP server drives (see renderWorker.ts). Nothing here
// talks to Azure DevOps: images come from the server through
// `window.powerwikiLoadBytes`, so no token ever enters the page.

import "../../app/styles.css";

import { exportPagesToWord } from "../../export/exportWord";
import { toExportImage } from "../../export/imageMeta";
import { renderPageToElement } from "../../export/renderPageHtml";
import { readWordTemplate } from "../../export/wordTemplate";

type ThemeMode = "light" | "dark";

export interface RenderPage {
  readonly title: string;
  readonly path: string;
  readonly content: string;
}

declare global {
  interface Window {
    /** Exposed by the server: bytes of a wiki item (base64), or null. */
    powerwikiLoadBytes?: (src: string, pagePath: string) => Promise<string | null>;
    powerwikiRender: typeof api;
  }
}

/** Image sources are served by the worker's route, which asks the server for the bytes. */
function resolveImageSrc(src: string, currentPath: string): string | undefined {
  if (/^(?:[a-z]+:)?\/\//i.test(src) || src.startsWith("data:")) {
    return src;
  }
  return `/item?src=${encodeURIComponent(src)}&page=${encodeURIComponent(currentPath)}`;
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

const api = {
  /** Parses a diagram with Mermaid itself, so the caller gets the parser's own message. */
  async validateMermaid(source: string): Promise<{ ok: boolean; error?: string }> {
    const mermaid = (await import("mermaid")).default;
    try {
      await mermaid.parse(source);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message ?? String(error) };
    }
  },

  /**
   * Renders one Mermaid diagram into a visible box (so it can be
   * screenshotted). Returns the parser's message when it does not render.
   */
  async renderDiagram(source: string, theme: ThemeMode): Promise<{ ok: boolean; error?: string }> {
    document.body.innerHTML = "";
    document.body.style.background = theme === "dark" ? "#1e1e1e" : "#ffffff";
    const element = await renderPageToElement(`::: mermaid\n${source}\n:::\n`, { currentPath: "/", themeMode: theme });
    element.removeAttribute("style");
    element.id = "pw-diagram";
    element.style.display = "inline-block";
    element.style.padding = "16px";
    document.body.appendChild(element);
    const error = element.querySelector(".mermaid-error");
    if (error) {
      return { ok: false, error: (error.textContent ?? "").replace(/^Unable to render Mermaid diagram:\s*/, "") };
    }
    return { ok: element.querySelector("svg") !== null, error: element.querySelector("svg") ? undefined : "Nothing was drawn." };
  },

  /** Lays the pages out for printing; the server then saves the page as PDF. */
  async layoutForPdf(pages: readonly RenderPage[]): Promise<void> {
    document.body.innerHTML = "";
    document.body.style.background = "#ffffff";
    const root = document.createElement("div");
    root.className = "markdown-preview pw-print-root";
    const style = document.createElement("style");
    style.textContent = `
      body { margin: 0; color: #000; }
      .pw-print-page { break-after: page; }
      .pw-print-page:last-child { break-after: auto; }
      .pw-print-page img, .pw-print-page svg, .pw-print-page table, .pw-print-page pre { break-inside: avoid; max-width: 100%; }`;
    document.head.appendChild(style);
    for (const page of pages) {
      const element = await renderPageToElement(page.content, { currentPath: page.path, themeMode: "light", resolveImageSrc });
      const section = document.createElement("section");
      section.className = "pw-print-page";
      if (pages.length > 1) {
        const heading = document.createElement("h1");
        heading.textContent = page.title;
        section.appendChild(heading);
      }
      while (element.firstChild) {
        section.appendChild(element.firstChild);
      }
      element.remove();
      root.appendChild(section);
    }
    document.body.appendChild(root);
    // Wait for images (a missing one fires "error"), but never forever.
    const images = Promise.all(
      Array.from(document.images).map((image) =>
        image.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            })
      )
    );
    await Promise.race([images, new Promise((resolve) => setTimeout(resolve, 20_000))]);
  },

  /** Builds the .docx and returns it as base64. */
  async exportWord(pages: readonly RenderPage[], templateBase64?: string): Promise<string> {
    const template = templateBase64 ? await readWordTemplate(fromBase64(templateBase64).buffer as ArrayBuffer) : undefined;
    let result = "";
    await exportPagesToWord(
      pages,
      { themeMode: "light" },
      async (src, pagePath) => {
        const base64 = await window.powerwikiLoadBytes?.(src, pagePath);
        return base64 ? toExportImage(fromBase64(base64), src.split(/[?#]/)[0]) : null;
      },
      "export.docx",
      async (_name, blob) => {
        result = await toBase64(blob);
      },
      template
    );
    return result;
  }
};

window.powerwikiRender = api;
