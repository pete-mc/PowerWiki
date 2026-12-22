import { useState, type ReactNode } from "react";

import { copyToClipboard } from "../../../rendering/clipboard";
import {
  ASSISTANT_SETUPS,
  DRAWIO_DOWNLOAD_URL,
  MCP_README_URL,
  NODE_DOWNLOAD_URL,
  authAddCommand,
  examplePrompts,
  type AiSetupTarget,
} from "./aiSetupContent";

interface WikiAiSetupPageProps {
  readonly target: AiSetupTarget;
  /** Opens a link outside PowerWiki (the hub's new tab, VS Code's browser). */
  readonly onOpenExternal: (url: string) => void;
  /** Returns to the page that was open. */
  readonly onClose: () => void;
}

/**
 * How to use this wiki from an AI assistant: install the PowerWiki MCP server,
 * connect this organization, add the server and the skills to the assistant,
 * and what to ask it. Shown in the content area, like search results, so the
 * tree stays where it was and Back returns to the page.
 */
export function WikiAiSetupPage({ target, onOpenExternal, onClose }: WikiAiSetupPageProps) {
  return (
    <section aria-labelledby="powerwiki-ai-setup-title" className="powerwiki-ai-setup">
      <div className="powerwiki-ai-setup-top">
        <button className="powerwiki-ai-setup-back" onClick={onClose} type="button">
          ← Back to the page
        </button>
      </div>

      <h2 id="powerwiki-ai-setup-title">Use this wiki with AI assistants</h2>
      <p>
        The PowerWiki MCP server lets Claude, OpenAI Codex, GitHub Copilot, Cursor and other assistants read,
        search and safely edit this wiki. It runs on your own computer with your own sign-in: there is no
        PowerWiki service in between, and pages stay ordinary Markdown in the wiki&apos;s repository. It refuses to
        save over someone else&apos;s change, keeps links working when pages move, and checks diagrams before saving
        them.
      </p>

      <h3>1. Install Node.js</h3>
      <p>
        The server needs Node.js 20.11 or later.{" "}
        <ExternalLink onOpenExternal={onOpenExternal} url={NODE_DOWNLOAD_URL}>
          Download Node.js
        </ExternalLink>{" "}
        if <code>node --version</code> does not show it.
      </p>

      <h3>2. Connect this organization</h3>
      <p>Run this once in a terminal. It asks for a personal access token and keeps it in your system&apos;s keychain.</p>
      <CodeBlock code={authAddCommand(target)} label="Connect command" />
      <p className="powerwiki-ai-setup-note">
        Create the token for this organization only, with <strong>Wiki (read &amp; write)</strong> and{" "}
        <strong>Code (read)</strong>. If your organization blocks tokens, add <code>--type azcli</code> after{" "}
        <code>az login</code> instead. Run the command again with another organization&apos;s address to add it too.
      </p>

      <h3>3. Add PowerWiki to your assistant</h3>
      {ASSISTANT_SETUPS.map((setup) => (
        <div className="powerwiki-ai-setup-assistant" key={setup.id}>
          <h4>{setup.name}</h4>
          <p>{setup.where}</p>
          <CodeBlock code={setup.code} label={`${setup.name} setup`} />
          {setup.note ? (
            <>
              <p className="powerwiki-ai-setup-note">{setup.note.text}</p>
              <CodeBlock code={setup.note.command} label={`${setup.name} on Windows`} />
            </>
          ) : null}
        </div>
      ))}
      <p className="powerwiki-ai-setup-note">
        Restart the assistant afterwards. Assistants that only run in a web browser (claude.ai, ChatGPT on the web)
        cannot start a server on your computer: use their desktop or command-line apps.
      </p>

      <h3>4. Add the skills (optional)</h3>
      <p>
        Skills teach the assistant this wiki&apos;s conventions: where pages go, links and attachments, Mermaid the
        built-in wiki also renders, and how to reorganise without breaking links. The Claude Code and Codex steps
        above install them; for both at once:
      </p>
      <CodeBlock code="npx -y powerwiki-mcp install-skills --for all" label="Skills command" />

      <h3>Try it</h3>
      <p>Ask your assistant, for example:</p>
      <ul className="powerwiki-ai-setup-prompts">
        {examplePrompts(target).map((prompt) => (
          <li key={prompt}>
            <CodeBlock code={prompt} label="Example request" wrap />
          </li>
        ))}
      </ul>
      <p className="powerwiki-ai-setup-note">
        You can paste any wiki link, from PowerWiki or the built-in wiki. The assistant asks before it changes
        anything.
      </p>

      <h3>Diagrams and exports</h3>
      <p>
        Mermaid previews and Word or PDF exports use Edge or Chrome on your computer. Creating draw.io diagrams needs
        the free{" "}
        <ExternalLink onOpenExternal={onOpenExternal} url={DRAWIO_DOWNLOAD_URL}>
          draw.io desktop app
        </ExternalLink>
        ; if it is missing, the assistant tells you how to install it.
      </p>

      <p>
        <ExternalLink onOpenExternal={onOpenExternal} url={MCP_README_URL}>
          Full instructions and the list of tools
        </ExternalLink>
      </p>
    </section>
  );
}

/** A command or snippet with a Copy button. Commands scroll rather than wrap, so a line break never lands inside one. */
function CodeBlock({ code, label, wrap = false }: { readonly code: string; readonly label: string; readonly wrap?: boolean }) {
  const [copied, setCopied] = useState<boolean>();

  return (
    <div className={wrap ? "powerwiki-ai-setup-code powerwiki-ai-setup-code-wrap" : "powerwiki-ai-setup-code"}>
      <pre aria-label={label}>
        <code>{code}</code>
      </pre>
      <button
        aria-label={`Copy: ${label}`}
        className="powerwiki-ai-setup-copy"
        onClick={() => {
          void copyToClipboard(code).then(setCopied);
        }}
        type="button"
      >
        {copied === true ? "Copied" : copied === false ? "Copy failed" : "Copy"}
      </button>
    </div>
  );
}

function ExternalLink({
  children,
  onOpenExternal,
  url,
}: {
  readonly children: ReactNode;
  readonly onOpenExternal: (url: string) => void;
  readonly url: string;
}) {
  return (
    <a
      href={url}
      onClick={(event) => {
        // Through the host: a plain link resolves against the extension's
        // iframe or does nothing in a VS Code webview.
        event.preventDefault();
        onOpenExternal(url);
      }}
      rel="noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}
