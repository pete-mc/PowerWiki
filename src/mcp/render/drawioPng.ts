// draw.io diagrams as stored by PowerWiki: a PNG with the diagram XML embedded.
//
// Reading the XML back needs nothing but the PNG. Producing a new PNG needs a
// draw.io renderer: the server uses the draw.io desktop app's command-line
// export when it is installed. (diagrams.net's hosted editor refuses headless
// browsers, so it is not used for this.) The app is looked for when a diagram
// is drawn, not only at start-up, so installing it mid-session just works; when
// it is missing, the tool says how to install it and leaves that to the user.

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";

const execFileAsync = promisify(execFile);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodeXml(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("%3C") || trimmed.startsWith("%3c")) {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/** The draw.io XML embedded in a `.drawio.png`, or undefined when it has none. */
export function readDrawioXml(png: Uint8Array): string | undefined {
  const buffer = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return undefined;
  }
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      const separator = data.indexOf(0);
      const keyword = data.toString("latin1", 0, separator);
      if (keyword === "mxfile" || keyword === "mxGraphModel") {
        let text: string;
        if (type === "tEXt") {
          text = data.toString("latin1", separator + 1);
        } else if (type === "zTXt") {
          text = inflateSync(data.subarray(separator + 2)).toString("utf8");
        } else {
          // iTXt: keyword\0 compressionFlag compressionMethod language\0 translated\0 text
          const compressed = data[separator + 1] === 1;
          let cursor = separator + 3;
          cursor = data.indexOf(0, cursor) + 1;
          cursor = data.indexOf(0, cursor) + 1;
          const raw = data.subarray(cursor);
          text = (compressed ? inflateSync(raw) : raw).toString("utf8");
        }
        return decodeXml(text);
      }
    }
    if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  return undefined;
}

/** Light checks before handing XML to draw.io, so an assistant gets a clear message. */
export function validateDrawioXml(xml: string): string | undefined {
  const trimmed = xml.trim();
  if (!/^<(mxfile|mxGraphModel)\b/.test(trimmed)) {
    return "draw.io XML must start with <mxfile> or <mxGraphModel>.";
  }
  if (!/<\/(mxfile|mxGraphModel)>\s*$/.test(trimmed)) {
    return "draw.io XML must end with </mxfile> or </mxGraphModel>.";
  }
  if (!/<mxCell\b/.test(trimmed)) {
    return 'The diagram has no cells: include <mxCell id="0"/> and <mxCell id="1" parent="0"/> and your shapes.';
  }
  return undefined;
}

/** Known install locations of the draw.io desktop app. */
export function drawioCandidates(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  const candidates: string[] = [];
  if (env.POWERWIKI_DRAWIO_PATH) {
    candidates.push(env.POWERWIKI_DRAWIO_PATH);
  }
  if (platform === "win32") {
    if (env.LOCALAPPDATA) {
      candidates.push(path.join(env.LOCALAPPDATA, "Programs", "draw.io", "draw.io.exe"));
    }
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
      if (base) {
        candidates.push(path.join(base, "draw.io", "draw.io.exe"));
      }
    }
  } else if (platform === "darwin") {
    candidates.push("/Applications/draw.io.app/Contents/MacOS/draw.io");
    candidates.push(path.join(os.homedir(), "Applications", "draw.io.app", "Contents", "MacOS", "draw.io"));
  } else {
    candidates.push("/opt/drawio/drawio", "/usr/bin/drawio", "/usr/local/bin/drawio", "/snap/bin/drawio");
  }
  return candidates;
}

export async function findDrawio(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  for (const candidate of drawioCandidates(env)) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  return undefined;
}

export interface DrawioExporter {
  /** Throws DrawioMissingError when there is nothing to render with. */
  ensureAvailable?(): Promise<void>;
  /** Renders diagram XML to a PNG with the XML embedded. */
  exportPng(xml: string): Promise<Buffer>;
}

export class DrawioMissingError extends Error {
  constructor(message = drawioInstallHint()) {
    super(message);
    this.name = "DrawioMissingError";
  }
}

const DRAWIO_RELEASES = "https://github.com/jgraph/drawio-desktop/releases";

/** What to tell an assistant when the draw.io desktop app is missing. */
export function drawioInstallHint(platform: NodeJS.Platform = process.platform): string {
  const command =
    platform === "win32"
      ? "On Windows: winget install --id JGraph.Draw -e"
      : platform === "darwin"
        ? "On macOS: brew install --cask drawio"
        : "On Linux: sudo snap install drawio (or the .deb, .rpm or AppImage from the releases page)";
  return [
    "Creating or changing draw.io diagrams needs the free draw.io desktop app, which is not installed on this computer.",
    "Ask the user whether to install it; do not install it without their agreement.",
    `${command}`,
    `Or download it from ${DRAWIO_RELEASES}.`,
    "Once it is installed, call this tool again: no restart is needed. If it is installed somewhere unusual, set POWERWIKI_DRAWIO_PATH to the executable and restart the server."
  ].join("\n");
}

/**
 * Finds the draw.io desktop app when a diagram is drawn and remembers it once
 * found, so an install made during the session is picked up.
 */
export function installedDrawioExporter(
  env: NodeJS.ProcessEnv = process.env,
  find: (env: NodeJS.ProcessEnv) => Promise<string | undefined> = findDrawio,
  exporterFor: (executable: string) => DrawioExporter = drawioCliExporter
): DrawioExporter {
  let exporter: DrawioExporter | undefined;
  const resolve = async (): Promise<DrawioExporter> => {
    if (!exporter) {
      const executable = await find(env);
      if (!executable) {
        throw new DrawioMissingError();
      }
      exporter = exporterFor(executable);
    }
    return exporter;
  };
  return {
    async ensureAvailable() {
      await resolve();
    },
    async exportPng(xml) {
      return (await resolve()).exportPng(xml);
    }
  };
}

/** Exports through the draw.io desktop app's CLI (`-x -f png -e`). */
export function drawioCliExporter(executable: string): DrawioExporter {
  return {
    async exportPng(xml) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "powerwiki-drawio-"));
      const input = path.join(dir, "diagram.drawio");
      const output = path.join(dir, "diagram.png");
      try {
        await fs.writeFile(input, xml, "utf8");
        // Scale 2 matches the hub's exports, so diagrams stay crisp on high-DPI screens.
        await execFileAsync(executable, ["-x", "-f", "png", "-e", "-s", "2", "-b", "10", "-o", output, input], {
          timeout: 120_000,
          windowsHide: true
        });
        const png = await fs.readFile(output);
        if (!readDrawioXml(png)) {
          throw new Error("draw.io produced a PNG without the diagram embedded.");
        }
        return png;
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  };
}
