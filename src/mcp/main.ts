// Entry point of the powerwiki-mcp package (bundled by tools/mcp/build.mjs).

import { processDependencies, runCli } from "./cli";
import { setupRender } from "./render/setup";
import { loadSkills, skillPromptsExtension } from "./skills";

const argv = process.argv.slice(2);
const serving = argv.length === 0 || argv[0] === "serve" || argv[0].startsWith("--toolsets") || argv[0] === "--read-only";

async function main(): Promise<number> {
  const deps = processDependencies();
  if (!serving) {
    return runCli(argv, deps);
  }
  const render = await setupRender();
  const close = () => void render.worker?.close().finally(() => process.exit(0));
  process.stdin.on("close", close);
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  return runCli(argv, { ...deps, extensions: [render.extension, skillPromptsExtension(await loadSkills())] });
}

main().then(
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
