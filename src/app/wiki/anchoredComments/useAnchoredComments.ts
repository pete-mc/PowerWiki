// State and actions for comment threads: anchored comments, replies, resolve.
//
// Kept out of WikiBrowser, which owns the comment list and how it loads; this
// owns everything that list becomes once it is threads - which thread is
// selected, where each passage was found, and the calls that add to a thread
// or resolve it.

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";

import { composeAnchoredCommentText } from "../../../wiki/commentAnchor";
import type { WikiComment, WikiCommentReactionType } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import {
  buildCommentThreads,
  canChangeThreadState,
  groupCommentThreads,
  isThreadClosed,
  type CommentThread,
} from "./commentThreads";
import { nextReactionState, withReaction } from "./commentReactions";
import type { SelectionAnchor } from "./previewTextModel";
import type { AnchorResolution } from "./reanchor";
import { applySettledThread, settleThreadWithReply, type SettledThread } from "./threadActions";

interface UseAnchoredCommentsOptions {
  readonly client?: WikiRepositoryClient;
  readonly wikiId?: string;
  readonly pageId?: number;
  readonly comments: readonly WikiComment[];
  readonly setComments: Dispatch<SetStateAction<readonly WikiComment[]>>;
  readonly setError: (message: string | undefined) => void;
  readonly openPanel: () => void;
  readonly formatError: (error: unknown) => string;
  /** The signed-in user's identity id, where the host reports one. */
  readonly currentUserId?: string;
}

export function useAnchoredComments({
  client,
  comments,
  currentUserId,
  formatError,
  openPanel,
  pageId,
  setComments,
  setError,
  wikiId,
}: UseAnchoredCommentsOptions) {
  const [activeThreadId, setActiveThreadId] = useState<number>();
  const [focusRequest, setFocusRequest] = useState<number>();
  const [resolutions, setResolutions] = useState<ReadonlyMap<number, AnchorResolution>>(new Map());

  const threads = useMemo(() => buildCommentThreads(comments), [comments]);
  // A suggestion settled by a reply is done even where its author has not
  // resolved it: no highlight on the page, not counted as open.
  const openThreads = useMemo(() => threads.filter((thread) => !isThreadClosed(thread)), [threads]);
  const groups = useMemo(() => groupCommentThreads(threads, resolutions), [resolutions, threads]);

  useEffect(() => {
    setActiveThreadId(undefined);
    setFocusRequest(undefined);
  }, [pageId]);

  const selectThread = useCallback((threadId: number) => {
    setActiveThreadId(threadId);
    setFocusRequest((value) => (value ?? 0) + 1);
  }, []);

  /** A passage was clicked on the page: open its thread in the panel. */
  const activateThread = useCallback(
    (threadId: number) => {
      setActiveThreadId(threadId);
      openPanel();
    },
    [openPanel]
  );

  const add = useCallback(
    async (text: string, parentId?: number): Promise<WikiComment | undefined> => {
      if (!client || !wikiId || !pageId) {
        return undefined;
      }
      try {
        const created = await client.addComment(wikiId, pageId, text, parentId);
        setComments((previous) => [...previous, created]);
        setError(undefined);
        return created;
      } catch (failure: unknown) {
        setError(formatError(failure));
        openPanel();
        return undefined;
      }
    },
    [client, formatError, openPanel, pageId, setComments, setError, wikiId]
  );

  const createAnchored = useCallback(
    async (selection: SelectionAnchor, body: string): Promise<boolean> => {
      const created = await add(composeAnchoredCommentText(selection.anchor, body, selection.label));
      if (created) {
        openPanel();
        setActiveThreadId(created.id);
      }
      return created !== undefined;
    },
    [add, openPanel]
  );

  /**
   * Posts a suggested edit (already composed) as a new thread and selects it.
   * Throws when the service refuses it, so the editor that composed it can
   * say why and keep the draft.
   */
  const createSuggestion = useCallback(
    async (text: string): Promise<WikiComment> => {
      if (!client || !wikiId || !pageId) {
        throw new Error("Comments are not available for this page.");
      }
      const created = await client.addComment(wikiId, pageId, text);
      setComments((previous) => [...previous, created]);
      setError(undefined);
      openPanel();
      setActiveThreadId(created.id);
      return created;
    },
    [client, openPanel, pageId, setComments, setError, wikiId]
  );

  /**
   * Closes a thread with a reply ("Applied", "Dismissed: …"), and resolves it
   * when the current user wrote it (see `settleThreadWithReply`). Resolves
   * false if the reply failed.
   *
   * `threadPageId` is the id of the page the thread is on, where the caller
   * knew it before now: the open page's id is undefined while its details
   * reload (after a save, or the refresh an Apply does), and a reply then
   * must not be dropped.
   */
  const closeWithReply = useCallback(
    async (thread: CommentThread, text: string, threadPageId: number | undefined = pageId): Promise<boolean> => {
      if (!client || !wikiId || !threadPageId) {
        setError("The reply could not be posted: the page's comments are not loaded. Try again.");
        openPanel();
        return false;
      }
      let settled: SettledThread;
      try {
        settled = await settleThreadWithReply(client, wikiId, threadPageId, thread, text, currentUserId);
      } catch (failure: unknown) {
        setError(formatError(failure));
        openPanel();
        return false;
      }
      setComments((previous) => applySettledThread(previous, settled));
      setError(undefined);
      if (settled.resolvedRoot && activeThreadId === thread.root.id) {
        setActiveThreadId(undefined);
      }
      return true;
    },
    [activeThreadId, client, currentUserId, formatError, openPanel, pageId, setComments, setError, wikiId]
  );

  const reply = useCallback(
    async (threadId: number, text: string) => (await add(text, threadId)) !== undefined,
    [add]
  );

  /**
   * Resolves or reopens a thread. Throws when the service refuses, so the
   * thread can say why where it was asked; other threads are unaffected.
   */
  const setResolved = useCallback(
    async (thread: CommentThread, resolved: boolean) => {
      if (!client || !wikiId || !pageId) {
        return;
      }
      const state = resolved ? "resolved" : "active";
      try {
        const updated = await client.setCommentState(wikiId, pageId, thread.root, state);
        if (updated.state !== undefined && updated.state !== state) {
          throw new Error("Azure DevOps kept the comment's previous state.");
        }
        setComments((previous) =>
          previous.map((comment) =>
            comment.id === thread.root.id ? { ...comment, ...updated, state, text: comment.text } : comment
          )
        );
        if (resolved && activeThreadId === thread.root.id) {
          setActiveThreadId(undefined);
        }
      } catch (failure: unknown) {
        throw new Error(formatError(failure));
      }
    },
    [activeThreadId, client, formatError, pageId, setComments, wikiId]
  );

  /**
   * Adds or takes away the user's like or heart. The count moves at once and
   * is corrected by the service's answer; a refusal puts it back and says why.
   * Undefined where the host has no reactions.
   */
  const setReaction = useMemo(() => client?.setCommentReaction?.bind(client), [client]);
  const react = useCallback(
    async (comment: WikiComment, type: WikiCommentReactionType) => {
      if (!setReaction || !wikiId || !pageId) {
        return;
      }
      const engaged = nextReactionState(comment, type);
      const replace = (next: (current: WikiComment) => WikiComment) =>
        setComments((previous) => previous.map((entry) => (entry.id === comment.id ? next(entry) : entry)));
      replace((current) => withReaction(current, type, engaged));
      try {
        const answer = await setReaction(wikiId, pageId, comment.id, type, engaged);
        replace((current) => withReaction(current, type, engaged, answer));
      } catch (failure: unknown) {
        replace((current) => withReaction(current, type, !engaged));
        setError(formatError(failure));
      }
    },
    [formatError, pageId, setComments, setError, setReaction, wikiId]
  );

  const canResolve = useCallback((thread: CommentThread) => canChangeThreadState(thread, currentUserId), [currentUserId]);

  return {
    activeThreadId,
    activateThread,
    closeWithReply,
    createAnchored,
    createSuggestion,
    focusRequest,
    groups,
    openThreads,
    reply,
    /** Likes or hearts a comment; undefined where the host has no reactions. */
    react: setReaction ? react : undefined,
    selectThread,
    setResolutions,
    setResolved,
    /** Whether Resolve / Reopen is offered on a thread: only to its author. */
    canResolve,
    /** Open threads, for the byline's count. */
    openThreadCount: openThreads.length,
  };
}
