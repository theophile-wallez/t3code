// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useState, type ReactElement } from "react";

import { cn } from "../../lib/utils";
import { chipTitle } from "../dot/dot.logic";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import {
  LinearCardBody,
  PullRequestCardBody,
  SlackCardBody,
  useReferenceThread,
  type ReferenceThread,
} from "./ReferenceCards";
import {
  useLinearIssue,
  usePullRequestChip,
  useSlackMessage,
  type PullRequestChipData,
} from "./referenceHooks";
import { CheckRing, LinearStatusIcon } from "./ReferenceIcons";
import type { ReferenceLink } from "./references.logic";

// Fork-only: GitHub pull requests, Linear issues and Slack messages as live chips with a hover
// card, shared by Pip and the thread chat.

export const CHIP_CLASS_NAME =
  "mx-0.5 inline-flex h-4.5 max-w-[min(16rem,calc(100vw-3rem))] items-center gap-1 rounded-full bg-background/70 pr-2 pl-1 align-middle text-xs font-medium text-foreground no-underline ring-1 ring-foreground/10 transition-colors hover:bg-background hover:no-underline hover:ring-foreground/25";
export const ON_ACCENT_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex h-4.5 max-w-[min(16rem,calc(100vw-3rem))] items-center gap-1 rounded-full bg-primary-foreground/15 pr-2 pl-1 align-middle text-xs font-medium text-primary-foreground no-underline ring-1 ring-primary-foreground/25 transition-colors hover:bg-primary-foreground/25 hover:no-underline hover:ring-primary-foreground/40";
export const MICRO_PR_CHIP_CLASS_NAME =
  "mx-px inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full bg-background/70 pr-1.5 pl-1 align-middle font-mono text-2xs font-medium tabular-nums text-foreground no-underline ring-1 ring-foreground/10 transition-colors hover:bg-background hover:no-underline hover:ring-foreground/25";
export const ON_ACCENT_MICRO_PR_CHIP_CLASS_NAME =
  "mx-px inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full bg-primary-foreground/15 pr-1.5 pl-1 align-middle font-mono text-2xs font-medium tabular-nums text-primary-foreground no-underline ring-1 ring-primary-foreground/25 transition-colors hover:bg-primary-foreground/25 hover:no-underline hover:ring-primary-foreground/40";
export const ON_ACCENT_THREAD_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex h-4.5 max-w-[min(16rem,calc(100vw-3rem))] items-center rounded-full bg-primary-foreground/15 px-2 align-middle text-xs font-medium text-primary-foreground ring-1 ring-primary-foreground/25 transition-colors hover:bg-primary-foreground/25 hover:ring-primary-foreground/40 [--context-chip-message-ink:currentColor]";
export const ON_ACCENT_SKILL_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex h-4.5 max-w-[min(16rem,calc(100vw-3rem))] items-center rounded-full bg-primary-foreground/15 pr-2 pl-1.5 align-middle text-xs font-medium text-primary-foreground ring-1 ring-primary-foreground/25 transition-colors hover:bg-primary-foreground/25 hover:ring-primary-foreground/40 [--context-chip-message-ink:currentColor]";
export const COMPACT_CHIP_CLASS_NAME =
  "inline-flex max-w-[min(16rem,calc(100vw-3rem))] items-center gap-1 align-bottom font-semibold text-foreground hover:underline";

export function PullRequestChipFace(props: {
  readonly repo: string;
  readonly number: number;
  readonly onAccent?: boolean | undefined;
}) {
  const chip = usePullRequestChip(props.repo, props.number);
  return (
    <>
      <CheckRing chip={chip} onAccent={props.onAccent} />
      <span className="truncate">{chip?.title ? chipTitle(chip.title) : `#${props.number}`}</span>
    </>
  );
}

/** Compact inline `#123` pill used in prose when a PR batch card below shows the full titles. */
export function PullRequestMicroChipFace(props: {
  readonly repo: string;
  readonly number: number;
  readonly onAccent?: boolean | undefined;
}) {
  const chip = usePullRequestChip(props.repo, props.number);
  return (
    <>
      <CheckRing chip={chip} onAccent={props.onAccent} />
      <span>#{props.number}</span>
    </>
  );
}

export function LinearIssueChipFace(props: {
  readonly id: string;
  readonly onAccent?: boolean | undefined;
}) {
  const { issue } = useLinearIssue(props.id);
  return (
    <>
      {issue ? (
        <LinearStatusIcon
          status={issue.status}
          statusType={issue.statusType}
          onAccent={props.onAccent}
        />
      ) : null}
      <span className="shrink-0">{props.id}</span>
      {issue ? (
        <span
          className={
            props.onAccent
              ? "truncate font-normal text-primary-foreground/75"
              : "truncate font-normal text-muted-foreground"
          }
        >
          {issue.title}
        </span>
      ) : null}
    </>
  );
}

export function SlackMessageChipFace(props: {
  readonly channel: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly onAccent?: boolean | undefined;
}) {
  const { message } = useSlackMessage(props.channel, props.ts, props.threadTs);
  return (
    <>
      <SlackGlyph onAccent={props.onAccent} />
      <span className="shrink-0">{message?.channel || "Slack"}</span>
      {message ? (
        <span
          className={
            props.onAccent
              ? "truncate font-normal text-primary-foreground/75"
              : "truncate font-normal text-muted-foreground"
          }
        >
          {message.author}: {message.text}
        </span>
      ) : null}
    </>
  );
}

export function SlackGlyph(props: {
  readonly onAccent?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={cn(
        "size-3 shrink-0",
        props.onAccent ? "text-primary-foreground/85" : "text-muted-foreground",
        props.className,
      )}
    >
      <path
        fill="currentColor"
        d="M3.4 10.1a1.7 1.7 0 1 1-1.7-1.7h1.7v1.7Zm.8 0a1.7 1.7 0 1 1 3.4 0v4.2a1.7 1.7 0 1 1-3.4 0v-4.2ZM5.9 3.4a1.7 1.7 0 1 1 1.7-1.7v1.7H5.9Zm0 .8a1.7 1.7 0 1 1 0 3.4H1.7a1.7 1.7 0 1 1 0-3.4h4.2Zm6.7 1.7a1.7 1.7 0 1 1 1.7 1.7h-1.7V5.9Zm-.8 0a1.7 1.7 0 1 1-3.4 0V1.7a1.7 1.7 0 1 1 3.4 0v4.2Zm-1.7 6.7a1.7 1.7 0 1 1-1.7 1.7v-1.7h1.7Zm0-.8a1.7 1.7 0 1 1 0-3.4h4.2a1.7 1.7 0 1 1 0 3.4h-4.2Z"
      />
    </svg>
  );
}

export function pullRequestChipLabel(
  chip: PullRequestChipData | null,
  repo: string,
  number: number,
) {
  const title = chip?.title ? chipTitle(chip.title) : `#${number}`;
  return `${title}, ${repo}#${number}, ${chipStatus(chip)}`;
}

function chipStatus(chip: PullRequestChipData | null) {
  if (!chip) return "loading";
  if (chip.state === "MERGED") return "merged";
  if (chip.state === "CLOSED") return "closed";
  const { total, done, failed } = chip.checks;
  if (failed > 0) return `${failed} failing check${failed === 1 ? "" : "s"}`;
  if (total === 0) return chip.draft ? "draft" : "no checks";
  return done === total ? "checks passed" : `${done} of ${total} checks done`;
}

const HOVER_DELAY_MS = 350;
const HOVER_CLOSE_DELAY_MS = 120;

export function ReferenceChipFace(props: {
  readonly reference: ReferenceLink;
  readonly onAccent?: boolean | undefined;
}) {
  const { reference, onAccent } = props;
  if (reference.kind === "pr")
    return (
      <PullRequestChipFace repo={reference.repo} number={reference.number} onAccent={onAccent} />
    );
  if (reference.kind === "linear")
    return <LinearIssueChipFace id={reference.id} onAccent={onAccent} />;
  return (
    <SlackMessageChipFace
      channel={reference.channel}
      ts={reference.ts}
      threadTs={reference.threadTs}
      onAccent={onAccent}
    />
  );
}

/** The hover card for a reference; it opens on hover and focus, never on click.
 * `thread` overrides the one from ReferenceThreadContext. */
export function ReferenceHoverCard(props: {
  readonly reference: ReferenceLink;
  readonly trigger: ReactElement;
  readonly thread?: ReferenceThread | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const fromContext = useReferenceThread();
  return (
    <PreviewCard open={open} onOpenChange={setOpen}>
      <PreviewCardTrigger
        render={props.trigger}
        delay={HOVER_DELAY_MS}
        closeDelay={HOVER_CLOSE_DELAY_MS}
      />
      {open ? (
        <PreviewCardPopup align="center" className="w-80 max-w-[calc(100vw-2rem)]">
          <ReferenceCardBody reference={props.reference} thread={props.thread ?? fromContext} />
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

function ReferenceCardBody(props: {
  readonly reference: ReferenceLink;
  readonly thread: ReferenceThread | null;
}) {
  const { reference, thread } = props;
  if (reference.kind === "pr")
    return (
      <PullRequestCardBody
        repo={reference.repo}
        number={reference.number}
        url={reference.url}
        thread={thread}
      />
    );
  if (reference.kind === "linear") return <LinearCardBody id={reference.id} thread={thread} />;
  return (
    <SlackCardBody
      channel={reference.channel}
      ts={reference.ts}
      threadTs={reference.threadTs}
      url={reference.url}
    />
  );
}

/** A Linear key the chat autolinked: a chip once Linear knows it, else the text it was. */
export function LinearIssueAutolink(props: {
  readonly id: string;
  readonly thread?: ReferenceThread | null | undefined;
}) {
  const { issue } = useLinearIssue(props.id);
  if (!issue) return props.id;
  return (
    <ReferenceHoverCard
      reference={{ kind: "linear", id: props.id, url: issue.url }}
      thread={props.thread}
      trigger={
        <a
          href={issue.url}
          target="_blank"
          rel="noopener noreferrer"
          data-reference-chip=""
          data-markdown-copy={props.id}
          aria-label={`${props.id}, ${issue.title}, ${issue.status}`}
          className={CHIP_CLASS_NAME}
        >
          <LinearIssueChipFace id={props.id} />
        </a>
      }
    />
  );
}
