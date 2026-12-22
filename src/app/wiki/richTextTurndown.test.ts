// What the rich text editor writes back to the wiki file.
//
// A save from WYSIWYG mode replaces the page with whatever Turndown makes of the
// editor's DOM, so a missing rule is not a rendering glitch — it is the stored
// Markdown losing something the author never touched.

import { describe, expect, it } from "vitest";
import MarkdownIt from "markdown-it";

import { MENTION_ATTR } from "../../rendering/adoMentionsPlugin";
import { EMOJI_ATTR } from "../../rendering/emojiPlugin";
import { createMarkdownRenderer } from "../../rendering/createMarkdownRenderer";
import { createRichTextTurndown, richTextMarkdown } from "./richTextTurndown";
import { editableFootnotes, FOOTNOTE_PENDING_DEFINITION_ATTR, FOOTNOTE_SOURCE_ATTR, updateEditableFootnoteNumbers } from "./editableFootnotes";

const ADA = "a502d9c7-0cbd-45de-9b3f-1c2d3e4f5a6b";
const GRACE = "b613e0d8-1dce-46ef-ac40-2d3e4f5a6b7c";

const turndown = createRichTextTurndown();
const footnoteRenderer = new MarkdownIt({ html: false }).use(editableFootnotes);
const mentionChip = (id: string, name: string) =>
  `<span class="powerwiki-mention" ${MENTION_ATTR}="${id}">@${name}</span>`;

describe("footnotes", () => {
  it("round-trips an ordinary link whose label starts with a caret", () => {
    const source = "See [^caret](https://example.com) and a note[^caret].\n\n[^caret]: Note.";
    const editor = document.createElement("div");
    editor.innerHTML = footnoteRenderer.render(source);
    expect(editor.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(editor.querySelectorAll(".wiki-richtext-footnote-ref")).toHaveLength(1);
    expect(turndown.turndown(editor.innerHTML)).toBe(source);
  });

  it("shows readable references and formatted notes while preserving their source", () => {
    const source = "Text[^detail] and again[^detail].\n\n[^detail]: A **bold** note.";
    const editor = document.createElement("div");
    editor.innerHTML = footnoteRenderer.render(source);
    expect([...editor.querySelectorAll(".wiki-richtext-footnote-ref")].map((node) => node.textContent)).toEqual(["[1]", "[1:1]"]);
    expect(editor.querySelector(".wiki-richtext-footnote strong")?.textContent).toBe("bold");
    expect(turndown.turndown(editor.innerHTML)).toBe(source);
  });
  it("renumbers named footnotes when their reference order changes", () => {
    const original = "First[^a] second[^b].\n\n[^a]: A.\n\n[^b]: B.";
    const editor = document.createElement("div");
    editor.innerHTML = footnoteRenderer.render(original);
    updateEditableFootnoteNumbers(editor, "First[^b] second[^a].\n\n[^a]: A.\n\n[^b]: B.");
    expect([...editor.querySelectorAll(".wiki-richtext-footnote-ref")].map((node) => node.textContent)).toEqual(["[2]", "[1]"]);
    expect([...editor.querySelectorAll(".wiki-richtext-footnote-label")].map((node) => node.textContent)).toEqual(["[2]", "[1]"]);
    expect(turndown.turndown(editor.innerHTML)).toBe(original);
  });
  it("marks only the first note for a separator, including after deletion", () => {
    const source = "First[^a] second[^b].\n\n[^a]: A.\n\n[^b]: B.";
    const editor = document.createElement("div");
    editor.innerHTML = footnoteRenderer.render(source);
    const definitions = editor.querySelectorAll(".wiki-richtext-footnote");
    expect(definitions[0].classList.contains("wiki-richtext-footnote-first")).toBe(true);
    expect(definitions[1].classList.contains("wiki-richtext-footnote-first")).toBe(false);
    definitions[0].remove();
    updateEditableFootnoteNumbers(editor, "Second[^b].\n\n[^b]: B.");
    expect(definitions[1].classList.contains("wiki-richtext-footnote-first")).toBe(true);
  });
  it("keeps a new reference and its definition together as the inserted node is undone", () => {
    const editor = document.createElement("div");
    const marker = document.createElement("sup");
    marker.className = "wiki-richtext-footnote-ref";
    marker.setAttribute(FOOTNOTE_SOURCE_ATTR, encodeURIComponent("[^1]"));
    marker.setAttribute(FOOTNOTE_PENDING_DEFINITION_ATTR, encodeURIComponent("[^1]: A note"));
    marker.textContent = "[^1]";
    const p = document.createElement("p");
    p.append("Text", marker);
    editor.append(p);
    expect(richTextMarkdown(editor, turndown)).toBe("Text[^1]\n\n[^1]: A note");
    const repeated = marker.cloneNode(true) as HTMLElement;
    p.append(repeated);
    expect(richTextMarkdown(editor, turndown)).toBe("Text[^1][^1]\n\n[^1]: A note");
    marker.remove();
    expect(richTextMarkdown(editor, turndown)).toBe("Text[^1]\n\n[^1]: A note");
    repeated.remove();
    expect(richTextMarkdown(editor, turndown)).toBe("Text");
  });
  it("preserves repeated references and multi-paragraph definitions", () => {
    const source = "Text[^a] again[^a].\n\n[^a]: First **note**.\n\n    Second paragraph.\n\nAfter.";
    expect(turndown.turndown(footnoteRenderer.render(source))).toBe(source);
  });
  it("preserves unreferenced notes and unfinished references", () => {
    const source = "Unfinished[^missing].\n\n[^unused]: Definition.";
    expect(turndown.turndown(footnoteRenderer.render(source))).toBe(source);
  });
  it("renders caret-bracket text literally", () => {
    expect(footnoteRenderer.render("Match with ^[a-z]+$")).toBe("<p>Match with ^[a-z]+$</p>\n");
  });
  it("keeps lazy continuation lines inside a wrapped definition on save", () => {
    const source = "Text[^a].\n\n[^a]: First line.\nWrapped onto another line.\n\n    Second note paragraph.\n\nA separate body paragraph.";
    const editor = document.createElement("div");
    editor.innerHTML = footnoteRenderer.render(source);
    const note = editor.querySelector(".wiki-richtext-footnote");
    expect(note?.textContent).toContain("Wrapped onto another line.");
    expect(note?.textContent).toContain("Second note paragraph.");
    expect(note?.textContent).not.toContain("A separate body paragraph.");
    expect(turndown.turndown(editor.innerHTML)).toBe(source);
  });
  // Inside a list item a definition can sit deeper than the item's content
  // column; it used to render as nothing and vanish from the page on save.
  it("keeps a footnote defined inside a list item, however far it is indented", () => {
    for (const source of [
      "- Item[^a]\n\n  [^a]: Note in a list.",
      "- Item[^a]\n\n    [^a]: Note.\n\n        Second paragraph."
    ]) {
      const saved = turndown.turndown(footnoteRenderer.render(source));
      expect(saved).toContain("[^a]: Note");
      expect(footnoteRenderer.render(saved)).toBe(footnoteRenderer.render(source));
    }
  });
  it("leaves examples in code blocks unchanged", () => {
    const source = "```md\n[^a]: code\n```";
    expect(turndown.turndown(footnoteRenderer.render(source))).toBe(source);
  });
  it("preserves footnotes inside block quotes", () => {
    const source = "> Text[^a].\n>\n> [^a]: Note.";
    expect(turndown.turndown(footnoteRenderer.render(source)).replace(/^> $/gm, ">")).toBe(source);
  });
  it("preserves content with quotes and angle brackets in a footnote", () => {
    const source = 'Text[^a].\n\n[^a]: "quoted" <value> & more.';
    expect(turndown.turndown(footnoteRenderer.render(source))).toBe(source);
  });
  // The source attributes are written back verbatim, and pasted HTML can carry
  // them on any element, so only the editor's own footnote elements, holding a
  // well-formed source, are trusted.
  it("ignores footnote source attributes on elements the editor did not create", () => {
    const pasted = `<p>Before <span ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent("# Injected")}">visible</span> after</p>`;
    expect(turndown.turndown(pasted)).toBe("Before visible after");
  });
  it("ignores a reference whose source is not a single footnote reference", () => {
    const forged = `<p>Text<sup class="wiki-richtext-footnote-ref" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent("[^a]\n\n# Injected")}">[1]</sup></p>`;
    expect(turndown.turndown(forged)).not.toContain("Injected");
  });
  it("ignores a definition whose source carries on past the footnote", () => {
    const source = "[^a]: Note.\n\nInjected paragraph outside the note.";
    const forged = `<div class="wiki-richtext-footnote" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent(source)}"><div><p>Note.</p></div></div>`;
    expect(turndown.turndown(forged)).toBe("Note.");
  });
  it("drops a pending definition that carries on past the footnote", () => {
    const editor = document.createElement("div");
    editor.innerHTML =
      `<p>Text<sup class="wiki-richtext-footnote-ref" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent("[^1]")}" ` +
      `${FOOTNOTE_PENDING_DEFINITION_ATTR}="${encodeURIComponent("[^1]: A note\n\n# Injected")}">[1]</sup></p>`;
    expect(richTextMarkdown(editor, turndown)).toBe("Text[^1]");
  });
  it("still writes back a multi-line note typed into the footnote dialog", () => {
    const editor = document.createElement("div");
    editor.innerHTML =
      `<p>Text<sup class="wiki-richtext-footnote-ref" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent("[^1]")}" ` +
      `${FOOTNOTE_PENDING_DEFINITION_ATTR}="${encodeURIComponent("[^1]: First\n    \n    Second")}">[1]</sup></p>`;
    expect(richTextMarkdown(editor, turndown)).toBe("Text[^1]\n\n[^1]: First\n    \n    Second");
  });
  it("renders nested footnote-like text without recursive rendering", () => {
    const source = "Text[^n].\n\n[^n]: " + "[^nested]: ".repeat(300) + "content";
    expect(() => footnoteRenderer.render(source)).not.toThrow();
    expect(turndown.turndown(footnoteRenderer.render(source))).toBe(source);
  });
});

describe("mentions", () => {
  it("writes the identity back, not the display name shown in the editor", () => {
    const html = `<p>Ask ${mentionChip(ADA, "Ada Lovelace")} about it.</p>`;

    // The name is a display convenience; the attribute is the data. Emitting
    // "@Ada Lovelace" would look right and silently destroy the mention.
    expect(turndown.turndown(html)).toBe(`Ask @<${ADA}> about it.`);
  });

  it("keeps several mentions in one paragraph apart", () => {
    const html = `<p>${mentionChip(ADA, "Ada")} and ${mentionChip(GRACE, "Grace")}</p>`;

    expect(turndown.turndown(html)).toBe(`@<${ADA}> and @<${GRACE}>`);
  });

  it("writes an unresolved chip back too, so a failed lookup costs nothing", () => {
    // The name never arrived and the chip still reads "@…", which must not be
    // what lands in the file.
    const html = `<p>${mentionChip(ADA, "…")}</p>`;

    expect(turndown.turndown(html)).toBe(`@<${ADA}>`);
  });

  it("leaves an ordinary span alone", () => {
    expect(turndown.turndown("<p><span>not a mention</span></p>")).toBe("not a mention");
  });

  it("survives a full round trip through the editor's own conversion", () => {
    const source = `Ask @<${ADA}> about it.`;
    // What the editor holds after rendering that source and naming the chip.
    const inEditor = `<p>Ask ${mentionChip(ADA, "Ada Lovelace")} about it.</p>`;

    expect(turndown.turndown(inEditor)).toBe(source);
  });
});

describe("the rules that were already there", () => {
  it("still emits the portable wiki path for an image, not the resolved URL", () => {
    const html =
      '<p><img src="https://dev.azure.com/authed/x.png" data-wiki-src="/.attachments/x.png" alt="A"></p>';

    expect(turndown.turndown(html)).toBe("![A](/.attachments/x.png)");
  });

  it("still preserves an authored image size", () => {
    const html = '<p><img src="/.attachments/x.png" data-wiki-src="/.attachments/x.png" width="500" height="250"></p>';

    expect(turndown.turndown(html)).toBe("![](/.attachments/x.png =500x250)");
  });

  it("still writes a hard line break as two trailing spaces", () => {
    expect(turndown.turndown("<p>one<br>two</p>")).toBe("one  \ntwo");
  });

  it("still round-trips a GFM table rather than flattening it", () => {
    const html = "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>";

    expect(turndown.turndown(html)).toContain("| A | B |");
    expect(turndown.turndown(html)).toContain("| 1 | 2 |");
  });
});

describe("emoji", () => {
  const chip = (shortcode: string, character: string) =>
    `<span ${EMOJI_ATTR}="${shortcode}">${character}</span>`;

  it("writes the shortcode the author typed, not the character", () => {
    // Otherwise editing one paragraph rewrites every emoji on the page.
    const html = `<p>Status ${chip(":green_circle:", "\u{1F7E2}")} good</p>`;

    expect(turndown.turndown(html)).toBe("Status :green_circle: good");
  });

  it("keeps text typed inside the element rather than dropping it", () => {
    // The caret can land inside the span, and the shortcode is then no longer
    // a faithful description of what is there.
    const html = `<p>${chip(":tada:", "\u{1F389}done")}</p>`;

    expect(turndown.turndown(html)).toBe("\u{1F389}done");
  });

  it("leaves a pasted emoji character alone", () => {
    expect(turndown.turndown("<p>\u{1F7E2} ready</p>")).toBe("\u{1F7E2} ready");
  });
});

describe("strike-through", () => {
  const renderer = createMarkdownRenderer();

  it.each(["del", "s", "strike"])("writes <%s> with double tildes", (tag) => {
    expect(turndown.turndown(`<p>keep <${tag}>gone</${tag}> this</p>`)).toBe("keep ~~gone~~ this");
  });

  it("round-trips rich text to Markdown that renders as strike-through", () => {
    const markdown = turndown.turndown("<p>keep <s>gone</s> this</p>");
    const html = renderer.render(markdown);
    expect(html).toContain("<s>gone</s>");
    expect(html).not.toContain("~");
  });

  it("leaves an empty strike-through element out", () => {
    expect(turndown.turndown("<p>a<del></del>b</p>")).toBe("ab");
  });

  it("does not change how a stored single-tilde span renders", () => {
    expect(renderer.render("keep ~gone~ this")).toContain("~gone~");
  });
});
