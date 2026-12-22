import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";

const md = createMarkdownRenderer();

describe("sanitizeRenderedHtml", () => {
  it("sanitizes hostile HTML and URLs inside footnote content", () => {
    const markdown = 'Text[^n].\n\n[^n]: <img src=x onerror="alert(1)"> <script>alert(2)</script> <a href="javascript:alert(3)">bad</a>';
    const out = sanitizeRenderedHtml(md.render(markdown));
    const container = document.createElement("div");
    container.innerHTML = out;
    expect(container.querySelector(".footnote-item")).not.toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });
  it("strips script tags", () => {
    const out = sanitizeRenderedHtml("<p>hi</p><script>alert(1)</script>");
    expect(out).toContain("<p>hi</p>");
    expect(out).not.toContain("<script");
  });

  it("keeps id and class attributes (heading anchors, mermaid)", () => {
    const out = sanitizeRenderedHtml('<h1 id="x" class="y">t</h1>');
    expect(out).toContain('id="x"');
    expect(out).toContain('class="y"');
  });

  it("keeps the powerwiki data attributes", () => {
    const out = sanitizeRenderedHtml('<a data-powerwiki-work-item-id="5">#5</a>');
    expect(out).toContain('data-powerwiki-work-item-id="5"');
  });

  it("preserves work-item and query attributes through the full render + sanitize pipeline", () => {
    const out = sanitizeRenderedHtml(md.render("#42\n\n::: query-table abc :::"));
    expect(out).toContain('data-powerwiki-work-item-id="42"');
    expect(out).toContain('data-powerwiki-query-id="abc"');
  });
});

describe("sanitizeRenderedHtml - iframes", () => {
  const NOCOOKIE = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";

  function frames(html: string): HTMLIFrameElement[] {
    const container = document.createElement("div");
    container.innerHTML = sanitizeRenderedHtml(html);
    return Array.from(container.querySelectorAll("iframe"));
  }

  it.each([
    ["a non-allowlisted host", '<iframe src="https://evil.example/embed/dQw4w9WgXcQ"></iframe>'],
    ["the cookie-setting YouTube host", '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>'],
    ["a look-alike host", '<iframe src="https://www.youtube-nocookie.com.evil.example/embed/dQw4w9WgXcQ"></iframe>'],
    ["http", '<iframe src="http://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>'],
    ["a javascript: URL", '<iframe src="javascript:alert(1)"></iframe>'],
    ["a data: URL", '<iframe src="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>'],
    ["srcdoc", '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>'],
    ["no src", "<iframe></iframe>"],
    ["an allowlisted src hidden behind srcdoc", `<iframe srcdoc="<b>x</b>" src="javascript:alert(1)"></iframe>`]
  ])("strips an iframe with %s", (_name, html) => {
    expect(frames(html)).toHaveLength(0);
  });

  it("strips a frame nested inside an allowed one's markup", () => {
    expect(frames(`<div><iframe src="https://evil.example/"></iframe><iframe src="${NOCOOKIE}"></iframe></div>`).map((f) => f.src)).toEqual([NOCOOKIE]);
  });

  it("keeps an allowlisted frame but rebuilds its attributes", () => {
    const [frame] = frames(
      `<iframe src="${NOCOOKIE}?autoplay=1" sandbox="allow-scripts allow-top-navigation" allow="camera; microphone" ` +
        `onload="alert(1)" referrerpolicy="unsafe-url" name="x" style="position:fixed"></iframe>`
    );
    expect(frame).toBeDefined();
    expect(frame.getAttribute("src")).toBe(NOCOOKIE);
    expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation");
    expect(frame.getAttribute("allow")).not.toContain("camera");
    expect(frame.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(frame.getAttribute("loading")).toBe("lazy");
    for (const name of ["onload", "name", "style"]) {
      expect(frame.hasAttribute(name)).toBe(false);
    }
  });

  it("never lets a Markdown page plant a frame other than an embed", () => {
    const out = sanitizeRenderedHtml(
      md.render('<iframe src="https://evil.example/"></iframe>\n\n[x](javascript:alert(1))\n\n<iframe src="data:text/html,x"></iframe>', {
        linkEmbeds: "frames"
      })
    );
    const container = document.createElement("div");
    container.innerHTML = out;
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector('[href^="javascript:"], [src^="javascript:"], [src^="data:"]')).toBeNull();
  });
});
