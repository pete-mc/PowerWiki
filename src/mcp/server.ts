// The PowerWiki MCP server: tool definitions over a Workspace.
//
// Tools are grouped into toolsets so a user offers an assistant only what they
// want. Read tools carry readOnlyHint, so clients ask before every write.

import { promises as fs } from "node:fs";
import * as path from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { searchLocalWiki } from "../vscode/localWikiSearch";
import type { WikiSearchOutcome } from "../wiki/wikiSearch";
import { searchServerWiki, searchWiki } from "../wiki/wikiSearch";
import { normalizePagePath, splitPagePath } from "../wiki/wikiPathEncoding";
import { normalizeQueryTables } from "../wiki/queryTableSyntax";
import { checkMarkdown, type MarkdownFinding } from "./checkMarkdown";
import { cloudOrganization, daysUntilExpiry } from "./connections";
import { SERVER_INSTRUCTIONS } from "./conventions";
import { applyMove, lineDiff, planMove } from "./pageOperations";
import { RestWikiClient } from "./restWikiClient";
import { AuthError } from "./secrets";
import { TargetError, VersionConflictError, type ResolvedPage, type ResolvedWiki, type Workspace } from "./workspace";

export const TOOLSETS = ["read", "write", "delete", "diagrams", "export"] as const;
export type Toolset = (typeof TOOLSETS)[number];

export interface ServerOptions {
  readonly workspace: Workspace;
  readonly version: string;
  /** Toolsets to offer. Default: read, write, diagrams and export. */
  readonly toolsets?: readonly Toolset[];
  /** Overrides toolsets: nothing that changes the wiki (reads, diagram previews, exports). */
  readonly readOnly?: boolean;
  /** Extra registrations (the render worker's diagram and export tools). */
  readonly extensions?: readonly ((server: McpServer, context: ToolContext) => void)[];
}

export interface ToolContext {
  readonly workspace: Workspace;
  readonly toolsets: ReadonlySet<string>;
  readonly readOnly: boolean;
}

// --- shared schemas ---------------------------------------------------------

export const targetShape = {
  link: z
    .string()
    .optional()
    .describe("A wiki or PowerWiki page link, as pasted by the user. Takes the place of connection, project and wiki."),
  connection: z.string().optional().describe("Connection alias from list_connections. Optional when only one is set up."),
  project: z.string().optional().describe("Azure DevOps project. Defaults to the connection's default project."),
  wiki: z.string().optional().describe("Wiki name or id. Defaults to the project wiki.")
};

export const pageShape = {
  ...targetShape,
  path: z.string().optional().describe('Page path, e.g. "/Team/Onboarding". Optional when "link" names the page.')
};

// --- results ----------------------------------------------------------------

export function textResult(text: string, structured?: Record<string, unknown>): CallToolResult {
  return structured ? { content: [{ type: "text", text }], structuredContent: structured } : { content: [{ type: "text", text }] };
}

export function json(value: unknown): CallToolResult {
  return textResult(JSON.stringify(value, null, 2));
}

export function errorResult(error: unknown): CallToolResult {
  const message =
    error instanceof AuthError || error instanceof TargetError || error instanceof VersionConflictError
      ? error.message
      : `Error: ${(error as Error)?.message ?? String(error)}`;
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Wraps a handler so every failure comes back as a readable tool error, not a protocol error. */
export function guarded<A>(handler: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return await handler(args);
    } catch (error) {
      return errorResult(error);
    }
  };
}

function describeWiki(wiki: ResolvedWiki): Record<string, unknown> {
  return {
    connection: wiki.connection.alias,
    project: wiki.project,
    wiki: wiki.wiki.name,
    wikiId: wiki.connection.kind === "clone" ? undefined : wiki.wiki.id
  };
}

function formatFindings(findings: readonly MarkdownFinding[]): string {
  if (findings.length === 0) {
    return "No problems found.";
  }
  return findings.map((finding) => `line ${finding.line}: ${finding.severity}: ${finding.message}`).join("\n");
}

export async function runChecks(wiki: ResolvedWiki, content: string): Promise<MarkdownFinding[]> {
  const [pages, attachments] = await Promise.all([
    wiki.client.getAllPages(wiki.wiki.id),
    wiki.client.listAttachments(wiki.wiki.repositoryId ?? wiki.wiki.id, wiki.wiki.mappedPath)
  ]);
  return checkMarkdown(content, {
    pagePaths: pages.map((page) => page.path),
    attachmentNames: attachments.map((attachment) => attachment.name)
  });
}

function formatSearch(outcome: WikiSearchOutcome): string {
  const status = outcome.status;
  if (status.kind === "indexing") {
    return `Search index not ready: ${status.message} This does not mean nothing matches; try again later or browse with get_page_tree.`;
  }
  if (status.kind === "unsupported-query") {
    return `Search could not run this query: ${status.message}`;
  }
  if (status.kind === "unknown") {
    return `Search returned an unrecognised status (infoCode ${status.infoCode}); results may be incomplete.\n` + hitsText(outcome);
  }
  return `${outcome.total} result(s)${status.trimmed ? " (trimmed)" : ""}.\n` + hitsText(outcome);
}

function hitsText(outcome: WikiSearchOutcome): string {
  return outcome.hits
    .map((hit) => {
      const snippets = hit.snippets
        .map((segments) => segments.map((segment) => (segment.isMatch ? `**${segment.text}**` : segment.text)).join(""))
        .map((snippet) => `    … ${snippet.replace(/\s+/g, " ").trim()} …`);
      return [`- ${hit.path}${hit.wikiName ? ` (${hit.wikiName})` : ""}`, ...snippets].join("\n");
    })
    .join("\n");
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp"]);

// --- server -------------------------------------------------------------------

export function createPowerWikiServer(options: ServerOptions): McpServer {
  const readOnly = options.readOnly ?? false;
  const toolsets = new Set<string>(
    readOnly ? ["read", "diagrams", "export"] : (options.toolsets ?? ["read", "write", "diagrams", "export"])
  );
  toolsets.add("read");
  const context: ToolContext = { workspace: options.workspace, toolsets, readOnly };
  const server = new McpServer(
    { name: "powerwiki", title: "PowerWiki", version: options.version },
    { instructions: SERVER_INSTRUCTIONS }
  );
  registerReadTools(server, context);
  if (toolsets.has("write")) {
    registerWriteTools(server, context);
  }
  if (toolsets.has("delete")) {
    registerDeleteTools(server, context);
  }
  for (const extension of options.extensions ?? []) {
    extension(server, context);
  }
  return server;
}

const READ = { readOnlyHint: true, openWorldHint: true } as const;

function registerReadTools(server: McpServer, { workspace }: ToolContext): void {
  server.registerTool(
    "list_connections",
    {
      title: "List connections",
      description: "The Azure DevOps organizations, collections and local wiki clones this server can reach. Never shows tokens.",
      annotations: READ
    },
    guarded(async () => {
      const connections = workspace.listConnections().map((connection) => {
        const days = daysUntilExpiry(connection);
        return {
          alias: connection.alias,
          url: connection.url,
          kind: connection.kind,
          auth: connection.auth,
          defaultProject: connection.defaultProject,
          warning:
            days === undefined ? undefined : days < 0 ? "The PAT has expired." : days <= 14 ? `The PAT expires in ${days} day(s).` : undefined
        };
      });
      if (connections.length === 0) {
        return textResult(
          "No connections are set up. The user needs to run `powerwiki-mcp auth add https://dev.azure.com/<organization>` in a terminal."
        );
      }
      return json(connections);
    })
  );

  server.registerTool(
    "list_wikis",
    {
      title: "List wikis",
      description: "The wikis in a project (project wiki and code wikis), or in a clone.",
      inputSchema: targetShape,
      annotations: READ
    },
    guarded(async (args) => {
      const resolved = await workspace.resolveWiki(args);
      const wikis = await resolved.client.getWikis();
      return json(wikis.map((wiki) => ({ name: wiki.name, id: resolved.connection.kind === "clone" ? undefined : wiki.id, mappedPath: wiki.mappedPath })));
    })
  );

  server.registerTool(
    "get_page_tree",
    {
      title: "Get page tree",
      description: "The wiki's pages in order, as an indented outline, below a path (default: the whole wiki).",
      inputSchema: {
        ...pageShape,
        depth: z.number().int().min(1).max(20).optional().describe("Levels below the path to include. Default 3.")
      },
      annotations: READ
    },
    guarded(async (args) => {
      const resolved = await workspace.resolveWiki(args);
      const root = normalizePagePath(args.path ?? resolved.linkPath ?? "/");
      const depth = args.depth ?? 3;
      const rootDepth = splitPagePath(root).length;
      const pages = await resolved.client.getAllPages(resolved.wiki.id);
      const lines = pages
        .filter((page) => root === "/" || page.path === root || page.path.startsWith(`${root}/`))
        .map((page) => ({ page, level: splitPagePath(page.path).length - rootDepth }))
        .filter(({ level }) => level <= depth)
        .map(({ page, level }) => `${"  ".repeat(Math.max(0, level - (root === "/" ? 1 : 0)))}- ${page.path}`);
      const header = `Wiki "${resolved.wiki.name}"${resolved.project ? ` in ${resolved.project}` : ""}: ${lines.length} page(s) under ${root}.`;
      return textResult([header, ...lines].join("\n"));
    })
  );

  server.registerTool(
    "read_page",
    {
      title: "Read page",
      description:
        "A page's Markdown and its version. Pass that version to update_page. Accepts a pasted page link.",
      inputSchema: pageShape,
      annotations: READ
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      const snapshot = await workspace.readPage(page);
      const header = [
        `path: ${snapshot.path}`,
        `version: ${snapshot.version}`,
        snapshot.id !== undefined && page.connection.kind !== "clone" ? `id: ${snapshot.id}` : undefined,
        page.anchor ? `anchor: ${page.anchor}` : undefined
      ].filter(Boolean);
      return textResult(`${header.join("\n")}\n---\n${snapshot.content}`, {
        ...describeWiki(page),
        path: snapshot.path,
        version: snapshot.version,
        content: snapshot.content
      });
    })
  );

  server.registerTool(
    "search",
    {
      title: "Search the wiki",
      description:
        "Full-text search across a project's wikis (or a clone). Reports an index that is still building instead of an empty result.",
      inputSchema: {
        ...targetShape,
        query: z.string().min(1).describe("Words to search for."),
        top: z.number().int().min(1).max(100).optional().describe("Maximum results. Default 25.")
      },
      annotations: READ
    },
    guarded(async (args) => {
      const resolved = await workspace.resolveWiki(args);
      const top = args.top ?? 25;
      if (resolved.connection.kind === "clone") {
        const pages = await resolved.client.getAllPages(resolved.wiki.id);
        const contents = await Promise.all(
          pages.map(async (page) => ({ path: page.path, content: (await resolved.client.getPage(resolved.wiki.id, page.path)).content }))
        );
        return textResult(formatSearch(searchLocalWiki(contents, args.query, { maxResults: top, wikiName: resolved.wiki.name })));
      }
      const http = workspace.http(resolved.connection);
      const transport = (url: string, body: unknown) => http.json<never>(url, { method: "POST", body });
      const organization = cloudOrganization(resolved.connection.url);
      const outcome =
        resolved.connection.kind === "cloud" && organization
          ? await searchWiki({ organizationName: organization, projectName: resolved.project ?? "", searchText: args.query, top }, transport)
          : await searchServerWiki(
              {
                collectionUri: resolved.connection.url,
                projectId: (resolved.wiki as { projectId?: string }).projectId ?? resolved.project ?? "",
                searchText: args.query,
                top: Math.min(top, 25)
              },
              transport
            );
      return textResult(formatSearch(outcome));
    })
  );

  server.registerTool(
    "page_history",
    {
      title: "Page history",
      description: "Commits that changed a page, newest first.",
      inputSchema: { ...pageShape, top: z.number().int().min(1).max(100).optional().describe("Default 20.") },
      annotations: READ
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      const revisions = await revisionsFor(workspace, page, args.top ?? 20);
      return json(revisions.map((revision) => ({ commit: revision.commitId, author: revision.authorName, date: revision.date, comment: revision.comment })));
    })
  );

  server.registerTool(
    "page_diff",
    {
      title: "Compare page revisions",
      description: "Line diff of a page between a commit and another commit or the current version.",
      inputSchema: {
        ...pageShape,
        from_commit: z.string().describe("Commit id from page_history."),
        to_commit: z.string().optional().describe("Commit id; omit to compare with the current page.")
      },
      annotations: READ
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      const snapshot = await workspace.readPage(page);
      const gitItemPath = snapshot.gitItemPath;
      if (!gitItemPath) {
        throw new Error("This page's history is not available.");
      }
      const repositoryId = page.wiki.repositoryId ?? page.wiki.id;
      const before = await page.client.getPageContentAtCommit(repositoryId, gitItemPath, args.from_commit);
      const after = args.to_commit ? await page.client.getPageContentAtCommit(repositoryId, gitItemPath, args.to_commit) : snapshot.content;
      return textResult(lineDiff(before, after));
    })
  );

  server.registerTool(
    "check_markdown",
    {
      title: "Check Markdown",
      description:
        "Checks Markdown for a wiki before saving: links to pages that do not exist, missing attachments, unclosed blocks, data: images, and Mermaid written in a form the built-in wiki does not render. Pass content, or a page to check as stored.",
      inputSchema: { ...pageShape, content: z.string().optional().describe("Markdown to check. Omit to check the stored page.") },
      annotations: READ
    },
    guarded(async (args) => {
      let content = args.content;
      let resolved: ResolvedWiki;
      if (content === undefined) {
        const page = await workspace.resolvePage(args);
        content = (await workspace.readPage(page)).content;
        resolved = page;
      } else {
        resolved = await workspace.resolveWiki(args);
      }
      return textResult(formatFindings(await runChecks(resolved, content)));
    })
  );
}

async function revisionsFor(workspace: Workspace, page: ResolvedPage, top: number) {
  const snapshot = await workspace.readPage(page);
  if (!snapshot.gitItemPath) {
    return [];
  }
  return page.client.getPageRevisions(page.wiki.repositoryId ?? page.wiki.id, snapshot.gitItemPath, page.wiki.version, top);
}

function registerWriteTools(server: McpServer, { workspace }: ToolContext): void {
  server.registerTool(
    "create_page",
    {
      title: "Create page",
      description:
        "Creates a page. Parent pages must already exist. Returns the new version and any check_markdown findings.",
      inputSchema: {
        ...pageShape,
        content: z.string().describe("The page's Markdown."),
        position: z.number().int().min(0).optional().describe("Position among its siblings, 0 = first. Default: last."),
        comment: z.string().optional().describe("Commit message for the change.")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      // One-line query tables become the form the built-in wiki reads, as when
      // PowerWiki saves a page.
      const content = normalizeQueryTables(args.content);
      if (page.client instanceof RestWikiClient) {
        await page.client.createPage(page.wiki.id, page.path, content, args.comment);
      } else {
        await page.client.createPage(page.wiki.id, page.path, content);
      }
      if (args.position !== undefined) {
        await page.client.movePage(page.wiki.id, page.path, page.path, args.position);
      }
      const snapshot = await workspace.readPage(page);
      const findings = await runChecks(page, content).catch(() => []);
      return textResult(`Created ${snapshot.path} (version ${snapshot.version}).\n${formatFindings(findings)}`, {
        path: snapshot.path,
        version: snapshot.version
      });
    })
  );

  server.registerTool(
    "update_page",
    {
      title: "Update page",
      description:
        "Replaces a page's Markdown. Requires the version from read_page and refuses to save if the page changed since; read it again and reapply the edit.",
      inputSchema: {
        ...pageShape,
        content: z.string().describe("The page's complete new Markdown."),
        version: z.string().describe("The version read_page returned."),
        comment: z.string().optional().describe("Commit message for the change. Azure DevOps records it in the page history.")
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      const content = normalizeQueryTables(args.content);
      const saved = await workspace.savePage(page, content, args.version, args.comment);
      const findings = await runChecks(page, content).catch(() => []);
      return textResult(`Saved ${saved.path} (version ${saved.version}).\n${formatFindings(findings)}`, {
        path: saved.path,
        version: saved.version
      });
    })
  );

  server.registerTool(
    "move_page",
    {
      title: "Move or rename page",
      description:
        "Moves or renames a page with its subpages and rewrites links to it on other pages. A dry run by default: it lists the pages whose links would change. Call again with apply: true to do it.",
      inputSchema: {
        ...pageShape,
        new_path: z.string().describe('The new page path, e.g. "/Archive/Old Plan".'),
        position: z.number().int().min(0).optional().describe("Position among the new siblings. Default: last."),
        apply: z.boolean().optional().describe("false (default) previews; true moves the page and rewrites links.")
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      const plan = await planMove(page.client, page.wiki.id, page.path, args.new_path, args.position);
      const impact = plan.inbound.map((item) => `- ${item.path}: ${item.links} link(s)`).join("\n") || "No other pages link to it.";
      if (!args.apply) {
        return textResult(`Dry run: move ${plan.from} → ${plan.to} (position ${plan.order}).\nLinks that would be rewritten:\n${impact}\nCall again with apply: true to move it.`);
      }
      const result = await applyMove(page.client, page.wiki.id, plan, async (path, content, version) => {
        const target = { ...page, path };
        await workspace.savePage(
          target,
          content,
          version ?? (await workspace.readPage(target)).version,
          `Update links after moving ${plan.from} to ${plan.to}`
        );
      });
      const updated = result.updated.map((item) => `- ${item.path}: ${item.links} link(s)`).join("\n") || "none";
      const failed = result.failed.map((item) => `- ${item.path}: ${item.error}`).join("\n");
      return textResult(
        `Moved ${plan.from} → ${plan.to}.\nLinks rewritten on:\n${updated}` +
          (failed ? `\nCould not update (fix these by hand):\n${failed}` : "")
      );
    })
  );

  server.registerTool(
    "upload_attachment",
    {
      title: "Upload attachment",
      description:
        "Uploads a file from this computer to the wiki's /.attachments folder and returns the Markdown to insert. Attachments cannot be replaced in Azure DevOps, so an existing name gets a suffix.",
      inputSchema: {
        ...targetShape,
        file_path: z.string().describe("Absolute path of a local file."),
        name: z.string().optional().describe("File name to store it as. Default: the file's own name.")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    guarded(async (args) => {
      const resolved = await workspace.resolveWiki(args);
      const bytes = await fs.readFile(args.file_path);
      const requested = (args.name ?? path.basename(args.file_path)).replace(/[\\/]/g, "-");
      const existing = new Set(
        (await resolved.client.listAttachments(resolved.wiki.repositoryId ?? resolved.wiki.id, resolved.wiki.mappedPath)).map((a) =>
          a.name.toLowerCase()
        )
      );
      let name = requested;
      if (existing.has(name.toLowerCase()) && resolved.connection.kind !== "clone") {
        const extension = path.extname(requested);
        name = `${requested.slice(0, requested.length - extension.length)}-${Date.now().toString(36)}${extension}`;
      }
      const attachment = await resolved.client.createAttachment(resolved.wiki.id, name, bytes.toString("base64"));
      const href = `/.attachments/${encodeURIComponent(attachment.name)}`;
      const markdown = IMAGE_EXTENSIONS.has(path.extname(attachment.name).toLowerCase())
        ? `![${path.parse(attachment.name).name}](${href})`
        : `[${attachment.name}](${href})`;
      return textResult(`Uploaded ${attachment.path}.\nMarkdown: ${markdown}`, { path: attachment.path, markdown });
    })
  );
}

function registerDeleteTools(server: McpServer, { workspace }: ToolContext): void {
  server.registerTool(
    "delete_page",
    {
      title: "Delete page",
      description: "Deletes a page and its subpages. Only when the user asked to delete this exact page.",
      inputSchema: {
        ...pageShape,
        confirm_path: z.string().describe("The page path again, exactly, to confirm.")
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    },
    guarded(async (args) => {
      const page = await workspace.resolvePage(args);
      if (normalizePagePath(args.confirm_path) !== page.path) {
        throw new Error(`confirm_path (${args.confirm_path}) does not match the page (${page.path}). Nothing was deleted.`);
      }
      await page.client.deletePage(page.wiki.id, page.path);
      return textResult(`Deleted ${page.path}.`);
    })
  );
}
