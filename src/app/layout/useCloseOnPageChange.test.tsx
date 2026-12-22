import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isPageChange, useCloseOnPageChange } from "./useCloseOnPageChange";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function Harness({ onClose, path }: { readonly onClose: () => void; readonly path: string | undefined }) {
  useCloseOnPageChange(path, onClose);
  return null;
}

function renderWith(path: string | undefined, onClose: () => void) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() => root?.render(<Harness onClose={onClose} path={path} />));
}

describe("isPageChange", () => {
  it("is a move from one page to another", () => {
    expect(isPageChange("/Home", "/Guide")).toBe(true);
  });

  it("is not the first page arriving, nor a page going away", () => {
    expect(isPageChange(undefined, "/Home")).toBe(false);
    expect(isPageChange("/Home", undefined)).toBe(false);
  });

  it("treats two spellings of one path as the same page", () => {
    expect(isPageChange("/Guide/Setup", "Guide/Setup/")).toBe(false);
  });
});

describe("useCloseOnPageChange", () => {
  it("stays open when the first page finishes loading after the drawer opened", () => {
    // The hub: the header (and the drawer's button) is ready seconds before the
    // first page, which arrives while the drawer is open.
    const onClose = vi.fn();
    renderWith(undefined, onClose);
    renderWith("/PowerWiki Showcase/New in 2.0/Embeds", onClose);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes when the page changes to another", () => {
    const onClose = vi.fn();
    renderWith("/Home", onClose);
    renderWith("/Guide", onClose);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close for a reload of the same page, or a new close callback", () => {
    const onClose = vi.fn();
    renderWith("/Home", onClose);
    renderWith(undefined, onClose);
    renderWith("/Home", onClose);
    renderWith("/Home", vi.fn());
    renderWith("Home/", onClose);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("compares with the last page there was across a gap", () => {
    const onClose = vi.fn();
    renderWith("/Home", onClose);
    renderWith(undefined, onClose);
    renderWith("/Guide", onClose);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
