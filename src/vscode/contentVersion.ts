// The version of a page in a clone: a hash of its content.
//
// A file on disk has no ETag, so this stands in for one. The VS Code client
// returns it from getPage and checks it on save, which is how a clone notices
// that the file changed (a `git pull`, another editor) after the PowerWiki
// editor opened it; the MCP server's clone path uses the same value.

import { createHash } from "node:crypto";

export function contentVersion(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16)}`;
}
