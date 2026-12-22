// Static checks for wiki Markdown, run before an assistant saves a page.
// Pure: the caller supplies the wiki's page paths and attachment names, so it
// needs no network and is the same for an organization and a clone.

import { isFallbackMarker, parseFallbackMarker } from "../rendering/queryFallbackMarker";

export type FindingSeverity = "error" | "warning";

export interface MarkdownFinding {
  readonly severity: FindingSeverity;
  readonly line: number;
  readonly message: string;
}

export interface CheckContext {
  /** Every page path in the wiki, e.g. "/Team/Onboarding". */
  readonly pagePaths: readonly string[];
  /** Attachment file names under `.attachments`. */
  readonly attachmentNames: readonly string[];
}

const INLINE_LINK = /(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(\s+[^)]*)?\)/g;

/** What may follow a link destination: a title in quotes or parentheses, or an image size. */
const VALID_TAIL = /^\s+(?:"[^"]*"|'[^']*'|\([^)]*\)|=\d*x?\d*)\s*$/;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function pageKey(path: string): string {
  return path.replace(/\/+$/, "").toLowerCase();
}

/** The forms a page path can be written in: as is, or with `-` standing for spaces. */
function pageCandidates(destination: string): string[] {
  const decoded = safeDecode(destination);
  return [decoded, decoded.replace(/-/g, " ")].map(pageKey);
}

export function checkMarkdown(markdown: string, context: CheckContext): MarkdownFinding[] {
  const findings: MarkdownFinding[] = [];
  const pages = new Set(context.pagePaths.map(pageKey));
  pages.add("/");
  const attachments = new Set(context.attachmentNames.map((name) => name.toLowerCase()));
  const lines = markdown.split(/\r?\n/);

  let fence: string | undefined;
  let openContainer: { readonly kind: string; readonly line: number } | undefined;

  lines.forEach((text, index) => {
    const line = index + 1;
    const fenceMatch = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(text);
    if (fenceMatch) {
      if (!fence) {
        fence = fenceMatch[1];
        if (fenceMatch[2].toLowerCase() === "mermaid") {
          findings.push({
            severity: "warning",
            line,
            message:
              "PowerWiki renders a ```mermaid fence, but the built-in Azure DevOps wiki documents only `::: mermaid`. Use `::: mermaid` ... `:::` so the diagram renders in both."
          });
        }
        return;
      }
      if (fenceMatch[1].startsWith(fence[0]) && fenceMatch[1].length >= fence.length && !fenceMatch[2]) {
        fence = undefined;
      }
      return;
    }
    if (fence) {
      return;
    }

    // `<!-- powerwiki: chart|tree … -->` directly above a query table draws it
    // as a chart or tree in PowerWiki; the built-in wiki shows the table.
    if (isFallbackMarker(text)) {
      const table = /^\s*:::\s*query-table\s+([^\s:]+)/i.exec(lines[index + 1] ?? "");
      if (!table) {
        findings.push({
          severity: "warning",
          line,
          message: "This PowerWiki comment does nothing here: put it on the line directly above a `:::query-table <query id>` line."
        });
      } else {
        const marker = parseFallbackMarker(text, table[1]);
        if (marker && !marker.ok) {
          findings.push({ severity: "error", line, message: `${marker.label}: ${marker.error}` });
        }
      }
      return;
    }

    const container = /^\s*:::\s*([\w-]*)/.exec(text);
    if (container) {
      const kind = container[1].toLowerCase();
      const singleLine = /^\s*:::\s*[\w-]+\s+\S.*:::\s*$/.test(text);
      if (!kind && openContainer) {
        openContainer = undefined;
      } else if (kind && !singleLine) {
        if (openContainer) {
          findings.push({ severity: "error", line: openContainer.line, message: `\`::: ${openContainer.kind}\` is never closed with \`:::\`.` });
        }
        openContainer = { kind, line };
      }
      return;
    }

    for (const match of text.matchAll(INLINE_LINK)) {
      const isImage = match[1] === "!";
      const destination = match[2];
      const tail = match[3];
      if (tail && !VALID_TAIL.test(tail)) {
        findings.push({
          severity: "error",
          line,
          message: `The link to "${destination}${tail}" has spaces in it, so it shows as plain text. Write each space as %20.`
        });
        continue;
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(destination)) {
        if (isImage && destination.toLowerCase().startsWith("data:")) {
          findings.push({
            severity: "warning",
            line,
            message: "An image is embedded as a data: URI. Upload it as an attachment (upload_attachment) and link to /.attachments/<name> instead."
          });
        }
        continue;
      }
      const withoutAnchor = destination.split(/[#?]/)[0];
      const attachment = /^\/?\.attachments\/(.+)$/i.exec(withoutAnchor);
      if (attachment) {
        const name = safeDecode(attachment[1]);
        if (!attachments.has(name.toLowerCase())) {
          findings.push({ severity: "error", line, message: `Attachment not found: /.attachments/${name}.` });
        }
        continue;
      }
      if (!withoutAnchor.startsWith("/")) {
        // Relative links and bare anchors resolve against the linking page; not checked.
        continue;
      }
      if (!pageCandidates(withoutAnchor).some((candidate) => pages.has(candidate))) {
        findings.push({ severity: "error", line, message: `Link to a page that does not exist: ${safeDecode(withoutAnchor)}.` });
      }
    }
  });

  if (fence) {
    findings.push({ severity: "error", line: lines.length, message: "A code fence is never closed." });
  }
  if (openContainer) {
    findings.push({ severity: "error", line: openContainer.line, message: `\`::: ${openContainer.kind}\` is never closed with \`:::\`.` });
  }
  return findings;
}
