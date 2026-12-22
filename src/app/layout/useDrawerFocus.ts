import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DrawerFocusOptions {
  /** Whether the drawer is open; nothing happens while it is closed. */
  readonly open: boolean;
  /** The drawer itself: focus moves into it and cannot Tab out of it. */
  readonly drawerRef: RefObject<HTMLElement | null>;
  /**
   * The control that opened it. Focus goes back there on close, and a press on
   * it is not "outside" (it toggles the drawer itself).
   */
  readonly triggerRef?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

/**
 * Modal behaviour for a slide-in drawer: focus moves into it when it opens and
 * is kept there (Tab and Shift+Tab wrap), Escape or a press outside it closes
 * it, and focus returns to the control that opened it.
 */
export function useDrawerFocus({ drawerRef, onClose, open, triggerRef }: DrawerFocusOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return;
    }
    const drawer = drawerRef.current;
    if (!drawer) {
      return;
    }
    const trigger = triggerRef?.current;
    const focusables = () =>
      Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => !element.closest("[inert]"));

    if (!drawer.contains(document.activeElement)) {
      (focusables()[0] ?? drawer).focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !drawer.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !drawer.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !drawer.contains(target) && !trigger?.contains(target)) {
        onCloseRef.current();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      // Back to the trigger, unless the close moved focus somewhere on purpose.
      if (trigger && (document.activeElement === document.body || drawer.contains(document.activeElement))) {
        trigger.focus();
      }
    };
  }, [drawerRef, open, triggerRef]);
}
