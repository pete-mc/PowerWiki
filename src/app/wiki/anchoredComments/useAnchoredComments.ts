// State and actions for comment threads: anchored comments, replies, resolve.
//
// Kept out of WikiBrowser, which owns the comment list and how it loads; this
// owns everything that list becomes once it is threads - which thread is
// selected, where each passage was found, and the calls that add to a thread
// or resolve it.

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";

import { composeAnchoredCommentText } from "../../../wiki/commentAnchor";
import type { WikiComment } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import {
  buildCommentThreads,
  canChangeThreadState,
  groupCommentThreads,
  isThreadClosed,
  type CommentThread,
} from "./commentThreads";
import type { SelectionAnchor } from "./previewTextModel";
import type { AnchorResolution } from "./reanchor";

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
   * when the current user wrote it - Azure DevOps lets no one else. The reply
   * is what settles a suggestion (see `commentThreads.ts`), so where resolving
   * is not allowed or is refused the reply alone stands, quietly. Resolves
   * false if the reply failed.
   */
  const closeWithReply = useCallback(
    async (thread: CommentThread, text: string): Promise<boolean> => {
      const replied = await add(text, thread.root.id);
      if (!replied || !client || !wikiId || !pageId || !canChangeThreadState(thread, currentUserId)) {
        return replied !== undefined;
      }
      try {
        const updated = await client.setCommentState(wikiId, pageId, thread.root, "resolved");
        if (updated.state !== undefined && updated.state !== "resolved") {
          throw new Error("Azure DevOps kept the comment's previous state.");
        }
        setComments((previous) =>
          previous.map((comment) =>
            comment.id === thread.root.id ? { ...comment, ...updated, state: "resolved", text: comment.text } : comment
          )
        );
        if (activeThreadId === thread.root.id) {
          setActiveThreadId(undefined);
        }
      } catch {
        // The reply stands; the thread already reads as settled.
      }
      return true;
    },
    [activeThreadId, add, client, currentUserId, pageId, setComments, wikiId]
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
    selectThread,
    setResolutions,
    setResolved,
    /** Whether Resolve / Reopen is offered on a thread: only to its author. */
    canResolve,
    /** Open threads, for the byline's count. */
    openThreadCount: openThreads.length,
  };
}
