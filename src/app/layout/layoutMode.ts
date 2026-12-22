import { createContext, useContext, useLayoutEffect, useState, type RefObject } from "react";

/**
 * How much room the app has, from its own width - not the browser window's.
 *
 * In Azure DevOps the app is an iframe beside the host's own navigation, and in
 * VS Code it is a webview panel that is often a third of the screen; in both the
 * only width that means anything is the one the app was given.
 *
 * - wide: the page tree and the comments drawer are docked beside the page.
 * - medium: the tree can collapse, and the comments drawer overlays the page
 *   instead of squeezing it.
 * - narrow: one column; the tree is a slide-in drawer and comments a sheet.
 */
export type LayoutMode = "medium" | "narrow" | "wide";

/** The smallest width, in CSS pixels, of each mode above narrow. */
export const LAYOUT_WIDE_MIN = 1100;
export const LAYOUT_MEDIUM_MIN = 760;

export function layoutModeForWidth(width: number): LayoutMode {
  // An element that has not been laid out (a test DOM, a hidden panel) reports
  // zero; treat it as wide, the layout every host had before modes existed.
  if (!(width > 0) || width >= LAYOUT_WIDE_MIN) {
    return "wide";
  }
  return width >= LAYOUT_MEDIUM_MIN ? "medium" : "narrow";
}

/**
 * The layout mode of an element, following its size. Uses a ResizeObserver, so
 * a host resizing the iframe or a user dragging a VS Code panel both count.
 */
export function useElementLayoutMode(ref: RefObject<HTMLElement | null>): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>("wide");

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const update = (width: number) => setMode(layoutModeForWidth(width));
    update(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      update(entry ? entry.contentRect.width : element.getBoundingClientRect().width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return mode;
}

/** The shell's layout mode, for components below it that lay out differently. */
export const LayoutModeContext = createContext<LayoutMode>("wide");

export function useLayoutMode(): LayoutMode {
  return useContext(LayoutModeContext);
}
