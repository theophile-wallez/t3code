// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  GitBranchIcon,
  LayersIcon,
  RotateCwIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { chipTitle } from "../dot/dot.logic";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  buildPullRequestBatchPlan,
  extractPullRequests,
  isPullRequestBatch,
  type PullRequestBatchRow,
  type PullRequestBatchSection,
  type PullRequestBatchSummary,
} from "./pullRequestBatch.logic";
import { PullRequestRowMediaPill } from "./PullRequestVisualCard";
import { openOutside, useReferenceImageExpand } from "./ReferenceCards";
import { pullRequestChipLabel, ReferenceHoverCard } from "./ReferenceChips";
import { ApprovalFill, CheckRing } from "./ReferenceIcons";
import {
  pullRequestReview,
  refreshPullRequest,
  usePullRequestChips,
  type PullRequestChipData,
} from "./referenceHooks";

export type PullRequestBatchVariant = "markdown" | "bubble";

/** Structured PR batch / stack card rendered under messages that reference multiple PRs. */
export function PullRequestRollup(props: {
  readonly text: string;
  readonly repo?: string | null | undefined;
  readonly variant?: PullRequestBatchVariant | undefined;
  readonly className?: string | undefined;
}) {
  const defaultRepo = props.repo ?? null;
  if (!isPullRequestBatch(props.text, defaultRepo)) return null;
  return (
    <PullRequestBatchCardInner
      text={props.text}
      defaultRepo={defaultRepo}
      variant={props.variant ?? "markdown"}
      className={props.className}
    />
  );
}

export const PullRequestBatchCard = PullRequestRollup;

function PullRequestBatchCardInner(props: {
  readonly text: string;
  readonly defaultRepo: string | null;
  readonly variant: PullRequestBatchVariant;
  readonly className: string | undefined;
}) {
  const pullRequests = extractPullRequests(props.text, props.defaultRepo);
  const entries = usePullRequestChips(pullRequests);
  const chipsByKey = new Map<string, PullRequestChipData | null>(
    pullRequests.map((pr, index) => [pr.key, entries[index]?.chip ?? null]),
  );
  const loadedByKey = new Map<string, boolean>(
    pullRequests.map((pr, index) => [pr.key, entries[index]?.loaded ?? false]),
  );
  const plan = buildPullRequestBatchPlan(props.text, chipsByKey, props.defaultRepo, loadedByKey);
  const [open, setOpen] = useState(plan.defaultOpen);
  const isBubble = props.variant === "bubble";

  return (
    <div
      data-pr-batch-card=""
      data-pr-batch-variant={props.variant}
      className={cn(
        "w-full min-w-0 overflow-hidden text-foreground",
        isBubble
          ? "rounded-2xl border border-border/60 bg-background/80 dark:bg-card/85"
          : "max-w-2xl rounded-xl border border-border/70 bg-card/60 shadow-xs",
        props.className,
      )}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger
          aria-label={summaryAriaLabel(plan.summary)}
          className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {plan.hasStack ? (
            <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <PullRequestGlyph.pullRequest
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
            {plan.summary.total} PR{plan.summary.total === 1 ? "" : "s"}
          </span>
          {!open && plan.singleStackBase ? (
            <span
              data-pr-batch-header-base={plan.singleStackBase}
              className="hidden max-w-32 shrink-0 truncate font-mono text-2xs text-muted-foreground sm:inline"
            >
              ↳ {plan.singleStackBase}
            </span>
          ) : null}
          <SummaryPills summary={plan.summary} className="min-w-0 flex-1" />
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              !open && "-rotate-90",
            )}
          />
        </CollapsibleTrigger>

        <CollapsiblePanel>
          <div className="max-h-80 overflow-y-auto overscroll-contain border-t border-border/60">
            {plan.sections.map((section, index) => (
              <BatchSectionView
                key={section.id}
                section={section}
                first={index === 0}
                multiRepo={plan.multiRepo}
              />
            ))}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function BatchSectionView(props: {
  readonly section: PullRequestBatchSection;
  readonly first: boolean;
  readonly multiRepo: boolean;
}) {
  const { section } = props;
  const [open, setOpen] = useState(section.defaultOpen);

  if (section.label === null) {
    return (
      <div className={cn(!props.first && "border-t border-border/60")}>
        <BatchRowList
          rows={section.rows}
          baseBranch={section.baseBranch}
          multiRepo={props.multiRepo}
        />
      </div>
    );
  }

  return (
    <div className={cn(!props.first && "border-t border-border/60")}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger
          aria-label={`${section.label}, ${summaryAriaLabel(section.summary)}`}
          className="flex w-full min-w-0 items-center gap-1.5 bg-muted/30 px-3 py-1.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              !open && "-rotate-90",
            )}
          />
          <span className="shrink-0 truncate text-2xs font-semibold tracking-tight text-foreground/85">
            {section.label}
          </span>
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
            · {section.summary.total}
          </span>
          {!open && section.baseBranch ? (
            <span
              data-pr-section-header-base={section.baseBranch}
              className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground/80 sm:inline"
            >
              ↳ {section.baseBranch}
            </span>
          ) : null}
          <CompactSectionDots summary={section.summary} />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="border-t border-border/40">
            <BatchRowList
              rows={section.rows}
              baseBranch={section.baseBranch}
              multiRepo={props.multiRepo}
            />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function BatchRowList(props: {
  readonly rows: ReadonlyArray<PullRequestBatchRow>;
  readonly baseBranch: string | null;
  readonly multiRepo: boolean;
}) {
  const showBaseRow =
    props.baseBranch !== null && props.rows.length > 0 && props.rows[0]?.inStack === true;
  return (
    <div className="py-0.5">
      {showBaseRow && props.baseBranch ? (
        <StackBaseBranchRow baseBranch={props.baseBranch} />
      ) : null}
      <div role="list">
        {props.rows.map((row, index) => (
          <BatchPullRequestRowView
            key={row.pr.key}
            row={row}
            showUpArrow={row.inStack && (row.railTop || (index === 0 && showBaseRow))}
            showDivider={index > 0 && !row.railTop}
            multiRepo={props.multiRepo}
          />
        ))}
      </div>
    </div>
  );
}

function StackBaseBranchRow(props: { readonly baseBranch: string }) {
  return (
    <div
      data-pr-stack-base={props.baseBranch}
      aria-label={`Base branch ${props.baseBranch}`}
      className="flex min-h-7 w-full min-w-0 items-center gap-2 px-3 py-1 text-left text-xs text-muted-foreground"
    >
      <span aria-hidden className="flex w-4 shrink-0 items-center justify-center">
        <GitBranchIcon className="size-3 shrink-0 text-muted-foreground/75" />
      </span>
      <span className="min-w-0 truncate font-mono text-2xs font-medium text-muted-foreground">
        {props.baseBranch}
      </span>
    </div>
  );
}

function StackUpArrow() {
  return (
    <svg
      aria-hidden
      data-pr-stack-arrow=""
      viewBox="0 0 9 16"
      className="pointer-events-none absolute top-0 left-1/2 z-10 h-4 w-2.25 -translate-x-1/2 -translate-y-1/2 text-muted-foreground/70"
    >
      <path
        d="M4.5 13.5V2.5M2 5 4.5 2.5 7 5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BatchPullRequestRowView(props: {
  readonly row: PullRequestBatchRow;
  readonly showUpArrow: boolean;
  readonly showDivider: boolean;
  readonly multiRepo: boolean;
}) {
  const { row } = props;
  const { pr, chip } = row;
  const onImageExpand = useReferenceImageExpand();
  const isClosedOrMerged = chip?.state === "MERGED" || chip?.state === "CLOSED";
  const isOpen = chip?.state === "OPEN";
  const review = pullRequestReview(chip);
  const shortRepo = props.multiRepo ? (pr.repo.split("/").at(-1) ?? pr.repo) : null;
  const title = chip?.title
    ? chipTitle(chip.title)
    : chip
      ? `#${pr.number}`
      : row.unavailable
        ? "Could not load PR details"
        : "Loading…";

  const trigger = (
    <a
      role={row.unavailable ? undefined : "listitem"}
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      data-pr-batch-row={pr.key}
      aria-label={`${pullRequestChipLabel(chip, pr.repo, pr.number)}. Open on GitHub.`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openOutside(pr.url);
      }}
      className={cn(
        "group/pr-row flex min-h-8 w-full min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-xs no-underline transition-colors hover:bg-accent/50 hover:no-underline focus-visible:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        !row.unavailable && props.showDivider && "border-t border-border/35",
      )}
    >
      {row.inStack ? (
        <span
          aria-hidden
          className="relative -my-1.5 flex w-4 shrink-0 self-stretch items-center justify-center"
          style={row.forkDepth > 0 ? { marginLeft: row.forkDepth * 12 } : undefined}
        >
          {props.showUpArrow ? <StackUpArrow /> : null}
          <CheckRing chip={chip} />
        </span>
      ) : (
        <span aria-hidden className="flex w-4 shrink-0 items-center justify-center">
          <CheckRing chip={chip} />
        </span>
      )}

      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
        {shortRepo ? `${shortRepo}#${pr.number}` : `#${pr.number}`}
      </span>

      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          chip === null
            ? "font-normal text-muted-foreground/70"
            : isClosedOrMerged
              ? "font-normal text-muted-foreground"
              : "font-medium text-foreground/92 group-hover/pr-row:text-foreground",
        )}
      >
        {title}
      </span>

      {chip ? (
        <span className="flex shrink-0 items-center gap-1">
          <PullRequestRowMediaPill
            repo={pr.repo}
            number={pr.number}
            url={pr.url}
            onImageExpand={onImageExpand}
          />
          {chip.state === "MERGED" ? (
            <StatusPill
              // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
              className="bg-violet-500/12 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300"
            >
              Merged
            </StatusPill>
          ) : chip.state === "CLOSED" ? (
            <StatusPill className="bg-muted text-muted-foreground">Closed</StatusPill>
          ) : null}

          {isOpen && chip.draft ? (
            <StatusPill className="border border-border/70 bg-muted/40 text-muted-foreground">
              Draft
            </StatusPill>
          ) : null}

          {isOpen && chip.queuePosition ? (
            <StatusPill className="bg-info/10 text-info-foreground dark:bg-info/18">
              Queue #{chip.queuePosition}
            </StatusPill>
          ) : null}

          {isOpen && chip.mergeable === "CONFLICTING" ? (
            <StatusPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
              <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
              Conflict
            </StatusPill>
          ) : null}

          {review?.kind === "approved" ? (
            <StatusPill className="bg-success/10 text-success-foreground dark:bg-success/18">
              <CheckIcon aria-hidden className="size-2.5 shrink-0" />
              Approved
            </StatusPill>
          ) : review?.kind === "partial" ? (
            <StatusPill
              className="relative overflow-hidden bg-muted/70 tabular-nums text-success-foreground"
              tooltip={review.hint}
            >
              <ApprovalFill met={review.met} total={review.total} />
              <span className="relative">
                {review.met}/{review.total} approved
              </span>
            </StatusPill>
          ) : review?.kind === "changes" ? (
            <StatusPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
              Changes
            </StatusPill>
          ) : review?.kind === "review" && !chip?.draft && chip?.mergeable !== "CONFLICTING" ? (
            <StatusPill
              className="bg-muted/70 text-muted-foreground"
              tooltip={review.hint ?? undefined}
            >
              Review
            </StatusPill>
          ) : null}

          {isOpen && chip.checks.total > 0 ? <ChecksCounter checks={chip.checks} /> : null}
        </span>
      ) : null}
    </a>
  );

  const card = (
    <ReferenceHoverCard
      reference={{ kind: "pr", repo: pr.repo, number: pr.number, url: pr.url }}
      trigger={trigger}
    />
  );

  if (!row.unavailable) return card;

  return (
    <div
      role="listitem"
      className={cn("flex min-w-0 items-center", props.showDivider && "border-t border-border/35")}
    >
      {card}
      <button
        type="button"
        onClick={() => refreshPullRequest(pr.repo, pr.number)}
        aria-label={`Retry loading #${pr.number}`}
        className="me-2 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 text-3xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <RotateCwIcon aria-hidden className="size-2.5" />
        Retry
      </button>
    </div>
  );
}

function ChecksCounter(props: { readonly checks: PullRequestChipData["checks"] }) {
  const { total, done, failed } = props.checks;
  if (failed > 0) {
    return (
      <StatusPill className="bg-destructive/10 font-mono tabular-nums text-destructive-foreground dark:bg-destructive/18">
        {failed} failed
      </StatusPill>
    );
  }
  if (done < total) {
    return (
      <span className="min-w-9 text-right font-mono text-2xs tabular-nums text-warning-foreground">
        {done}/{total}
      </span>
    );
  }
  return (
    <span className="min-w-9 text-right font-mono text-2xs tabular-nums text-success-foreground/85">
      {total}/{total}
    </span>
  );
}

function StatusPill(props: {
  readonly className: string;
  readonly tooltip?: string | undefined;
  readonly children: React.ReactNode;
}) {
  const pill = (
    <span
      className={cn(
        "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full px-1.5 text-3xs leading-none font-medium whitespace-nowrap",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
  return props.tooltip ? <SharedTooltipTrigger label={props.tooltip} render={pill} /> : pill;
}

function SummaryPills(props: {
  readonly summary: PullRequestBatchSummary;
  readonly className?: string;
}) {
  const { summary } = props;
  const resolved = summary.total - summary.loading - summary.unavailable;
  if (resolved === 0) {
    return (
      <span className={cn("text-2xs text-muted-foreground", props.className)}>
        {summary.loading > 0 ? "Loading…" : "Unavailable"}
      </span>
    );
  }
  return (
    <span className={cn("flex flex-wrap items-center gap-1", props.className)}>
      {summary.failing > 0 ? (
        <AggregatePill
          dotClassName="bg-destructive"
          className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18"
        >
          {summary.failing} failing
        </AggregatePill>
      ) : null}
      {summary.running > 0 ? (
        <AggregatePill
          dotClassName="bg-warning"
          className="bg-warning/10 text-warning-foreground dark:bg-warning/18"
        >
          {summary.running} running
        </AggregatePill>
      ) : null}
      {summary.passed > 0 ? (
        <AggregatePill
          dotClassName="bg-success"
          className="bg-success/10 text-success-foreground dark:bg-success/18"
        >
          {summary.passed} green
        </AggregatePill>
      ) : null}
      {summary.merged > 0 ? (
        <AggregatePill
          // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
          dotClassName="bg-violet-600 dark:bg-violet-300/90"
          // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
          className="bg-violet-500/12 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300"
        >
          {summary.merged} merged
        </AggregatePill>
      ) : null}
      {summary.closed > 0 ? (
        <AggregatePill
          dotClassName="bg-muted-foreground"
          className="bg-muted text-muted-foreground"
        >
          {summary.closed} closed
        </AggregatePill>
      ) : null}
      {summary.conflicts > 0 ? (
        <StatusPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
          <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
          {summary.conflicts} {summary.conflicts === 1 ? "conflict" : "conflicts"}
        </StatusPill>
      ) : null}
      {summary.changesRequested > 0 ? (
        <StatusPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
          {summary.changesRequested} changes requested
        </StatusPill>
      ) : null}
      {summary.approved > 0 ? (
        <StatusPill className="bg-success/10 text-success-foreground dark:bg-success/18">
          <CheckIcon aria-hidden className="size-2.5 shrink-0" />
          {summary.approved} approved
        </StatusPill>
      ) : null}
      {summary.unavailable > 0 ? (
        <StatusPill className="bg-muted text-muted-foreground">
          {summary.unavailable} unavailable
        </StatusPill>
      ) : null}
    </span>
  );
}

function AggregatePill(props: {
  readonly dotClassName: string;
  readonly className: string;
  readonly children: React.ReactNode;
}) {
  return (
    <StatusPill className={cn("tabular-nums", props.className)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", props.dotClassName)} />
      {props.children}
    </StatusPill>
  );
}

function CompactSectionDots(props: { readonly summary: PullRequestBatchSummary }) {
  const { summary } = props;
  if (summary.loading === summary.total) return null;
  return (
    <span className="ms-auto flex shrink-0 items-center gap-2 text-2xs tabular-nums text-muted-foreground">
      {summary.failing > 0 ? (
        <span className="inline-flex items-center gap-1 text-destructive-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-destructive" />
          {summary.failing}
        </span>
      ) : null}
      {summary.running > 0 ? (
        <span className="inline-flex items-center gap-1 text-warning-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          {summary.running}
        </span>
      ) : null}
      {summary.passed > 0 ? (
        <span className="inline-flex items-center gap-1 text-success-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-success" />
          {summary.passed}
        </span>
      ) : null}
      {summary.merged > 0 ? (
        <span
          // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
          className="inline-flex items-center gap-1 text-violet-700 dark:text-violet-300"
        >
          <span
            aria-hidden
            // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
            className="size-1.5 rounded-full bg-violet-600 dark:bg-violet-300/90"
          />
          {summary.merged}
        </span>
      ) : null}
      {summary.approved > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-success-foreground">
          <CheckIcon aria-hidden className="size-2.5" />
          {summary.approved}
        </span>
      ) : null}
    </span>
  );
}

function summaryAriaLabel(summary: PullRequestBatchSummary) {
  const parts: Array<string> = [];
  if (summary.failing > 0) parts.push(`${summary.failing} failing`);
  if (summary.running > 0) parts.push(`${summary.running} running`);
  if (summary.passed > 0) parts.push(`${summary.passed} green`);
  if (summary.merged > 0) parts.push(`${summary.merged} merged`);
  if (summary.closed > 0) parts.push(`${summary.closed} closed`);
  if (summary.conflicts > 0) parts.push(`${summary.conflicts} conflicts`);
  if (summary.changesRequested > 0) parts.push(`${summary.changesRequested} changes requested`);
  if (summary.approved > 0) parts.push(`${summary.approved} approved`);
  const count = `${summary.total} pull request${summary.total === 1 ? "" : "s"}`;
  return parts.length > 0 ? `${count}: ${parts.join(", ")}` : count;
}
