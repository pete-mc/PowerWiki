// @vitest-environment node
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { drawioCandidates, readDrawioXml, validateDrawioXml } from "./drawioPng";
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
});
