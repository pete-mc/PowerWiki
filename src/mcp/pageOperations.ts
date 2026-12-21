// Multi-step page operations the MCP tools offer, written against the shared
// WikiRepositoryClient interface so they behave the same on an organization
// and a clone: moving a page and rewriting the links that point at it, and a
// plain line diff between two revisions.

import type { WikiPageSummary } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import { rewriteWikiLinks } from "../wiki/wikiLinkRewrite";
import { normalizePagePath, parentPagePath } from "../wiki/wikiPathEncoding";

export interface LinkImpact {
  readonly path: string;
  readonly links: number;
}

const READ_CONCURRENCY = 6;

async function mapLimited<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/** Pages whose content links to `oldPath` (or below it), with the link count each would change. */
export async function findInboundLinks(
  client: WikiRepositoryClient,
  wikiId: string,
  oldPath: string,
  pages?: readonly WikiPageSummary[]
): Promise<LinkImpact[]> {
  const all = pages ?? (await client.getAllPages(wikiId));
  const impacts = await mapLimited(all, READ_CONCURRENCY, async (page) => {
    const { content } = await client.getPage(wikiId, page.path);
    // The target is irrelevant for counting; any distinct path will do.
    const { count } = rewriteWikiLinks(content, oldPath, "/\u0000");
    return { path: page.path, links: count };
  });
  return impacts.filter((impact) => impact.links > 0);
}

export interface MovePlan {
  readonly from: string;
  readonly to: string;
  readonly order: number;
  readonly inbound: readonly LinkImpact[];
}

export async function planMove(
  client: WikiRepositoryClient,
  wikiId: string,
  from: string,
  to: string,
  position?: number
): Promise<MovePlan> {
  const source = normalizePagePath(from);
  const target = normalizePagePath(to);
  if (source === "/") {
    throw new Error("The wiki's root cannot be moved.");
  }
  if (target.startsWith(`${source}/`)) {
    throw new Error("A page cannot be moved under itself.");
  }
  const pages = await client.getAllPages(wikiId);
  if (!pages.some((page) => page.path.toLowerCase() === source.toLowerCase())) {
    throw new Error(`Page not found: ${source}.`);
  }
  if (target !== source && pages.some((page) => page.path.toLowerCase() === target.toLowerCase())) {
    throw new Error(`A page already exists at ${target}.`);
  }
  const siblings = await client.getChildPages(wikiId, parentPagePath(target));
  const order = position ?? siblings.filter((page) => page.path !== source).length;
  const inbound = target === source ? [] : await findInboundLinks(client, wikiId, source, pages);
  return { from: source, to: target, order, inbound };
}

export interface MoveResult {
  readonly plan: MovePlan;
  readonly updated: readonly LinkImpact[];
  readonly failed: readonly { readonly path: string; readonly error: string }[];
}

/**
 * Moves the page, then rewrites links on every page that pointed at it (or
 * below it). Pages are re-read after the move, so links inside the moved
 * subtree are found at their new paths.
 */
export async function applyMove(
  client: WikiRepositoryClient,
  wikiId: string,
  plan: MovePlan,
  save: (path: string, content: string, version: string | undefined) => Promise<void>
): Promise<MoveResult> {
  await client.movePage(wikiId, plan.from, plan.to, plan.order);
  if (plan.from === plan.to) {
    return { plan, updated: [], failed: [] };
  }
  const pages = await client.getAllPages(wikiId);
  const updated: LinkImpact[] = [];
  const failed: { path: string; error: string }[] = [];
  await mapLimited(pages, READ_CONCURRENCY, async (page) => {
    try {
      const current = await client.getPage(wikiId, page.path);
      const rewritten = rewriteWikiLinks(current.content, plan.from, plan.to);
      if (rewritten.count > 0) {
        await save(page.path, rewritten.content, current.version);
        updated.push({ path: page.path, links: rewritten.count });
      }
    } catch (error) {
      failed.push({ path: page.path, error: (error as Error).message });
    }
  });
  updated.sort((a, b) => a.path.localeCompare(b.path));
  return { plan, updated, failed };
}

/** A unified-style line diff (no context trimming beyond `context` lines). */
export function lineDiff(before: string, after: string, context = 3): string {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return "The pages are too large to diff here; compare them with read_page instead.";
  }
  // LCS table, smallest-first so the walk below goes forwards.
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: { kind: " " | "-" | "+"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] });
      i++;
      j++;
    } else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) {
      ops.push({ kind: "-", text: a[i] });
      i++;
    } else {
      ops.push({ kind: "+", text: b[j] });
      j++;
    }
  }
  if (!ops.some((op) => op.kind !== " ")) {
    return "No differences.";
  }
  const keep = ops.map(() => false);
  ops.forEach((op, index) => {
    if (op.kind !== " ") {
      for (let k = Math.max(0, index - context); k <= Math.min(ops.length - 1, index + context); k++) {
        keep[k] = true;
      }
    }
  });
  const out: string[] = [];
  let skipping = false;
  ops.forEach((op, index) => {
    if (keep[index]) {
      out.push(`${op.kind}${op.text}`);
      skipping = false;
    } else if (!skipping) {
      out.push("@@");
      skipping = true;
    }
  });
  return out.join("\n");
}
