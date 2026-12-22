// The parts of the wiki UI that nobody needs to read a page: the editors and
// the dialogs. Each loads as its own chunk the first time it is shown, so the
// bundle that has to arrive, parse and run before the first page's text is
// smaller (AB#1983). The rich-text editor alone brings Turndown and the paste
// clean-up; the export dialog brings JSZip.
//
// Each export has the same name and props as the component it stands for and
// carries its own Suspense boundary, so the page around it never falls back
// while a chunk loads. `preloadEditors` fetches the editors' chunk ahead of
// the first Edit, once the page is on screen.

import { lazy, Suspense, type ComponentProps } from "react";

import type { DrawioEditorDialog as DrawioEditorDialogComponent } from "../../drawio/DrawioEditorDialog";
import type { WikiAiSetupPage as WikiAiSetupPageComponent } from "./aiSetup/WikiAiSetupPage";
import type { WikiExportDialog as WikiExportDialogComponent } from "./WikiExportDialog";
import type { WikiHistoryDialog as WikiHistoryDialogComponent } from "./WikiHistoryDialog";
import type { WikiMergeReviewDialog as WikiMergeReviewDialogComponent } from "./WikiMergeReviewDialog";
import type { WikiPageEditor as WikiPageEditorComponent } from "./WikiPageEditor";
import type { WikiRichTextEditor as WikiRichTextEditorComponent } from "./WikiRichTextEditor";

const loadPageEditor = () => import(/* webpackChunkName: "editor" */ "./WikiPageEditor");
const loadRichTextEditor = () => import(/* webpackChunkName: "editor-rich-text" */ "./WikiRichTextEditor");

const LazyPageEditor = lazy(() => loadPageEditor().then((module) => ({ default: module.WikiPageEditor })));
const LazyRichTextEditor = lazy(() =>
  loadRichTextEditor().then((module) => ({ default: module.WikiRichTextEditor }))
);
const LazyExportDialog = lazy(() =>
  import(/* webpackChunkName: "export-dialog" */ "./WikiExportDialog").then((module) => ({
    default: module.WikiExportDialog,
  }))
);
const LazyHistoryDialog = lazy(() =>
  import(/* webpackChunkName: "history-dialog" */ "./WikiHistoryDialog").then((module) => ({
    default: module.WikiHistoryDialog,
  }))
);
const LazyMergeReviewDialog = lazy(() =>
  import(/* webpackChunkName: "merge-dialog" */ "./WikiMergeReviewDialog").then((module) => ({
    default: module.WikiMergeReviewDialog,
  }))
);
const LazyDrawioEditorDialog = lazy(() =>
  import(/* webpackChunkName: "drawio-dialog" */ "../../drawio/DrawioEditorDialog").then((module) => ({
    default: module.DrawioEditorDialog,
  }))
);
const LazyAiSetupPage = lazy(() =>
  import(/* webpackChunkName: "ai-setup" */ "./aiSetup/WikiAiSetupPage").then((module) => ({
    default: module.WikiAiSetupPage,
  }))
);

let editorsPreload: Promise<unknown> | undefined;

/**
 * Fetches the editors' chunks without showing them, so the first Edit opens
 * without a wait. Called once the page is on screen; a failure is forgotten,
 * and the editor then simply loads when it is opened.
 */
export function preloadEditors(): void {
  editorsPreload ??= Promise.all([loadPageEditor(), loadRichTextEditor()]).catch(() => {
    editorsPreload = undefined;
  });
}

function EditorLoading() {
  return (
    <div className="wiki-editor-loading" role="status">
      Loading the editor&hellip;
    </div>
  );
}

export function WikiPageEditor(props: ComponentProps<typeof WikiPageEditorComponent>) {
  return (
    <Suspense fallback={<EditorLoading />}>
      <LazyPageEditor {...props} />
    </Suspense>
  );
}

export function WikiRichTextEditor(props: ComponentProps<typeof WikiRichTextEditorComponent>) {
  return (
    <Suspense fallback={<EditorLoading />}>
      <LazyRichTextEditor {...props} />
    </Suspense>
  );
}

export function WikiExportDialog(props: ComponentProps<typeof WikiExportDialogComponent>) {
  return (
    <Suspense fallback={null}>
      <LazyExportDialog {...props} />
    </Suspense>
  );
}

export function WikiHistoryDialog(props: ComponentProps<typeof WikiHistoryDialogComponent>) {
  return (
    <Suspense fallback={null}>
      <LazyHistoryDialog {...props} />
    </Suspense>
  );
}

export function WikiMergeReviewDialog(props: ComponentProps<typeof WikiMergeReviewDialogComponent>) {
  return (
    <Suspense fallback={null}>
      <LazyMergeReviewDialog {...props} />
    </Suspense>
  );
}

export function DrawioEditorDialog(props: ComponentProps<typeof DrawioEditorDialogComponent>) {
  return (
    <Suspense fallback={null}>
      <LazyDrawioEditorDialog {...props} />
    </Suspense>
  );
}

export function WikiAiSetupPage(props: ComponentProps<typeof WikiAiSetupPageComponent>) {
  return (
    <Suspense fallback={null}>
      <LazyAiSetupPage {...props} />
    </Suspense>
  );
}
