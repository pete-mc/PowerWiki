// Offers the PowerWiki MCP server (npm package `powerwiki-mcp`) to VS Code's
// agent mode, so Copilot and other chat agents in VS Code can read, search and
// edit Azure DevOps wikis without the user writing an mcp.json.
//
// VS Code starts the server only when an agent needs it, and the user still
// has to trust it the first time, as for any MCP server. Connections are set up
// once with `npx -y powerwiki-mcp auth add ...` and are shared with every other
// assistant on the machine.

import * as vscode from "vscode";

import { CONFIGURATION_SECTION } from "./wikiWorkspace";

/** Must match `contributes.mcpServerDefinitionProviders[].id` in vscode/package.json. */
export const MCP_PROVIDER_ID = "powerwiki.mcpServer";

const ENABLED_SETTING = "mcpServer.enabled";

export function registerMcpServer(context: vscode.ExtensionContext): void {
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    changed,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.${ENABLED_SETTING}`)) {
        changed.fire();
      }
    }),
    vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
      onDidChangeMcpServerDefinitions: changed.event,
      provideMcpServerDefinitions: () => {
        const enabled = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get<boolean>(ENABLED_SETTING, true);
        if (!enabled) {
          return [];
        }
        // npx fetches the latest release, as the other assistants' setup does,
        // so a server fix does not wait for an extension release.
        return [new vscode.McpStdioServerDefinition("PowerWiki", "npx", ["-y", "powerwiki-mcp"])];
      }
    })
  );
}
