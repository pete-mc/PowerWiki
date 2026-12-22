// The section editor, rendered: what is offered depends on what the host can
// do, and the toolbar edits the textarea's text.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SectionEditor, type SectionEditorProps } from "./SectionEditor";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

function render(overrides: Partial<SectionEditorProps> = {}): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const props: SectionEditorProps = {
    changed: false,
    heading: "Steps",
    onCancel: () => {},
    onChange: () => {},
    onOpenFullEditor: () => {},
    onSave: () => {},
    pageTitle: "Guide",
    saving: false,
    value: "## Steps\n\nOne\n",
    ...overrides,
  };
  act(() => {
    root!.render(<SectionEditor {...props} />);
  });
  return container;
}

describe("SectionEditor", () => {
  it("offers neither Add photo nor Suggest where the host has no uploads or comments", () => {
    const view = render();

    expect(view.querySelector('[aria-label="Add photo"]')).toBeNull();
    expect(view.querySelector('input[type="file"]')).toBeNull();
    expect(view.querySelector(".wiki-section-editor-suggest")).toBeNull();
  });

  it("asks for the camera, falling back to the file picker, where uploads work", () => {
    const view = render({ onUploadAttachment: vi.fn() });
    const input = view.querySelector<HTMLInputElement>('input[type="file"]');

    expect(view.querySelector('[aria-label="Add photo"]')).not.toBeNull();
    expect(input?.getAttribute("accept")).toBe("image/*");
    expect(input?.getAttribute("capture")).toBe("environment");
  });

  it("turns Save into Suggest while suggesting", () => {
    const onToggle = vi.fn();
    const view = render({
      changed: true,
      suggest: { enabled: true, onSummaryChange: () => {}, onToggle, summary: "" },
    });

    expect(view.querySelector(".wiki-section-editor-primary")?.textContent).toBe("Suggest");
    expect(view.querySelector('[aria-label="Summary of the suggestion"]')).not.toBeNull();
    act(() => view.querySelector<HTMLInputElement>('.wiki-section-editor-suggest input[type="checkbox"]')!.click());
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("keeps Save off until something changed", () => {
    expect(render().querySelector<HTMLButtonElement>(".wiki-section-editor-primary")?.disabled).toBe(true);
  });

  it("applies a toolbar button to the selection", () => {
    const onChange = vi.fn();
    const view = render({ onChange });
    const textarea = view.querySelector("textarea")!;
    textarea.setSelectionRange(10, 13);

    act(() => view.querySelector<HTMLButtonElement>('[aria-label="Bold"]')!.click());

    // jsdom has no insertText, so this is the fallback path: the new value.
    expect(onChange).toHaveBeenCalledWith("## Steps\n\n**One**\n");
  });
});
