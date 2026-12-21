import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";

const md = createMarkdownRenderer();
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const NOCOOKIE = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";

function render(markdown: string, linkEmbeds?: "frames" | "links"): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = sanitizeRenderedHtml(md.render(markdown, { linkEmbeds }));
  return container;
}

describe("linkEmbedsPlugin", () => {
  it.each([
    ["a pasted URL", YT],
    ["an autolink", `<${YT}>`],
    ["a link whose text is its URL", `[${YT}](${YT})`]
  ])("embeds %s on a line of its own", (_name, markdown) => {
    const container = render(`Intro\n\n${markdown}\n\nOutro`, "frames");
    const frame = container.querySelector("figure.powerwiki-embed iframe");
    expect(frame?.getAttribute("src")).toBe(NOCOOKIE);
    expect(frame?.getAttribute("loading")).toBe("lazy");
    expect(frame?.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(frame?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(frame?.getAttribute("sandbox")).not.toContain("allow-top-navigation");
    expect(frame?.getAttribute("title")).toBe("YouTube video");

    const open = container.querySelector<HTMLAnchorElement>("figure.powerwiki-embed figcaption a");
    expect(open?.getAttribute("href")).toBe(YT);
    expect(open?.textContent).toBe("Open original on YouTube");
    expect(container.querySelector("figure")?.getAttribute("data-powerwiki-embed")).toBe("youtube");
    expect(container.querySelector("figure")?.getAttribute("data-powerwiki-line")).toBe("3");
  });

  it.each([
    ["a link with other text", `[Our demo](${YT})`],
    ["a URL inside a sentence", `Watch ${YT} later`],
    ["two links on one line", `${YT} ${YT}`],
    ["a link that is not allowlisted", "https://example.com/watch?v=dQw4w9WgXcQ"],
    ["an http link", "http://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["a tight list item", `- ${YT}`]
  ])("leaves %s as a link", (_name, markdown) => {
    const container = render(markdown, "frames");
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector(".powerwiki-embed")).toBeNull();
  });

  it("leaves the link untouched when no mode is given", () => {
    const container = render(YT);
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(YT);
    expect(container.querySelector("a")?.textContent).toBe(YT);
  });

  it("renders a labelled link, not a frame, in links mode (export)", () => {
    const container = render(`https://app.powerbi.com/groups/me/reports/aaaaaaaa-0000-1111-2222-bbbbbbbbbbbb`, "links");
    expect(container.querySelector("iframe")).toBeNull();
    const link = container.querySelector<HTMLAnchorElement>("p.powerwiki-embed-link a");
    expect(link?.textContent).toBe("Open original on Power BI");
    expect(link?.getAttribute("href")).toBe("https://app.powerbi.com/groups/me/reports/aaaaaaaa-0000-1111-2222-bbbbbbbbbbbb");
  });

  it("embeds inside a blockquote", () => {
    const container = render(`> ${YT}`, "frames");
    expect(container.querySelector("blockquote iframe")?.getAttribute("src")).toBe(NOCOOKIE);
  });
});
