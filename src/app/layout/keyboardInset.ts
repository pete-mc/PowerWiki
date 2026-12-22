import { useEffect, type RefObject } from "react";

/** The part of `visualViewport` the inset is worked out from. */
export interface VisualViewportBox {
  readonly height: number;
  readonly offsetTop: number;
}

/**
 * How much of the bottom of the layout viewport is hidden, in CSS pixels: by
 * an on-screen keyboard laid over the page rather than resizing it (AB#1981).
 * Where the keyboard resizes the frame instead, the layout viewport shrinks
 * with it and this is 0, which is also right. Never negative; rounded so a
 * fraction of a pixel does not move anything.
 */
export function keyboardInset(innerHeight: number, viewport: VisualViewportBox | undefined): number {
  if (!viewport || !(innerHeight > 0) || !(viewport.height > 0)) {
    return 0;
  }
  return Math.max(0, Math.round(innerHeight - viewport.height - Math.max(0, viewport.offsetTop)));
}

/** The CSS custom property the inset is published as, on the shell. */
export const KEYBOARD_INSET_PROPERTY = "--pw-keyboard-inset";

/**
 * Keeps `--pw-keyboard-inset` on the element up to date with `visualViewport`,
 * so what is docked to the bottom (the selection's Comment and Suggest edit, the
 * comments sheet's box) can sit above the keyboard. `visualViewport` fires
 * `resize` in the hub frame when the host resizes it (measured, AB#1978).
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const element = ref.current;
    const viewport = typeof window !== "undefined" ? window.visualViewport : null;
    if (!element || !active || !viewport) {
      element?.style.removeProperty(KEYBOARD_INSET_PROPERTY);
      return;
    }
    const update = () => {
      element.style.setProperty(KEYBOARD_INSET_PROPERTY, `${keyboardInset(window.innerHeight, viewport)}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      element.style.removeProperty(KEYBOARD_INSET_PROPERTY);
    };
  }, [active, ref]);
}
