import { useEffect, useRef, useState } from "react";

import { WIKI_COMMENT_REACTION_TYPES, type WikiComment, type WikiCommentReactionType } from "../../wiki/WikiComment";
import { reactionOf } from "./anchoredComments/commentReactions";
import { threadQuote, type CommentThread, type CommentThreadGroups } from "./anchoredComments/commentThreads";
import { SuggestedChangeCard } from "./suggestedEdits/SuggestedChangeCard";
import { CloseIcon } from "./WikiPageIcons";

interface WikiCommentsPanelProps {
  readonly groups: CommentThreadGroups;
  readonly error?: string;
  readonly loading: boolean;
  readonly onClose: () => void;
  /** Adds a comment on the whole page. */
  readonly onSubmit: (text: string) => Promise<void>;
  readonly submitting: boolean;
  /** The thread whose passage is selected on the page, if any. */
  readonly activeThreadId?: number;
  /** Selects a thread: scrolls to and flashes its passage. */
  readonly onSelectThread: (threadId: number) => void;
  /** Replies to a thread. Resolves true once posted. */
  readonly onReply: (threadId: number, text: string) => Promise<boolean>;
  /**
   * Resolves or reopens a thread; rejects with the service's reason when it
   * refuses. Omitted where the host refuses comment states.
   */
  readonly onSetResolved?: (thread: CommentThread, resolved: boolean) => Promise<void>;
  /**
   * Whether Resolve / Reopen is offered on a thread. Azure DevOps lets only a
   * comment's creator change its state. Absent: offered on every thread.
   */
  readonly canResolve?: (thread: CommentThread) => boolean;
  /** Applies a suggested edit. Omitted where editing is not offered. */
  readonly onApplySuggestion?: (thread: CommentThread) => Promise<void>;
  /** Dismisses a suggested edit. Omitted where editing is not offered. */
  readonly onDismissSuggestion?: (thread: CommentThread) => Promise<void>;
  /** Likes or hearts a comment (AB#1981). Omitted where the host has no reactions. */
  readonly onReact?: (comment: WikiComment, type: WikiCommentReactionType) => Promise<void>;
}

/**
 * Right-hand drawer listing a page's comment threads with a box to add a new
 * one. Threads on a passage show their quote and come first, in page order;
 * threads whose passage has gone are grouped as detached; resolved threads
 * collapse at the end.
 */
export function WikiCommentsPanel({
  activeThreadId,
  canResolve,
  error,
  groups,
  loading,
  onApplySuggestion,
  onClose,
  onDismissSuggestion,
  onReact,
  onReply,
  onSelectThread,
  onSetResolved,
  onSubmit,
  submitting,
}: WikiCommentsPanelProps) {
  const [draft, setDraft] = useState("");
  const total = groups.anchored.length + groups.page.length + groups.detached.length + groups.resolved.length;

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || submitting) {
      return;
    }

    await onSubmit(text);
    setDraft("");
  };

  const renderThread = (thread: CommentThread) => (
    <CommentThreadView
      active={thread.root.id === activeThreadId}
      key={thread.root.id}
      onApplySuggestion={onApplySuggestion}
      onDismissSuggestion={onDismissSuggestion}
      onReact={onReact}
      onReply={onReply}
      onSelect={onSelectThread}
      onSetResolved={onSetResolved && (!canResolve || canResolve(thread)) ? onSetResolved : undefined}
      thread={thread}
    />
  );

  return (
    <aside className="powerwiki-sidecar powerwiki-comments" aria-label="Page comments">
      <div className="powerwiki-sidecar-header">
        <h2>Comments</h2>
        <button
          aria-label="Close comments"
          className="powerwiki-sidecar-close"
          onClick={onClose}
          type="button"
        >
          <CloseIcon />
        </button>
      </div>

      <div className="powerwiki-sidecar-list">
        {loading ? (
          <p className="powerwiki-sidecar-status" aria-live="polite">Loading comments…</p>
        ) : error && total === 0 ? (
          <p className="powerwiki-sidecar-status" role="alert">{error}</p>
        ) : total === 0 ? (
          <p className="powerwiki-sidecar-status">
            No comments yet. Start the conversation, or select text on the page to comment on it.
          </p>
        ) : (
          <>
            {error ? <p className="powerwiki-sidecar-status" role="alert">{error}</p> : null}
            {groups.anchored.map(renderThread)}
            {groups.page.map(renderThread)}
            {groups.detached.length > 0 ? (
              <section aria-label="Detached comments" className="powerwiki-comment-group powerwiki-comment-group-detached">
                <h3>Detached comments</h3>
                <p className="powerwiki-comment-group-note">The text these were on is no longer on the page.</p>
                {groups.detached.map(renderThread)}
              </section>
            ) : null}
            {groups.resolved.length > 0 ? (
              <details className="powerwiki-comment-group powerwiki-comment-group-resolved">
                <summary>Resolved ({groups.resolved.length})</summary>
                {groups.resolved.map(renderThread)}
              </details>
            ) : null}
          </>
        )}
      </div>

      <div className="powerwiki-comments-compose">
        <textarea
          aria-label="Add a comment"
          disabled={submitting}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="Add a comment"
          rows={3}
          value={draft}
        />
        <div className="powerwiki-comments-compose-actions">
          <button
            className="powerwiki-comments-submit"
            disabled={submitting || draft.trim().length === 0}
            onClick={() => void handleSubmit()}
            type="button"
          >
            {submitting ? "Adding…" : "Comment"}
          </button>
        </div>
      </div>
    </aside>
  );
}

interface CommentThreadViewProps {
  readonly active: boolean;
  readonly thread: CommentThread;
  readonly onReply: (threadId: number, text: string) => Promise<boolean>;
  readonly onSelect: (threadId: number) => void;
  readonly onSetResolved?: (thread: CommentThread, resolved: boolean) => Promise<void>;
  readonly onApplySuggestion?: (thread: CommentThread) => Promise<void>;
  readonly onDismissSuggestion?: (thread: CommentThread) => Promise<void>;
  readonly onReact?: (comment: WikiComment, type: WikiCommentReactionType) => Promise<void>;
}

function CommentThreadView({
  active,
  onApplySuggestion,
  onDismissSuggestion,
  onReact,
  onReply,
  onSelect,
  onSetResolved,
  thread,
}: CommentThreadViewProps) {
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string>();
  const ref = useRef<HTMLElement>(null);
  const closed = thread.resolved || thread.settled !== undefined;
  const quote = threadQuote(thread);
  const id = thread.root.id;

  useEffect(() => {
    if (active) {
      ref.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [active]);

  const sendReply = async () => {
    const text = reply.trim();
    if (!text || busy) {
      return;
    }
    setBusy(true);
    try {
      if (await onReply(id, text)) {
        setReply("");
        setReplying(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const setResolved = async (resolved: boolean) => {
    if (!onSetResolved || busy) {
      return;
    }
    setBusy(true);
    setResolveError(undefined);
    try {
      await onSetResolved(thread, resolved);
    } catch (failure: unknown) {
      // On this thread only: a refusal here says nothing about the others.
      setResolveError(
        `Could not ${resolved ? "resolve" : "reopen"} this thread: ${
          failure instanceof Error ? failure.message : String(failure)
        }`
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      aria-current={active ? "true" : undefined}
      className={`powerwiki-comment powerwiki-comment-thread${active ? " powerwiki-comment-thread-active" : ""}`}
      data-thread-id={id}
      ref={ref}
    >
      {quote ? (
        <button
          className="powerwiki-comment-quote"
          onClick={() => onSelect(id)}
          title="Show on the page"
          type="button"
        >
          {quote}
        </button>
      ) : null}
      {thread.suggestion ? (
        <>
          <CommentEntry comment={thread.root} onReact={onReact} />
          <SuggestedChangeCard
            onApply={onApplySuggestion ? () => onApplySuggestion(thread) : undefined}
            onDismiss={onDismissSuggestion ? () => onDismissSuggestion(thread) : undefined}
            outcome={thread.settled}
            resolved={closed}
            suggestion={thread.suggestion}
          />
        </>
      ) : (
        <CommentEntry body={thread.body} comment={thread.root} onReact={onReact} />
      )}
      {thread.replies.map((entry) => (
        <div className="powerwiki-comment-reply" key={entry.comment.id}>
          <CommentEntry body={entry.body} comment={entry.comment} onReact={onReact} />
        </div>
      ))}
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
                void sendReply();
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
              onClick={() => void sendReply()}
              type="button"
            >
              Reply
            </button>
          </div>
        </div>
      ) : (
        <>
        {resolveError ? (
          <p className="powerwiki-comment-error" role="alert">
            {resolveError}
          </p>
        ) : null}
        <div className="powerwiki-comment-actions">
          {closed ? null : (
            <button className="powerwiki-comment-action" onClick={() => setReplying(true)} type="button">
              Reply
            </button>
          )}
          {onSetResolved ? (
            <button
              className="powerwiki-comment-action"
              disabled={busy}
              onClick={() => void setResolved(!thread.resolved)}
              type="button"
            >
              {thread.resolved ? "Reopen" : "Resolve"}
            </button>
          ) : null}
        </div>
        </>
      )}
    </article>
  );
}

export function CommentEntry({
  body,
  comment,
  onReact,
}: {
  readonly body?: string;
  readonly comment: WikiComment;
  readonly onReact?: (comment: WikiComment, type: WikiCommentReactionType) => Promise<void>;
}) {
  return (
    <>
      <div className="powerwiki-comment-head">
        <span className="powerwiki-comment-author">{comment.authorName ?? "Unknown"}</span>
        {comment.createdDate ? (
          <span className="powerwiki-comment-date">{formatTimestamp(comment.createdDate)}</span>
        ) : null}
      </div>
      {body !== undefined ? <p className="powerwiki-comment-text">{body}</p> : null}
      {onReact ? <CommentReactions comment={comment} onReact={onReact} /> : null}
    </>
  );
}

const REACTION_LABELS: Readonly<Record<WikiCommentReactionType, { readonly name: string; readonly symbol: string }>> = {
  heart: { name: "Heart", symbol: "\u2764\ufe0f" },
  like: { name: "Like", symbol: "\ud83d\udc4d" },
};

/** Like and heart, each with its count; pressed where the reaction is the user's. */
function CommentReactions({
  comment,
  onReact,
}: {
  readonly comment: WikiComment;
  readonly onReact: (comment: WikiComment, type: WikiCommentReactionType) => Promise<void>;
}) {
  return (
    <div className="powerwiki-comment-reactions">
      {WIKI_COMMENT_REACTION_TYPES.map((type) => {
        const reaction = reactionOf(comment, type);
        const label = REACTION_LABELS[type];
        return (
          <button
            aria-label={`${label.name}${reaction.count ? ` (${reaction.count})` : ""}`}
            aria-pressed={reaction.mine}
            className="powerwiki-comment-reaction"
            data-reaction={type}
            key={type}
            onClick={() => void onReact(comment, type)}
            type="button"
          >
            <span aria-hidden="true">{label.symbol}</span>
            {reaction.count ? <span className="powerwiki-comment-reaction-count">{reaction.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return date.toLocaleString(undefined, {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    year: "numeric",
  });
}
