import { describe, expect, it, vi } from "vitest";

import type { WikiComment } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import { buildCommentThreads } from "./commentThreads";
import { applySettledThread, settleThreadWithReply } from "./threadActions";

const ME = "11111111-1111-1111-1111-111111111111";
const root = (authorId: string): WikiComment => ({ authorId, id: 5, state: "active", text: "A thread" });

function client(overrides: Partial<WikiRepositoryClient> = {}) {
  return {
    addComment: vi.fn(async (_wiki: string, _page: number, text: string, parentId?: number) => ({ id: 9, parentId, text })),
    setCommentState: vi.fn(async (_wiki: string, _page: number, comment: WikiComment, state: string) => ({ ...comment, state })),
    ...overrides,
  } as unknown as WikiRepositoryClient;
}

describe("settleThreadWithReply", () => {
  it("replies, then resolves a thread the user started", async () => {
    const api = client();
    const [thread] = buildCommentThreads([root(ME)]);
    const settled = await settleThreadWithReply(api, "w", 7, thread, "Dismissed", ME);
    expect(api.addComment).toHaveBeenCalledWith("w", 7, "Dismissed", 5);
    expect(settled.resolvedRoot?.state).toBe("resolved");
    expect(applySettledThread([thread.root], settled).map((comment) => [comment.id, comment.state])).toEqual([
      [5, "resolved"],
      [9, undefined],
    ]);
  });

  it("only replies on someone else's thread, and lets a refused resolve pass quietly", async () => {
    const theirs = client();
    const [thread] = buildCommentThreads([root("someone-else")]);
    expect((await settleThreadWithReply(theirs, "w", 7, thread, "Applied", ME)).resolvedRoot).toBeUndefined();
    expect(theirs.setCommentState).not.toHaveBeenCalled();

    const refusing = client({ setCommentState: vi.fn(() => Promise.reject(new Error("VS403664"))) });
    const [mine] = buildCommentThreads([root(ME)]);
    const settled = await settleThreadWithReply(refusing, "w", 7, mine, "Applied", ME);
    expect(settled.reply.text).toBe("Applied");
    expect(settled.resolvedRoot).toBeUndefined();
  });

  it("rejects when the reply itself fails", async () => {
    const failing = client({ addComment: vi.fn(() => Promise.reject(new Error("offline"))) });
    const [thread] = buildCommentThreads([root(ME)]);
    await expect(settleThreadWithReply(failing, "w", 7, thread, "Dismissed", ME)).rejects.toThrow("offline");
  });
});
