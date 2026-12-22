// Copy works in the hub frame, where the async Clipboard API is blocked:
// execCommand("copy") from the tap is the fallback (AB#1980).

import { afterEach, describe, expect, it, vi } from "vitest";

import { clipboardWriteBlocked, copyToClipboard, selectElementText } from "./clipboard";

type Doc = Document & { featurePolicy?: unknown; permissionsPolicy?: unknown };

function stubExecCommand(result: boolean) {
  const copied: string[] = [];
  const spy = vi.fn((command: string) => {
    if (command === "copy") {
      // The hidden textarea holds the text while it is selected.
      copied.push(document.querySelector("textarea")?.value ?? "");
    }
    return result;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: spy });
  return { spy, copied };
}

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: writeText ? { writeText: vi.fn(writeText) } : undefined,
  });
  return navigator.clipboard as unknown as { writeText: ReturnType<typeof vi.fn> } | undefined;
}

function stubPolicy(allows: boolean | undefined) {
  Object.defineProperty(document, "featurePolicy", {
    configurable: true,
    value: allows === undefined ? undefined : { allowsFeature: (feature: string) => (feature === "clipboard-write" ? allows : true) },
  });
}

afterEach(() => {
  delete (document as Doc).featurePolicy;
  delete (document as Doc).permissionsPolicy;
  stubClipboard(undefined);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("copyToClipboard", () => {
  it("uses the Clipboard API where it works", async () => {
    const { spy } = stubExecCommand(true);
    const clipboard = stubClipboard(async () => undefined);
    await expect(copyToClipboard("hello")).resolves.toBe(true);
    expect(clipboard!.writeText).toHaveBeenCalledWith("hello");
    expect(spy).not.toHaveBeenCalled();
  });

  it("falls back to execCommand when the Clipboard API rejects", async () => {
    const { copied } = stubExecCommand(true);
    stubClipboard(async () => {
      throw new DOMException("blocked", "NotAllowedError");
    });
    await expect(copyToClipboard("from the frame")).resolves.toBe(true);
    expect(copied).toEqual(["from the frame"]);
    // The hidden textarea is gone again.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("copies at once, inside the tap, when the frame's policy blocks clipboard-write", () => {
    stubPolicy(false);
    const { copied } = stubExecCommand(true);
    const clipboard = stubClipboard(async () => undefined);
    const result = copyToClipboard("sync");
    // Before any await: the copy has already happened.
    expect(copied).toEqual(["sync"]);
    expect(clipboard!.writeText).not.toHaveBeenCalled();
    return expect(result).resolves.toBe(true);
  });

  it("reports a failed fallback", async () => {
    stubPolicy(false);
    stubExecCommand(false);
    await expect(copyToClipboard("nope")).resolves.toBe(false);
  });
});

describe("clipboardWriteBlocked", () => {
  it("is false where the browser has no policy to ask", () => {
    stubPolicy(undefined);
    expect(clipboardWriteBlocked()).toBe(false);
  });

  it("follows the policy", () => {
    stubPolicy(true);
    expect(clipboardWriteBlocked()).toBe(false);
    stubPolicy(false);
    expect(clipboardWriteBlocked()).toBe(true);
  });
});

describe("selectElementText", () => {
  it("selects the element's text for the browser's own Copy", () => {
    const code = document.createElement("code");
    code.textContent = "npm test";
    document.body.append(code);
    selectElementText(code);
    expect(document.getSelection()?.toString()).toBe("npm test");
  });
});
