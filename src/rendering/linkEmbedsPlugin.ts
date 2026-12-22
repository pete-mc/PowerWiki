// Turns a bare link to an allowlisted service, on a line of its own, into an
// embedded frame - or, where frames cannot be shown, a labelled link.
//
// No new syntax and no change to stored Markdown: the built-in wiki renders the
// same paragraph as an ordinary link. "Bare" means a paragraph whose only
// content is one link whose text is its own URL - a pasted URL (linkify), an
// autolink `<https://...>`, or `[https://...](https://...)`. A link with other
// text, or a URL inside a sentence, stays a link.
//
// What to do is chosen per render through `env.linkEmbeds`, because one
// renderer serves several surfaces:
//
// - `"frames"`: the read view on a host whose capabilities include `embeds`.
// - `"links"`: export (Word/PDF cannot hold a frame) and the editor's live
//   preview, which rebuilds on every keystroke and would reload the frame each
//   time. A short "Open original on <service>" link marks where it will be.
// - absent: leave the link untouched (hosts without `embeds`).
//
// The frame's markup is a request, not a grant: `sanitizeRenderedHtml` keeps an
// `<iframe>` only when its `src` is one `linkEmbeds.ts` would produce, and
// rewrites its attributes itself.

import type { MarkdownIt, Token } from "markdown-it";

import { EMBED_REFERRER_POLICY, embedFramePolicy, toLinkEmbed, type LinkEmbed } from "./linkEmbeds";

export type LinkEmbedMode = "frames" | "links";

/** Marks an embed's wrapper with its service, for styling and tests. */
export const EMBED_ATTR = "data-powerwiki-embed";

const TOKEN_TYPE = "powerwiki_link_embed";

interface LinkEmbedMeta {
  readonly embed: LinkEmbed;
  readonly mode: LinkEmbedMode;
}

export function linkEmbedsPlugin(md: MarkdownIt): void {
  md.core.ruler.push("powerwiki_link_embeds", (state) => {
    const mode = readMode(state.env);
    if (!mode) {
      return false;
    }

    const tokens = state.tokens;
    for (let index = 0; index + 2 < tokens.length; index += 1) {
      const open = tokens[index];
      const inline = tokens[index + 1];
      const close = tokens[index + 2];
      if (open.type !== "paragraph_open" || open.hidden || inline.type !== "inline" || close.type !== "paragraph_close") {
        continue;
      }

      const embed = bareLinkEmbed(md, inline);
      if (!embed) {
        continue;
      }

      const token = new state.Token(TOKEN_TYPE, "", 0);
      token.block = true;
      token.level = open.level;
      token.map = open.map;
      token.meta = { embed, mode } satisfies LinkEmbedMeta;
      tokens.splice(index, 3, token);
    }
    return true;
  });

  md.renderer.rules[TOKEN_TYPE] = (tokens, index, _options, _env, slf) => {
    const token = tokens[index];
    const { embed, mode } = token.meta as unknown as LinkEmbedMeta;
    const escape = md.utils.escapeHtml;
    const attrs = slf.renderAttrs(token);
    const service = escape(embed.service);
    const open = `<a class="powerwiki-embed-open" href="${escape(embed.originalUrl)}">Open original on ${escape(embed.serviceName)}</a>`;

    if (mode === "links") {
      return `<p class="powerwiki-embed-link" ${EMBED_ATTR}="${service}"${attrs}>${open}</p>\n`;
    }

    const policy = embedFramePolicy(embed.service);
    return (
      `<figure class="powerwiki-embed" ${EMBED_ATTR}="${service}"${attrs}>` +
      `<div class="powerwiki-embed-frame">` +
      `<iframe src="${escape(embed.embedUrl)}" title="${escape(embed.kind)}" sandbox="${escape(policy.sandbox)}" ` +
      `allow="${escape(policy.allow)}" referrerpolicy="${EMBED_REFERRER_POLICY}" loading="lazy"></iframe>` +
      `</div>` +
      `<figcaption class="powerwiki-embed-caption">${open}</figcaption>` +
      `</figure>\n`
    );
  };
}

function readMode(env: unknown): LinkEmbedMode | undefined {
  const value = (env as { linkEmbeds?: unknown } | undefined)?.linkEmbeds;
  return value === "frames" || value === "links" ? value : undefined;
}

/** The embed for an inline token that is exactly one bare link, if any. */
function bareLinkEmbed(md: MarkdownIt, inline: Token): LinkEmbed | undefined {
  const children = (inline.children ?? []).filter((child) => !(child.type === "text" && child.content.trim() === ""));
  if (children.length !== 3) {
    return undefined;
  }
  const [linkOpen, text, linkClose] = children;
  if (linkOpen.type !== "link_open" || text.type !== "text" || linkClose.type !== "link_close") {
    return undefined;
  }

  const href = String(linkOpen.attrGet("href") ?? "");
  if (!href) {
    return undefined;
  }
  const isAutolink = linkOpen.info === "auto";
  const label = text.content.trim();
  if (!isAutolink && label !== href && md.normalizeLink(label) !== href) {
    return undefined;
  }
  return toLinkEmbed(href);
}
