// Recognises a link to an Azure DevOps dashboard, for the dashboard link card.
//
// Dashboards cannot be embedded (their pages send X-Frame-Options: SAMEORIGIN)
// and reading one needs the vso.dashboards scope PowerWiki does not have, so
// the card is the link made visible, with no API call. Pure: no DOM.
//
// Accepted forms, all ending /_dashboards/dashboard/<guid>:
//
// - https://dev.azure.com/<org>/<project>/_dashboards/dashboard/<guid>
// - https://<org>.visualstudio.com/<project>/_dashboards/dashboard/<guid>
// - /_dashboards/dashboard/<guid>, relative to the current project, which only
//   PowerWiki can resolve (the built-in wiki takes a link starting with / for a
//   wiki page), so the absolute form is the one to write.
//
// The card's href is rebuilt from the parsed parts, so a query string, fragment,
// credential or port in the author's link never reaches it.

export interface DashboardLink {
  readonly dashboardId: string;
  /** The absolute dashboard URL, or undefined for a relative link nobody can resolve here. */
  readonly url?: string;
  /** The project named in an absolute link. */
  readonly project?: string;
}

const GUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SEGMENT = "[^/?#\\s]+";
const TAIL = `_dashboards/dashboard/(${GUID})/?`;
const DEV_AZURE = new RegExp(`^/(${SEGMENT})/(${SEGMENT})/${TAIL}$`, "i");
const VISUAL_STUDIO = new RegExp(`^/(${SEGMENT})/${TAIL}$`, "i");
const RELATIVE = new RegExp(`^/${TAIL}(?:[?#].*)?$`, "i");
const VISUAL_STUDIO_HOST = /^([a-z0-9][a-z0-9-]{0,62})\.visualstudio\.com$/i;

/**
 * The dashboard a link points at, or undefined when it is not a dashboard link.
 * `projectUrl` is the current project's absolute URL ending in "/", used for
 * the relative form.
 */
export function parseDashboardLink(href: string, projectUrl?: string): DashboardLink | undefined {
  const trimmed = href.trim();
  const relative = RELATIVE.exec(trimmed);
  if (relative) {
    const dashboardId = relative[1].toLowerCase();
    const base = projectUrl && /^https:\/\/[^/]+\/.+\/$/i.test(projectUrl) ? projectUrl : undefined;
    return { dashboardId, url: base ? `${base}_dashboards/dashboard/${dashboardId}` : undefined };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return undefined;
  }

  const host = url.hostname.toLowerCase();
  if (host === "dev.azure.com") {
    const match = DEV_AZURE.exec(url.pathname);
    if (!match) {
      return undefined;
    }
    const [, organization, project, id] = match;
    const dashboardId = id.toLowerCase();
    return {
      dashboardId,
      project: safeDecode(project),
      url: `https://dev.azure.com/${organization}/${project}/_dashboards/dashboard/${dashboardId}`,
    };
  }

  const visualStudio = VISUAL_STUDIO_HOST.exec(host);
  if (visualStudio) {
    const match = VISUAL_STUDIO.exec(url.pathname);
    if (!match) {
      return undefined;
    }
    const [, project, id] = match;
    const dashboardId = id.toLowerCase();
    return {
      dashboardId,
      project: safeDecode(project),
      url: `https://${visualStudio[1].toLowerCase()}.visualstudio.com/${project}/_dashboards/dashboard/${dashboardId}`,
    };
  }
  return undefined;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
