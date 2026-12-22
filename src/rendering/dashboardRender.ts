// What a dashboard (dashboardPlugin.ts) becomes in Word and PDF: its tiles in
// order, one block each. A page is a column there, so a grid would only squeeze
// the widgets; the tiles keep their own boxes and lose the grid around them.

import { DASHBOARD_SELECTOR } from "./dashboardPlugin";

export function prepareDashboardsForExport(container: HTMLElement): void {
  for (const dashboard of Array.from(container.querySelectorAll<HTMLElement>(DASHBOARD_SELECTOR))) {
    const blocks: Node[] = [];
    for (const child of Array.from(dashboard.childNodes)) {
      if (child instanceof HTMLElement && child.classList.contains("powerwiki-dashboard-grid")) {
        blocks.push(...Array.from(child.childNodes));
      } else {
        blocks.push(child);
      }
    }
    dashboard.replaceWith(...blocks);
  }
}
