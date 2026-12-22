// Local, best-effort autosave of in-progress page edits so an accidental reload
// or tab close doesn't lose work. Drafts live in localStorage keyed by wiki +
// page path; they are cleared once the edit is saved or explicitly discarded.

/**
 * The saved page an edit started from. Kept with the draft so a save after a
 * reload still has a base for the three-way merge if the page has moved on
 * since: without it, a restored draft would either be saved over someone
 * else's change or have nothing to merge against.
 */
export interface DraftBase {
  readonly content: string;
  /** The page's version (ETag, content hash) when the edit started. */
  readonly version?: string;
}

export interface StoredDraft {
  readonly content: string;
  /** Epoch milliseconds the draft was last autosaved. */
  readonly savedAt: number;
  /** Absent in drafts saved before the base was recorded. */
  readonly base?: DraftBase;
}

const PREFIX = "powerwiki:draft:";

function keyFor(wikiId: string, path: string): string {
  return `${PREFIX}${wikiId}::${path}`;
}

export function saveDraft(wikiId: string, path: string, content: string, base?: DraftBase): void {
  try {
    const draft: StoredDraft = { content, savedAt: Date.now(), ...(base ? { base } : {}) };
    window.localStorage.setItem(keyFor(wikiId, path), JSON.stringify(draft));
  } catch {
    // localStorage may be unavailable or full — autosave is best-effort.
  }
}

export function loadDraft(wikiId: string, path: string): StoredDraft | undefined {
  try {
    const raw = window.localStorage.getItem(keyFor(wikiId, path));
    if (!raw) {
      return undefined;
    }

    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (typeof parsed.content === "string" && typeof parsed.savedAt === "number") {
      const base = parsed.base;
      const validBase =
        base && typeof base.content === "string" && (base.version === undefined || typeof base.version === "string")
          ? { content: base.content, ...(base.version !== undefined ? { version: base.version } : {}) }
          : undefined;
      return { content: parsed.content, savedAt: parsed.savedAt, ...(validBase ? { base: validBase } : {}) };
    }
  } catch {
    // Ignore malformed or inaccessible entries.
  }

  return undefined;
}

export function clearDraft(wikiId: string, path: string): void {
  try {
    window.localStorage.removeItem(keyFor(wikiId, path));
  } catch {
    // Ignore inaccessible storage.
  }
}
