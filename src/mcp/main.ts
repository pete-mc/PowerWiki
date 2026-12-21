// Entry point of the powerwiki-mcp package (bundled by tools/mcp/build.mjs).

import { processDependencies, runCli } from "./cli";

const argv = process.argv.slice(2);
const serving = argv.length === 0 || argv[0] === "serve" || argv[0].startsWith("--toolsets") || argv[0] === "--read-only";

runCli(argv, processDependencies()).then(
  (code) => {
    if (!serving || code !== 0) {
      process.exit(code);
    }
  },
  (error: unknown) => {
    process.stderr.write(`powerwiki-mcp: ${(error as Error).message}\n`);
    process.exit(1);
  }
);
