// Comments on selected text, laid over the page view's rendered preview.
//
// Wraps the preview rather than living inside it: the renderer stays unaware of
// comments, and the editor's own preview (which has no wrapper) never offers
// them. The layer
//
//   - offers a floating "Comment" button on a text selection, then a comment box,
//     and "Suggest edit", which opens the editor in suggestion mode;
//   - finds each open thread's passage in the current page (`reanchor.ts`) and
//     paints it with the CSS Custom Highlight API (`commentHighlights.ts`);
//   - opens a thread when its passage is clicked, and scrolls to and flashes a
//     thread's passage when the panel asks it to.
//
// The page text is re-read whenever the preview's DOM changes (late-rendered
// diagrams, query tables), so anchors follow what is actually on screen.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  ACTIVE_COMMENT_HIGHLIGHT,
  COMMENT_HIGHLIGHT,
  DRAFT_COMMENT_HIGHLIGHT,
  clearCommentHighlights,
  paintHighlight,
} from "./commentHighlights";
import type { CommentThread } from "./commentThreads";
import {
  anchorFromRange,
  buildPreviewTextIndex,
  offsetForPoint,
  rangeForBlock,
  rangeForOffsets,
  type PreviewTextIndex,
  type SelectionAnchor,
} from "./previewTextModel";
import { useLayoutMode } from "../../layout/layoutMode";
import { isInteractiveClickTarget } from "./passageClick";
import { resolveAnchor, type AnchorResolution } from "./reanchor";

interface AnchoredCommentsLayerProps {
  readonly children: ReactNode;
  /** Off where comments cannot be posted (no comments capability, no page id). */
  readonly enabled: boolean;
  /** Open (unresolved) threads; only those with an anchor are painted. */
  readonly threads: readonly CommentThread[];
  /** The page version the comments are made against, recorded in the anchor. */
  readonly commit?: string;
  readonly activeThreadId?: number;
  /** Changes each time the panel asks to bring the active thread's passage into view. */
  readonly focusRequest?: number;
  readonly onCreate: (selection: SelectionAnchor, body: string) => Promise<boolean>;
  /** Suggests an edit starting from the selection (AB#1952). Omitted where suggestions are not offered. */
  readonly onSuggest?: (selection: SelectionAnchor) => void;
  readonly onResolutions: (resolutions: ReadonlyMap<number, AnchorResolution>) => void;
  readonly onThreadActivated: (threadId: number) => void;
}

interface Point {
  readonly left: number;
  readonly top: number;
}

const FLASH_MS = 1600;

export function AnchoredCommentsLayer({
  activeThreadId,
  children,
  commit,
  enabled,
  focusRequest,
  onCreate,
  onResolutions,
  onSuggest,
  onThreadActivated,
  threads,
}: AnchoredCommentsLayerProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  // On a phone the controls sit in a tray along the bottom of what is visible,
  // above the bottom bar and above the on-screen keyboard (AB#1981), rather
  // than beside the selection, where the phone's own selection menu and the
  // keyboard would cover them.
  const docked = useLayoutMode() === "narrow";
  const [index, setIndex] = useState<PreviewTextIndex>();
  const [pending, setPending] = useState<{ selection: SelectionAnchor; at: Point }>();
  const [composing, setComposing] = useState(false);

  // The floating controls hang left from the selection's right edge, so a
  // selection near the start of a line in a narrow window would push them off
  // screen. Nudge each one back inside the page view and the window.
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || !pending || docked) {
      return;
    }
    keepFloatingControlsInView(wrapper);
  }, [composing, docked, pending]);
  // Read by the selection handlers, which can run from a timer scheduled
  // before the comment box opened.
  const composingRef = useRef(false);
  composingRef.current = composing;
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [flashing, setFlashing] = useState(false);

  const previewElement = useCallback(
    () => wrapperRef.current?.querySelector<HTMLElement>(".markdown-preview") ?? undefined,
    []
  );

  // Re-read the page text whenever the preview changes. Debounced: Mermaid and
  // the query tables mutate it in bursts after the first paint.
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || !enabled) {
      setIndex(undefined);
      return;
    }
    let timer: number | undefined;
    const rebuild = () => {
      const preview = previewElement();
      setIndex(preview ? buildPreviewTextIndex(preview) : undefined);
    };
    rebuild();
    const observer = new MutationObserver((mutations) => {
      // The layer's own button and comment box are not page content.
      const preview = previewElement();
      if (!mutations.some((mutation) => !preview || preview.contains(mutation.target))) {
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(rebuild, 120);
    });
    observer.observe(wrapper, { characterData: true, childList: true, subtree: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [enabled, previewElement]);

  const resolutions = useMemo(() => {
    const map = new Map<number, AnchorResolution>();
    if (!index) {
      return map;
    }
    for (const thread of threads) {
      if (thread.anchor && !thread.resolved) {
        map.set(thread.root.id, resolveAnchor(thread.anchor, index));
      }
    }
    return map;
  }, [index, threads]);

  useEffect(() => {
    onResolutions(resolutions);
  }, [onResolutions, resolutions]);

  const rangeFor = useCallback(
    (resolution: AnchorResolution | undefined): Range | undefined => {
      if (!index || resolution?.status !== "anchored") {
        return undefined;
      }
      return (
        rangeForOffsets(index, resolution.start, resolution.end) ??
        (resolution.block !== undefined ? rangeForBlock(index, resolution.block) : undefined)
      );
    },
    [index]
  );

  // Paint: every open thread's passage, the selected one more strongly while
  // it flashes, and the selection being commented on.
  useEffect(() => {
    if (!enabled) {
      clearCommentHighlights();
      return;
    }
    const all: Range[] = [];
    for (const resolution of resolutions.values()) {
      const range = rangeFor(resolution);
      if (range) all.push(range);
    }
    paintHighlight(COMMENT_HIGHLIGHT, all);

    const active = flashing && activeThreadId !== undefined ? rangeFor(resolutions.get(activeThreadId)) : undefined;
    paintHighlight(ACTIVE_COMMENT_HIGHLIGHT, active ? [active] : []);

    const draftRange = composing && pending && index
      ? rangeForOffsets(index, pending.selection.start, pending.selection.end)
      : undefined;
    paintHighlight(DRAFT_COMMENT_HIGHLIGHT, draftRange ? [draftRange] : []);
  }, [activeThreadId, composing, enabled, flashing, index, pending, rangeFor, resolutions]);

  useEffect(() => () => clearCommentHighlights(), []);

  // Bring the selected thread's passage into view and flash it.
  useEffect(() => {
    if (focusRequest === undefined || activeThreadId === undefined) {
      return;
    }
    const range = rangeFor(resolutions.get(activeThreadId));
    if (!range) {
      return;
    }
    const target = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
    target?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    setFlashing(true);
    const timer = window.setTimeout(() => setFlashing(false), FLASH_MS);
    return () => window.clearTimeout(timer);
    // Only a new request should scroll, not a re-anchor of the same thread.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const offerForSelection = useCallback(() => {
    if (!enabled || composingRef.current) {
      return;
    }
    const wrapper = wrapperRef.current;
    const preview = previewElement();
    const selection = window.getSelection();
    if (!wrapper || !preview || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPending(undefined);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!preview.contains(range.commonAncestorContainer)) {
      setPending(undefined);
      return;
    }
    const current = buildPreviewTextIndex(preview);
    setIndex(current);
    const selectionAnchor = anchorFromRange(current, range, commit);
    if (!selectionAnchor) {
      setPending(undefined);
      return;
    }
    const box = range.getBoundingClientRect();
    const frame = wrapper.getBoundingClientRect();
    setPending({
      selection: selectionAnchor,
      at: { left: Math.max(0, box.right - frame.left), top: Math.max(0, box.bottom - frame.top + 6) },
    });
  }, [commit, enabled, previewElement]);

  // A phone selects with a long press and its handles, which raise no mouseup:
  // offer once the selection has settled.
  useEffect(() => {
    if (!enabled || !docked) {
      return;
    }
    let timer: number | undefined;
    const onSelectionChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(offerForSelection, 250);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.clearTimeout(timer);
    };
  }, [docked, enabled, offerForSelection]);

  // A collapsed selection (a click elsewhere) withdraws the offer.
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!composingRef.current && (!selection || selection.isCollapsed)) {
        setPending(undefined);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [enabled]);

  // A new page, or comments switched off, drops any half-written comment.
  useEffect(() => {
    if (!enabled) {
      setPending(undefined);
      setComposing(false);
    }
  }, [enabled]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled || !index || resolutions.size === 0) {
      return;
    }
    const target = event.target as Element;
    if (isInteractiveClickTarget(target)) {
      return;
    }
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      return;
    }
    const threadId = hitTest(index, resolutions, event.clientX, event.clientY, target);
    if (threadId !== undefined) {
      onThreadActivated(threadId);
    }
  };

  const submit = async () => {
    const body = draft.trim();
    if (!pending || !body || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      const saved = await onCreate(pending.selection, body);
      if (saved) {
        setDraft("");
        setComposing(false);
        setPending(undefined);
        window.getSelection()?.removeAllRanges();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancel = () => {
    setComposing(false);
    setPending(undefined);
    setDraft("");
  };

  // Beside the selection on a wide page; in the tray (no position) on a phone.
  const floating = (at: Point, below: number) => (docked ? undefined : { left: at.left, top: at.top + below });
  const controls = (
    <>
      {enabled && pending && !composing ? (
        <button
          className="powerwiki-anchored-offer"
          // Keep the selection: a mousedown on a button would otherwise clear it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setComposing(true)}
          style={floating(pending.at, 0)}
          type="button"
        >
          Comment
        </button>
      ) : null}
      {enabled && pending && !composing && onSuggest ? (
        <button
          className="powerwiki-anchored-suggest"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const selection = pending.selection;
            setPending(undefined);
            window.getSelection()?.removeAllRanges();
            onSuggest(selection);
          }}
          // Below the Comment button, right-aligned with it.
          style={floating(pending.at, 32)}
          type="button"
        >
          Suggest edit
        </button>
      ) : null}
      {enabled && pending && composing ? (
        <div
          aria-label="Comment on the selected text"
          className="powerwiki-anchored-compose"
          role="dialog"
          style={floating(pending.at, 0)}
        >
          <blockquote className="powerwiki-anchored-compose-quote">
            {pending.selection.label && !pending.selection.anchor.exact
              ? pending.selection.label
              : truncate(pending.selection.anchor.exact, 160)}
          </blockquote>
          <textarea
            aria-label="Comment"
            autoFocus
            disabled={submitting}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void submit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancel();
              }
            }}
            placeholder="Add a comment"
            rows={3}
            value={draft}
          />
          <div className="powerwiki-anchored-compose-actions">
            <button disabled={submitting} onClick={cancel} type="button">
              Cancel
            </button>
            <button
              className="powerwiki-comments-submit"
              disabled={submitting || draft.trim().length === 0}
              onClick={() => void submit()}
              type="button"
            >
              {submitting ? "Adding…" : "Comment"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <div
      className="powerwiki-anchored-layer"
      // Tells tests (and anyone inspecting) that selections are being offered.
      data-anchored-comments={enabled ? "on" : "off"}
      onClick={handleClick}
      onKeyUp={(event) => {
        if (event.shiftKey || event.key === "Shift") offerForSelection();
      }}
      onMouseUp={(event) => {
        if (!(event.target as Element).closest(".powerwiki-anchored-offer, .powerwiki-anchored-suggest, .powerwiki-anchored-compose")) {
          window.setTimeout(offerForSelection, 0);
        }
      }}
      ref={wrapperRef}
    >
      {children}
      {enabled && pending ? (
        docked ? (
          <div className="powerwiki-anchored-tray">{controls}</div>
        ) : (
          controls
        )
      ) : null}
    </div>
  );
}

/** Which open thread's passage is under the pointer, if any. */
function hitTest(
  index: PreviewTextIndex,
  resolutions: ReadonlyMap<number, AnchorResolution>,
  x: number,
  y: number,
  target: Element
): number | undefined {
  const point = caretPoint(x, y);
  const offset = point ? offsetForPoint(index, point.node, point.offset) : undefined;
  let best: { id: number; length: number } | undefined;
  for (const [id, resolution] of resolutions) {
    if (resolution.status !== "anchored") {
      continue;
    }
    const inText = offset !== undefined && offset >= resolution.start && offset < resolution.end;
    // A diagram has no text to land on; a click anywhere in its block counts.
    const inBlock = resolution.block !== undefined && index.blockElements.get(resolution.block)?.contains(target);
    if (inText || inBlock) {
      const length = resolution.end - resolution.start;
      if (!best || length < best.length) {
        best = { id, length };
      }
    }
  }
  return best?.id;
}

function caretPoint(x: number, y: number): { node: Node; offset: number } | undefined {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === "function") {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : undefined;
  }
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : undefined;
  }
  return undefined;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const FLOATING_CONTROLS = ".powerwiki-anchored-offer, .powerwiki-anchored-suggest, .powerwiki-anchored-compose";
const FLOATING_MARGIN = 8;

/** Shifts each floating control sideways so it lies within the page view and the window. */
export function keepFloatingControlsInView(wrapper: HTMLElement): void {
  const frame = wrapper.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const left = Math.max(FLOATING_MARGIN, frame.left);
  const right = Math.min(viewportWidth - FLOATING_MARGIN, frame.right || viewportWidth - FLOATING_MARGIN);
  for (const control of Array.from(wrapper.querySelectorAll<HTMLElement>(FLOATING_CONTROLS))) {
    control.style.marginLeft = "";
    const box = control.getBoundingClientRect();
    if (box.width === 0 || right <= left) {
      continue;
    }
    if (box.left < left) {
      control.style.marginLeft = `${left - box.left}px`;
    } else if (box.right > right) {
      control.style.marginLeft = `${Math.max(left - box.left, right - box.right)}px`;
    }
  }
}
