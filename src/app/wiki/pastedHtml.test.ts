// Paste from Word, Google Docs, Confluence, web pages and Outlook.
//
// The fixtures under pasteFixtures/ are representative clipboard HTML as those
// applications write it (trimmed, with invented content). What is pinned here is
// the Markdown a paste puts into the page, since that is what gets saved.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";

import type { AttachmentUploadResult } from "../../wiki/attachmentUpload";
import { cleanPastedHtml, hasRichContent, isCodeEditorClipboard, isOfficeHtml } from "./pastedHtmlCleanup";
import {
  isInsideFencedCode,
  pastedImageNotice,
  pastedMarkdown,
  pastedRichTextHtml,
  richPasteContent,
  startsWithBlock,
  uploadPastedImages
} from "./pastedHtmlMarkdown";

const fixture = (name: string) => readFileSync(join(__dirname, "pasteFixtures", name), "utf8");
const clipboard = (data: Record<string, string>) => ({ types: Object.keys(data), getData: (type: string) => data[type] ?? "" });
const markdownOf = (html: string) => pastedMarkdown(cleanPastedHtml(html), new Map());

describe("Word", () => {
  const markdown = markdownOf(fixture("word-document.html"));

  it("keeps headings, links and emphasis, and drops fonts, colours and o:p", () => {
    expect(markdown).toContain("# Release checklist");
    expect(markdown).toContain("## Steps");
    expect(markdown).toContain("See the [release handbook](https://example.com/handbook) for **who signs off** and _when_.");
    expect(markdown).not.toMatch(/mso|Calibri|#1F3864|o:p|font-family|&nbsp;|\u00a0/i);
  });

  it("turns Word list paragraphs into real nested lists", () => {
    expect(markdown).toContain("- Run the unit tests\n  - Including the slow suite\n- Tag the build");
    expect(markdown).toMatch(/1\. Publish the canary\n2\. Check the `pw:verify` output/);
    expect(markdown).not.toContain("·");
  });

  it("turns paragraphs set in Courier New into a code block", () => {
    expect(markdown).toContain("```\nnpm ci\nnpm test\n```");
  });

  it("turns a simple table into a GFM table with its first row as the header", () => {
    expect(markdown).toContain(
      "| Step | Owner |\n| --- | --- |\n| Build \\| package | Release team<br>(backup: on call) |"
    );
    // The header row's bold is the header's own.
    const rendered = new MarkdownIt().render(markdown);
    expect(rendered).toContain("<th>Step</th>");
    expect(rendered).toContain("<td>Build | package</td>");
  });

  it("leaves out a local file:/// image rather than writing a broken link", () => {
    const cleaned = cleanPastedHtml(fixture("word-document.html"));
    expect(cleaned.droppedImages).toBe(1);
    expect(markdown).not.toContain("file:");
    expect(markdown).not.toContain("clip_image");
  });

  it("is recognised as Office HTML", () => {
    expect(isOfficeHtml(fixture("word-document.html"))).toBe(true);
    expect(isOfficeHtml(fixture("web-page.html"))).toBe(false);
  });
});

describe("Google Docs", () => {
  const cleaned = cleanPastedHtml(fixture("google-docs.html"));
  const markdown = pastedMarkdown(cleanPastedHtml(fixture("google-docs.html")), new Map());

  it("reads bold, italic and strike-through from styles, and ignores the bold wrapper", () => {
    expect(markdown).toContain("## Meeting notes");
    expect(markdown).not.toContain("## **");
    expect(markdown).toContain("Agreed to **ship on Friday**_, pending review_ ~~next week~~.");
  });

  it("puts a sub-list inside its parent item", () => {
    expect(markdown).toContain("- Update the docs\n  - README first\n- [Close the tracker items](https://example.com/tracker)");
  });

  it("converts the table", () => {
    expect(markdown).toContain("| Name | Status |\n| --- | --- |\n| Docs | Done |");
  });

  it("collects an embedded image for upload and writes the attachment path", async () => {
    expect(cleaned.images).toHaveLength(1);
    expect(cleaned.images[0].file.type).toBe("image/png");
    const uploads = await uploadPastedImages(cleaned, async (file) => ({
      name: file.name,
      path: "/.attachments/pasted-image-abc.png",
      isImage: true
    }));
    expect(uploads.failed).toBe(0);
    expect(pastedMarkdown(cleaned, uploads.uploaded)).toContain("![pasted-image.png](/.attachments/pasted-image-abc.png)");
  });

  it("removes an embedded image whose upload failed, and says so", async () => {
    const failing = cleanPastedHtml(fixture("google-docs.html"));
    const uploads = await uploadPastedImages(failing, async () => {
      throw new Error("no");
    });
    expect(uploads.failed).toBe(1);
    expect(pastedMarkdown(failing, uploads.uploaded)).not.toContain("![");
    expect(pastedImageNotice(0, uploads.failed)).toBe("1 image could not be uploaded.");
  });
});

describe("Confluence", () => {
  const markdown = markdownOf(fixture("confluence.html"));

  it("keeps inline code, links and the code block's language", () => {
    expect(markdown).toContain("Use the `restart` command, then check the [dashboards](https://example.com/wiki/display/OPS/Dashboards).");
    expect(markdown).toContain('```bash\nsudo systemctl restart app\njournalctl -u app --since "5 minutes ago"\n```');
    expect(markdown).toContain("Never restart during the **backup window**.");
  });

  it("keeps a table whose cell holds a list as clean HTML on one line", () => {
    const table = markdown.split("\n").find((line) => line.startsWith("<table"));
    expect(table).toBe(
      "<table><tbody><tr><th>Environment</th><th>Notes</th></tr><tr><td>Test</td><td><ul><li>Restart freely</li><li>No approval</li></ul></td></tr><tr><td>Live</td><td><p>Needs approval</p></td></tr></tbody></table>"
    );
  });
});

describe("web pages", () => {
  const cleaned = cleanPastedHtml(fixture("web-page.html"));
  const markdown = pastedMarkdown(cleanPastedHtml(fixture("web-page.html")), new Map());

  it("keeps a highlighted code block with its language and no highlighting markup", () => {
    expect(markdown).toContain('```js\nimport wiki from "example-wiki";\nwiki.start();\n```');
    expect(markdown).toContain("> Requires Node 24 or later.");
  });

  it("keeps remote images, drops script links and event handlers", () => {
    expect(markdown).toContain("![Screenshot of the wiki](https://example.com/images/screenshot.png)");
    expect(markdown).not.toContain("javascript:");
    expect(markdown).toContain("Do not keep me");
    expect(cleaned.root.innerHTML).not.toContain("onerror");
  });

  it("keeps task lists", () => {
    expect(markdown).toContain("- [x] Ship it\n- [ ] Announce it");
  });
});

describe("Outlook", () => {
  it("drops a cid: image and an empty paragraph", () => {
    const cleaned = cleanPastedHtml(fixture("outlook-email.html"));
    expect(cleaned.droppedImages).toBe(1);
    expect(pastedMarkdown(cleaned, new Map())).toBe("Hi all,\n\nThe **outage review** is on Thursday.");
    expect(pastedImageNotice(cleaned.droppedImages, 0)).toMatch(/^1 image was left out/);
  });
});

describe("when a paste is converted", () => {
  it("leaves plain text alone", () => {
    expect(richPasteContent(clipboard({ "text/plain": "# not converted" }))).toBeUndefined();
    expect(richPasteContent(null)).toBeUndefined();
  });

  it("leaves a copy from a code editor alone, so copied Markdown is not escaped", () => {
    const html = fixture("vscode-copy.html");
    expect(isCodeEditorClipboard(["text/plain", "text/html"], html)).toBe(true);
    expect(richPasteContent(clipboard({ "text/plain": "# Heading", "text/html": html }))).toBeUndefined();
    expect(
      richPasteContent(clipboard({ "text/plain": "x", "text/html": "<b>x</b>", "vscode-editor-data": "{}" }))
    ).toBeUndefined();
  });

  it("leaves HTML that is only paragraphs of text alone", () => {
    const html = fixture("plain-paragraphs.html");
    expect(hasRichContent(cleanPastedHtml(html))).toBe(false);
    expect(richPasteContent(clipboard({ "text/plain": "Just some text.", "text/html": html }))).toBeUndefined();
  });

  it("converts rich HTML, and the rich text editor only takes Office HTML", () => {
    const web = clipboard({ "text/plain": "x", "text/html": fixture("web-page.html") });
    expect(richPasteContent(web)).toBeDefined();
    expect(richPasteContent(web, { requireOffice: true })).toBeUndefined();
    expect(richPasteContent(clipboard({ "text/plain": "x", "text/html": fixture("word-document.html") }), { requireOffice: true })).toBeDefined();
  });

  it("detects a cursor inside a fenced code block", () => {
    expect(isInsideFencedCode("Text\n\n```js\nconst a = 1;\n")).toBe(true);
    expect(isInsideFencedCode("```js\ncode\n```\n\nAfter")).toBe(false);
    expect(isInsideFencedCode("~~~~\n```\nstill code")).toBe(true);
    expect(isInsideFencedCode("Inline ```not a fence``` here")).toBe(false);
    expect(isInsideFencedCode("")).toBe(false);
  });

  it("knows when converted Markdown needs its own line", () => {
    expect(startsWithBlock("# Title")).toBe(true);
    expect(startsWithBlock("one\n\ntwo")).toBe(true);
    expect(startsWithBlock("**bold** words")).toBe(false);
  });
});

describe("safety", () => {
  it("keeps nothing that could run or load from the cleaned HTML", () => {
    const cleaned = cleanPastedHtml(
      `<p style="color:red" onclick="x()"><b>Bold</b><script>alert(1)</script><iframe src="https://example.com"></iframe>` +
        `<a href="data:text/html,hi">data link</a><img src="x" onerror="alert(1)"></p><style>p{}</style>`
    );
    expect(cleaned.root.innerHTML).toBe("<p><b>Bold</b>data link</p>");
    expect(cleaned.droppedImages).toBe(1);
  });

  it("writes the uploaded attachment through the same path as an image paste", async () => {
    const cleaned = cleanPastedHtml('<p>Logo: <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Our logo"></p>');
    const calls: File[] = [];
    const upload = async (file: File): Promise<AttachmentUploadResult> => {
      calls.push(file);
      return { name: "pasted-image-1.gif", path: "/.attachments/pasted image-1.gif", isImage: true };
    };
    const { uploaded } = await uploadPastedImages(cleaned, upload);
    expect(calls.map((file) => file.name)).toEqual(["pasted-image.gif"]);
    expect(pastedMarkdown(cleaned, uploaded)).toBe("Logo: ![Our logo](/.attachments/pasted%20image-1.gif)");
  });
});

describe("Word list shapes", () => {
  const item = (list: string, level: number, marker: string, text: string) =>
    `<p class=MsoListParagraph style='mso-list:${list} level${level} lfo1'><![if !supportLists]><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>${text}<o:p></o:p></p>\n`;

  it("keeps a list's starting number, nests a numbered list under a bullet, and starts a new list when the kind changes", () => {
    const html =
      item("l0", 1, "3.", "Third") +
      item("l0", 1, "4.", "Fourth") +
      item("l0", 2, "a)", "Sub step") +
      item("l0", 3, "i.", "Deeper") +
      item("l0", 1, "·", "A bullet after numbers");
    expect(markdownOf(html)).toBe("3. Third\n4. Fourth\n   1. Sub step\n      1. Deeper\n\n- A bullet after numbers");
  });

  it("strips the typed number from a numbered heading", () => {
    const html = `<h1 style='mso-list:l2 level1 lfo3'><![if !supportLists]><span style='mso-list:Ignore'>1.<span>&nbsp;&nbsp;</span></span><![endif]>Introduction</h1>`;
    expect(markdownOf(html)).toBe("# Introduction");
  });
});

describe("the rich text editor's paste", () => {
  it("gets clean HTML with uploaded images shown from their resolved address", async () => {
    const cleaned = richPasteContent(clipboard({ "text/plain": "x", "text/html": fixture("google-docs.html") }), { requireOffice: true })!;
    const { uploaded } = await uploadPastedImages(cleaned, async () => ({ name: "pasted.png", path: "/.attachments/pasted.png", isImage: true }));
    const html = pastedRichTextHtml(cleaned, uploaded, (path) => `https://cdn.example.com${path}`);
    expect(html).toContain('<img src="https://cdn.example.com/.attachments/pasted.png" data-wiki-src="/.attachments/pasted.png" data-powerwiki-authed="1" alt="pasted.png">');
    expect(html).toContain("<h2>Meeting notes</h2>");
    expect(html).not.toMatch(/style=|class=|font-weight|docs-internal/);
  });
});

describe("a lone picture copied from Word", () => {
  it("goes through the image paste path when the clipboard also holds the picture", () => {
    const html = `<html><body><!--StartFragment--><p class=MsoNormal><img width=200 height=100 src="file:///C:/Temp/clip_image001.png"><o:p></o:p></p><!--EndFragment--></body></html>`;
    expect(richPasteContent(clipboard({ "text/html": html }), { hasImageFiles: true })).toBeUndefined();
    // Without the picture, the paste still explains what happened.
    expect(richPasteContent(clipboard({ "text/html": html }))?.droppedImages).toBe(1);
  });
});
