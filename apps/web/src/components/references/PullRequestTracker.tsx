// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ThreadPullRequestLink } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useId, useState, type MouseEvent } from "react";

import { useForkFeature } from "~/forkFeatures/forkFeatureStore";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useBuildkiteBuild } from "./BuildkiteBuildStatus";
import { parseBuildkiteBuildUrl } from "./buildkiteBuild.logic";
import {
  pullRequestTracker,
  trackedPullRequests,
  trackerAttention,
  trackerStage,
  trackerSummary,
  type TrackedPullRequest,
  type TrackerStep,
  type TrackerTone,
} from "./pullRequestTracker.logic";
import { openOutside } from "./ReferenceCards";
import { usePullRequestChips, usePullRequestChipState } from "./referenceHooks";

// Fork-only: a PR's way from draft to merged, advancing live. Pinned in threads that own PRs
// (full) and in Pip's chat for the PRs it waits on (compact). Reads the same `/__fork/dot-pr.json`
// poll as the chat's PR chips, and the Buildkite build behind its checks while CI moves.

const TONE_TEXT: Record<TrackerTone, string> = {
  running: "text-warning-foreground",
  failed: "text-destructive-foreground",
  waiting: "text-muted-foreground",
  done: "text-success-foreground",
};

const TONE_DOT: Record<TrackerTone, string> = {
  running: "bg-warning",
  failed: "bg-destructive",
  waiting: "bg-info",
  done: "bg-success",
};

/** Follows a link without the chat's own link handling, like the Buildkite status beside builds. */
function follow(url: string) {
  return (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    openOutside(url);
  };
}

function mergedTime(iso: string | null) {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(
    undefined,
    today ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" },
  );
}

/**
 * Text that keeps the characters it shares with what it said before and fades only the part that
 * changed, in the style of Torph. Reduced motion swaps it at once.
 */
function MorphText(props: { readonly text: string; readonly className?: string }) {
  const [shown, setShown] = useState<{ readonly text: string; readonly previous: string | null }>({
    text: props.text,
    previous: null,
  });
  if (shown.text !== props.text) setShown({ text: props.text, previous: shown.text });
  const { text, previous } = shown;
  if (previous === null) return <span className={props.className}>{text}</span>;
  let start = 0;
  while (start < text.length && start < previous.length && text[start] === previous[start]) {
    start += 1;
  }
  let end = 0;
  while (
    end < text.length - start &&
    end < previous.length - start &&
    text[text.length - 1 - end] === previous[previous.length - 1 - end]
  ) {
    end += 1;
  }
  const leaving = previous.slice(start, previous.length - end);
  const entering = text.slice(start, text.length - end);
  return (
    <span className={props.className}>
      {text.slice(0, start)}
      <span className="inline-grid whitespace-pre [&>*]:[grid-area:1/1]">
        {leaving ? (
          <span
            key={`out:${previous}`}
            aria-hidden
            onTransitionEnd={() => setShown((current) => ({ ...current, previous: null }))}
            className="opacity-0 blur-xs transition-[opacity,filter] duration-200 ease-out starting:opacity-100 starting:blur-none motion-reduce:hidden"
          >
            {leaving}
          </span>
        ) : null}
        <span
          key={`in:${text}`}
          onTransitionEnd={
            leaving ? undefined : () => setShown((current) => ({ ...current, previous: null }))
          }
          className="opacity-100 transition-[opacity,filter] duration-200 ease-out starting:opacity-0 starting:blur-xs motion-reduce:transition-none"
        >
          {entering}
        </span>
      </span>
      {text.slice(text.length - end)}
    </span>
  );
}

function StepNode(props: { readonly step: TrackerStep; readonly size: "full" | "compact" }) {
  const { step } = props;
  const full = props.size === "full";
  // CI and the merge queue move on their own; the other steps wait on someone.
  const running = step.id === "ci" || step.id === "queue";
  return (
    <span
      aria-hidden
      className={cn(
        "relative grid shrink-0 place-items-center rounded-full",
        full ? "size-4" : "size-2",
      )}
    >
      <span
        // A new status remounts the node, so the step it reaches pops in once.
        key={step.status}
        className={cn(
          "grid size-full place-items-center rounded-full transition-[scale,opacity] duration-300 ease-out starting:scale-50 starting:opacity-0 motion-reduce:transition-none",
          step.status === "done" && "bg-success text-white",
          step.status === "failed" && "bg-destructive text-white",
          step.status === "active" &&
            (full
              ? cn("border-2 bg-background", running ? "border-warning" : "border-info")
              : running
                ? "bg-warning"
                : "bg-info"),
          step.status === "pending" &&
            (full ? "border border-muted-foreground/35 bg-background" : "bg-muted-foreground/25"),
        )}
      >
        {full && step.status === "done" ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
        {full && step.status === "failed" ? <XIcon className="size-2.5" strokeWidth={3} /> : null}
        {full && step.status === "active" ? (
          <span className={cn("size-1.5 rounded-full", running ? "bg-warning" : "bg-info")} />
        ) : null}
      </span>
    </span>
  );
}

function Connector(props: { readonly filled: boolean; readonly size: "full" | "compact" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative h-px min-w-2 overflow-hidden bg-muted-foreground/20",
        props.size === "full" ? "flex-1" : "w-2 shrink-0",
      )}
    >
      <span
        className={cn(
          "absolute inset-0 origin-left bg-success transition-transform duration-500 ease-out motion-reduce:transition-none",
          props.filled ? "scale-x-100" : "scale-x-0",
        )}
      />
    </span>
  );
}

/** One PR's progress: labeled steps in a thread, a dot track and a status line in Pip's chat. */
function PullRequestTrackerRow(props: {
  readonly pullRequest: TrackedPullRequest;
  readonly variant: "full" | "compact";
}) {
  const { repo, number, url } = props.pullRequest;
  const { chip, loaded } = usePullRequestChipState(repo, number);
  const ci = chip?.ci;
  const ciMoving = chip?.state === "OPEN" && (ci?.state === "PENDING" || ci?.state === "FAILURE");
  const target = ciMoving && ci?.build ? parseBuildkiteBuildUrl(ci.build) : null;
  const { data: build } = useBuildkiteBuild(target, ciMoving);
  const full = props.variant === "full";
  const rowClass = cn("flex min-w-0 items-center gap-2", full ? "h-11" : "h-7");
  const title = (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={follow(url)}
      className="flex min-w-0 items-baseline gap-1.5 text-sm hover:underline"
    >
      <span className="shrink-0 font-medium text-muted-foreground tabular-nums">#{number}</span>
      <span className="min-w-0 truncate text-foreground">{chip?.title ?? repo}</span>
    </a>
  );
  if (!chip) {
    return (
      <div data-pr-tracker="" className={rowClass}>
        {title}
        <span
          aria-hidden
          className={cn(
            "ms-auto h-2.5 shrink-0 rounded-sm bg-muted-foreground/15",
            full ? "w-72" : "w-40",
            loaded && "opacity-0",
          )}
        />
      </div>
    );
  }
  const tracker = pullRequestTracker(chip, target ? build : null);
  const time = mergedTime(tracker.mergedAt);
  const { steps } = tracker;
  const headline = time ? `${tracker.headline} · ${time}` : tracker.headline;
  const label = `${repo}#${number}: ${headline}`;
  if (!full) {
    return (
      <div data-pr-tracker={tracker.tone} role="group" aria-label={label} className={rowClass}>
        {title}
        <span className="ms-auto flex shrink-0 items-center gap-0.5">
          {steps.map((step, index) => (
            <span key={step.id} className="flex items-center gap-0.5">
              {index > 0 ? (
                <Connector size="compact" filled={steps[index - 1]!.status === "done"} />
              ) : null}
              <StepNode step={step} size="compact" />
            </span>
          ))}
        </span>
        <span className="flex w-44 shrink-0 items-center gap-1.5 text-xs">
          <span
            aria-hidden
            className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tracker.tone])}
          />
          <MorphText
            text={headline}
            className={cn("min-w-0 truncate font-medium tabular-nums", TONE_TEXT[tracker.tone])}
          />
        </span>
      </div>
    );
  }
  return (
    <div
      data-pr-tracker={tracker.tone}
      role="group"
      aria-label={label}
      className="@container min-w-0 py-1"
    >
      <div className="flex h-5 min-w-0 items-center gap-2">
        {title}
        <MorphText
          text={headline}
          className={cn(
            "ms-auto shrink-0 text-xs font-medium tabular-nums",
            TONE_TEXT[tracker.tone],
          )}
        />
      </div>
      <ol className="mt-1.5 flex h-5 min-w-0 items-center gap-1.5">
        {steps.map((step, index) => {
          const current = index === tracker.current;
          // The headline already names a failure and the merge commit; the step keeps its link.
          const detail =
            step.detail && (step.status === "active" || step.id === "approved")
              ? step.detail
              : null;
          const name = step.href ? (
            <a
              href={step.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={follow(step.href)}
              className="shrink-0 underline decoration-dotted underline-offset-2 hover:decoration-solid"
            >
              {step.label}
            </a>
          ) : (
            <span className="shrink-0">{step.label}</span>
          );
          return (
            <li
              key={step.id}
              className={cn("flex min-w-0 items-center gap-1.5", index > 0 && "flex-1")}
            >
              {index > 0 ? (
                <Connector size="full" filled={steps[index - 1]!.status === "done"} />
              ) : null}
              <StepNode step={step} size="full" />
              <span
                className={cn(
                  "min-w-0 items-baseline gap-1 text-xs whitespace-nowrap",
                  current || step.status === "active" || step.status === "failed"
                    ? "flex"
                    : "hidden @xl:flex",
                  step.status === "failed"
                    ? "text-destructive-foreground"
                    : current
                      ? "font-medium text-foreground"
                      : step.status === "done"
                        ? "text-muted-foreground"
                        : "text-muted-foreground/70",
                )}
              >
                {name}
                {detail ? (
                  <MorphText
                    text={detail}
                    className="min-w-0 truncate text-muted-foreground tabular-nums"
                  />
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Pinned at the top of a thread for the PRs it owns. */
export function ThreadPullRequestTracker(props: {
  readonly links: ReadonlyArray<ThreadPullRequestLink> | undefined;
}) {
  const enabled = useForkFeature("prTracker");
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const pullRequests = enabled && props.links ? trackedPullRequests(props.links, { now }) : [];
  if (!enabled) return null;
  return (
    <PullRequestTrackerStrip
      pullRequests={pullRequests}
      variant={pullRequests.length > 2 ? "compact" : "full"}
      limit={4}
      label="Pull request progress"
    />
  );
}

const SeenAttention = Schema.Record(Schema.String, Schema.String);
const NOTHING_SEEN: Record<string, string> = {};

/**
 * The one line a collapsible strip keeps: a summary of where its PRs stand, and how many newly
 * need their author (red CI, reviewable, approved) since the list was last open.
 */
function TrackerSummaryButton(props: {
  readonly pullRequests: ReadonlyArray<TrackedPullRequest>;
  readonly open: boolean;
  readonly listId: string;
  readonly storageKey: string;
  readonly onToggle: () => void;
}) {
  const chips = usePullRequestChips(props.pullRequests);
  const [seen, setSeen] = useLocalStorage(`${props.storageKey}:seen`, NOTHING_SEEN, SeenAttention);
  const attention: Record<string, string> = {};
  // Bounded to the PRs on the strip; one still loading keeps what was seen of it.
  const nowSeen: Record<string, string> = {};
  const stages = chips.flatMap((entry, index) => {
    const pr = props.pullRequests[index]!;
    const key = `${pr.repo}#${pr.number}`;
    if (!entry.chip) {
      if (seen[key]) nowSeen[key] = seen[key];
      return [];
    }
    const stage = trackerStage(pullRequestTracker(entry.chip));
    const wants = trackerAttention(stage, entry.chip.headSha);
    if (wants) attention[key] = nowSeen[key] = wants;
    return [stage];
  });
  const fresh = Object.entries(attention).filter(([key, wants]) => seen[key] !== wants);
  const freshFailing = fresh.some(([, wants]) => wants.startsWith("failed:"));
  const summary = trackerSummary(stages, props.pullRequests.length);
  // What the open list showed counts as seen once it closes again.
  const toggle = () => {
    if (props.open) setSeen(nowSeen);
    props.onToggle();
  };
  return (
    <button
      type="button"
      aria-expanded={props.open}
      aria-controls={props.listId}
      onClick={toggle}
      className="group flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:text-foreground motion-reduce:transition-none",
          props.open && "rotate-90",
        )}
      />
      <MorphText
        text={summary}
        className="min-w-0 truncate font-medium text-muted-foreground tabular-nums group-hover:text-foreground"
      />
      {!props.open && fresh.length > 0 ? (
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-px text-2xs font-semibold tabular-nums",
            freshFailing
              ? "bg-destructive/12 text-destructive-foreground"
              : "bg-info/12 text-info-foreground",
          )}
        >
          {fresh.length} {fresh.length === 1 ? "needs" : "need"} you
        </span>
      ) : null}
    </button>
  );
}

/**
 * The pinned strip that holds the trackers: it opens and closes with its list, and keeps one
 * row height per PR so live updates never move the conversation. With `storageKey` the list
 * folds under a one-line summary, open or closed as last left.
 */
export function PullRequestTrackerStrip(props: {
  readonly pullRequests: ReadonlyArray<TrackedPullRequest>;
  readonly variant: "full" | "compact";
  readonly limit: number;
  readonly label: string;
  readonly storageKey?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useLocalStorage(
    `${props.storageKey ?? "t3code:fork:pr-tracker"}:open`,
    true,
    Schema.Boolean,
  );
  const collapsible = props.storageKey !== undefined;
  const listOpen = !collapsible || open;
  const visible = props.pullRequests.length > 0;
  const shown = props.pullRequests.slice(0, props.limit);
  const hidden = props.pullRequests.length - shown.length;
  const rows = (
    <div className="divide-y divide-border/50">
      {shown.map((pullRequest) => (
        <PullRequestTrackerRow
          key={`${pullRequest.repo}#${pullRequest.number}`}
          pullRequest={pullRequest}
          variant={props.variant}
        />
      ))}
      {hidden > 0 ? (
        <p className="h-6 text-xs leading-6 text-muted-foreground">+{hidden} more</p>
      ) : null}
    </div>
  );
  return (
    <div
      data-slot="pr-tracker-strip"
      aria-hidden={!visible}
      inert={!visible}
      className={cn(
        "grid w-full min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        visible ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">
        <section
          aria-label={props.label}
          className="min-w-0 border-b border-border/60 bg-background/90 backdrop-blur-xs"
        >
          <div className="chat-composer-lane w-full min-w-0">
            <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) py-0.5">
              {collapsible ? (
                <>
                  <TrackerSummaryButton
                    pullRequests={props.pullRequests}
                    open={listOpen}
                    listId={listId}
                    storageKey={props.storageKey!}
                    onToggle={() => setOpen(!listOpen)}
                  />
                  <div
                    id={listId}
                    inert={!listOpen}
                    className={cn(
                      "grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
                      listOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                    )}
                  >
                    <div className="min-h-0 min-w-0 overflow-hidden border-t border-border/50">
                      {rows}
                    </div>
                  </div>
                </>
              ) : (
                rows
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
