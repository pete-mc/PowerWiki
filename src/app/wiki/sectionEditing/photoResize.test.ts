import { describe, expect, it } from "vitest";

import {
  MAX_PHOTO_EDGE,
  PHOTO_JPEG_QUALITY,
  SMALL_IMAGE_BYTES,
  fitWithin,
  planPhotoUpload,
  renamedForType,
} from "./photoResize";

const MB = 1024 * 1024;

describe("fitWithin", () => {
  it("scales the long edge down to the maximum, keeping proportions", () => {
    expect(fitWithin({ width: 4032, height: 3024 }, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin({ width: 3024, height: 4032 }, 2048)).toEqual({ width: 1536, height: 2048 });
  });

  it("never scales up", () => {
    expect(fitWithin({ width: 800, height: 600 }, 2048)).toEqual({ width: 800, height: 600 });
    expect(fitWithin({ width: 2048, height: 10 }, 2048)).toEqual({ width: 2048, height: 10 });
  });

  it("keeps a sliver at least one pixel high", () => {
    expect(fitWithin({ width: 100_000, height: 10 }, 2048)).toEqual({ width: 2048, height: 1 });
  });
});

describe("planPhotoUpload", () => {
  it("re-encodes a camera photo as JPEG within the maximum edge", () => {
    expect(planPhotoUpload("image/jpeg", 4 * MB, { width: 4032, height: 3024 })).toEqual({
      kind: "encode",
      size: { width: MAX_PHOTO_EDGE, height: 1536 },
      type: "image/jpeg",
      quality: PHOTO_JPEG_QUALITY,
    });
  });

  it("uploads a small image as it is, so a screenshot stays a PNG", () => {
    expect(planPhotoUpload("image/png", 300 * 1024, { width: 1200, height: 800 })).toEqual({ kind: "original" });
    expect(planPhotoUpload("image/jpeg", SMALL_IMAGE_BYTES, { width: 2048, height: 2048 })).toEqual({ kind: "original" });
  });

  it("re-encodes a heavy image that is already small enough, to shed bytes", () => {
    expect(planPhotoUpload("image/jpeg", 3 * MB, { width: 2000, height: 1500 })).toMatchObject({
      kind: "encode",
      size: { width: 2000, height: 1500 },
      type: "image/jpeg",
    });
  });

  it("keeps a PNG that ends up small a PNG, and turns a large one into JPEG", () => {
    expect(planPhotoUpload("image/png", 2 * MB, { width: 1000, height: 700 })).toEqual({
      kind: "encode",
      size: { width: 1000, height: 700 },
      type: "image/png",
    });
    expect(planPhotoUpload("image/png", 9 * MB, { width: 3000, height: 2000 })).toMatchObject({ type: "image/jpeg" });
    // A tall phone screenshot is over the edge however light it is.
    expect(planPhotoUpload("image/png", 300 * 1024, { width: 1170, height: 2532 })).toEqual({
      kind: "encode",
      size: { width: 946, height: 2048 },
      type: "image/jpeg",
      quality: PHOTO_JPEG_QUALITY,
    });
  });

  it("leaves GIFs, SVGs and non-images alone", () => {
    expect(planPhotoUpload("image/gif", 9 * MB, { width: 4000, height: 4000 })).toEqual({ kind: "original" });
    expect(planPhotoUpload("image/svg+xml", 9 * MB, { width: 4000, height: 4000 })).toEqual({ kind: "original" });
    expect(planPhotoUpload("application/pdf", 9 * MB, { width: 4000, height: 4000 })).toEqual({ kind: "original" });
  });
});

describe("renamedForType", () => {
  it("swaps the extension for the type it was encoded as", () => {
    expect(renamedForType("IMG_2041.HEIC", "image/jpeg")).toBe("IMG_2041.jpg");
    expect(renamedForType("diagram.png", "image/png")).toBe("diagram.png");
    expect(renamedForType("no-extension", "image/jpeg")).toBe("no-extension.jpg");
  });

  it("names a nameless capture", () => {
    expect(renamedForType("blob", "image/jpeg")).toBe("photo.jpg");
    expect(renamedForType("", "image/jpeg")).toBe("photo.jpg");
  });
});
