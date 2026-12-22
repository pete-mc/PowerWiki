import DOMPurify from "dompurify";

import { canonicalEmbedFrameSrc, EMBED_REFERRER_POLICY, embedFramePolicy, embedKind } from "./linkEmbeds";

// A private instance, so the iframe hooks below cannot leak into any other
// DOMPurify caller in the bundle.
const purifier = DOMPurify();

// `<iframe>` is allowed as a tag only so these hooks can judge each one. A frame
// survives only when its `src` is an embed URL `linkEmbeds.ts` would itself
// produce (exact https hosts and paths); every other frame is removed, along
// with `javascript:`, `data:` and `srcdoc` frames. A survivor gets its
// attributes rebuilt from the embed policy, so an author's raw HTML cannot
// widen the sandbox, add permissions or point the frame anywhere else.
purifier.addHook("uponSanitizeElement", (node, data) => {
  if (data.tagName !== "iframe" || !(node instanceof Element)) {
    return;
  }
  if (!canonicalEmbedFrameSrc(node.getAttribute("src") ?? "")) {
    node.remove();
  }
});

purifier.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName.toLowerCase() !== "iframe" || !(node instanceof Element)) {
    return;
  }
  // `src` was checked above, before DOMPurify's own attribute pass; check the
  // value that is actually left rather than trust that nothing changed it.
  const frame = canonicalEmbedFrameSrc(node.getAttribute("src") ?? "");
  if (!frame) {
    node.remove();
    return;
  }
  for (const name of node.getAttributeNames()) {
    node.removeAttribute(name);
  }
  const policy = embedFramePolicy(frame.service);
  node.setAttribute("src", frame.src);
  node.setAttribute("title", embedKind(frame.service));
  node.setAttribute("sandbox", policy.sandbox);
  node.setAttribute("allow", policy.allow);
  node.setAttribute("referrerpolicy", EMBED_REFERRER_POLICY);
  node.setAttribute("loading", "lazy");
});

export function sanitizeRenderedHtml(html: string): string {
  return purifier.sanitize(html, {
    ADD_TAGS: ["iframe"],
    // These are PowerWiki's internal hand-off attributes. They are added only
    // after sanitization when a wiki-relative image has been resolved to a
    // host-generated Git Items URL. Raw Markdown must not be able to plant an
    // authenticated-fetch destination in the rendered DOM.
    FORBID_ATTR: ["data-powerwiki-image", "data-powerwiki-image-src"],
    // "id" is needed so heading anchors (from markdown-it-anchor) survive; the
    // [[_TOC_]] links target them via "#id". "class"/"target" keep mermaid
    // <pre class="mermaid"> and external-link targets intact.
    ADD_ATTR: [
      "class",
      "data-powerwiki-chart-group-by",
      "data-powerwiki-chart-title",
      "data-powerwiki-chart-top",
      "data-powerwiki-chart-type",
      "data-powerwiki-embed",
      "data-powerwiki-fallback",
      "data-powerwiki-fallback-table",
      "data-powerwiki-line",
      "data-powerwiki-math",
      "data-powerwiki-mention-id",
      "data-powerwiki-placeholder",
      "data-powerwiki-query-chart",
      "data-powerwiki-query-id",
      "data-powerwiki-query-tree",
      "data-powerwiki-tree-depth",
      "data-powerwiki-tree-direction",
      "data-powerwiki-tree-hide-done",
      "data-powerwiki-tree-layout",
      "data-powerwiki-tree-types",
      "data-powerwiki-work-item-id",
      "data-powerwiki-workitem-tree",
      "id",
      "target",
      "title"
    ],
    USE_PROFILES: {
      html: true
    }
  });
}
