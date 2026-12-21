// Bundles the MCP server (src/mcp/main.ts) into mcp/dist/powerwiki-mcp.mjs.
// Everything is bundled except the OS keychain binding, which npm installs
// per platform. esbuild comes with esbuild-loader, already a dev dependency.

import { copyFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { version } = JSON.parse(readFileSync(resolve(root, "mcp/package.json"), "utf8"));

await build({
  entryPoints: [resolve(root, "src/mcp/main.ts")],
  outfile: resolve(root, "mcp/dist/powerwiki-mcp.mjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  external: ["@napi-rs/keyring"],
  define: { POWERWIKI_MCP_VERSION: JSON.stringify(version) },
  // Some bundled dependencies are CommonJS and call require() at run time.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __pwCreateRequire } from 'node:module';\nconst require = __pwCreateRequire(import.meta.url);"
  },
  legalComments: "linked",
  logLevel: "warning"
});
copyFileSync(resolve(root, "LICENSE"), resolve(root, "mcp/dist/LICENSE"));
console.log(`Built mcp/dist/powerwiki-mcp.mjs (${version}).`);
