import { useCallback, useEffect, useState } from "react";

import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import { loadReviewQueue, type ReviewQueue, type ReviewUser } from "./reviewQueue";

interface UseReviewQueueOptions {
  /** Loads only while the list is on screen; nothing is asked for otherwise. */
  readonly open: boolean;
  readonly client?: WikiRepositoryClient;
  readonly wikiId?: string;
  /** Already bounded (`reviewCandidatePaths`). */
  readonly paths: readonly string[];
  readonly user: ReviewUser;
}

/** The "Needs your review" list for the pages given, read when it opens and on Refresh. */
export function useReviewQueue({ client, open, paths, user, wikiId }: UseReviewQueueOptions) {
  const [queue, setQueue] = useState<ReviewQueue>();
  const [loading, setLoading] = useState(false);
  const [generation, setGeneration] = useState(0);
  // The paths change on every visit (Recent moves); read them when the list
  // opens or refreshes, not each time they change underneath it.
  const pathsKey = paths.join("\n");

  useEffect(() => {
    if (!open || !client || !wikiId) {
      setQueue(undefined);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void loadReviewQueue({ client, paths: pathsKey ? pathsKey.split("\n") : [], user, wikiId }).then((result) => {
      if (!cancelled) {
        setQueue(result);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
    // `user` is read as it is when the list loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, generation, open, wikiId]);

  const refresh = useCallback(() => {
    setQueue(undefined);
    setGeneration((value) => value + 1);
  }, []);

  return { loading, queue, refresh };
}
