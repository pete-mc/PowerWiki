import { useState } from "react";

import { pageTitle as pageTitleFromPath } from "../../../wiki/wikiPathEncoding";
import { threadQuote } from "../anchoredComments/commentThreads";
import { SuggestedChangeCard } from "../suggestedEdits/SuggestedChangeCard";
import { CommentEntry } from "../WikiCommentsPanel";
import type { ReviewEntry, ReviewQueue } from "./reviewQueue";

interface ReviewQueuePanelProps {
  readonly queue?: ReviewQueue;
  readonly loading: boolean;
  /** How many pages were asked about, for the empty state. */
  readonly pageCount: number;
  readonly onClose: () => void;
  readonly onRefresh: () => void;
  readonly onOpenPage: (pagePath: string) => void;
  /**
   * Applies a suggestion through the page's own Apply: the page opens, merged
   * with the suggestion, for review before anything is saved. Omitted while
   * the page cannot be edited.
   */
  readonly onApply?: (entry: ReviewEntry) => Promise<void>;
  /** Dismisses a suggestion; resolves false when nothing was done (cancelled or refused). */
  readonly onDismiss: (entry: ReviewEntry) => Promise<boolean>;
  /** Replies to a thread; resolves false when the reply was not posted. */
  readonly onReply: (entry: ReviewEntry, text: string) => Promise<boolean>;
}

/**
 * "Needs your review" (AB#1981): open suggestions and unanswered threads on the
 * pages the person read lately, each with Apply / Dismiss / Reply where they
 * apply. Shown in the content area, in place of the page, in every layout.
 */
export function ReviewQueuePanel({
  loading,
  onApply,
  onClose,
  onDismiss,
  onOpenPage,
  onRefresh,
  onReply,
  pageCount,
  queue,
}: ReviewQueuePanelProps) {
  // Entries handled here go at once, rather than waiting for a refresh.
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const entries = (queue?.entries ?? []).filter((entry) => !done.has(entryKey(entry)));
  const markDone = (entry: ReviewEntry) => setDone((previous) => new Set(previous).add(entryKey(entry)));

  return (
    <section aria-labelledby="powerwiki-review-title" className="powerwiki-review">
      <div className="powerwiki-review-top">
        <button className="powerwiki-review-back" onClick={onClose} type="button">
          ← Back to the page
        </button>
        <button className="powerwiki-review-back" disabled={loading} onClick={onRefresh} type="button">
          Refresh
        </button>
      </div>
      <h2 id="powerwiki-review-title">Needs your review</h2>
      <p className="powerwiki-review-note">
        Open suggestions, and comments waiting for an answer from you, on your Recent pages and Favourites.
      </p>

      {loading && !queue ? (
        <p aria-live="polite" className="powerwiki-review-status">
          Checking {pageCount === 1 ? "1 page" : `${pageCount} pages`}…
        </p>
      ) : pageCount === 0 ? (
        <p className="powerwiki-review-status">Pages you open appear in Recent; anything waiting on them shows here.</p>
      ) : entries.length === 0 ? (
        <p className="powerwiki-review-status">Nothing is waiting for you on your recent pages.</p>
      ) : (
        <ul className="powerwiki-review-list">
          {entries.map((entry) => (
            <ReviewEntryView
              entry={entry}
              key={entryKey(entry)}
              onApply={onApply}
              onDismiss={async () => {
                if (await onDismiss(entry)) {
                  markDone(entry);
                }
              }}
              onOpenPage={onOpenPage}
              onReply={async (text) => {
                const posted = await onReply(entry, text);
                if (posted) {
                  markDone(entry);
                }
                return posted;
              }}
            />
          ))}
        </ul>
      )}

      {queue && queue.failedPages.length > 0 ? (
        <p className="powerwiki-review-status" role="alert">
          The comments on {queue.failedPages.map(pageTitleFromPath).join(", ")} could not be read, so this list may be
          incomplete.
        </p>
      ) : null}
    </section>
  );
}

interface ReviewEntryViewProps {
  readonly entry: ReviewEntry;
  readonly onApply?: (entry: ReviewEntry) => Promise<void>;
  readonly onDismiss: () => Promise<void>;
  readonly onOpenPage: (pagePath: string) => void;
  readonly onReply: (text: string) => Promise<boolean>;
}

function ReviewEntryView({ entry, onApply, onDismiss, onOpenPage, onReply }: ReviewEntryViewProps) {
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const { thread } = entry;
  const quote = threadQuote(thread);
  const latestReply = thread.replies.length > 0 ? thread.replies[thread.replies.length - 1] : undefined;

  const send = async () => {
    const text = reply.trim();
    if (!text || busy) {
      return;
    }
    setBusy(true);
    try {
      if (await onReply(text)) {
        setReply("");
        setReplying(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className="powerwiki-review-entry powerwiki-comment"
      data-review-kind={entry.kind}
      data-thread-id={thread.root.id}
    >
      <div className="powerwiki-review-entry-head">
        <button className="powerwiki-review-page" onClick={() => onOpenPage(entry.pagePath)} type="button">
          {pageTitleFromPath(entry.pagePath)}
        </button>
        <span className="powerwiki-review-kind">{entry.kind === "suggestion" ? "Suggested edit" : "Comment"}</span>
      </div>
      {quote ? <blockquote className="powerwiki-review-quote">{quote}</blockquote> : null}
      {thread.suggestion ? (
        <>
          <CommentEntry comment={thread.root} />
          <SuggestedChangeCard
            onApply={onApply ? () => onApply(entry) : undefined}
            onDismiss={onDismiss}
            resolved={false}
            suggestion={thread.suggestion}
          />
        </>
      ) : (
        <CommentEntry body={thread.body} comment={thread.root} />
      )}
      {latestReply ? (
        <div className="powerwiki-comment-reply">
          {thread.replies.length > 1 ? (
            <p className="powerwiki-review-more">
              {thread.replies.length - 1 === 1 ? "1 earlier reply" : `${thread.replies.length - 1} earlier replies`}
            </p>
          ) : null}
          <CommentEntry body={latestReply.body} comment={latestReply.comment} />
        </div>
      ) : null}
      {replying ? (
        <div className="powerwiki-comment-reply-compose">
          <textarea
            aria-label="Reply"
            autoFocus
            disabled={busy}
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void send();
              } else if (event.key === "Escape") {
                setReplying(false);
              }
            }}
            placeholder="Reply"
            rows={2}
            value={reply}
          />
          <div className="powerwiki-comments-compose-actions">
            <button className="powerwiki-comment-action" disabled={busy} onClick={() => setReplying(false)} type="button">
              Cancel
            </button>
            <button
              className="powerwiki-comments-submit"
              disabled={busy || reply.trim().length === 0}
              onClick={() => void send()}
              type="button"
            >
              Reply
            </button>
          </div>
        </div>
      ) : (
        <div className="powerwiki-comment-actions">
          <button className="powerwiki-comment-action powerwiki-review-reply" onClick={() => setReplying(true)} type="button">
            Reply
          </button>
        </div>
      )}
    </li>
  );
}

function entryKey(entry: ReviewEntry): string {
  return `${entry.pageId}:${entry.thread.root.id}`;
}
