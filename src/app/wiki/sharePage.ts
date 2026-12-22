// Sharing a page (AB#1981): the phone's share sheet where the frame may open
// it, otherwise Copy link.
//
// The Azure DevOps hub frame has no `allow` attribute, so its Permissions
// Policy denies `web-share` there: `navigator.share` exists but rejects, and
// `canShare` says false (measured, docs/azure-devops-constraints.md, "On a
// phone"). Ask the policy and `canShare` first rather than finding out from a
// rejection, which would spend the tap's user activation that Copy link needs.

import { copyToClipboard } from "../../rendering/clipboard";

export interface ShareTarget {
  readonly title: string;
  /** Absolute, with the route in `?route=` so it survives sign-in. */
  readonly url: string;
}

/** What the browser offers, read from it in `browserShareEnvironment` and faked in tests. */
export interface ShareEnvironment {
  readonly share?: (data: ShareData) => Promise<void>;
  readonly canShare?: (data: ShareData) => boolean;
  /** The frame's Permissions Policy answer for `web-share`; undefined where the browser cannot say. */
  readonly allowsWebShare?: boolean;
}

export type ShareMethod = "share" | "copy";

export type ShareOutcome = "shared" | "cancelled" | "copied" | "failed";

/** The share sheet only where it is there, allowed, and accepts this link; else Copy link. */
export function chooseShareMethod(environment: ShareEnvironment, target: ShareTarget): ShareMethod {
  if (typeof environment.share !== "function" || environment.allowsWebShare === false) {
    return "copy";
  }
  if (typeof environment.canShare === "function") {
    try {
      if (!environment.canShare(shareData(target))) {
        return "copy";
      }
    } catch {
      return "copy";
    }
  }
  return "share";
}

/**
 * Shares the link, or copies it. A share the person cancels is not a failure
 * and copies nothing; a share the browser refuses for any other reason falls
 * back to copying.
 */
export async function sharePageLink(
  target: ShareTarget,
  environment: ShareEnvironment = browserShareEnvironment(),
  copy: (text: string) => Promise<boolean> = copyToClipboard
): Promise<ShareOutcome> {
  if (chooseShareMethod(environment, target) === "share" && environment.share) {
    try {
      await environment.share(shareData(target));
      return "shared";
    } catch (failure: unknown) {
      if (failure instanceof Error && failure.name === "AbortError") {
        return "cancelled";
      }
    }
  }
  return (await copy(target.url)) ? "copied" : "failed";
}

/** Whether the ⋮ menu should say Share (a share sheet) or Copy link. */
export function shareMenuLabel(method: ShareMethod): string {
  return method === "share" ? "Share page…" : "Copy link";
}

export function browserShareEnvironment(): ShareEnvironment {
  if (typeof navigator === "undefined") {
    return {};
  }
  const policy = typeof document !== "undefined" ? framePermissionsPolicy(document) : undefined;
  let allowsWebShare: boolean | undefined;
  try {
    allowsWebShare = policy ? policy.allowsFeature("web-share") : undefined;
  } catch {
    allowsWebShare = undefined;
  }
  return {
    allowsWebShare,
    canShare: typeof navigator.canShare === "function" ? navigator.canShare.bind(navigator) : undefined,
    share: typeof navigator.share === "function" ? navigator.share.bind(navigator) : undefined,
  };
}

interface PermissionsPolicyLike {
  allowsFeature(feature: string): boolean;
}

/** `document.permissionsPolicy`, or the older `featurePolicy` it was called first. */
function framePermissionsPolicy(doc: Document): PermissionsPolicyLike | undefined {
  const candidate = doc as Document & {
    readonly permissionsPolicy?: PermissionsPolicyLike;
    readonly featurePolicy?: PermissionsPolicyLike;
  };
  const policy = candidate.permissionsPolicy ?? candidate.featurePolicy;
  return policy && typeof policy.allowsFeature === "function" ? policy : undefined;
}

function shareData(target: ShareTarget): ShareData {
  return { title: target.title, url: target.url };
}
