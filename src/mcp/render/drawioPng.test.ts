// @vitest-environment node
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { DrawioMissingError, drawioCandidates, drawioInstallHint, installedDrawioExporter, readDrawioXml, validateDrawioXml } from "./drawioPng";
import { pngWith } from "./pngFixture";

const XML = '<mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram></mxfile>';

describe("draw.io PNGs", () => {
  it("reads the XML from a URL-encoded tEXt chunk (the editor's format)", () => {
    expect(readDrawioXml(pngWith("tEXt", encodeURIComponent(XML)))).toBe(XML);
  });

  it("reads the XML from a compressed zTXt chunk (the desktop CLI's format)", () => {
    expect(readDrawioXml(pngWith("zTXt", XML))).toBe(XML);
  });

  it("returns undefined for other files", () => {
    expect(readDrawioXml(Buffer.from("not a png"))).toBeUndefined();
  });

  it("checks XML before it reaches draw.io", () => {
    expect(validateDrawioXml(XML)).toBeUndefined();
    expect(validateDrawioXml("<svg/>")).toMatch(/must start/);
    expect(validateDrawioXml("<mxfile></mxfile>")).toMatch(/no cells/);
  });

  it("looks for the desktop app where it installs, after an explicit path", () => {
    const candidates = drawioCandidates({ POWERWIKI_DRAWIO_PATH: "/x/drawio", LOCALAPPDATA: "C:\\L" }, "win32");
    expect(candidates[0]).toBe("/x/drawio");
    expect(candidates).toContain(path.join("C:\\L", "Programs", "draw.io", "draw.io.exe"));
    expect(drawioCandidates({}, "darwin")).toContain("/Applications/draw.io.app/Contents/MacOS/draw.io");
  });

  it("gives the install command for each platform and leaves installing to the user", () => {
    expect(drawioInstallHint("win32")).toContain("winget install --id JGraph.Draw -e");
    expect(drawioInstallHint("darwin")).toContain("brew install --cask drawio");
    expect(drawioInstallHint("linux")).toContain("snap install drawio");
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(drawioInstallHint(platform)).toMatch(/do not install it without their agreement/);
      expect(drawioInstallHint(platform)).toContain("https://github.com/jgraph/drawio-desktop/releases");
    }
  });

  it("looks for the app on each use until it finds it, then keeps it", async () => {
    const looks: number[] = [];
    let found: string | undefined;
    const exporter = installedDrawioExporter(
      {},
      async () => {
        looks.push(1);
        return found;
      },
      (executable) => ({ exportPng: async () => Buffer.from(executable) })
    );
    await expect(exporter.ensureAvailable?.()).rejects.toBeInstanceOf(DrawioMissingError);
    await expect(exporter.exportPng(XML)).rejects.toBeInstanceOf(DrawioMissingError);
    found = "/usr/bin/drawio";
    expect((await exporter.exportPng(XML)).toString()).toBe("/usr/bin/drawio");
    await exporter.ensureAvailable?.();
    expect(looks).toHaveLength(3);
  });
});
