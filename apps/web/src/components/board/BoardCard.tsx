// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { ListTodoIcon, MessagesSquareIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useForkConfig } from "../forkConfig";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { LinearStatusIcon } from "../references/ReferenceIcons";
import { formatPeople, formatWaitDuration } from "../sidebar/sidebarMyPullRequests.logic";
import type { BoardCheckState } from "../../../vite/forkBoardPullRequests";
import type { BoardCard, BoardPullRequestRow } from "./board.logic";

// Fork-only: one card on the board. Everything it shows comes from the board's batched reads,
// so a column of cards costs no request of its own.

const CI_DOT: Readonly<Record<BoardCheckState, string>> = {
  success: "bg-success",
  failure: "bg-destructive",
  pending: "bg-warning",
  none: "bg-muted-foreground/40",
};
const CI_WORD: Readonly<Record<BoardCheckState, string>> = {
  success: "CI passed",
  failure: "CI failed",
  pending: "CI running",
  none: "No CI",
};

export function CiDot(props: { readonly state: BoardCheckState; readonly className?: string }) {
  return (
    <span
      role="img"
      aria-label={CI_WORD[props.state]}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        CI_DOT[props.state],
        props.className,
      )}
    />
  );
}

/** "👀 Alex · 6h", "💬 Sam", "✅ Pat", or how long the post has waited. */
export function reviewSummary(row: BoardPullRequestRow, now: number): string | null {
  const { review, post, pr } = row;
  if (pr.state === "MERGED" || pr.draft) return null;
  const waited = post ? ` · ${formatWaitDuration(now - Number(post.ts) * 1000)}` : "";
  if (review.changes.length > 0) return `💬 ${formatPeople(review.changes)}${waited}`;
  if (review.approved.length > 0) return `✅ ${formatPeople(review.approved)}`;
  if (review.reviewing.length > 0) return `👀 ${formatPeople(review.reviewing)}${waited}`;
  if (post) return `Posted ${formatWaitDuration(now - Number(post.ts) * 1000)} ago`;
  return null;
}

function PullRequestLine(props: { readonly row: BoardPullRequestRow; readonly now: number }) {
  const { row, now } = props;
  const { pr, post, review, stack } = row;
  const { config: forkConfig } = useForkConfig();
  const teamAliases = forkConfig.github.teamAliases;
  const hasReviewChannels = forkConfig.slack.reviewChannels.length > 0;
  const summary = reviewSummary(row, now);
  const notPosted = hasReviewChannels && pr.state === "OPEN" && !pr.draft && post === null;
  const lgtmMissing =
    pr.state === "OPEN" && review.verdict === "approved" && pr.lgtm.missing.length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <CiDot state={pr.state === "MERGED" ? "success" : pr.ci.state} />
        <span className="shrink-0 font-medium tabular-nums">#{pr.number}</span>
        {pr.state === "MERGED" ? (
          <span className="shrink-0 text-muted-foreground">merged</span>
        ) : pr.draft ? (
          <span className="shrink-0 text-muted-foreground">draft</span>
        ) : null}
        {stack ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            stack {stack.position}/{stack.size}
          </span>
        ) : null}
        {pr.queue ? (
          <span className="shrink-0 text-info-foreground">queue #{pr.queue.position}</span>
        ) : pr.autoMerge && pr.state === "OPEN" ? (
          <span className="shrink-0 text-info-foreground">auto-merge</span>
        ) : null}
        {summary ? <span className="min-w-0 truncate text-muted-foreground">{summary}</span> : null}
      </div>
      {notPosted ? <span className="text-warning-foreground">Not posted for review</span> : null}
      {lgtmMissing ? (
        <span className="truncate text-warning-foreground">
          lgtm: {pr.lgtm.missing.map((slug) => shortTeam(slug, teamAliases)).join(", ")} missing
        </span>
      ) : null}
    </div>
  );
}

/** Shortens a GitHub team slug for narrow cards using configured aliases when present. */
export function shortTeam(slug: string, aliases?: Readonly<Record<string, string>>): string {
  return aliases?.[slug] ?? slug.replace(/^engineering-/, "");
}

export function BoardCardView(props: {
  readonly card: BoardCard;
  readonly now: number;
  readonly onOpen: (key: string) => void;
}) {
  const { card, now } = props;
  const shownPrs = card.prs.slice(0, 3);
  return (
    <button
      type="button"
      onClick={() => props.onOpen(card.key)}
      className="flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-left shadow-xs/5 outline-none transition-colors hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {card.issue ? (
          <LinearStatusIcon status={card.issue.status} statusType={card.issue.statusType} />
        ) : card.kind === "task" ? (
          <ListTodoIcon className="size-3.5 shrink-0" />
        ) : (
          <PullRequestGlyph.pullRequest className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0 font-medium text-foreground/80">
          {card.kind === "issue"
            ? card.key.slice(6)
            : card.kind === "task"
              ? "Task"
              : card.prs[0]?.pr.repository.split("/")[1]}
        </span>
        {card.issue?.project ? <span className="truncate">{card.issue.project}</span> : null}
        {card.threads.length > 0 ? (
          <span
            className="ml-auto flex shrink-0 items-center gap-0.5"
            aria-label={`${card.threads.length} thread${card.threads.length === 1 ? "" : "s"}`}
          >
            <MessagesSquareIcon className="size-3" />
            {card.threads.length}
          </span>
        ) : null}
      </div>
      <div className="line-clamp-2 text-sm leading-snug font-medium">{card.title}</div>
      {shownPrs.length > 0 ? (
        <div className="flex flex-col gap-1 border-t pt-1.5">
          {shownPrs.map((row) => (
            <PullRequestLine key={row.pr.key} row={row} now={now} />
          ))}
          {card.prs.length > shownPrs.length ? (
            <span className="text-xs text-muted-foreground">
              +{card.prs.length - shownPrs.length} more
            </span>
          ) : null}
        </div>
      ) : null}
    </button>
  );
}
