// Diagram and export tools, registered when the render worker is available. A
// host that cannot do something does not offer it, with one exception: the
// draw.io tools are offered even before the draw.io desktop app is installed,
// and say how to install it, because an assistant cannot explain a tool it
// cannot see and installing the app needs no restart.

import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { diagramMarkdown, newDiagramName, nextDiagramName } from "../../drawio/drawioDiagram";
import { PROJECT_TEMPLATE_WIKI_PATH } from "../../export/wordTemplate";
import { joinRepositoryPath } from "../../wiki/repositoryItemPath";
import { rewriteWikiLinks } from "../../wiki/wikiLinkRewrite";
import { parentPagePath, pageTitle } from "../../wiki/wikiPathEncoding";
import { guarded, pageShape, textResult, type ToolContext } from "../server";
import type { ResolvedPage, ResolvedWiki, Workspace } from "../workspace";
import { VersionConflictError } from "../workspace";
import { readDrawioXml, validateDrawioXml, type DrawioExporter } from "./drawioPng";
import { findDrawioDiagrams, findMermaidDiagrams, insertBlock, isClassicMermaidType, mermaidDiagramType } from "./markdownEdit";
import type { LoadBytes, RenderPage, RenderWorker } from "./renderWorker";

export interface RenderToolDependencies {
  /** Absent when no browser could be started. */
  readonly worker?: RenderWorker;
  /** Absent in a host that cannot render draw.io at all. */
  readonly drawio?: DrawioExporter;
  /** Where exports go when the call names no path. */
  readonly exportDir?: string;
}

const MAX_EXPORT_PAGES = 200;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Loads images and attachments a page references, through the wiki client. */
export function wikiByteLoader(wiki: ResolvedWiki): LoadBytes {
  return async (src, pagePath) => {
    let itemPath = safeDecode(src.split(/[?#]/)[0]).trim();
    if (!itemPath || /^[a-z][a-z0-9+.-]*:/i.test(itemPath) || itemPath.startsWith("//")) {
      return null;
    }
    if (!itemPath.startsWith("/")) {
      itemPath = itemPath.startsWith(".attachments/") ? `/${itemPath}` : path.posix.join(parentPagePath(pagePath), itemPath);
    }
    const repositoryPath = wiki.connection.kind === "clone" ? itemPath : joinRepositoryPath(wiki.wiki.mappedPath, itemPath);
    const bytes = await wiki.client.getItemBytes(wiki.wiki.repositoryId ?? wiki.wiki.id, repositoryPath);
    return new Uint8Array(bytes);
  };
}

function imageResult(text: string, png: Buffer, structured?: Record<string, unknown>): CallToolResult {
  return {
    ...(structured ? { structuredContent: structured } : {}),
    content: [
      { type: "text", text },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" }
    ]
  };
}

function builtInNote(source: string): string {
  return isClassicMermaidType(source)
    ? ""
    : `\nNote: "${mermaidDiagramType(source) ?? "this"}" diagrams are drawn by PowerWiki's current Mermaid; the built-in wiki's older Mermaid may not draw them.`;
}

/** Saves an edited page only if it is still at `version`. */
async function savePageEdit(
  workspace: Workspace,
  page: ResolvedPage,
  version: string,
  edit: (content: string) => string,
  comment: string
) {
  const current = await workspace.readPage(page);
  if (current.version !== version) {
    throw new VersionConflictError(
      `${page.path} changed since you read it. Read it again and retry with the new version.`
    );
  }
  return workspace.savePage(page, edit(current.content), version, comment);
}

async function uniqueFile(directory: string, base: string, extension: string): Promise<string> {
  await fs.mkdir(directory, { recursive: true });
  const safe = base.replace(/[\\/:*?"<>|]+/g, "-").trim() || "wiki";
  for (let attempt = 0; ; attempt++) {
    const candidate = path.join(directory, `${safe}${attempt ? ` (${attempt + 1})` : ""}${extension}`);
    if (!existsSync(candidate)) {
      return candidate;
    }
  }
}

export function defaultExportDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.POWERWIKI_MCP_EXPORT_DIR) {
    return env.POWERWIKI_MCP_EXPORT_DIR;
  }
  const downloads = path.join(os.homedir(), "Downloads");
  return existsSync(downloads) ? downloads : os.homedir();
}

async function pagesToExport(page: ResolvedPage, includeSubpages: boolean): Promise<RenderPage[]> {
  const paths = [page.path];
  if (includeSubpages) {
    const all = await page.client.getAllPages(page.wiki.id);
    const prefix = page.path === "/" ? "/" : `${page.path}/`;
    paths.push(...all.map((summary) => summary.path).filter((candidate) => candidate.startsWith(prefix)));
  }
  if (paths.length > MAX_EXPORT_PAGES) {
    throw new Error(`That is ${paths.length} pages; exports are limited to ${MAX_EXPORT_PAGES}. Export a smaller section.`);
  }
  const pages: RenderPage[] = [];
  for (const pagePath of paths) {
    const content = pagePath === "/" ? "" : (await page.client.getPage(page.wiki.id, pagePath)).content;
    pages.push({ title: pageTitle(pagePath), path: pagePath, content });
  }
  return pages;
}

export function renderToolsExtension(deps: RenderToolDependencies) {
  return (server: McpServer, context: ToolContext): void => {
    const { workspace, toolsets } = context;
    const writes = toolsets.has("write") && !context.readOnly;

    if (toolsets.has("diagrams") && deps.worker) {
      const worker = deps.worker;

      server.registerTool(
        "preview_diagram",
        {
          title: "Preview a Mermaid diagram",
          description:
            "Checks a Mermaid diagram with Mermaid itself and returns it drawn as an image, so you can look at it before saving. Pass source, or a page to preview its Nth diagram. Returns the parser's error when it does not render.",
          inputSchema: {
            ...pageShape,
            source: z.string().optional().describe("Mermaid source, without the ::: mermaid fence."),
            index: z.number().int().min(1).optional().describe("Which Mermaid diagram on the page (1 = first). Default 1."),
            theme: z.enum(["light", "dark"]).optional().describe("Default light.")
          },
          annotations: { readOnlyHint: true, openWorldHint: false }
        },
        guarded(async (args) => {
          let source = args.source;
          if (source === undefined) {
            const page = await workspace.resolvePage(args);
            const diagrams = findMermaidDiagrams((await workspace.readPage(page)).content);
            source = diagrams[(args.index ?? 1) - 1];
            if (source === undefined) {
              throw new Error(`${page.path} has ${diagrams.length} Mermaid diagram(s).`);
            }
          }
          const result = await worker.previewMermaid(source, args.theme ?? "light");
          if (!result.png) {
            return { isError: true, content: [{ type: "text", text: `The diagram does not render: ${result.error}` }] };
          }
          return imageResult(`The diagram renders.${builtInNote(source)}`, result.png);
        })
      );

      if (writes) {
        server.registerTool(
          "add_mermaid_diagram",
          {
            title: "Add a Mermaid diagram",
            description:
              "Checks a Mermaid diagram, then adds it to a page as a ::: mermaid block at the end of a heading's section (or the end of the page). Needs the page version from read_page. Returns the new version and the diagram as an image.",
            inputSchema: {
              ...pageShape,
              source: z.string().describe("Mermaid source, without the ::: mermaid fence."),
              version: z.string().describe("The version read_page returned."),
              after_heading: z.string().optional().describe("Add it at the end of this heading's section. Default: end of the page."),
              comment: z.string().optional().describe("Commit message.")
            },
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
          },
          guarded(async (args) => {
            const page = await workspace.resolvePage(args);
            const preview = await worker.previewMermaid(args.source, "light");
            if (!preview.png) {
              return { isError: true, content: [{ type: "text", text: `Not saved: the diagram does not render: ${preview.error}` }] };
            }
            const block = `::: mermaid\n${args.source.replace(/\s+$/, "")}\n:::`;
            const saved = await savePageEdit(
              workspace,
              page,
              args.version,
              (content) => insertBlock(content, block, args.after_heading),
              args.comment ?? `Add a Mermaid diagram to ${page.path}`
            );
            return imageResult(`Added the diagram to ${saved.path} (version ${saved.version}).${builtInNote(args.source)}`, preview.png, {
              path: saved.path,
              version: saved.version
            });
          })
        );
      }
    }

    if (toolsets.has("diagrams")) {
      server.registerTool(
        "get_drawio_diagram",
        {
          title: "Get a draw.io diagram",
          description:
            "Lists the draw.io diagrams on a page and returns one's editable XML (embedded in its .drawio.png) and its image. Edit the XML and pass it to update_drawio_diagram.",
          inputSchema: {
            ...pageShape,
            index: z.number().int().min(1).optional().describe("Which draw.io diagram on the page (1 = first). Default 1.")
          },
          annotations: { readOnlyHint: true, openWorldHint: true }
        },
        guarded(async (args) => {
          const page = await workspace.resolvePage(args);
          const diagrams = findDrawioDiagrams((await workspace.readPage(page)).content);
          if (diagrams.length === 0) {
            return textResult(`${page.path} has no draw.io diagrams.`);
          }
          const chosen = diagrams[(args.index ?? 1) - 1];
          if (!chosen) {
            throw new Error(`${page.path} has ${diagrams.length} draw.io diagram(s).`);
          }
          const bytes = await wikiByteLoader(page)(chosen.path, page.path);
          if (!bytes) {
            throw new Error(`Could not load ${chosen.path}.`);
          }
          const xml = readDrawioXml(bytes);
          const listing = diagrams.map((diagram) => `${diagram.index}. ${diagram.title || "(untitled)"}: ${diagram.path}`).join("\n");
          const text = `Diagrams on ${page.path}:\n${listing}\n\nDiagram ${chosen.index} (${chosen.path}) XML:\n${xml ?? "(no draw.io data embedded in this image)"}`;
          return imageResult(text, Buffer.from(bytes));
        })
      );

      if (writes && deps.drawio) {
        const drawio = deps.drawio;

        server.registerTool(
          "add_drawio_diagram",
          {
            title: "Add a draw.io diagram",
            description:
              "Renders draw.io (mxGraph) XML with the draw.io desktop app, stores it as a .drawio.png attachment that stays editable in PowerWiki's draw.io editor, and adds it to a page. Needs the page version from read_page. Returns the image so you can check the layout.",
            inputSchema: {
              ...pageShape,
              xml: z.string().describe('draw.io XML: <mxfile> or <mxGraphModel> with <mxCell id="0"/>, <mxCell id="1" parent="0"/> and your shapes.'),
              title: z.string().describe("Diagram title: used for the file name and alt text."),
              version: z.string().describe("The version read_page returned."),
              after_heading: z.string().optional().describe("Add it at the end of this heading's section. Default: end of the page."),
              comment: z.string().optional().describe("Commit message.")
            },
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
          },
          guarded(async (args) => {
            await drawio.ensureAvailable?.();
            const problem = validateDrawioXml(args.xml);
            if (problem) {
              throw new Error(problem);
            }
            const page = await workspace.resolvePage(args);
            const current = await workspace.readPage(page);
            if (current.version !== args.version) {
              throw new VersionConflictError(`${page.path} changed since you read it. Read it again and retry with the new version.`);
            }
            const png = await drawio.exportPng(args.xml);
            const attachment = await page.client.createAttachment(page.wiki.id, newDiagramName(args.title), png.toString("base64"));
            const saved = await savePageEdit(
              workspace,
              page,
              args.version,
              (content) => insertBlock(content, diagramMarkdown(attachment.path, args.title), args.after_heading),
              args.comment ?? `Add the ${args.title} diagram to ${page.path}`
            );
            return imageResult(`Added ${attachment.path} to ${saved.path} (version ${saved.version}).`, png, {
              path: saved.path,
              version: saved.version,
              attachment: attachment.path
            });
          })
        );

        server.registerTool(
          "update_drawio_diagram",
          {
            title: "Update a draw.io diagram",
            description:
              "Replaces a draw.io diagram on a page with new XML (start from get_drawio_diagram). In Azure DevOps this stores a new revision of the attachment and repoints every page that shows the old one; on a clone the file is replaced. Needs the page version from read_page.",
            inputSchema: {
              ...pageShape,
              xml: z.string().describe("The complete new draw.io XML."),
              index: z.number().int().min(1).optional().describe("Which draw.io diagram on the page (1 = first). Default 1."),
              version: z.string().describe("The version read_page returned."),
              comment: z.string().optional().describe("Commit message.")
            },
            annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
          },
          guarded(async (args) => {
            await drawio.ensureAvailable?.();
            const problem = validateDrawioXml(args.xml);
            if (problem) {
              throw new Error(problem);
            }
            const page = await workspace.resolvePage(args);
            const current = await workspace.readPage(page);
            if (current.version !== args.version) {
              throw new VersionConflictError(`${page.path} changed since you read it. Read it again and retry with the new version.`);
            }
            const diagrams = findDrawioDiagrams(current.content);
            const chosen = diagrams[(args.index ?? 1) - 1];
            if (!chosen) {
              throw new Error(`${page.path} has ${diagrams.length} draw.io diagram(s).`);
            }
            const png = await drawio.exportPng(args.xml);
            if (page.connection.kind === "clone") {
              const name = chosen.path.split("/").at(-1) ?? chosen.path;
              await page.client.createAttachment(page.wiki.id, name, png.toString("base64"));
              return imageResult(`Replaced ${chosen.path}. Pages that show it now show the new version.`, png);
            }
            const attachment = await page.client.createAttachment(page.wiki.id, nextDiagramName(chosen.path), png.toString("base64"));
            const comment = args.comment ?? `Update the ${chosen.title || "draw.io"} diagram`;
            const saved = await workspace.savePage(page, rewriteWikiLinks(current.content, chosen.path, attachment.path).content, args.version, comment);
            const others: string[] = [];
            const failed: string[] = [];
            for (const summary of await page.client.getAllPages(page.wiki.id)) {
              if (summary.path === page.path) {
                continue;
              }
              try {
                const other = { ...page, path: summary.path };
                const snapshot = await workspace.readPage(other);
                const rewritten = rewriteWikiLinks(snapshot.content, chosen.path, attachment.path);
                if (rewritten.count > 0) {
                  await workspace.savePage(other, rewritten.content, snapshot.version, comment);
                  others.push(summary.path);
                }
              } catch (error) {
                failed.push(`${summary.path}: ${(error as Error).message}`);
              }
            }
            const text =
              `Stored ${attachment.path} and updated ${saved.path} (version ${saved.version}).` +
              (others.length ? `\nAlso repointed: ${others.join(", ")}.` : "") +
              (failed.length ? `\nCould not update (fix by hand): ${failed.join("; ")}` : "");
            return imageResult(text, png, { path: saved.path, version: saved.version, attachment: attachment.path });
          })
        );
      }
    }

    if (toolsets.has("export") && deps.worker) {
      const worker = deps.worker;
      const exportShape = {
        ...pageShape,
        include_subpages: z.boolean().optional().describe("Also export every page below it, in tree order. Default false."),
        out_path: z.string().optional().describe("Absolute file path to write. Default: a new file in the Downloads folder.")
      };

      server.registerTool(
        "export_word",
        {
          title: "Export to Word",
          description:
            "Exports a page (optionally with its subpages) to a .docx file on this computer, with Mermaid, maths and images, using PowerWiki's Word export and the project's Word template when the wiki has one.",
          inputSchema: {
            ...exportShape,
            template: z
              .string()
              .optional()
              .describe('"project" (default: the wiki\'s /.attachments/powerwiki-template.docx if present), "none", or an absolute path to a .docx template.')
          },
          annotations: { readOnlyHint: true, openWorldHint: true }
        },
        guarded(async (args) => {
          const page = await workspace.resolvePage(args);
          const pages = await pagesToExport(page, args.include_subpages ?? false);
          const loadBytes = wikiByteLoader(page);
          let template: Uint8Array | undefined;
          const choice = args.template ?? "project";
          if (choice === "project") {
            template = (await loadBytes(PROJECT_TEMPLATE_WIKI_PATH, "/").catch(() => null)) ?? undefined;
          } else if (choice !== "none") {
            template = await fs.readFile(choice);
          }
          const docx = await worker.exportWord(pages, loadBytes, template);
          const file = args.out_path ?? (await uniqueFile(deps.exportDir ?? defaultExportDir(), pageTitle(page.path) || page.wiki.name, ".docx"));
          await fs.writeFile(file, docx);
          return textResult(
            `Saved ${file} (${pages.length} page(s), ${Math.round(docx.length / 1024)} KB${template ? ", with the Word template" : ""}).`,
            { path: file, pages: pages.length }
          );
        })
      );

      server.registerTool(
        "export_pdf",
        {
          title: "Export to PDF",
          description: "Exports a page (optionally with its subpages) to a PDF file on this computer, rendered the way PowerWiki shows it.",
          inputSchema: exportShape,
          annotations: { readOnlyHint: true, openWorldHint: true }
        },
        guarded(async (args) => {
          const page = await workspace.resolvePage(args);
          const pages = await pagesToExport(page, args.include_subpages ?? false);
          const pdf = await worker.exportPdf(pages, wikiByteLoader(page));
          const file = args.out_path ?? (await uniqueFile(deps.exportDir ?? defaultExportDir(), pageTitle(page.path) || page.wiki.name, ".pdf"));
          await fs.writeFile(file, pdf);
          return textResult(`Saved ${file} (${pages.length} page(s), ${Math.round(pdf.length / 1024)} KB).`, { path: file, pages: pages.length });
        })
      );
    }
  };
}
