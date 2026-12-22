// Query tables in the form the built-in Azure DevOps wiki reads.
//
// The built-in wiki recognises a query table only when the closing ":::" is on
// its own line:
//
//   :::query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61
//   :::
//
// Earlier PowerWiki versions wrote the one-line form
// "::: query-table <id> :::". The built-in wiki reads that closing ":::" and
// the following paragraph as the query id, fails to fetch the query, and drops
// the rest of the page. PowerWiki renders both forms; this module writes the
// two-line form and converts the one-line form when a page is saved.
import MarkdownItConstructor from "markdown-it";

/** The two-line query table directive, without a trailing line break. */
export function formatQueryTable(queryId: string, lineBreak = "\n"): string {
  return `:::query-table ${queryId}${lineBreak}:::`;
}

// One-line form, alone on its line: any spacing, any case, exactly one id.
const ONE_LINE_QUERY_TABLE = /^([ \t]*):::[ \t]*query-table[ \t]+([^\s:]+)[ \t]*:::[ \t]*$/i;

// Each line with its own terminator (the last line may have none).
const LINES = /[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g;

// Token types whose lines are left exactly as they are: code (fenced and
// indented) is shown literally, and raw HTML is not ours to reinterpret.
const VERBATIM_BLOCKS = new Set(["fence", "code_block", "html_block"]);

let parser: InstanceType<typeof MarkdownItConstructor> | undefined;

function verbatimLines(markdown: string): Set<number> {
  // A plain CommonMark parser is enough: only where code and HTML blocks start
  // and end matters, and markdown-it counts lines the same way as LINES (it
  // treats \r\n, \r and \n each as one line break).
  parser ??= new MarkdownItConstructor({ html: true });
  const lines = new Set<number>();
  for (const token of parser.parse(markdown, {})) {
    if (token.map && VERBATIM_BLOCKS.has(token.type)) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) {
        lines.add(line);
      }
    }
  }
  return lines;
}

/**
 * Rewrites every one-line query table ("::: query-table <id> :::", alone on its
 * line) to the two-line form the built-in wiki reads. Lines in fenced or
 * indented code and HTML blocks are untouched, as is everything else on the
 * page, line endings included. Returns the input itself when nothing changes.
 */
export function normalizeQueryTables(markdown: string): string {
  if (!/query-table/i.test(markdown)) {
    return markdown;
  }

  const lines = markdown.match(LINES) ?? [];
  const candidates = lines
    .map((line, index) => ({ index, match: ONE_LINE_QUERY_TABLE.exec(line.replace(/\r?\n$|\r$/, "")) }))
    .filter((candidate) => candidate.match);
  if (candidates.length === 0) {
    return markdown;
  }

  const skip = verbatimLines(markdown);
  const fallbackBreak = /\r\n|\n|\r/.exec(markdown)?.[0] ?? "\n";
  let changed = false;
  for (const { index, match } of candidates) {
    if (skip.has(index) || !match) {
      continue;
    }
    const line = lines[index];
    const ending = /\r\n$|\n$|\r$/.exec(line)?.[0] ?? "";
    const indent = match[1];
    // Both lines keep the original indentation, so a table inside a list item
    // stays in that item.
    lines[index] = `${indent}${formatQueryTable(match[2], (ending || fallbackBreak) + indent)}${ending}`;
    changed = true;
  }
  return changed ? lines.join("") : markdown;
}
