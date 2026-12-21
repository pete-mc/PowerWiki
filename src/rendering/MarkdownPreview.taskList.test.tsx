// Task list checkboxes in the preview: read-only unless the caller can save,
// and put back when a save does not keep the change.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";

const MARKDOWN = "# Tasks\n\n- [ ] first\n- [x] second\n";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

async function render(onToggleTask?: (line: number, checked: boolean) => Promise<boolean>): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<MarkdownPreview markdown={MARKDOWN} onToggleTask={onToggleTask} />);
  });
  return container;
}

function boxes(element: HTMLElement): HTMLInputElement[] {
  return [...element.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox")];
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
});

describe("MarkdownPreview task lists", () => {
  it("leaves checkboxes read-only when nothing can save them", async () => {
    const element = await render();

    expect(boxes(element).map((box) => box.disabled)).toEqual([true, true]);
  });

  it("enables checkboxes and reports the source line and chosen state", async () => {
    const onToggleTask = vi.fn(() => Promise.resolve(true));
    const element = await render(onToggleTask);
    const [first] = boxes(element);

    expect(first.disabled).toBe(false);
    await act(async () => {
      first.click();
    });

    expect(onToggleTask).toHaveBeenCalledWith(3, true);
    expect(first.checked).toBe(true);
  });

  it("holds every checkbox read-only while a save is in flight", async () => {
    let finish: (kept: boolean) => void = () => {};
    const onToggleTask = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const element = await render(onToggleTask);
    const [first, second] = boxes(element);

    await act(async () => {
      first.click();
    });
    expect(second.disabled).toBe(true);

    await act(async () => {
      finish(true);
    });
    expect(second.disabled).toBe(false);
  });

  it("puts the checkbox back when the change was not kept", async () => {
    const element = await render(() => Promise.resolve(false));
    const [, second] = boxes(element);

    await act(async () => {
      second.click();
    });

    expect(second.checked).toBe(true);
  });

  it("puts the checkbox back when saving throws", async () => {
    const element = await render(() => Promise.reject(new Error("offline")));
    const [first] = boxes(element);

    await act(async () => {
      first.click();
    });

    expect(first.checked).toBe(false);
    expect(first.disabled).toBe(false);
  });
});
