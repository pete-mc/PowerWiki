// The one save failure the UI treats differently: someone else saved the page
// first. Each wiki client maps its own signal to this error (the hub's HTTP 412
// on a stale If-Match ETag, a clone's changed file hash, the sandbox's version
// counter) so the editor can merge instead of just reporting a failure, without
// knowing which host it is running in.

export const PAGE_VERSION_CONFLICT = "PageVersionConflictError";

export class PageVersionConflictError extends Error {
  public constructor(public readonly path: string, message?: string) {
    super(message ?? `${path} was changed by someone else after you started editing it.`);
    this.name = PAGE_VERSION_CONFLICT;
  }
}

/**
 * Whether a save failed because the page moved on.
 *
 * Checks the name as well as the class: in VS Code the error crosses the
 * webview bridge as a plain object and is rebuilt on the other side, and a
 * name survives that where `instanceof` cannot be relied on.
 */
export function isPageVersionConflict(error: unknown): error is PageVersionConflictError {
  return (
    error instanceof PageVersionConflictError ||
    (typeof error === "object" && error !== null && (error as { name?: unknown }).name === PAGE_VERSION_CONFLICT)
  );
}

/**
 * Whether an Azure DevOps REST failure is a version conflict: 412 for a stale
 * `If-Match` ETag, 409 for a concurrent write, and the 400 naming `IfMatch`
 * the service returns for an ETag it does not recognise at all.
 */
export function isAzureDevOpsVersionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const status = (error as { status?: unknown }).status;
  const message = String((error as { message?: unknown }).message ?? "");
  return status === 412 || status === 409 || (status === 400 && /ifmatch/i.test(message));
}
