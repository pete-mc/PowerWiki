// Slash-command palette for the Monaco Markdown editor. Typing "/" at the start
// of a line (or after whitespace) opens Monaco's completion widget with a list
// of insertable Markdown elements; accepting one replaces the "/filter" text
// with the element (snippet tab stops let the user fill in placeholders).
//
// Implemented as a completion provider rather than a bespoke popup so Monaco
// handles filtering, keyboard navigation, positioning, and snippet insertion.

import type * as Monaco from "monaco-editor";

import { MERMAID_SNIPPETS } from "./mermaidSnippets";

type MonacoApi = typeof Monaco;

export interface SlashCommand {
  /** Shown in the palette and used as the primary filter term. */
  readonly label: string;
  readonly detail: string;
  /** Extra words that also match this command when filtering. */
  readonly keywords?: string;
  /** Text (or snippet, when asSnippet) inserted in place of the "/filter". */
  readonly insertText: string;
  /** Whether insertText uses Monaco snippet syntax (${1:...} tab stops). */
  readonly asSnippet: boolean;
  /** Command run after insertion, for entries that open UI instead of typing. */
  readonly commandId?: string;
}

/** Opens the draw.io dialog; the handler is supplied by the active editor. */
export const DIAGRAM_COMMAND_ID = "powerwiki.insertDiagram";

// The completion provider is registered once for the Markdown language, but the
// action a palette entry triggers belongs to whichever editor is mounted. The
// live handler is kept here and swapped by that editor.
let diagramHandler: (() => void) | undefined;

/** Sets (or clears) the handler the "/Diagram" palette entry invokes. */
export function setDiagramCommandHandler(handler: (() => void) | undefined): void {
  diagramHandler = handler;
}

const BASE_COMMANDS: readonly SlashCommand[] = [
  { label: "Heading 1", detail: "Top-level heading", keywords: "h1 title", insertText: "# ${1:Heading}", asSnippet: true },
  { label: "Heading 2", detail: "Section heading", keywords: "h2", insertText: "## ${1:Heading}", asSnippet: true },
  { label: "Heading 3", detail: "Sub-section heading", keywords: "h3", insertText: "### ${1:Heading}", asSnippet: true },
  { label: "Bold", detail: "Bold text", keywords: "strong", insertText: "**${1:bold text}**", asSnippet: true },
  { label: "Italic", detail: "Italic text", keywords: "emphasis", insertText: "*${1:italic text}*", asSnippet: true },
  { label: "Inline code", detail: "Inline code span", keywords: "monospace", insertText: "`${1:code}`", asSnippet: true },
  { label: "Code block", detail: "Fenced code block", keywords: "fence pre", insertText: "```${1:language}\n${2:code}\n```", asSnippet: true },
  { label: "Quote", detail: "Block quote", keywords: "blockquote", insertText: "> ${1:quote}", asSnippet: true },
  { label: "Bulleted list", detail: "Unordered list", keywords: "ul unordered", insertText: "- ${1:item}", asSnippet: true },
  { label: "Numbered list", detail: "Ordered list", keywords: "ol ordered", insertText: "1. ${1:item}", asSnippet: true },
  {
    label: "Table",
    detail: "Insert a Markdown table",
    keywords: "grid",
    insertText: "| ${1:Column 1} | ${2:Column 2} |\n| --- | --- |\n| ${3:Cell} | ${4:Cell} |",
    asSnippet: true,
  },
  { label: "Link", detail: "Insert a link", keywords: "url href", insertText: "[${1:text}](${2:https://})", asSnippet: true },
  {
    label: "Work item reference",
    detail: "Reference a work item by id (#1234)",
    keywords: "issue bug task board",
    insertText: "#${1:1234}",
    asSnippet: true,
  },
  {
    label: "Diagram",
    detail: "Draw a new diagram with draw.io",
    keywords: "drawio draw.io flowchart sketch",
    // Inserts nothing itself: picking it opens the draw.io dialog, which
    // inserts the reference once the diagram is saved (see DIAGRAM_COMMAND_ID).
    insertText: "",
    asSnippet: false,
    commandId: DIAGRAM_COMMAND_ID,
  },
  {
    label: "Query table",
    detail: "Embed an Azure Boards query result",
    keywords: "board query work items",
    // The closing ":::" must be on its own line for the built-in wiki to read it.
    insertText: ":::query-table ${1:query-id}\n:::",
    asSnippet: true,
  },
  {
    label: "Query chart (shows a table in the built-in wiki)",
    detail: "Chart an Azure Boards query here; the built-in wiki shows the query's table instead",
    keywords: "board query work items pie bar chart graph fallback",
    // The options live in a comment directly above the table: the built-in
    // wiki hides the comment and renders the table (queryFallbackMarker.ts).
    insertText:
      "<!-- powerwiki: chart type=${2:pie} groupBy=${3:System.State} -->\n:::query-table ${1:query-id}\n:::",
    asSnippet: true,
  },
  {
    label: "Work item tree from a tree query (shows a tree grid in the built-in wiki)",
    detail:
      "Draw a saved tree query as a tree; the built-in wiki shows it as a tree grid. Create the query in Boards (Queries, New query, Tree of work items) and paste its id",
    keywords: "board work items hierarchy parent child epic feature backlog diagram tree query fallback",
    insertText: "<!-- powerwiki: tree -->\n:::query-table ${1:tree-query-id}\n:::",
    asSnippet: true,
  },
  {
    label: "Insert dashboard",
    detail:
      "A grid of PowerWiki widgets, ending at the end comment; the built-in wiki shows the widgets' query tables and links",
    keywords: "dashboard grid tiles widgets board overview kpi",
    // Every widget is a comment above content the built-in wiki can read
    // (dashboardPlugin.ts, queryFallbackMarker.ts).
    insertText:
      "<!-- powerwiki: dashboard columns=${1:3} -->\n" +
      '<!-- powerwiki: tile title="${2:Open bugs}" warn=${3:5} alert=${4:10} -->\n' +
      ":::query-table ${5:query-id}\n:::\n\n" +
      "${6:Notes for the team become a text tile.}\n\n" +
      "<!-- powerwiki: chart type=pie groupBy=System.State span=2 -->\n" +
      ":::query-table ${5:query-id}\n:::\n" +
      "<!-- powerwiki: end dashboard -->",
    asSnippet: true,
  },
  {
    label: "Query tile (shows a table in the built-in wiki)",
    detail: "The number of work items a saved query returns, coloured at warn and alert thresholds; the built-in wiki shows the table",
    keywords: "board query count number kpi tile dashboard widget fallback",
    insertText:
      '<!-- powerwiki: tile title="${2:Title}" warn=${3:5} alert=${4:10} -->\n:::query-table ${1:query-id}\n:::',
    asSnippet: true,
  },
  {
    label: "Pull requests (shows a link in the built-in wiki)",
    detail: "A repository's pull requests; the built-in wiki shows the link to its pull requests page",
    keywords: "git repos repository pull requests pr review dashboard widget fallback",
    insertText:
      '<!-- powerwiki: pullrequests repo="${1:Repository}" status=${2:active} top=${3:10} -->\n' +
      "[Pull requests in ${1:Repository}](${4:https://dev.azure.com/organization/project/_git/repository/pullrequests})",
    asSnippet: true,
  },
  {
    label: "Query chart (PowerWiki only)",
    detail: "Chart an Azure Boards query; the built-in wiki shows the directive as text",
    keywords: "board query work items pie bar chart graph",
    insertText: "::: query-chart ${1:query-id} type=${2:pie} groupBy=${3:System.State} :::",
    asSnippet: true,
  },
  {
    label: "Work item tree (PowerWiki only)",
    detail: "Draw a work item and its children as a live diagram; the built-in wiki shows the directive as text",
    keywords: "board work items hierarchy parent child epic feature backlog diagram",
    insertText: "::: workitem-tree ${1:work-item-id} depth=${2:2} :::",
    asSnippet: true,
  },
];

const MERMAID_COMMANDS: readonly SlashCommand[] = MERMAID_SNIPPETS.map((snippet) => ({
  label: `Mermaid: ${snippet.label}`,
  detail: `Insert a ${snippet.label.toLowerCase()} diagram`,
  keywords: "mermaid diagram chart",
  // Plain (not a snippet) — mermaid source contains { } that snippet mode would
  // misinterpret as tab-stop placeholders.
  insertText: "```mermaid\n" + snippet.code + "\n```\n",
  asSnippet: false,
}));

export const SLASH_COMMANDS: readonly SlashCommand[] = [...BASE_COMMANDS, ...MERMAID_COMMANDS];

/**
 * Detects a slash-command trigger in the text on the current line up to the
 * cursor. Only a "/" at line start or after whitespace triggers (so "http://"
 * and paths like "a/b" don't). Returns the typed filter and the 0-based index
 * of the "/", or null when there is no active trigger.
 */
export function matchSlashTrigger(lineUpToCursor: string): { filter: string; slashIndex: number } | null {
  const match = /(?:^|\s)\/(\w*)$/.exec(lineUpToCursor);
  if (!match) {
    return null;
  }

  const filter = match[1] ?? "";
  return { filter, slashIndex: lineUpToCursor.length - filter.length - 1 };
}

let registered = false;

/** Registers the slash-command completion provider once for the Markdown language. */
export function registerSlashCommands(monaco: MonacoApi): void {
  if (registered) {
    return;
  }
  registered = true;

  monaco.editor.registerCommand(DIAGRAM_COMMAND_ID, () => diagramHandler?.());

  monaco.languages.registerCompletionItemProvider("markdown", {
    triggerCharacters: ["/"],
    provideCompletionItems(model, position) {
      const lineUpToCursor = model.getValueInRange({
        startColumn: 1,
        startLineNumber: position.lineNumber,
        endColumn: position.column,
        endLineNumber: position.lineNumber,
      });

      const trigger = matchSlashTrigger(lineUpToCursor);
      if (!trigger) {
        return { suggestions: [] };
      }

      const range = new monaco.Range(
        position.lineNumber,
        trigger.slashIndex + 1,
        position.lineNumber,
        position.column
      );

      const suggestions = SLASH_COMMANDS.map((command, index) => ({
        label: `/${command.label}`,
        detail: command.detail,
        kind: monaco.languages.CompletionItemKind.Snippet,
        insertText: command.insertText,
        insertTextRules: command.asSnippet
          ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
          : undefined,
        filterText: `/${command.label} ${command.keywords ?? ""}`,
        sortText: String(index).padStart(3, "0"),
        range,
        command: command.commandId
          ? { id: command.commandId, title: command.label }
          : undefined,
      }));

      return { suggestions };
    },
  });
}
