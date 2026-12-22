import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HeaderSearch } from "./HeaderSearch";

let container: HTMLDivElement | undefined;
let root: Root | undefined;
let setQueryFromOutside: ((query: string) => void) | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
});

function Harness({ compact }: { readonly compact: boolean }) {
  const [query, setQuery] = useState("");
  setQueryFromOutside = setQuery;
  return (
    <>
      <HeaderSearch compact={compact} onQueryChange={setQuery} query={query} />
      <output>{query}</output>
    </>
  );
}

function mount(compact: boolean) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(<Harness compact={compact} />));
  return container;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("HeaderSearch", () => {
  it("is a full box when there is room", () => {
    const element = mount(false);

    expect(element.querySelector('input[aria-label="Search all pages"]')).not.toBeNull();
    expect(element.querySelector(".powerwiki-header-search-toggle")).toBeNull();
  });

  it("is an icon in a narrow window that opens a focused field over the header", () => {
    const element = mount(true);
    const toggle = element.querySelector<HTMLButtonElement>(".powerwiki-header-search-toggle")!;

    expect(element.querySelector("input")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle.click());
    const input = element.querySelector<HTMLInputElement>(".powerwiki-header-search-overlay input")!;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    type(input, "mermaid");
    expect(element.querySelector("output")!.textContent).toBe("mermaid");
  });

  it("collapses on Escape, clearing the query and returning focus to the icon", () => {
    vi.useFakeTimers();
    const element = mount(true);
    const toggle = element.querySelector<HTMLButtonElement>(".powerwiki-header-search-toggle")!;
    act(() => toggle.click());
    const input = element.querySelector<HTMLInputElement>(".powerwiki-header-search-overlay input")!;
    type(input, "query");

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    });
    act(() => vi.runAllTimers());

    expect(element.querySelector(".powerwiki-header-search-overlay")).toBeNull();
    expect(element.querySelector("output")!.textContent).toBe("");
    expect(document.activeElement).toBe(toggle);
  });

  it("collapses from the close button", () => {
    const element = mount(true);
    act(() => element.querySelector<HTMLButtonElement>(".powerwiki-header-search-toggle")!.click());

    act(() => element.querySelector<HTMLButtonElement>('[aria-label="Close search"]')!.click());
    expect(element.querySelector(".powerwiki-header-search-overlay")).toBeNull();
  });

  it("puts itself away when a chosen result clears the query", () => {
    const element = mount(true);
    act(() => element.querySelector<HTMLButtonElement>(".powerwiki-header-search-toggle")!.click());
    type(element.querySelector<HTMLInputElement>(".powerwiki-header-search-overlay input")!, "diagrams");

    // A result elsewhere in the page takes focus, then clears the query.
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => setQueryFromOutside!(""));
    expect(element.querySelector(".powerwiki-header-search-overlay")).toBeNull();
  });
});
