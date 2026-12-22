import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { useDrawerFocus } from "./useDrawerFocus";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

function Harness() {
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useDrawerFocus({ drawerRef, onClose: () => setOpen(false), open, triggerRef });
  return (
    <div>
      <button aria-expanded={open} id="trigger" onClick={() => setOpen((value) => !value)} ref={triggerRef} type="button">
        Pages
      </button>
      <button id="outside" type="button">
        Outside
      </button>
      <aside data-open={String(open)} inert={!open ? true : undefined} ref={drawerRef} tabIndex={-1}>
        <input id="first" />
        <button id="middle" type="button">
          Middle
        </button>
        <button id="last" type="button">
          Last
        </button>
      </aside>
    </div>
  );
}

function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(<Harness />));
  return {
    drawer: () => container!.querySelector("aside")!,
    trigger: container.querySelector<HTMLButtonElement>("#trigger")!,
    byId: (id: string) => container!.querySelector<HTMLElement>(`#${id}`)!,
  };
}

function key(name: string, shiftKey = false) {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, shiftKey }));
  });
}

describe("useDrawerFocus", () => {
  it("moves focus into the drawer when it opens", () => {
    const { byId, drawer, trigger } = mount();
    act(() => trigger.click());

    expect(drawer().dataset.open).toBe("true");
    expect(document.activeElement).toBe(byId("first"));
  });

  it("keeps Tab and Shift+Tab inside the drawer", () => {
    const { byId, trigger } = mount();
    act(() => trigger.click());

    byId("last").focus();
    key("Tab");
    expect(document.activeElement).toBe(byId("first"));

    key("Tab", true);
    expect(document.activeElement).toBe(byId("last"));
  });

  it("closes on Escape and gives focus back to the trigger", () => {
    const { drawer, trigger } = mount();
    act(() => trigger.click());

    key("Escape");
    expect(drawer().dataset.open).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on a press outside it, but not on the trigger itself", () => {
    const { byId, drawer, trigger } = mount();
    act(() => trigger.click());

    act(() => {
      trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(drawer().dataset.open).toBe("true");

    act(() => {
      byId("middle").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(drawer().dataset.open).toBe("true");

    act(() => {
      byId("outside").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(drawer().dataset.open).toBe("false");
  });
});
