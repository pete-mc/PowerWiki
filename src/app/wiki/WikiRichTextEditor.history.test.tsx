import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { WikiRichTextEditor } from "./WikiRichTextEditor";

it("restores authenticated images and resolved mentions after undo", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const loadImage = vi.fn().mockResolvedValue("blob:test-image");
  const loadMention = vi.fn().mockResolvedValue({ id: "12345678-1234-1234-1234-123456789abc", displayName: "Test User" });
  try {
    await act(async () => {
      root.render(<WikiRichTextEditor value={'![image](/.attachments/image.png) @<12345678-1234-1234-1234-123456789abc>'} onChange={() => {}} onResolveImageSrc={() => "https://example.test/image"} onLoadImage={loadImage} onLoadMention={loadMention} />);
    });
    const editor = container.querySelector<HTMLElement>(".wiki-richtext-editor")!;
    expect(editor.querySelector("img")?.getAttribute("src")).toBe("blob:test-image");
    expect(editor.textContent).toContain("@Test User");
    await act(async () => {
      editor.insertAdjacentHTML("beforeend", "<p>Changed</p>");
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertParagraph" }));
      editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, key: "z" }));
    });
    expect(editor.textContent).not.toContain("Changed");
    expect(editor.querySelector("img")?.getAttribute("src")).toBe("blob:test-image");
    expect(editor.textContent).toContain("@Test User");
  } finally {
    act(() => root.unmount());
    revoke.mockRestore();
    container.remove();
  }
});

describe("undo steps while typing", () => {
  async function renderEditor() {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<WikiRichTextEditor value="Start" onChange={() => {}} />);
    });
    const editor = container.querySelector<HTMLElement>(".wiki-richtext-editor")!;
    const paragraph = editor.querySelector("p")!;
    const type = (text: string) => {
      for (const character of text) {
        paragraph.append(character);
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: character }));
      }
    };
    const key = (init: KeyboardEventInit) =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    const cleanup = () => {
      act(() => root.unmount());
      container.remove();
    };
    return { editor, type, undo: () => key({ ctrlKey: true, key: "z" }), redo: () => key({ ctrlKey: true, key: "y" }), cleanup };
  }

  it("undoes one word at a time, not the whole run of typing", async () => {
    const { editor, type, undo, cleanup } = await renderEditor();
    try {
      await act(async () => type(" one two three"));
      expect(editor.textContent?.trim()).toBe("Start one two three");
      await act(async () => undo());
      expect(editor.textContent?.trim()).toBe("Start one two");
      await act(async () => undo());
      expect(editor.textContent?.trim()).toBe("Start one");
      await act(async () => undo());
      expect(editor.textContent?.trim()).toBe("Start");
    } finally {
      cleanup();
    }
  });

  it("starts a new undo step after a pause in typing", async () => {
    const now = vi.spyOn(Date, "now");
    const { editor, type, undo, cleanup } = await renderEditor();
    try {
      now.mockReturnValue(10_000);
      await act(async () => type("abc"));
      now.mockReturnValue(12_000);
      await act(async () => type("def"));
      await act(async () => undo());
      expect(editor.textContent?.trim()).toBe("Startabc");
    } finally {
      now.mockRestore();
      cleanup();
    }
  });

  it("redoes what was undone", async () => {
    const { editor, type, undo, redo, cleanup } = await renderEditor();
    try {
      await act(async () => type(" one two"));
      await act(async () => undo());
      expect(editor.textContent?.trim()).toBe("Start one");
      await act(async () => redo());
      expect(editor.textContent?.trim()).toBe("Start one two");
    } finally {
      cleanup();
    }
  });
});
