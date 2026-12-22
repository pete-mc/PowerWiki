import { useEffect, useState } from "react";

/**
 * How far the bottom of the visible area sits above the bottom of the layout
 * viewport: on a phone, the height of the on-screen keyboard when the browser
 * overlays it rather than resizing the page. Zero when nothing covers it.
 */
export function keyboardInset(layoutHeight: number, visualHeight: number, visualOffsetTop: number): number {
  const inset = layoutHeight - (visualHeight + visualOffsetTop);
  return inset > 0 ? Math.round(inset) : 0;
}

/**
 * Follows `visualViewport`, so something pinned to the bottom of the frame
 * can sit just above the keyboard. `visualViewport` exists in the Azure DevOps
 * frame and fires `resize` there (docs/azure-devops-constraints.md, "On a
 * phone"); where the host resizes the whole frame for the keyboard instead,
 * the inset stays zero and the frame's own bottom is already above it.
 */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const viewport = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!viewport) {
      return;
    }
    const update = () => setInset(keyboardInset(window.innerHeight, viewport.height, viewport.offsetTop));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);

  return inset;
}
