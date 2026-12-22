import { useEffect, useRef, useState, type RefObject } from "react";

import { INITIAL_BOTTOM_BAR_STATE, nextBottomBarState } from "./bottomBarVisibility";

/**
 * Whether the bottom bar shows, following the page's own scrolling (see
 * `nextBottomBarState`). The page scrolls in `.powerwiki-content`, not the
 * document, and scroll events do not bubble, so this listens on the shell in
 * the capture phase and reads only that element: a sheet or a code block
 * scrolling inside the page leaves the bar alone.
 */
export function useBottomBarVisibility(shellRef: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [visible, setVisible] = useState(true);
  const state = useRef(INITIAL_BOTTOM_BAR_STATE);

  useEffect(() => {
    state.current = INITIAL_BOTTOM_BAR_STATE;
    setVisible(true);
    const shell = shellRef.current;
    if (!enabled || !shell) {
      return;
    }
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("powerwiki-content")) {
        return;
      }
      state.current = nextBottomBarState(state.current, {
        maxScrollTop: target.scrollHeight - target.clientHeight,
        scrollTop: target.scrollTop
      });
      setVisible(state.current.visible);
    };
    shell.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => shell.removeEventListener("scroll", onScroll, { capture: true });
  }, [enabled, shellRef]);

  return visible;
}
