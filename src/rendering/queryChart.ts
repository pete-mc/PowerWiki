// Query charts: `::: query-chart <query-id> type=pie groupBy=System.State :::`.
//
// Everything here is pure (no DOM, no host): parsing the directive's
// parameters, counting work items per value of a field, and generating the
// Mermaid source that draws the chart. The chart is then rendered by the same
// Mermaid pipeline as any other diagram, so theming, the zoom overlay and the
// Word/PDF export apply to it unchanged.

export type QueryChartType = "pie" | "bar";

export interface QueryChartSpec {
  readonly queryId: string;
  readonly type: QueryChartType;
  /** Field reference name the work items are counted by. */
  readonly groupBy: string;
  readonly title?: string;
  /** Most slices (or bars) drawn; the rest are summed into an "Other" bucket. */
  readonly top: number;
}

/** What the host returns for a chart: one value of the grouped field per work item. */
export interface QueryChartData {
  readonly name?: string;
  readonly nativeUrl?: string;
  /** The `groupBy` field's display value for each work item in the result, in query order. */
  readonly values: readonly string[];
  /** How the query returns work items; tree and one-hop results count every item they contain. */
  readonly queryKind: "flat" | "tree" | "oneHop";
  /** True when the result hit the host's item cap, so the counts cover only part of the query. */
  readonly truncated?: boolean;
}

export interface QueryChartSlice {
  readonly label: string;
  readonly count: number;
}

export type QueryChartParseResult =
  | { readonly ok: true; readonly spec: QueryChartSpec }
  | { readonly ok: false; readonly error: string };

export const DEFAULT_CHART_TOP = 12;
export const MIN_CHART_TOP = 2;
export const MAX_CHART_TOP = 50;
export const DEFAULT_CHART_GROUP_BY = "System.State";

const OTHER_LABEL = "Other";
const MAX_LABEL_LENGTH = 60;
const MAX_TITLE_LENGTH = 120;
const KNOWN_PARAMETERS = new Set(["type", "groupby", "title", "top"]);
const FIELD_REFERENCE = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)+$/;
const QUERY_ID = /^[\w-]+$/;

/** True for a field reference name such as `System.State` or `Custom.Team`. */
export function isFieldReferenceName(value: string): boolean {
  return FIELD_REFERENCE.test(value);
}

/** True for a value usable as a saved query id. */
export function isQueryId(value: string): boolean {
  return QUERY_ID.test(value);
}

/**
 * Parses everything after `query-chart` on the directive line: the query id,
 * then `key=value` or `key="quoted value"` parameters. Unknown or invalid
 * parameters are reported rather than ignored, so a typo shows up on the page.
 */
export function parseQueryChartArgs(text: string): QueryChartParseResult {
  const tokens = tokenizeDirectiveArgs(text.trim());
  if (!tokens.ok) {
    return tokens;
  }

  const [first, ...rest] = tokens.values;
  if (!first || first.key !== undefined || !QUERY_ID.test(first.value)) {
    return { ok: false, error: "Add the saved query's id: ::: query-chart <query-id> :::" };
  }

  let type: QueryChartType = "pie";
  let groupBy = DEFAULT_CHART_GROUP_BY;
  let title: string | undefined;
  let top = DEFAULT_CHART_TOP;
  const seen = new Set<string>();

  for (const token of rest) {
    if (token.key === undefined) {
      return { ok: false, error: `Unexpected "${token.value}". Parameters are written name=value.` };
    }
    const key = token.key.toLowerCase();
    if (!KNOWN_PARAMETERS.has(key)) {
      return { ok: false, error: `Unknown parameter "${token.key}". Use type, groupBy, title or top.` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `The parameter "${token.key}" is given twice.` };
    }
    seen.add(key);

    switch (key) {
      case "type": {
        const value = token.value.toLowerCase();
        if (value !== "pie" && value !== "bar") {
          return { ok: false, error: `Unknown chart type "${token.value}". Use type=pie or type=bar.` };
        }
        type = value;
        break;
      }
      case "groupby":
        if (!FIELD_REFERENCE.test(token.value)) {
          return {
            ok: false,
            error: `"${token.value}" is not a field reference name, such as System.State or Microsoft.VSTS.Common.Priority.`,
          };
        }
        groupBy = token.value;
        break;
      case "title":
        title = cleanText(token.value, MAX_TITLE_LENGTH) || undefined;
        break;
      case "top": {
        const value = Number(token.value);
        if (!/^\d+$/.test(token.value) || value < MIN_CHART_TOP || value > MAX_CHART_TOP) {
          return { ok: false, error: `top must be a whole number from ${MIN_CHART_TOP} to ${MAX_CHART_TOP}.` };
        }
        top = value;
        break;
      }
    }
  }

  return { ok: true, spec: { queryId: first.value, type, groupBy, title, top } };
}

export interface ArgToken {
  readonly key?: string;
  readonly value: string;
}

/**
 * Splits a directive's argument text into bare words and `key=value` /
 * `key="quoted value"` pairs. Shared by the `::: query-chart :::` and
 * `::: workitem-tree :::` directives.
 */
export function tokenizeDirectiveArgs(text: string): { ok: true; values: ArgToken[] } | { ok: false; error: string } {
  const values: ArgToken[] = [];
  let index = 0;

  while (index < text.length) {
    if (/\s/.test(text[index])) {
      index += 1;
      continue;
    }

    const keyMatch = /^([A-Za-z][\w-]*)=/.exec(text.slice(index));
    let key: string | undefined;
    if (keyMatch) {
      key = keyMatch[1];
      index += keyMatch[0].length;
    }

    const quote = text[index];
    if (key !== undefined && (quote === '"' || quote === "'")) {
      const end = text.indexOf(quote, index + 1);
      if (end < 0) {
        return { ok: false, error: `The value of ${key} is missing its closing quote.` };
      }
      values.push({ key, value: text.slice(index + 1, end) });
      index = end + 1;
      continue;
    }

    const end = text.slice(index).search(/\s/);
    const value = end < 0 ? text.slice(index) : text.slice(index, index + end);
    index = end < 0 ? text.length : index + end;
    if (key !== undefined && value === "") {
      return { ok: false, error: `The parameter ${key} has no value.` };
    }
    values.push({ key, value });
  }

  return { ok: true, values };
}

/**
 * Counts work items per value of the grouped field. Tags are counted once per
 * tag, so an item tagged "a; b" adds to both; an empty value gets a readable
 * bucket name rather than a blank slice.
 */
export function countQueryValues(values: readonly string[], groupBy: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (label: string) => counts.set(label, (counts.get(label) ?? 0) + 1);
  const isTags = groupBy.toLowerCase() === "system.tags";

  for (const raw of values) {
    if (isTags) {
      const tags = raw.split(";").map((tag) => tag.trim()).filter(Boolean);
      if (tags.length === 0) {
        add("(no tags)");
      }
      for (const tag of new Set(tags)) {
        add(tag);
      }
      continue;
    }

    const value = raw.trim();
    add(value || emptyLabel(groupBy));
  }

  return counts;
}

function emptyLabel(groupBy: string): string {
  return groupBy.toLowerCase() === "system.assignedto" ? "Unassigned" : "(blank)";
}

/**
 * Orders the counts by count (highest first), then by label, and keeps at most
 * `top` entries: past that, the smallest are summed into one "Other" entry, so
 * the chart never has more than `top` slices.
 */
export function toChartSlices(counts: ReadonlyMap<string, number>, top: number): QueryChartSlice[] {
  const sorted = [...counts]
    .filter(([, count]) => count > 0)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || compareLabels(a.label, b.label));

  if (sorted.length <= top) {
    return sorted;
  }

  const kept = sorted.slice(0, top - 1);
  const rest = sorted.slice(top - 1).reduce((total, slice) => total + slice.count, 0);
  const otherLabel = kept.some((slice) => slice.label === OTHER_LABEL) ? `${OTHER_LABEL} values` : OTHER_LABEL;
  return [...kept, { label: otherLabel, count: rest }];
}

/** Code-point order: deterministic whatever the reader's locale. */
function compareLabels(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Mermaid source for the chart. `slices` must not be empty. */
export function toMermaidChart(type: QueryChartType, slices: readonly QueryChartSlice[], title?: string): string {
  const safeTitle = title ? mermaidString(title, MAX_TITLE_LENGTH) : "";

  if (type === "bar") {
    const max = Math.max(...slices.map((slice) => slice.count));
    const lines = ["xychart-beta"];
    if (safeTitle) {
      lines.push(`    title "${safeTitle}"`);
    }
    lines.push(`    x-axis [${slices.map((slice) => `"${mermaidString(slice.label, MAX_LABEL_LENGTH)}"`).join(", ")}]`);
    lines.push(`    y-axis "Work items" 0 --> ${max}`);
    lines.push(`    bar [${slices.map((slice) => slice.count).join(", ")}]`);
    return lines.join("\n");
  }

  const lines = ["pie showData"];
  if (safeTitle) {
    lines.push(`    title ${safeTitle}`);
  }
  for (const slice of slices) {
    lines.push(`    "${mermaidString(slice.label, MAX_LABEL_LENGTH)}" : ${slice.count}`);
  }
  return lines.join("\n");
}

/**
 * Makes a work item value safe inside a double-quoted Mermaid string (and on a
 * `title` line): one line, no double quotes, no `#…;` entity codes, no `%%`
 * comment markers, no Markdown-string backticks, and clipped to a readable
 * length. Mermaid escapes what remains when it draws the label.
 */
export function mermaidString(value: string, maxLength = MAX_LABEL_LENGTH): string {
  const cleaned = cleanText(value, Number.POSITIVE_INFINITY)
    .replace(/"/g, "'")
    .replace(/`/g, "'")
    // Mermaid decodes `#name;` / `#123;` entity codes before parsing.
    .replace(/#(?=\w+;)/g, "＃")
    .replace(/%%/g, "% %")
    .replace(/[{}[\]]/g, (bracket) => ({ "{": "(", "}": ")", "[": "(", "]": ")" })[bracket] ?? bracket);
  return clip(cleaned, maxLength);
}

function cleanText(value: string, maxLength: number): string {
  // Control characters (newlines included) would end the Mermaid statement.
  // eslint-disable-next-line no-control-regex
  return clip(value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim(), maxLength);
}

function clip(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1).trimEnd()}…` : value;
}

/** Plain summary of what the chart counted, shown under it. */
export function describeQueryChart(spec: QueryChartSpec, data: QueryChartData): string {
  const items = data.values.length;
  const parts = [`${items} work item${items === 1 ? "" : "s"} by ${spec.groupBy}.`];
  if (spec.groupBy.toLowerCase() === "system.tags") {
    parts.push("An item with several tags counts once for each tag.");
  }
  if (data.queryKind === "tree") {
    parts.push("This is a tree query: every work item in the tree is counted, parents and children alike.");
  } else if (data.queryKind === "oneHop") {
    parts.push("This is a work items and direct links query: the items on both sides of each link are counted once.");
  }
  if (data.truncated) {
    parts.push("The query returned more work items than a chart counts, so only the first ones are included.");
  }
  return parts.join(" ");
}
