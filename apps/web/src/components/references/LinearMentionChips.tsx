import { use } from "react";

import { useForkConfig } from "../forkConfig";
import { LinearIcon } from "../Icons";
import {
  CHIP_CLASS_NAME,
  LinearIssueChipFace,
  ON_ACCENT_CHIP_CLASS_NAME,
  ReferenceChipContext,
  ReferenceHoverCard,
} from "./ReferenceChips";
import {
  LINEAR_ISSUE_CONTEXT_KIND,
  LINEAR_PROJECT_CONTEXT_KIND,
} from "../../../vite/linearMentionsModel";
import { linearIssueFromContextId, linearProjectFromContextId } from "./linearMentionComposer";

/** A Linear project or issue mention; null for any other context kind. */
export function LinearMentionChip(props: {
  readonly kind: string;
  readonly contextId: string;
  readonly label: string;
  /** Set in sent messages, where the chip opens Linear and copies as its reference. */
  readonly copyMarkdown?: string | undefined;
}) {
  if (props.kind === LINEAR_PROJECT_CONTEXT_KIND) return <LinearProjectChip {...props} />;
  if (props.kind === LINEAR_ISSUE_CONTEXT_KIND) return <LinearIssueMentionChip {...props} />;
  return null;
}

function useChipClassName() {
  const onAccent = use(ReferenceChipContext)?.onAccent ?? false;
  return { onAccent, className: onAccent ? ON_ACCENT_CHIP_CLASS_NAME : CHIP_CLASS_NAME };
}

/** The Linear mark and the project's name, like a Linear issue pill. */
function LinearProjectChip(props: {
  readonly contextId: string;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}) {
  // The URL falls back to the configured workspace slug.
  useForkConfig();
  const { className } = useChipClassName();
  const ariaLabel = `Linear project, ${props.label}`;
  const face = (
    <>
      <LinearIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{props.label}</span>
    </>
  );
  if (props.copyMarkdown === undefined) {
    return (
      <span aria-label={ariaLabel} className={className}>
        {face}
      </span>
    );
  }
  return (
    <a
      href={linearProjectFromContextId(props.contextId).url}
      target="_blank"
      rel="noopener noreferrer"
      data-reference-chip=""
      data-markdown-copy={props.copyMarkdown}
      aria-label={ariaLabel}
      className={className}
    >
      {face}
    </a>
  );
}

/** The Linear issue pill: Linear mark, key, status and title, with its hover card once sent. */
function LinearIssueMentionChip(props: {
  readonly contextId: string;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}) {
  useForkConfig();
  const { onAccent, className } = useChipClassName();
  const { key, url } = linearIssueFromContextId(props.contextId);
  const ariaLabel = `Linear issue, ${props.label}`;
  if (props.copyMarkdown === undefined) {
    return (
      <span aria-label={ariaLabel} className={className}>
        <LinearIssueChipFace id={key} onAccent={onAccent} />
      </span>
    );
  }
  return (
    <ReferenceHoverCard
      reference={{ kind: "linear", id: key, url }}
      trigger={
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          data-reference-chip=""
          data-markdown-copy={props.copyMarkdown}
          aria-label={ariaLabel}
          className={className}
        >
          <LinearIssueChipFace id={key} onAccent={onAccent} />
        </a>
      }
    />
  );
}
