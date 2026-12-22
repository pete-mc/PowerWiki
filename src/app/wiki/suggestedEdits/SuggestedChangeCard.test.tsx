import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LayoutModeContext, type LayoutMode } from "../../layout/layoutMode";
import { composeSuggestionText, parseSuggestion, type ParsedSuggestion } from "../../../wiki/suggestedEdit";
import { SuggestedChangeCard } from "./SuggestedChangeCard";

vi.mock("../MonacoDiffView", () => ({
  MonacoDiffView: ({ modified, original, sideBySide }: { modified: string; original: string; sideBySide?: boolean }) => (
    <div className="test-diff" data-side-by-side={String(sideBySide ?? true)}>
      <pre className="test-diff-original">{original}</pre>
      <pre className="test-diff-modified">{modified}</pre>
    </div>
  ),
}));

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function suggestion(base: string, proposed: string, summary = "Tidy"): ParsedSuggestion {
  const parsed = parseSuggestion(composeSuggestionText({ base, proposed, summary }));
  if (!parsed) {
    throw new Error("not a suggestion");
  }
  return parsed;
}

function render(props: Parameters<typeof SuggestedChangeCard>[0], mode: LayoutMode = "wide"): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <LayoutModeContext.Provider value={mode}>
        <SuggestedChangeCard {...props} />
      </LayoutModeContext.Provider>
    );
  });
  return container;
}

function button(element: HTMLElement, label: string): HTMLButtonElement {
  const found = [...element.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label);
  if (!found) {
    throw new Error(`No "${label}" button`);
  }
  return found;
}

describe("SuggestedChangeCard", () => {
  it("shows the change as a compact diff in plain DOM, with no editor", () => {
    const element = render({ resolved: false, suggestion: suggestion("one\ntwo\nthree\n", "one\n2\nthree\n") });

    expect(element.querySelector(".powerwiki-compact-diff")).not.toBeNull();
    expect(element.querySelector(".test-diff")).toBeNull();
    expect(element.querySelector("del.powerwiki-compact-diff-line")!.textContent).toBe("two");
    expect(element.querySelector("ins.powerwiki-compact-diff-line")!.textContent).toBe("2");
    expect([...element.querySelectorAll(".is-context")].map((line) => line.textContent)).toEqual(["one", "three"]);
  });

  it("renders comment text as text, never as markup", () => {
    const element = render({
      resolved: false,
      suggestion: suggestion("<b>safe</b>\n", '<img src=x onerror="alert(1)"> <script>bad()</script>\n'),
    });

    expect(element.querySelector("img, script, b")).toBeNull();
    expect(element.querySelector("ins")!.textContent).toBe('<img src=x onerror="alert(1)"> <script>bad()</script>');
  });

  it("keeps Apply and Dismiss, and hides them once resolved", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onDismiss = vi.fn(() => Promise.resolve());
    const element = render({ onApply, onDismiss, resolved: false, suggestion: suggestion("a\n", "b\n") });

    await act(async () => button(element, "Apply").click());
    await act(async () => button(element, "Dismiss").click());
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    act(() => root!.unmount());
    const resolved = render({ onApply, onDismiss, resolved: true, suggestion: suggestion("a\n", "b\n") });
    expect(() => button(resolved, "Apply")).toThrow();
    expect(button(resolved, "View full diff")).toBeTruthy();
  });

  it("opens the full diff side by side in a dialog, and closes it with Escape", () => {
    const element = render({ resolved: false, suggestion: suggestion("one\ntwo\n", "one\n2\n", "Numbers") });

    act(() => button(element, "View full diff").click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Suggested change — Numbers");
    expect(dialog.querySelector(".test-diff-original")!.textContent).toBe("one\ntwo");
    expect(dialog.querySelector(".test-diff-modified")!.textContent).toBe("one\n2");
    expect(dialog.querySelector(".test-diff")!.getAttribute("data-side-by-side")).toBe("true");
    expect(document.activeElement?.textContent).toBe("Close");

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows the full diff inline in a narrow window", () => {
    const element = render({ resolved: false, suggestion: suggestion("a\n", "b\n") }, "narrow");

    act(() => button(element, "View full diff").click());
    expect(document.querySelector(".test-diff")!.getAttribute("data-side-by-side")).toBe("false");
  });
});
