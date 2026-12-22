import { useEffect, useState } from "react";

import type { LayoutMode } from "../../layout/layoutMode";

/**
 * Whether headings offer "edit this section" (AB#1982).
 *
 * - narrow: always. That is a phone, where Monaco's touch selection is at its
 *   worst and the whole-page editor is the most to scroll through.
 * - medium: only on a touch screen. A phone turned sideways is medium (839px on
 *   a Pixel 7), and so is a tablet; both are touch-first. A narrow desktop
 *   window is medium too, but there the mouse and keyboard make Monaco fine and
 *   a pencil on every heading would be clutter.
 * - wide: never.
 */
export function sectionEditingAvailable(layout: LayoutMode, coarsePointer: boolean): boolean {
  return layout === "narrow" || (layout === "medium" && coarsePointer);
}

const COARSE_POINTER = "(pointer: coarse)";

/** Whether the primary pointer is a finger, following changes (a tablet docking a keyboard and trackpad). */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(() => queryCoarse()?.matches ?? false);

  useEffect(() => {
    const query = queryCoarse();
    if (!query) {
      return;
    }
    const update = () => setCoarse(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  return coarse;
}

function queryCoarse(): MediaQueryList | undefined {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(COARSE_POINTER) : undefined;
}
