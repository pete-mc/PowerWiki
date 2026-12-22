// A dashboard widget waiting for its data (a query chart, a work item or
// query tree, a pull request list) keeps room on the page while it loads, so
// the text below it does not jump when the data arrives (AB#1983). The room
// itself is in styles.css, keyed on `aria-busy`, which also tells assistive
// technology the region is still loading.

export function setWidgetBusy(element: HTMLElement, busy: boolean): void {
  if (busy) {
    element.setAttribute("aria-busy", "true");
  } else {
    element.removeAttribute("aria-busy");
  }
}
