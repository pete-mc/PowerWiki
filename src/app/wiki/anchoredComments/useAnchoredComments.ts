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
import { buildCommentThreads, groupCommentThreads, type CommentThread } from "./commentThreads";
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
}

export function useAnchoredComments({
  client,
  comments,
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
  // Set once the service refuses a state change, so Resolve stops being offered.
  const [resolveUnsupported, setResolveUnsupported] = useState(false);

  const threads = useMemo(() => buildCommentThreads(comments), [comments]);
  const openThreads = useMemo(() => threads.filter((thread) => !thread.resolved), [threads]);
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
   * Closes a thread with a reply ("Applied", "Dismissed: …") and resolves it.
   * Where the service refuses comment states the reply alone stands, quietly:
   * the reply already says what happened. Resolves false if the reply failed.
   */
  const closeWithReply = useCallback(
    async (thread: CommentThread, text: string): Promise<boolean> => {
      const replied = await add(text, thread.root.id);
      if (!replied || !client || !wikiId || !pageId || resolveUnsupported) {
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
        setResolveUnsupported(true);
      }
      return true;
    },
    [activeThreadId, add, client, pageId, resolveUnsupported, setComments, wikiId]
  );

  const reply = useCallback(
    async (threadId: number, text: string) => (await add(text, threadId)) !== undefined,
    [add]
  );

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
        setError(undefined);
        if (resolved && activeThreadId === thread.root.id) {
          setActiveThreadId(undefined);
        }
      } catch (failure: unknown) {
        setResolveUnsupported(true);
        setError(`Comments cannot be resolved here: ${formatError(failure)}`);
      }
    },
    [activeThreadId, client, formatError, pageId, setComments, setError, wikiId]
  );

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
    setResolved: resolveUnsupported ? undefined : setResolved,
    /** Open threads, for the byline's count. */
    openThreadCount: openThreads.length,
  };
}
