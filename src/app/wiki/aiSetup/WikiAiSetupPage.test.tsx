import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WikiAiSetupPage } from "./WikiAiSetupPage";
import { MCP_README_URL, type AiSetupTarget } from "./aiSetupContent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function render(target: AiSetupTarget, onClose = vi.fn(), onOpenExternal = vi.fn()): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<WikiAiSetupPage onClose={onClose} onOpenExternal={onOpenExternal} target={target} />);
  });
  return container;
}

function byText(page: HTMLElement, selector: string, text: string): HTMLElement {
  const match = [...page.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent === text);
  if (!match) {
    throw new Error(`No ${selector} with text ${text}`);
  }
  return match;
}

describe("WikiAiSetupPage", () => {
  it("shows the connect command for this organization and project", () => {
    const page = render({ organizationUrl: "https://dev.azure.com/contoso", projectName: "Docs" });

    expect(page.querySelector('[aria-label="Connect command"]')?.textContent).toBe(
      "npx -y powerwiki-mcp auth add https://dev.azure.com/contoso --project Docs"
    );
    expect(byText(page, "h4", "OpenAI Codex")).toBeTruthy();
  });

  it("opens links through the host and returns to the page", () => {
    const onClose = vi.fn();
    const onOpenExternal = vi.fn();
    const page = render({}, onClose, onOpenExternal);

    act(() => byText(page, "a", "Full instructions and the list of tools").click());
    expect(onOpenExternal).toHaveBeenCalledWith(MCP_README_URL);

    act(() => byText(page, "button", "← Back to the page").click());
    expect(onClose).toHaveBeenCalled();
  });

  it("copies a command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const page = render({ projectName: "Docs" });

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[aria-label="Copy: Skills command"]')!.click();
    });

    expect(writeText).toHaveBeenCalledWith("npx -y powerwiki-mcp install-skills --for all");
    expect(page.querySelector('[aria-label="Copy: Skills command"]')?.textContent).toBe("Copied");
  });
});
