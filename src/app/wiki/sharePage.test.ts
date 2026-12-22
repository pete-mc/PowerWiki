import { describe, expect, it, vi } from "vitest";

import { chooseShareMethod, sharePageLink, shareMenuLabel, type ShareEnvironment } from "./sharePage";

const target = {
  title: "Release process",
  url: "https://dev.azure.com/org/Project/_apps/hub/pub.ext.hub?route=/Release-process#/Release-process",
};

describe("chooseShareMethod", () => {
  it("copies where the browser has no share sheet", () => {
    expect(chooseShareMethod({}, target)).toBe("copy");
  });

  it("copies where the frame's policy denies web-share, as the Azure DevOps hub frame does", () => {
    expect(chooseShareMethod({ allowsWebShare: false, share: vi.fn() }, target)).toBe("copy");
  });

  it("copies where canShare refuses the link, or throws", () => {
    expect(chooseShareMethod({ canShare: () => false, share: vi.fn() }, target)).toBe("copy");
    expect(
      chooseShareMethod(
        {
          canShare: () => {
            throw new TypeError("nope");
          },
          share: vi.fn(),
        },
        target
      )
    ).toBe("copy");
  });

  it("shares where the sheet is there, allowed and accepts the link", () => {
    expect(chooseShareMethod({ allowsWebShare: true, canShare: () => true, share: vi.fn() }, target)).toBe("share");
    // A browser that cannot answer the policy question is not taken as a no.
    expect(chooseShareMethod({ share: vi.fn() }, target)).toBe("share");
  });

  it("labels the menu entry for what a tap will do", () => {
    expect(shareMenuLabel("share")).toBe("Share page…");
    expect(shareMenuLabel("copy")).toBe("Copy link");
  });
});

describe("sharePageLink", () => {
  it("opens the share sheet with the title and the ?route= link", async () => {
    const share = vi.fn(() => Promise.resolve());
    const copy = vi.fn(() => Promise.resolve(true));
    await expect(sharePageLink(target, { canShare: () => true, share }, copy)).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith({ title: "Release process", url: target.url });
    expect(copy).not.toHaveBeenCalled();
  });

  it("copies nothing when the person cancels the sheet", async () => {
    const share = vi.fn(() => Promise.reject(Object.assign(new Error("cancelled"), { name: "AbortError" })));
    const copy = vi.fn(() => Promise.resolve(true));
    await expect(sharePageLink(target, { share }, copy)).resolves.toBe("cancelled");
    expect(copy).not.toHaveBeenCalled();
  });

  it("falls back to copying when the sheet is refused", async () => {
    const share = vi.fn(() => Promise.reject(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })));
    const copy = vi.fn(() => Promise.resolve(true));
    await expect(sharePageLink(target, { share }, copy)).resolves.toBe("copied");
    expect(copy).toHaveBeenCalledWith(target.url);
  });

  it("copies straight away where the frame cannot share, and reports a failed copy", async () => {
    const environment: ShareEnvironment = { allowsWebShare: false, share: vi.fn() };
    await expect(sharePageLink(target, environment, () => Promise.resolve(true))).resolves.toBe("copied");
    expect(environment.share).not.toHaveBeenCalled();
    await expect(sharePageLink(target, {}, () => Promise.resolve(false))).resolves.toBe("failed");
  });
});
