/**
 * Where a wiki keeps its house template, so exports from a project match each
 * other instead of depending on who ran them. Stored as a normal attachment:
 * it stays in the wiki's own Git repository like every other asset, and a wiki
 * without one simply has no file here.
 */
export const PROJECT_TEMPLATE_WIKI_PATH = "/.attachments/powerwiki-template.docx";
