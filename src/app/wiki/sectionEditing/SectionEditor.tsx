import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";

import { attachmentMarkdown, isImageFile, type UploadAttachment } from "../../../wiki/attachmentUpload";
import { applyTextEdit, insertAtCursor, toolbarEdit, type TextEdit, type ToolbarAction } from "./markdownToolbarEdits";
import { preparePhotoForUpload } from "./photoResize";
import { useKeyboardInsetPixels } from "../../layout/keyboardInset";

export interface SectionEditorSuggest {
  /** Posting the change as a suggested edit instead of saving it. */
  readonly enabled: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly summary: string;
  readonly onSummaryChange: (summary: string) => void;
}

export interface SectionEditorProps {
  /** The section's heading text, for the title. */
  readonly heading: string;
  readonly pageTitle: string;
  /** The section's Markdown, from its heading to the next of the same level. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly changed: boolean;
  readonly saving: boolean;
  readonly error?: string;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  /** Continues in the full editor, keeping what has been typed. */
  readonly onOpenFullEditor: () => void;
  /** Present only where suggestions are supported. */
  readonly suggest?: SectionEditorSuggest;
  /** Present only where attachments can be uploaded; hides "Add photo" otherwise. */
  readonly onUploadAttachment?: UploadAttachment;
}

const TOOLBAR: readonly { readonly action: ToolbarAction; readonly label: string; readonly text: string }[] = [
  { action: "bold", label: "Bold", text: "B" },
  { action: "italic", label: "Italic", text: "I" },
  { action: "list", label: "Bulleted list", text: "•" },
  { action: "task", label: "Task list", text: "☐" },
  { action: "link", label: "Link", text: "🔗" },
  { action: "heading", label: "Heading", text: "H" },
];

/**
 * One section of a page in a plain textarea, for phones (AB#1982): touch
 * selection, the keyboard's own dictation and autocorrect all work in a
 * textarea, where Monaco fights them. A small Markdown toolbar rides above the
 * keyboard. Saving and suggesting are the caller's: this component only edits
 * the section's text.
 */
export function SectionEditor({
  changed,
  error,
  heading,
  onCancel,
  onChange,
  onOpenFullEditor,
  onSave,
  onUploadAttachment,
  pageTitle,
  saving,
  suggest,
  value,
}: SectionEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  // Where the cursor was when "Add photo" was pressed: the picker takes focus,
  // and the upload takes a while, so the link goes where the user meant it.
  const photoSelectionRef = useRef<{ start: number; end: number } | undefined>(undefined);
  // A selection to restore once React has written a value that changed.
  const pendingSelectionRef = useRef<{ start: number; end: number } | undefined>(undefined);
  const [photoStatus, setPhotoStatus] = useState<{ readonly kind: "busy" | "failed"; readonly message: string } | undefined>(undefined);
  const keyboardInset = useKeyboardInsetPixels();
  const valueRef = useRef(value);
  valueRef.current = value;

  useLayoutEffect(() => {
    const selection = pendingSelectionRef.current;
    const textarea = textareaRef.current;
    if (selection && textarea && textarea.value === value) {
      pendingSelectionRef.current = undefined;
      textarea.setSelectionRange(selection.start, selection.end);
    }
  }, [value]);

  /**
   * Applies an edit through the browser's own `insertText`, so the keyboard's
   * undo still works; falls back to replacing the value where that is refused.
   */
  function applyEdit(edit: TextEdit) {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    const current = textarea.value;
    const expected = applyTextEdit(current, edit);
    textarea.focus();
    textarea.setSelectionRange(edit.from, edit.to);
    let applied = false;
    try {
      applied = typeof document.execCommand === "function" && document.execCommand("insertText", false, edit.insert);
    } catch {
      applied = false;
    }
    if (applied && textarea.value === expected) {
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
      return;
    }
    pendingSelectionRef.current = { start: edit.selectionStart, end: edit.selectionEnd };
    onChange(expected);
  }

  function runToolbar(action: ToolbarAction) {
    const textarea = textareaRef.current;
    if (!textarea || saving) {
      return;
    }
    applyEdit(
      toolbarEdit(action, { value: textarea.value, selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd })
    );
  }

  function choosePhoto() {
    const textarea = textareaRef.current;
    photoSelectionRef.current = textarea
      ? { start: textarea.selectionStart, end: textarea.selectionEnd }
      : { start: value.length, end: value.length };
    photoInputRef.current?.click();
  }

  async function handlePhotoChosen(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const chosen = input.files?.[0];
    // Cleared at once, so choosing the same photo again still fires a change.
    input.value = "";
    if (!chosen || !onUploadAttachment) {
      return;
    }
    if (!isImageFile(chosen)) {
      setPhotoStatus({ kind: "failed", message: "That file is not an image." });
      return;
    }
    setPhotoStatus({ kind: "busy", message: "Uploading photo" });
    try {
      const prepared = await preparePhotoForUpload(chosen);
      const uploaded = await onUploadAttachment(prepared);
      const current = valueRef.current;
      const textarea = textareaRef.current;
      const selection =
        photoSelectionRef.current ??
        (textarea ? { start: textarea.selectionStart, end: textarea.selectionEnd } : { start: current.length, end: current.length });
      photoSelectionRef.current = undefined;
      const start = Math.min(selection.start, current.length);
      const end = Math.min(selection.end, current.length);
      // An image on a line of its own: break before it unless the cursor is
      // already at the start of a line.
      const before = start > 0 && !/[\r\n]$/.test(current.slice(0, start)) ? "\n" : "";
      const edit = insertAtCursor({ value: current, selectionStart: start, selectionEnd: end }, `${before}${attachmentMarkdown(uploaded)}\n`);
      if (textareaRef.current && textareaRef.current.value === current) {
        applyEdit(edit);
      } else {
        onChange(applyTextEdit(current, edit));
      }
      setPhotoStatus(undefined);
    } catch (uploadFailure: unknown) {
      setPhotoStatus({
        kind: "failed",
        message: `The photo could not be uploaded: ${uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure)}`,
      });
    }
  }

  const suggesting = Boolean(suggest?.enabled);
  const busy = saving || photoStatus?.kind === "busy";

  return (
    <section
      aria-label={`Editing a section of ${pageTitle}`}
      className="wiki-section-editor"
      style={{ paddingBottom: `calc(var(--pw-section-toolbar-height) + ${keyboardInset}px)` }}
    >
      <div className="wiki-section-editor-header">
        <div className="wiki-section-editor-title">
          <strong>{heading || "Section"}</strong>
          <span>{suggesting ? (changed ? "Suggesting changes" : "Suggesting: no changes yet") : changed ? "Unsaved changes" : "No changes"}</span>
        </div>
        <div className="wiki-section-editor-actions">
          <button disabled={saving} onClick={onCancel} type="button">
            Cancel
          </button>
          <button
            className="wiki-section-editor-primary"
            disabled={busy || !changed}
            onClick={onSave}
            type="button"
          >
            {suggesting ? (saving ? "Posting" : "Suggest") : saving ? "Saving" : "Save"}
          </button>
        </div>
      </div>
      {suggest ? (
        <div className="wiki-section-editor-suggest">
          <label>
            <input
              checked={suggest.enabled}
              disabled={saving}
              onChange={(event) => suggest.onToggle(event.target.checked)}
              type="checkbox"
            />
            Suggest instead of saving
          </label>
          {suggest.enabled ? (
            <input
              aria-label="Summary of the suggestion"
              disabled={saving}
              maxLength={200}
              onChange={(event) => suggest.onSummaryChange(event.target.value)}
              placeholder="Summary of the suggestion"
              type="text"
              value={suggest.summary}
            />
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="wiki-editor-error" role="alert">
          {error}
        </p>
      ) : null}
      {photoStatus ? (
        <p className={`wiki-section-editor-photo-status ${photoStatus.kind}`} role={photoStatus.kind === "failed" ? "alert" : "status"}>
          {photoStatus.message}
        </p>
      ) : null}
      <textarea
        aria-label={`Markdown of the section ${heading}`}
        autoCapitalize="sentences"
        className="wiki-section-editor-text"
        disabled={saving}
        onChange={(event) => onChange(event.target.value)}
        ref={textareaRef}
        spellCheck
        value={value}
      />
      <button className="wiki-section-editor-full" disabled={saving} onClick={onOpenFullEditor} type="button">
        Edit the whole page instead
      </button>
      <div
        aria-label="Formatting"
        className="wiki-section-editor-toolbar"
        role="toolbar"
        style={{ bottom: `${keyboardInset}px` }}
      >
        {TOOLBAR.map((item) => (
          <button
            aria-label={item.label}
            className={`wiki-section-toolbar-${item.action}`}
            disabled={saving}
            key={item.action}
            onClick={() => runToolbar(item.action)}
            // Keep the textarea focused, and the keyboard up, through a tap.
            onPointerDown={(event) => event.preventDefault()}
            title={item.label}
            type="button"
          >
            {item.text}
          </button>
        ))}
        {onUploadAttachment ? (
          <>
            <button
              aria-label="Add photo"
              className="wiki-section-toolbar-photo"
              disabled={busy}
              onClick={choosePhoto}
              onPointerDown={(event) => event.preventDefault()}
              title="Add photo"
              type="button"
            >
              📷
            </button>
            <input
              accept="image/*"
              capture="environment"
              className="wiki-section-editor-photo-input"
              hidden
              onChange={(event) => void handlePhotoChosen(event)}
              ref={photoInputRef}
              type="file"
            />
          </>
        ) : null}
      </div>
    </section>
  );
}
