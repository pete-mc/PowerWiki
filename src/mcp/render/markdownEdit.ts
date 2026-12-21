// Small, pure Markdown edits the diagram tools make: insert a block at the end
// of a heading's section, and find the draw.io diagrams a page shows.

import { isDrawioPath } from "../../drawio/drawioDiagram";

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

function normalizeHeading(text: string): string {
  return text.replace(/^#+\s*/, "").trim().toLowerCase();
}

/**
 * Inserts `block` at the end of the section under the heading whose text
 * matches `heading` (case-insensitive, with or without its #s), or at the end
 * of the page when no heading is given. Throws when the heading is not found.
 */
export function insertBlock(markdown: string, block: string, heading?: string): string {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const body = block.replace(/\r?\n/g, newline).replace(/\s+$/, "");
  if (!heading) {
    const trimmed = markdown.replace(/\s+$/, "");
    return `${trimmed}${trimmed ? `${newline}${newline}` : ""}${body}${newline}`;
  }

  const wanted = normalizeHeading(heading);
  let inFence = false;
  let start = -1;
  let level = 0;
  let end = lines.length;
  const headings: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (FENCE.test(lines[index])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = HEADING.exec(lines[index]);
    if (!match) {
      continue;
    }
    headings.push(lines[index].trim());
    if (start < 0 && normalizeHeading(match[2]) === wanted) {
      start = index;
      level = match[1].length;
    } else if (start >= 0 && match[1].length <= level) {
      end = index;
      break;
    }
  }
  if (start < 0) {
    throw new Error(`No heading "${heading}" on the page. Headings: ${headings.join(" | ") || "none"}.`);
  }
  // Back up over blank lines so the block sits right after the section's content.
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === "") {
    insertAt--;
  }
  const before = lines.slice(0, insertAt);
  const after = lines.slice(insertAt);
  // `after` starts with the blank lines backed over (if any), which keep the gap before the next heading.
  const gap = after.length > 0 && after[0].trim() !== "" ? [""] : [];
  return [...before, "", body, ...gap, ...(after.length > 0 ? after : [""])].join(newline);
}

export interface DiagramReference {
  /** 1-based position on the page. */
  readonly index: number;
  readonly title: string;
  /** Wiki-relative path, e.g. "/.attachments/flow-abc123.drawio.png". */
  readonly path: string;
}

const IMAGE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+[^)]*)?\)/g;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The draw.io diagrams a page shows, in order. */
export function findDrawioDiagrams(markdown: string): DiagramReference[] {
  const found: DiagramReference[] = [];
  for (const match of markdown.matchAll(IMAGE)) {
    const decoded = safeDecode(match[2]);
    const path = decoded.startsWith(".attachments/") ? `/${decoded}` : decoded;
    if (isDrawioPath(path)) {
      found.push({ index: found.length + 1, title: match[1], path });
    }
  }
  return found;
}

/** Mermaid diagram sources on a page, in order (`::: mermaid` blocks and ```mermaid fences). */
export function findMermaidDiagrams(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const sources: string[] = [];
  let collecting: { readonly close: RegExp; readonly lines: string[] } | undefined;
  for (const line of lines) {
    if (collecting) {
      if (collecting.close.test(line)) {
        sources.push(collecting.lines.join("\n"));
        collecting = undefined;
      } else {
        collecting.lines.push(line);
      }
      continue;
    }
    if (/^\s*:::\s*mermaid\s*$/i.test(line)) {
      collecting = { close: /^\s*:::\s*$/, lines: [] };
    } else if (/^\s*(`{3,}|~{3,})\s*mermaid\s*$/i.test(line)) {
      const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "```";
      collecting = { close: new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`), lines: [] };
    }
  }
  return sources;
}

/** Diagram types the built-in wiki's older Mermaid has long supported. */
const CLASSIC_TYPES = /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|gantt|pie|journey)\b/;

/** The first keyword of a Mermaid source, skipping front matter and comments. */
export function mermaidDiagramType(source: string): string | undefined {
  const lines = source.split(/\r?\n/);
  let index = 0;
  if (lines[0]?.trim() === "---") {
    index = lines.findIndex((line, i) => i > 0 && line.trim() === "---") + 1;
  }
  for (; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line && !line.startsWith("%%")) {
      return line.split(/\s+/)[0];
    }
  }
  return undefined;
}

export function isClassicMermaidType(source: string): boolean {
  return CLASSIC_TYPES.test(mermaidDiagramType(source) ?? "");
}
