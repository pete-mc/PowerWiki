// A wiki page as a dashboard: a grid of PowerWiki widgets that falls back to
// ordinary content in the built-in Azure DevOps wiki.
//
//   ## Sprint 42
//   <!-- powerwiki: dashboard columns=3 -->
//   <!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->
//   :::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
//   :::
//
//   Notes for the team become a text tile.
//
//   <!-- powerwiki: chart type=pie span=2 -->
//   :::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
//   :::
//
//   <!-- powerwiki: pullrequests repo="PowerWiki" status=active top=5 -->
//   [Pull requests](https://dev.azure.com/org/project/_git/PowerWiki/pullrequests)
//   <!-- powerwiki: end dashboard -->
//
// The built-in wiki hides every comment and shows the query tables and the
// link, so the page keeps its data there. Three token rules live here:
//
// - A `pullrequests` marker directly above a paragraph (the link) wraps it as
//   a pull requests widget; anywhere on the page, not only in a grid.
// - A paragraph that is only a link to an Azure DevOps dashboard becomes a
//   card with "Open dashboard" (dashboardLink.ts). No API call.
// - A `dashboard` marker at the top level starts a grid that runs to an
//   `end dashboard` marker, the next `dashboard` marker, or the next heading
//   of the same or a higher level than the one the grid sits under (with no
//   heading above it, to the end marker or the end of the page). Query tables
//   (with or without a chart, tree, tile or table marker) and pull requests
//   widgets become tiles; the Markdown between them becomes text tiles.
//
// The widget markers themselves are read by queryFallbackMarker.ts, which runs
// first and records a widget's `span` on its token.

import type { MarkdownIt, StateCore, Token } from "markdown-it";

import { parseDashboardLink } from "./dashboardLink";
import { parsePullRequestsArgs } from "./pullRequests";
import { tokenizeDirectiveArgs } from "./queryChart";
import {
  isFallbackMarker,
  readMarker,
  takeWidgetSpan,
  type QueryTableTokenMeta,
} from "./queryFallbackMarker";

/** On a dashboard's wrapper: its column count, 1 to 4. */
export const DASHBOARD_ATTR = "data-powerwiki-dashboard";
export const DASHBOARD_SELECTOR = `[${DASHBOARD_ATTR}]`;
/** On a tile: the columns it covers, when more than one. */
export const DASHBOARD_SPAN_ATTR = "data-powerwiki-dashboard-span";
/** On a pull requests widget: the repository name; options in the PULL_REQUESTS_* attributes. */
export const PULL_REQUESTS_ATTR = "data-powerwiki-pull-requests";
export const PULL_REQUESTS_SELECTOR = `[${PULL_REQUESTS_ATTR}]`;
export const PULL_REQUESTS_STATUS_ATTR = "data-powerwiki-pull-requests-status";
export const PULL_REQUESTS_TOP_ATTR = "data-powerwiki-pull-requests-top";
/** On a dashboard link card: the dashboard id. */
export const DASHBOARD_LINK_ATTR = "data-powerwiki-dashboard-link";

export const MIN_DASHBOARD_COLUMNS = 1;
export const MAX_DASHBOARD_COLUMNS = 4;
export const DEFAULT_DASHBOARD_COLUMNS = 2;

const CARD_TOKEN = "powerwiki_dashboard_link";

/** Marks the first and last token of a pull requests widget, so a grid keeps it whole. */
type WidgetMeta = {
  readonly powerwikiWidget: "open" | "close";
  readonly span?: number;
};

type CardMeta = {
  readonly url: string;
  readonly title: string;
};

type Escape = (value: string) => string;

export function dashboardPlugin(md: MarkdownIt): void {
  md.core.ruler.push("powerwiki_dashboards", (state) => {
    const escape = md.utils.escapeHtml;
    applyPullRequestMarkers(state, escape);
    applyDashboardLinkCards(state);
    applyDashboardGrids(state, escape);
    return true;
  });

  md.renderer.rules[CARD_TOKEN] = (tokens, index, _options, _env, slf) => {
    const token = tokens[index];
    const { url, title } = token.meta as unknown as CardMeta;
    const escape = md.utils.escapeHtml;
    const id = /([0-9a-f-]{36})$/i.exec(url)?.[1] ?? "";
    return (
      `<div class="powerwiki-dashboard-card" ${DASHBOARD_LINK_ATTR}="${escape(id)}"${slf.renderAttrs(token)}>` +
      '<span class="powerwiki-dashboard-card-icon" aria-hidden="true"></span>' +
      '<span class="powerwiki-dashboard-card-text">' +
      '<span class="powerwiki-dashboard-card-label">Azure DevOps dashboard</span>' +
      `<strong class="powerwiki-dashboard-card-title">${escape(title)}</strong>` +
      "</span>" +
      `<a class="powerwiki-dashboard-card-open" href="${escape(url)}" target="_blank" rel="noopener noreferrer">Open dashboard</a>` +
      "</div>\n"
    );
  };
}

function htmlBlock(state: StateCore, content: string, level: number, meta?: WidgetMeta): Token {
  const token = new state.Token("html_block", "", 0);
  token.block = true;
  token.level = level;
  token.content = content;
  if (meta) {
    token.meta = meta;
  }
  return token;
}

/**
 * `<!-- powerwiki: pullrequests repo="Name" -->` on the line directly above a
 * paragraph (the link to the repository's pull requests) wraps the paragraph
 * as a widget; the link stays as the fallback while the list loads, and when
 * it cannot.
 */
export function applyPullRequestMarkers(state: StateCore, escape: Escape): void {
  const tokens = state.tokens;
  for (let index = 0; index < tokens.length; index += 1) {
    const comment = tokens[index];
    if (comment.type !== "html_block") {
      continue;
    }
    const marker = readMarker(comment.content);
    if (marker?.kind !== "pullrequests") {
      continue;
    }

    const paragraph = tokens[index + 1];
    const hasLink =
      paragraph?.type === "paragraph_open" &&
      Boolean(comment.map && paragraph.map && comment.map[1] === paragraph.map[0]) &&
      paragraph.level === comment.level &&
      tokens[index + 3]?.type === "paragraph_close";

    const taken = takeWidgetSpan(marker.params);
    const parsed = taken.ok ? parsePullRequestsArgs(taken.rest) : taken;
    const span = taken.ok ? taken.span : 1;

    const open = parsed.ok
      ? `<div class="powerwiki-pull-requests" ${PULL_REQUESTS_ATTR}="${escape(parsed.spec.repo)}"` +
        ` ${PULL_REQUESTS_STATUS_ATTR}="${parsed.spec.status}" ${PULL_REQUESTS_TOP_ATTR}="${parsed.spec.top}">` +
        '<div class="powerwiki-pull-requests-body">Loading pull requests.</div>'
      : '<div class="powerwiki-pull-requests powerwiki-query-table-error">' +
        `<p class="powerwiki-query-table-status">Pull requests: ${escape(parsed.error)}</p>`;

    const openToken = htmlBlock(state, open, comment.level, { powerwikiWidget: "open", span });
    openToken.map = comment.map;
    const closeToken = htmlBlock(state, "</div>\n", comment.level, { powerwikiWidget: "close" });

    if (hasLink) {
      paragraph.attrJoin("class", "powerwiki-pull-requests-link");
      tokens.splice(index + 4, 0, closeToken);
      tokens.splice(index, 1, openToken);
      index += 4;
    } else {
      tokens.splice(index, 1, openToken, closeToken);
      index += 1;
    }
  }
}

/** A paragraph that is only a link to a dashboard becomes a card. */
export function applyDashboardLinkCards(state: StateCore): void {
  const projectUrl = (state.env as { dashboardProjectUrl?: unknown } | undefined)?.dashboardProjectUrl;
  const tokens = state.tokens;
  for (let index = 0; index + 2 < tokens.length; index += 1) {
    const open = tokens[index];
    const inline = tokens[index + 1];
    const close = tokens[index + 2];
    if (open.type !== "paragraph_open" || open.hidden || inline.type !== "inline" || close.type !== "paragraph_close") {
      continue;
    }
    // The pull requests fallback link is the widget's, not a dashboard card.
    if (String(open.attrGet("class") ?? "").includes("powerwiki-pull-requests-link")) {
      continue;
    }
    const card = loneLink(inline);
    if (!card) {
      continue;
    }
    const link = parseDashboardLink(card.href, typeof projectUrl === "string" ? projectUrl : undefined);
    if (!link?.url) {
      continue;
    }
    const title =
      !card.bare && card.text && card.text !== card.href && card.text !== link.url
        ? card.text
        : link.project
          ? `${link.project} dashboard`
          : "Dashboard";

    const token = new state.Token(CARD_TOKEN, "", 0);
    token.block = true;
    token.level = open.level;
    token.map = open.map;
    token.meta = { url: link.url, title } satisfies CardMeta;
    tokens.splice(index, 3, token);
  }
}

/** The one link that makes up a paragraph, with its text; undefined if there is anything else. */
function loneLink(inline: Token): { href: string; text: string; bare: boolean } | undefined {
  const children = (inline.children ?? []).filter(
    (child) => !(child.type === "text" && child.content.trim() === "") && child.type !== "softbreak"
  );
  const first = children[0];
  const last = children[children.length - 1];
  if (children.length < 2 || first.type !== "link_open" || last.type !== "link_close") {
    return undefined;
  }
  const inner = children.slice(1, -1);
  if (inner.some((child) => child.type === "link_open" || child.type === "link_close" || child.type === "image")) {
    return undefined;
  }
  const href = String(first.attrGet("href") ?? "");
  const text = inner
    .filter((child) => child.type === "text" || child.type === "code_inline")
    .map((child) => child.content)
    .join("")
    .trim();
  // A pasted URL (linkify) or an autolink shows the URL as its text, decoded.
  const bare = first.markup === "linkify" || first.info === "auto";
  return href ? { href, text, bare } : undefined;
}

/** A dashboard marker's `columns=N`; the default and an error when it is not valid. */
export function parseDashboardColumns(params: string): { columns: number; error?: string } {
  const tokens = tokenizeDirectiveArgs(params.trim());
  if (!tokens.ok) {
    return { columns: DEFAULT_DASHBOARD_COLUMNS, error: tokens.error };
  }
  let columns = DEFAULT_DASHBOARD_COLUMNS;
  for (const token of tokens.values) {
    if (token.key?.toLowerCase() !== "columns") {
      return {
        columns,
        error: `Unexpected "${token.key ? `${token.key}=${token.value}` : token.value}". A dashboard takes columns=N.`,
      };
    }
    const value = Number(token.value);
    if (!/^\d+$/.test(token.value) || value < MIN_DASHBOARD_COLUMNS || value > MAX_DASHBOARD_COLUMNS) {
      return {
        columns,
        error: `columns must be a whole number from ${MIN_DASHBOARD_COLUMNS} to ${MAX_DASHBOARD_COLUMNS}.`,
      };
    }
    columns = value;
  }
  return { columns };
}

function headingLevel(token: Token): number {
  return Number(token.tag.slice(1)) || 0;
}

/** Where a grid that starts at `start` ends: the index after its last token, and whether an end marker closes it. */
function findGridEnd(tokens: readonly Token[], start: number, sectionLevel: number): { end: number; endMarker: boolean } {
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.level !== 0) {
      continue;
    }
    if (token.type === "html_block") {
      const marker = readMarker(token.content);
      if (marker?.kind === "end" && /^(dashboard)?$/i.test(marker.params.trim())) {
        return { end: index, endMarker: true };
      }
      if (marker?.kind === "dashboard") {
        return { end: index, endMarker: false };
      }
    }
    if (token.type === "heading_open" && sectionLevel > 0 && headingLevel(token) <= sectionLevel) {
      return { end: index, endMarker: false };
    }
  }
  return { end: tokens.length, endMarker: false };
}

type GridUnit =
  | { readonly kind: "widget"; readonly tokens: Token[]; readonly span: number }
  | { readonly kind: "text"; readonly tokens: Token[]; readonly content: boolean };

/** Splits a grid's tokens into widgets and the runs of Markdown between them. */
function gridUnits(body: readonly Token[]): GridUnit[] {
  const units: GridUnit[] = [];
  let text: Token[] = [];
  let textHasContent = false;
  const flushText = () => {
    if (text.length > 0) {
      units.push({ kind: "text", tokens: text, content: textHasContent });
    }
    text = [];
    textHasContent = false;
  };

  let index = 0;
  while (index < body.length) {
    const token = body[index];
    const meta = token.meta as (Partial<QueryTableTokenMeta> & Partial<WidgetMeta>) | null;

    if (meta?.queryTableId) {
      flushText();
      units.push({ kind: "widget", tokens: [token], span: meta.span ?? 1 });
      index += 1;
      continue;
    }
    if (meta?.powerwikiWidget === "open") {
      flushText();
      let close = index + 1;
      while (close < body.length && (body[close].meta as Partial<WidgetMeta> | null)?.powerwikiWidget !== "close") {
        close += 1;
      }
      units.push({ kind: "widget", tokens: body.slice(index, close + 1), span: meta.span ?? 1 });
      index = close + 1;
      continue;
    }

    // One top-level block: a single token, or an opening token to its close.
    let end = index + 1;
    if (token.nesting === 1) {
      let depth = 1;
      while (end < body.length && depth > 0) {
        depth += body[end].nesting;
        end += 1;
      }
    }
    const block = body.slice(index, end);
    text.push(...block);
    const empty = token.type === "html_block" && (token.content.trim() === "" || isFallbackMarker(token.content));
    if (!empty) {
      textHasContent = true;
    }
    index = end;
  }
  flushText();
  return units;
}

/** Wraps each top-level dashboard's tokens in a grid of tiles. */
export function applyDashboardGrids(state: StateCore, escape: Escape): void {
  const tokens = state.tokens;
  let sectionLevel = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.level !== 0) {
      continue;
    }
    if (token.type === "heading_open") {
      sectionLevel = headingLevel(token);
      continue;
    }
    if (token.type !== "html_block") {
      continue;
    }
    const marker = readMarker(token.content);
    if (marker?.kind !== "dashboard") {
      continue;
    }

    const { columns, error } = parseDashboardColumns(marker.params);
    const { end, endMarker } = findGridEnd(tokens, index + 1, sectionLevel);
    const replacement: Token[] = [];
    replacement.push(
      htmlBlock(
        state,
        `<div class="powerwiki-dashboard" ${DASHBOARD_ATTR}="${columns}">` +
          (error ? `<p class="powerwiki-query-table-status powerwiki-dashboard-error">Dashboard: ${escape(error)}</p>` : "") +
          '<div class="powerwiki-dashboard-grid">',
        0
      )
    );
    for (const unit of gridUnits(tokens.slice(index + 1, end))) {
      if (unit.kind === "text" && !unit.content) {
        replacement.push(...unit.tokens);
        continue;
      }
      const span = unit.kind === "widget" ? Math.min(unit.span, columns) : 1;
      replacement.push(
        htmlBlock(
          state,
          `<div class="powerwiki-dashboard-tile powerwiki-dashboard-${unit.kind}"` +
            (span > 1 ? ` ${DASHBOARD_SPAN_ATTR}="${span}"` : "") +
            ">",
          0
        ),
        ...unit.tokens,
        htmlBlock(state, "</div>\n", 0)
      );
    }
    replacement.push(htmlBlock(state, "</div></div>\n", 0));

    const removed = end - index + (endMarker ? 1 : 0);
    tokens.splice(index, removed, ...replacement);
    index += replacement.length - 1;
  }
}
