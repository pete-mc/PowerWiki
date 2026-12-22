import { useMemo } from "react";

import type { StructuredPatch } from "diff";

import { compactDiffHunks, type CompactDiffLine } from "./compactDiff";

interface CompactDiffViewProps {
  readonly patch: StructuredPatch;
  readonly label?: string;
}

/**
 * A suggestion's change as a compact unified diff in plain DOM: hunks only,
 * context lines dimmed, removed and added lines tinted, and the words that
 * changed within a line pair highlighted. No gutters, lines wrap, and the text
 * is selectable. Comment text only ever becomes React text nodes.
 */
export function CompactDiffView({ label, patch }: CompactDiffViewProps) {
  const hunks = useMemo(() => compactDiffHunks(patch), [patch]);

  return (
    <div aria-label={label} className="powerwiki-compact-diff" role="region" tabIndex={0}>
      {hunks.map((hunk, hunkIndex) => (
        <div className="powerwiki-compact-diff-hunk" key={hunkIndex}>
          {hunkIndex > 0 ? <div aria-hidden="true" className="powerwiki-compact-diff-gap">⋯</div> : null}
          {hunk.lines.map((line, lineIndex) => (
            <DiffLine key={lineIndex} line={line} />
          ))}
        </div>
      ))}
    </div>
  );
}

function DiffLine({ line }: { readonly line: CompactDiffLine }) {
  const content = line.segments.map((segment, index) =>
    segment.changed ? (
      <mark className="powerwiki-compact-diff-word" key={index}>
        {segment.text}
      </mark>
    ) : (
      segment.text
    )
  );
  const className = `powerwiki-compact-diff-line is-${line.kind}`;
  // <del> and <ins> tell assistive technology what the tint shows.
  if (line.kind === "removed") {
    return <del className={className}>{content}</del>;
  }
  if (line.kind === "added") {
    return <ins className={className}>{content}</ins>;
  }
  return <div className={className}>{content}</div>;
}
