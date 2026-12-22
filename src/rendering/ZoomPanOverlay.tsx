import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react";

interface ZoomPanOverlayProps {
  /** The single element to display (an <svg> wrapper or an <img>). */
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Extra class on the root dialog, for feature-specific styling hooks. */
  readonly rootClassName?: string;
  /** Extra class on the transformed content wrapper. */
  readonly contentClassName?: string;
  /**
   * Caps the fit-to-stage scale used when the overlay opens. Diagrams upscale
   * freely to fill the stage; raster images pass 1 so they never open blurrier
   * than their natural size.
   */
  readonly maxInitialScale?: number;
  /**
   * Adds a leading action button to the toolbar (e.g. "Edit diagram" when the
   * image being viewed is an editable draw.io diagram). Omitted for content that
   * has no action available.
   */
  readonly action?: { readonly label: string; readonly onActivate: () => void };
}

const clampScale = (value: number) => Math.min(8, Math.max(0.25, value));

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where a two-finger pinch began: the fingers, and the view at that moment. */
export interface PinchStart {
  readonly a: Point;
  readonly b: Point;
  readonly scale: number;
  readonly offset: Point;
}

/**
 * The view during a pinch: the scale follows the distance between the two
 * fingers, and the point of the content under their midpoint stays under it,
 * so the fingers pan as they zoom. `centre` is the untransformed centre of the
 * content (the stage centres it), in the same coordinates as the fingers.
 */
export function pinchView(start: PinchStart, a: Point, b: Point, centre: Point): { scale: number; offset: Point } {
  const startDistance = Math.hypot(start.b.x - start.a.x, start.b.y - start.a.y);
  const distance = Math.hypot(b.x - a.x, b.y - a.y);
  const scale = startDistance > 0 ? clampScale(start.scale * (distance / startDistance)) : start.scale;
  const startMid = { x: (start.a.x + start.b.x) / 2, y: (start.a.y + start.b.y) / 2 };
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const ratio = scale / start.scale;
  return {
    scale,
    offset: {
      x: mid.x - centre.x - ratio * (startMid.x - centre.x - start.offset.x),
      y: mid.y - centre.y - ratio * (startMid.y - centre.y - start.offset.y),
    },
  };
}

/** Fullscreen pan/zoom viewer for a single piece of content (SVG or image). */
export function ZoomPanOverlay({
  children,
  onClose,
  rootClassName,
  contentClassName,
  maxInitialScale,
  action
}: ZoomPanOverlayProps) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragStart = useRef<Point | null>(null);
  // Pointers down on the stage: one drags, two pinch (touch screens).
  const pointers = useRef(new Map<number, Point>());
  const pinchStart = useRef<PinchStart | null>(null);
  const view = useRef({ scale, offset });
  view.current = { scale, offset };
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Open at a scale that fills the stage: content is usually capped to the
  // content column at its in-article size, so at scale 1 the overlay would show
  // it tiny amid empty space. Measure the intrinsic <svg>/<img>, not a wrapper.
  const fitToStage = useCallback(() => {
    const stage = stageRef.current;
    const element = contentRef.current?.querySelector<HTMLElement>("svg, img");
    if (!stage || !element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    if (!rect.width || !rect.height || !stageWidth || !stageHeight) {
      return;
    }

    const padding = 0.94;
    let fit = Math.min((stageWidth * padding) / rect.width, (stageHeight * padding) / rect.height);
    if (maxInitialScale !== undefined) {
      fit = Math.min(fit, maxInitialScale);
    }
    setScale(clampScale(fit));
    setOffset({ x: 0, y: 0 });
  }, [maxInitialScale]);

  useLayoutEffect(() => {
    fitToStage();
    // An image may not have loaded yet (zero size); refit once it does.
    const image = contentRef.current?.querySelector("img");
    if (image && !image.complete) {
      const onLoad = () => fitToStage();
      image.addEventListener("load", onLoad);
      return () => image.removeEventListener("load", onLoad);
    }
    return undefined;
  }, [fitToStage]);

  // Starts a drag with one pointer down, or a pinch with two, from the view
  // as it is now; called again whenever a finger lands or lifts.
  function beginGesture() {
    const [a, b] = Array.from(pointers.current.values());
    const { scale: currentScale, offset: currentOffset } = view.current;
    if (a && b) {
      pinchStart.current = { a, b, scale: currentScale, offset: currentOffset };
      dragStart.current = null;
    } else if (a) {
      pinchStart.current = null;
      dragStart.current = { x: a.x - currentOffset.x, y: a.y - currentOffset.y };
    } else {
      pinchStart.current = null;
      dragStart.current = null;
    }
  }

  function endPointer(pointerId: number) {
    pointers.current.delete(pointerId);
    beginGesture();
  }

  return (
    <div
      className={rootClassName ? `powerwiki-zoom ${rootClassName}` : "powerwiki-zoom"}
      role="dialog"
      aria-modal="true"
    >
      <div className="powerwiki-zoom-bar">
        {action ? (
          <button className="powerwiki-zoom-action" onClick={action.onActivate} type="button">
            {action.label}
          </button>
        ) : null}
        <button aria-label="Zoom in" onClick={() => setScale((s) => clampScale(s * 1.2))} type="button">+</button>
        <button aria-label="Zoom out" onClick={() => setScale((s) => clampScale(s / 1.2))} type="button">&minus;</button>
        <button
          onClick={() => {
            setScale(1);
            setOffset({ x: 0, y: 0 });
          }}
          type="button"
        >
          Reset
        </button>
        <button aria-label="Close" onClick={onClose} type="button">&times;</button>
      </div>
      <div
        className="powerwiki-zoom-stage"
        ref={stageRef}
        onPointerDown={(event) => {
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          event.currentTarget.setPointerCapture?.(event.pointerId);
          beginGesture();
        }}
        onPointerMove={(event) => {
          if (!pointers.current.has(event.pointerId)) {
            return;
          }
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          const [a, b] = Array.from(pointers.current.values());
          if (pinchStart.current && a && b) {
            const rect = event.currentTarget.getBoundingClientRect();
            const next = pinchView(pinchStart.current, a, b, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
            setScale(next.scale);
            setOffset(next.offset);
          } else if (dragStart.current) {
            setOffset({ x: event.clientX - dragStart.current.x, y: event.clientY - dragStart.current.y });
          }
        }}
        onPointerUp={(event) => endPointer(event.pointerId)}
        onPointerCancel={(event) => endPointer(event.pointerId)}
        onWheel={(event) => {
          setScale((s) => clampScale(s * (event.deltaY < 0 ? 1.1 : 0.9)));
        }}
      >
        <div
          className={contentClassName ? `powerwiki-zoom-content ${contentClassName}` : "powerwiki-zoom-content"}
          ref={contentRef}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
