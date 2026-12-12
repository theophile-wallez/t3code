/* oxlint-disable t3code/no-untranslated-copy -- fork-only Pip UI, English only */
import { createContext, useContext } from "react";

import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { MarkdownExternalLinkContent } from "../chat/MarkdownExternalLink";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import { openOutside, useReferenceThread } from "../references/ReferenceCards";
import {
  CHIP_CLASS_NAME,
  COMPACT_CHIP_CLASS_NAME,
  LinearIssueChipFace,
  PullRequestChipFace,
  ReferenceChipFace,
  ReferenceHoverCard,
  pullRequestChipLabel,
} from "../references/ReferenceChips";
import { useLinearIssue, usePullRequestChip } from "../references/referenceHooks";
import { labelIsReference, parseReferenceLink } from "../references/references.logic";
import { dotSegments, type DotSegment } from "./dot.logic";

/** Pip's words as plain text, with links, and pull requests as chips that show their CI. */
/** The repo a chat's bare `#123`s belong to, from the PR links it has. */
export const DotRepoContext = createContext<string | null>(null);

export function DotText(props: { readonly text: string; readonly compact?: boolean }) {
  const compact = props.compact === true;
  const repo = useContext(DotRepoContext);
  return (
    <span className={compact ? undefined : "whitespace-pre-wrap break-words"}>
      {keyed(dotSegments(props.text, repo)).map(({ key, segment }) => (
        <DotSegmentView key={key} segment={segment} compact={compact} />
      ))}
    </span>
  );
}

function keyed(segments: ReadonlyArray<DotSegment>) {
  const seen = new Map<string, number>();
  return segments.map((segment) => {
    const base =
      segment.kind === "text" ? segment.text : segment.kind === "linear" ? segment.id : segment.url;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: `${base}:${count}`, segment };
  });
}

function DotSegmentView(props: { readonly segment: DotSegment; readonly compact: boolean }) {
  const { segment } = props;
  if (segment.kind === "text") return segment.text;
  if (segment.kind === "pr")
    return <DotPullRequestChip segment={segment} compact={props.compact} />;
  if (segment.kind === "linear") return <DotLinearChip segment={segment} compact={props.compact} />;
  if (segment.kind === "thread") return <DotThreadChip segment={segment} compact={props.compact} />;
  if (segment.kind === "context") {
    return (
      <span className="rounded-md bg-current/12 px-1.5 py-px font-medium">{segment.label}</span>
    );
  }
  const reference = parseReferenceLink(segment.url);
  const host = resolveExternalWebLinkHost(segment.url);
  if (reference?.kind === "slack" && !props.compact) {
    const chip = labelIsReference(segment.label, reference);
    return (
      <ReferenceHoverCard
        reference={reference}
        trigger={
          <a
            href={segment.url}
            onClick={(event) => {
              event.preventDefault();
              openOutside(segment.url);
            }}
            className={
              chip ? CHIP_CLASS_NAME : "font-medium text-primary underline-offset-2 hover:underline"
            }
          >
            {chip ? <ReferenceChipFace reference={reference} /> : segment.label}
          </a>
        }
      />
    );
  }
  return (
    <a
      href={segment.url}
      onClick={(event) => {
        event.preventDefault();
        openOutside(segment.url);
      }}
      className="font-medium text-primary underline-offset-2 hover:underline"
    >
      {host ? (
        <MarkdownExternalLinkContent host={host} plainText={segment.label}>
          {segment.label}
        </MarkdownExternalLinkContent>
      ) : (
        segment.label
      )}
    </a>
  );
}

/** The thread chat's own thread chip: its title and status, and a click opens it. */
function DotThreadChip(props: {
  readonly segment: Extract<DotSegment, { kind: "thread" }>;
  readonly compact: boolean;
}) {
  const thread = useReferenceThread();
  if (props.compact || thread === null) return props.segment.label ?? "thread";
  // No `threadRef`: Pip's own thread has no side panel to read it in, so it opens in the main view.
  return (
    <MarkdownThreadLink
      environmentId={thread.environmentId}
      link={props.segment.link}
      label={props.segment.label}
    />
  );
}

/** A pill in a bubble; in a one-line quote, just its ring and bold title, so nothing gets clipped. */
function DotPullRequestChip(props: {
  readonly segment: Extract<DotSegment, { kind: "pr" }>;
  readonly compact: boolean;
}) {
  const { repo, number, url } = props.segment;
  const chip = usePullRequestChip(repo, number);
  const button = (
    <button
      type="button"
      onClick={() => openOutside(url)}
      aria-label={`${pullRequestChipLabel(chip, repo, number)}. Open in the browser.`}
      className={props.compact ? COMPACT_CHIP_CLASS_NAME : CHIP_CLASS_NAME}
    >
      <PullRequestChipFace repo={repo} number={number} />
    </button>
  );
  return props.compact ? (
    button
  ) : (
    <ReferenceHoverCard reference={{ kind: "pr", repo, number, url }} trigger={button} />
  );
}

/** A Linear key Linear knows, as a chip; any other `ABC-12` stays the text it was. */
function DotLinearChip(props: {
  readonly segment: Extract<DotSegment, { kind: "linear" }>;
  readonly compact: boolean;
}) {
  const { id } = props.segment;
  const { issue } = useLinearIssue(id);
  const url = issue?.url ?? props.segment.url;
  if (!url) return id;
  const button = (
    <button
      type="button"
      onClick={() => openOutside(url)}
      aria-label={`${issue ? `${id}, ${issue.title}, ${issue.status}` : id}. Open in the browser.`}
      className={props.compact ? COMPACT_CHIP_CLASS_NAME : CHIP_CLASS_NAME}
    >
      <LinearIssueChipFace id={id} />
    </button>
  );
  return props.compact ? (
    button
  ) : (
    <ReferenceHoverCard reference={{ kind: "linear", id, url }} trigger={button} />
  );
}
