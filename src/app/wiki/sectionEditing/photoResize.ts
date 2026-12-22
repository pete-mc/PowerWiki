// Shrinks a phone photo before it is uploaded (AB#1982).
//
// A phone camera produces 12-50 megapixel JPEGs of several megabytes. The wiki
// attachments API is create-only - an upload can never be replaced or deleted
// (docs/azure-devops-constraints.md) - so whatever is sent stays in the wiki
// repository for good. Photos are therefore resized on the device, to at most
// MAX_PHOTO_EDGE on the long edge, and re-encoded as JPEG; a small image that
// is already a sensible size goes up untouched, so a screenshot stays a PNG.
//
// The decisions are pure functions (`planPhotoUpload`, `fitWithin`) so they can
// be tested without a canvas; `preparePhotoForUpload` does the drawing.

/** Longest edge, in pixels, a photo is stored at. */
export const MAX_PHOTO_EDGE = 2048;
/** JPEG quality for a re-encoded photo. */
export const PHOTO_JPEG_QUALITY = 0.85;
/** An image no larger than this, and within MAX_PHOTO_EDGE, is uploaded as it is. */
export const SMALL_IMAGE_BYTES = 1024 * 1024;
/** A PNG that still needs re-encoding stays a PNG when its long edge is at most this. */
export const SMALL_PNG_EDGE = 1024;

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

export type PhotoUploadPlan =
  | { readonly kind: "original" }
  | { readonly kind: "encode"; readonly size: PixelSize; readonly type: "image/jpeg" | "image/png"; readonly quality?: number };

/** Scales a size down, keeping its proportions, so neither edge exceeds `max`. Never scales up. */
export function fitWithin(size: PixelSize, max: number): PixelSize {
  const longest = Math.max(size.width, size.height);
  if (!(longest > max)) {
    return { width: Math.round(size.width), height: Math.round(size.height) };
  }
  const scale = max / longest;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

/** Formats a canvas cannot redraw without losing something: animation, vectors. */
function keepsOriginal(type: string): boolean {
  return type === "image/gif" || type === "image/svg+xml" || !type.startsWith("image/");
}

/**
 * What to upload for an image of this type, byte size and (upright) pixel size.
 *
 * - A GIF, an SVG or anything not an image goes up as it is.
 * - An image within MAX_PHOTO_EDGE and SMALL_IMAGE_BYTES goes up as it is.
 * - Anything else is redrawn within MAX_PHOTO_EDGE: as a PNG when it was one
 *   and ends up no longer than SMALL_PNG_EDGE (a diagram or screenshot, where
 *   JPEG would smear the edges), otherwise as JPEG at PHOTO_JPEG_QUALITY.
 */
export function planPhotoUpload(type: string, bytes: number, size: PixelSize): PhotoUploadPlan {
  if (keepsOriginal(type)) {
    return { kind: "original" };
  }
  const longest = Math.max(size.width, size.height);
  if (longest <= MAX_PHOTO_EDGE && bytes <= SMALL_IMAGE_BYTES) {
    return { kind: "original" };
  }
  const target = fitWithin(size, MAX_PHOTO_EDGE);
  if (type === "image/png" && Math.max(target.width, target.height) <= SMALL_PNG_EDGE) {
    return { kind: "encode", size: target, type: "image/png" };
  }
  return { kind: "encode", size: target, type: "image/jpeg", quality: PHOTO_JPEG_QUALITY };
}

/** The file name for a re-encoded image: the original's name with the new type's extension. */
export function renamedForType(name: string, type: string): string {
  const extension = type === "image/png" ? "png" : "jpg";
  const base = name && name.toLowerCase() !== "blob" ? name.replace(/\.[^./\\]*$/, "") : "photo";
  return `${base || "photo"}.${extension}`;
}

/**
 * The file to upload for a chosen photo: the original, or a resized copy.
 *
 * The bitmap is decoded with `imageOrientation: "from-image"`, so a portrait
 * photo whose pixels are stored sideways (EXIF orientation) is drawn upright;
 * a canvas writes no EXIF, so this is the only place the rotation can be kept.
 * Anything that cannot be decoded here goes up as it is, which is no worse
 * than the editors' existing upload.
 */
export async function preparePhotoForUpload(file: File): Promise<File> {
  if (keepsOriginal(file.type) || typeof createImageBitmap !== "function") {
    return file;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }

  try {
    const plan = planPhotoUpload(file.type, file.size, { width: bitmap.width, height: bitmap.height });
    if (plan.kind === "original") {
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = plan.size.width;
    canvas.height = plan.size.height;
    const context = canvas.getContext("2d");
    if (!context) {
      return file;
    }
    if (plan.type === "image/jpeg") {
      // JPEG has no transparency; without this a transparent PNG turns black.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, plan.type, plan.quality));
    if (!blob) {
      return file;
    }
    return new File([blob], renamedForType(file.name, plan.type), { type: plan.type, lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}
