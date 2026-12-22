import { describe, expect, it } from "vitest";

import { canonicalEmbedFrameSrc, toLinkEmbed } from "./linkEmbeds";

const GUID_R = "aaaaaaaa-0000-1111-2222-bbbbbbbbbbbb";
const GUID_G = "cccccccc-3333-4444-5555-dddddddddddd";
const GUID_T = "eeeeeeee-6666-7777-8888-ffffffffffff";
const LOOM = "e5b8c04bca094dd8a5507925ab887002";

function embedOf(url: string): string | undefined {
  return toLinkEmbed(url)?.embedUrl;
}

describe("toLinkEmbed - YouTube", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL123", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]
  ])("%s", (input, expected) => {
    expect(embedOf(input)).toBe(expected);
  });

  it.each([
    ["https://youtu.be/dQw4w9WgXcQ?t=90", 90],
    ["https://youtu.be/dQw4w9WgXcQ?t=90s", 90],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s", 90],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s", 3723],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=42", 42]
  ])("keeps the start time of %s", (input, seconds) => {
    expect(embedOf(input)).toBe(`https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=${seconds}`);
  });

  it("drops a time it cannot read", () => {
    expect(embedOf("https://youtu.be/dQw4w9WgXcQ?t=soon")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  });

  it("names the service", () => {
    expect(toLinkEmbed("https://youtu.be/dQw4w9WgXcQ")).toMatchObject({
      service: "youtube",
      serviceName: "YouTube",
      kind: "YouTube video",
      originalUrl: "https://youtu.be/dQw4w9WgXcQ"
    });
  });
});

describe("toLinkEmbed - other services", () => {
  it("Loom share links, with or without a title slug", () => {
    expect(embedOf(`https://www.loom.com/share/${LOOM}`)).toBe(`https://www.loom.com/embed/${LOOM}`);
    expect(embedOf(`https://loom.com/share/Sprint-demo-${LOOM}?sid=abc`)).toBe(`https://www.loom.com/embed/${LOOM}`);
  });

  it("Figma files, designs, prototypes and boards", () => {
    expect(embedOf("https://www.figma.com/file/nrPSsILSYjesyc5UHjYYa4/Name")).toBe(
      "https://embed.figma.com/design/nrPSsILSYjesyc5UHjYYa4?embed-host=powerwiki"
    );
    expect(embedOf("https://www.figma.com/design/nrPSsILSYjesyc5UHjYYa4/Name?node-id=0-3&t=xyz")).toBe(
      "https://embed.figma.com/design/nrPSsILSYjesyc5UHjYYa4?embed-host=powerwiki&node-id=0-3"
    );
    expect(embedOf("https://figma.com/proto/nrPSsILSYjesyc5UHjYYa4")).toBe(
      "https://embed.figma.com/proto/nrPSsILSYjesyc5UHjYYa4?embed-host=powerwiki"
    );
    expect(embedOf("https://www.figma.com/board/nrPSsILSYjesyc5UHjYYa4/Retro")).toBe(
      "https://embed.figma.com/board/nrPSsILSYjesyc5UHjYYa4?embed-host=powerwiki"
    );
  });

  it("Power BI report pages become secure-embed URLs", () => {
    expect(embedOf(`https://app.powerbi.com/groups/${GUID_G}/reports/${GUID_R}/ReportSection2?experience=power-bi&ctid=${GUID_T}`)).toBe(
      `https://app.powerbi.com/reportEmbed?reportId=${GUID_R}&groupId=${GUID_G}&autoAuth=true&ctid=${GUID_T}&pageName=ReportSection2`
    );
    expect(embedOf(`https://app.powerbi.com/groups/me/reports/${GUID_R}`)).toBe(
      `https://app.powerbi.com/reportEmbed?reportId=${GUID_R}&autoAuth=true`
    );
  });

  it("Power BI secure-embed links are rebuilt from their parameters", () => {
    expect(embedOf(`https://app.powerbi.com/reportEmbed?reportId=${GUID_R}&autoAuth=true&ctid=${GUID_T}&access_token=x`)).toBe(
      `https://app.powerbi.com/reportEmbed?reportId=${GUID_R}&autoAuth=true&ctid=${GUID_T}`
    );
  });
});

describe("toLinkEmbed - not embeds", () => {
  it.each([
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "https://evil.example/www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://user:pw@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/channel/UC123",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.loom.com/looms/videos",
    "https://www.figma.com/community/file/123",
    "https://www.figma.com/design/../../x",
    "https://app.powerbi.com/groups/me/dashboards/" + GUID_R,
    "https://app.powerbi.com/reportEmbed?reportId=not-a-guid",
    "https://example.com/",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "not a url"
  ])("%s", (input) => {
    expect(toLinkEmbed(input)).toBeUndefined();
  });
});

describe("canonicalEmbedFrameSrc", () => {
  it("accepts exactly what toLinkEmbed produces", () => {
    for (const input of [
      "https://youtu.be/dQw4w9WgXcQ?t=5",
      `https://www.loom.com/share/${LOOM}`,
      "https://www.figma.com/design/nrPSsILSYjesyc5UHjYYa4/Name?node-id=1-2",
      `https://app.powerbi.com/groups/${GUID_G}/reports/${GUID_R}`
    ]) {
      const embed = toLinkEmbed(input)!;
      expect(canonicalEmbedFrameSrc(embed.embedUrl)).toEqual({ service: embed.service, src: embed.embedUrl });
    }
  });

  it("drops anything extra from an allowed frame src", () => {
    expect(canonicalEmbedFrameSrc("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1#x")?.src).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
    );
  });

  it.each([
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "http://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ/extra",
    "https://evil.example/embed/dQw4w9WgXcQ",
    "https://embed.figma.com/design/nrPSsILSYjesyc5UHjYYa4?embed-host=someone-else",
    "https://app.powerbi.com/view?r=abc",
    "javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    ""
  ])("rejects %s", (src) => {
    expect(canonicalEmbedFrameSrc(src)).toBeUndefined();
  });
});
