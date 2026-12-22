// JSON carried as base64url text: small enough for a Markdown link title, and
// free of characters (quotes, newlines) that would end one.
//
// Used by the hidden reference-definition lines PowerWiki writes into comments:
// `[pw-anchor]` (where a comment points) and `[pw-suggestion]` (what a
// suggested edit was made against).

/** Encodes a value as base64url JSON (UTF-8, no padding). */
export function encodeBase64UrlJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes base64url JSON, or undefined when it is not valid. */
export function decodeBase64UrlJson(encoded: string): unknown {
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}
