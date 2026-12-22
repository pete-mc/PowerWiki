import { useEffect, useState, type RefObject } from "react";

/** The part of `visualViewport` the inset is worked out from. */
export interface VisualViewportBox {
  readonly height: number;
  readonly offsetTop: number;
}

/**
 * How much of the bottom of the layout viewport is hidden, in CSS pixels: by
 * an on-screen keyboard laid over the page rather than resizing it. Where the
 * keyboard resizes the frame instead, the layout viewport shrinks with it and
 * this is 0, which is also right. Never negative; rounded so a fraction of a
 * pixel does not move anything.
 */
export function keyboardInset(innerHeight: number, viewport: VisualViewportBox | undefined): number {
  if (!viewport || !(innerHeight > 0) || !(viewport.height > 0)) {
    return 0;
  }
  return Math.max(0, Math.round(innerHeight - viewport.height - Math.max(0, viewport.offsetTop)));
}

/**
 * Calls `onChange` with the keyboard inset now and whenever `visualViewport`
 * resizes or scrolls; returns the unsubscribe. `visualViewport` fires `resize`
 * in the Azure DevOps frame (docs/azure-devops-constraints.md, "On a phone").
 * Where there is no `visualViewport`, nothing is called and the inset is 0.
 */
function followKeyboardInset(onChange: (inset: number) => void): () => void {
  const viewport = typeof window !== "undefined" ? window.visualViewport : null;
  if (!viewport) {
    return () => {};
  }
  const update = () => onChange(keyboardInset(window.innerHeight, viewport));
  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
  };
}

/** The CSS custom property the inset is published as, on the shell. */
export const KEYBOARD_INSET_PROPERTY = "--pw-keyboard-inset";

/**
 * Keeps `--pw-keyboard-inset` on the element up to date, so what is docked to
 * the bottom in CSS (the selection's Comment and Suggest edit, the comments
 * sheet's box) can sit above the keyboard (AB#1981).
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const element = ref.current;
    if (!element || !active) {
      element?.style.removeProperty(KEYBOARD_INSET_PROPERTY);
      return;
    }
    const stop = followKeyboardInset((inset) => element.style.setProperty(KEYBOARD_INSET_PROPERTY, `${inset}px`));
    return () => {
      stop();
      element.style.removeProperty(KEYBOARD_INSET_PROPERTY);
    };
  }, [active, ref]);
}

/**
 * The keyboard inset as a number, for a component that positions itself (the
 * section editor's toolbar, AB#1982). It is offered in the medium layout on a
 * touch screen too, where the shell does not publish the CSS property.
 */
export function useKeyboardInsetPixels(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => followKeyboardInset(setInset), []);
  return inset;
}
