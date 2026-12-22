// AB#1983: text first. A diagram or image that arrives after the text keeps a
// placeholder until it does, and gives the room back if it never will.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

async function render(markdown: string, onLoadImage: (url: string) => Promise<string>) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MarkdownPreview
        currentPath="/Page"
        markdown={markdown}
        onLoadImage={onLoadImage}
        onResolveImageSrc={(src) => `https://dev.azure.com/org/project/_apis/git/repositories/r/Items?path=${encodeURIComponent(src)}`}
      />
    );
  });
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

describe("an attachment image after the text", () => {
  it("has no source until it is fetched, so the stylesheet can keep its room", async () => {
    const element = await render("Some text.\n\n![diagram](/.attachments/d.drawio.png)", () => new Promise(() => {}));

    expect(element.textContent).toContain("Some text.");
    const image = element.querySelector("img")!;
    expect(image.hasAttribute("src")).toBe(false);
    expect(image.getAttribute("data-powerwiki-image-src")).toBe("/.attachments/d.drawio.png");
    expect(image.hasAttribute("data-powerwiki-image-failed")).toBe(false);
  });

  it("is marked failed when it cannot be fetched, which gives the room back", async () => {
    const element = await render("![diagram](/.attachments/d.drawio.png)", () => Promise.reject(new Error("403")));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(element.querySelector("img")!.hasAttribute("data-powerwiki-image-failed")).toBe(true);
  });
});
