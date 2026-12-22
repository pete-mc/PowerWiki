// Decides at start-up which diagram and export tools this machine can offer.
// Nothing slow happens here: the browser starts on first use.

import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { ToolContext } from "../server";
import { installedDrawioExporter } from "./drawioPng";
import { renderToolsExtension } from "./renderTools";
import { RenderWorker } from "./renderWorker";

export interface RenderSetup {
  readonly extension: (server: McpServer, context: ToolContext) => void;
  readonly worker?: RenderWorker;
}

/** The bundled render page sits in render/ next to the server bundle. */
export function defaultRenderDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "render");
}

export async function setupRender(env: NodeJS.ProcessEnv = process.env, distDir = defaultRenderDir()): Promise<RenderSetup> {
  const candidate = new RenderWorker({ distDir, browser: env.POWERWIKI_MCP_BROWSER });
  const worker = (await candidate.isBuilt()) ? candidate : undefined;
  // draw.io is looked for when a diagram is drawn, so the tools are always
  // offered and say how to install the app when it is missing.
  return {
    worker,
    extension: renderToolsExtension({ worker, drawio: installedDrawioExporter(env) })
  };
}
