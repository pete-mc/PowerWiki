import { footnote } from "@mdit/plugin-footnote";
import type { MarkdownIt } from "markdown-it";

/** Enable named footnotes while keeping caret-bracket text literal. */
export const namedFootnotes: typeof footnote = (md: MarkdownIt, options) => {
  footnote(md, options);
  md.inline.ruler.disable("footnoteInline");
};
