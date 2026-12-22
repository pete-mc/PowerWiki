import { useEffect, useRef, type CSSProperties } from "react";

import type * as Monaco from "monaco-editor";

import { useThemeMode } from "../themeMode";
import { loadMonaco } from "./monacoLoader";

interface MonacoDiffViewProps {
  /** Left-hand side: the older or stored text. */
  readonly original: string;
  /** Right-hand side: the newer or proposed text. */
  readonly modified: string;
  readonly className?: string;
  /** Inline style for the container, e.g. a height that fits the content. */
  readonly style?: CSSProperties;
  /** Accessible name for the diff region. */
  readonly label?: string;
  /** Called if Monaco cannot be loaded. */
  readonly onError?: (error: unknown) => void;
  /** Side by side (the default) or inline, for a narrow window. */
  readonly sideBySide?: boolean;
}

/**
 * A read-only, side-by-side Monaco diff of two Markdown texts.
 *
 * Shared by page history (a revision against its predecessor or the current
 * page), the save-conflict merge review (the merged text against what is
 * stored now) and suggested edits (the changed lines, before and after). It owns the diff editor's lifecycle and follows the host theme;
 * callers only say what to compare.
 */
export function MonacoDiffView({
  className,
  label,
  modified,
  onError,
  original,
  sideBySide = true,
  style,
}: MonacoDiffViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const diffEditorRef = useRef<Monaco.editor.IStandaloneDiffEditor | undefined>(undefined);
  const monacoRef = useRef<typeof Monaco | undefined>(undefined);
  const sequenceRef = useRef(0);
  const onErrorRef = useRef(onError);
  const themeMode = useThemeMode();

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    const sequence = ++sequenceRef.current;
    (async () => {
      const monaco = await loadMonaco();
      const container = containerRef.current;
      if (!container || sequence !== sequenceRef.current) {
        return;
      }
      monacoRef.current = monaco;

      if (!diffEditorRef.current) {
        diffEditorRef.current = monaco.editor.createDiffEditor(container, {
          automaticLayout: true,
          minimap: { enabled: false },
          readOnly: true,
          // Both views are read-only, so the gutter's revert actions have
          // nothing to do; its toolbar also outlives a quick dispose (closing
          // the merge review) and logs "AbstractContextKeyService has been
          // disposed" when it recomputes against a disposed editor.
          renderGutterMenu: false,
          renderMarginRevertIcon: false,
          renderSideBySide: sideBySide,
          scrollBeyondLastLine: false,
          wordWrap: "on",
        });
      }
      diffEditorRef.current.updateOptions({ renderSideBySide: sideBySide });
      monaco.editor.setTheme(themeMode === "dark" ? "vs-dark" : "vs");

      const oldModel = diffEditorRef.current.getModel();
      diffEditorRef.current.setModel({
        original: monaco.editor.createModel(original, "markdown"),
        modified: monaco.editor.createModel(modified, "markdown"),
      });
      oldModel?.original?.dispose();
      oldModel?.modified?.dispose();
    })().catch((error: unknown) => {
      if (sequence === sequenceRef.current) {
        onErrorRef.current?.(error);
      }
    });
  }, [modified, original, sideBySide, themeMode]);

  // Dispose Monaco resources on unmount.
  useEffect(() => {
    return () => {
      sequenceRef.current += 1;
      const model = diffEditorRef.current?.getModel();
      diffEditorRef.current?.dispose();
      model?.original?.dispose();
      model?.modified?.dispose();
      diffEditorRef.current = undefined;
    };
  }, []);

  return (
    <div aria-label={label} className={className} ref={containerRef} role={label ? "region" : undefined} style={style} />
  );
}
