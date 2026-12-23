// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";

import type { BuildkiteBuildData } from "./buildkiteBuild.logic";
import { pullRequestReview, type PullRequestChipData } from "./referenceHooks";

// Fork-only: a PR's way to merged, as steps the tracker shows advancing live.

export interface TrackedPullRequest {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
}

const GITHUB_PULL_REQUEST = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/;
/** A merged PR stays on its tracker this long, so the last step is seen landing. */
const MERGED_KEPT_MS = 24 * 60 * 60_000;

function tracked(url: string): TrackedPullRequest | null {
  const match = GITHUB_PULL_REQUEST.exec(url);
  return match ? { repo: match[1]!.toLowerCase(), number: Number(match[2]), url } : null;
}

/**
 * The GitHub PRs among thread links worth tracking: open ones, and ones merged in the last day.
 * `watchedOnly` keeps those a thread is waiting on through an active PR watch.
 */
export function trackedPullRequests(
  links: ReadonlyArray<ThreadPullRequestLink>,
  options: { readonly now: number; readonly watchedOnly?: boolean },
  extra: ReadonlyArray<{ readonly repo: string; readonly number: number }> = [],
): ReadonlyArray<TrackedPullRequest> {
  const byKey = new Map<string, TrackedPullRequest>();
  for (const link of visibleThreadPullRequests(links)) {
    if (options.watchedOnly && (!link.watch || link.watch.stoppedAt)) continue;
    const state = link.snapshot?.state;
    if (state === "closed") continue;
    if (state === "merged") {
      const mergedAt = Date.parse(link.snapshot?.mergedAt ?? "");
      if (!(options.now - mergedAt < MERGED_KEPT_MS)) continue;
    }
    const pr = tracked(link.url);
    if (pr) byKey.set(`${pr.repo}#${pr.number}`, pr);
  }
  for (const ref of extra) {
    const repo = ref.repo.toLowerCase();
    const key = `${repo}#${ref.number}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        repo,
        number: ref.number,
        url: `https://github.com/${repo}/pull/${ref.number}`,
      });
    }
  }
  return [...byKey.values()];
}

/** Where a PR stands, for the one-line summary of a collapsed strip. */
export type TrackerStage =
  | "failing"
  | "ready"
  | "reviewable"
  | "queued"
  | "draft"
  | "running"
  | "merged";

const STAGE_WORDS: ReadonlyArray<readonly [TrackerStage, string, string]> = [
  ["failing", "failing", "failing"],
  ["ready", "ready to merge", "ready to merge"],
  ["reviewable", "reviewable", "reviewable"],
  ["queued", "in queue", "in queue"],
  ["running", "CI running", "CI running"],
  ["draft", "draft", "drafts"],
  ["merged", "merged", "merged"],
];

export function trackerStage(tracker: PullRequestTracker): TrackerStage {
  const [draft, , reviewable, approved, queue] = tracker.steps;
  if (tracker.tone === "done") return "merged";
  if (tracker.tone === "failed") return "failing";
  if (draft!.status === "active") return "draft";
  if (queue!.status === "active") return "queued";
  if (approved!.status === "done") return "ready";
  if (reviewable!.status === "done") return "reviewable";
  return "running";
}

/** `5 PRs · 1 ready to merge · 4 drafts`, most pressing first. */
export function trackerSummary(stages: ReadonlyArray<TrackerStage>, total: number) {
  const parts = [`${total} ${total === 1 ? "PR" : "PRs"}`];
  for (const [stage, one, many] of STAGE_WORDS) {
    const count = stages.filter((each) => each === stage).length;
    if (count > 0) parts.push(`${count} ${count === 1 ? one : many}`);
  }
  return parts.join(" · ");
}

/**
 * What a PR asks of its author now, keyed by head so a new push that fails again, or comes back
 * reviewable, counts as news. Null when it waits on CI, a reviewer or the queue.
 */
export function trackerAttention(stage: TrackerStage, headSha: string | null | undefined) {
  const kind =
    stage === "failing"
      ? "failed"
      : stage === "ready"
        ? "approved"
        : stage === "reviewable"
          ? "reviewable"
          : null;
  return kind ? `${kind}:${headSha ?? ""}` : null;
}

export type TrackerStepId = "draft" | "ci" | "reviewable" | "approved" | "queue" | "merged";
export type TrackerStepStatus = "done" | "active" | "failed" | "pending";

export interface TrackerStep {
  readonly id: TrackerStepId;
  readonly label: string;
  readonly detail: string | null;
  readonly status: TrackerStepStatus;
  /** Where the detail leads: the failing check or job. */
  readonly href: string | null;
}

export type TrackerTone = "running" | "failed" | "waiting" | "done";

export interface PullRequestTracker {
  readonly steps: ReadonlyArray<TrackerStep>;
  /** The step that moves next: the first failed or active one, else the first pending. */
  readonly current: number;
  readonly tone: TrackerTone;
  /** One line for the compact row. */
  readonly headline: string;
  /** Present once merged, for the time beside the merge commit. */
  readonly mergedAt: string | null;
}

interface CiView {
  readonly state: "PENDING" | "FAILURE" | "SUCCESS" | null;
  readonly done: number;
  readonly total: number;
  readonly failing: ReadonlyArray<string>;
  readonly failingUrl: string | null;
}

/** Older dev servers send only `checks`, which still counts the approval check. */
function ciOf(chip: PullRequestChipData): CiView {
  if (chip.ci) return chip.ci;
  const { checks } = chip;
  const failing = checks.failing ?? [];
  return {
    state:
      checks.total === 0
        ? null
        : checks.failed > 0
          ? "FAILURE"
          : checks.done < checks.total
            ? "PENDING"
            : "SUCCESS",
    done: checks.done,
    total: checks.total,
    failing,
    failingUrl: (failing[0] && checks.links?.[failing[0]]) || null,
  };
}

/** The live build's job count reads finer than GitHub's handful of checks while CI moves. */
function ciDetail(ci: CiView, build: BuildkiteBuildData | null) {
  const jobs = build && build.jobs.total > 0 ? build.jobs : null;
  if (ci.state === "FAILURE") {
    const name = build?.firstFailed?.name ?? ci.failing[0] ?? "a check";
    const more = Math.max(jobs?.failed ?? ci.failing.length, 1) - 1;
    return more > 0 ? `${name} +${more}` : name;
  }
  if (ci.state === "PENDING") {
    return jobs ? `${jobs.done}/${jobs.total} jobs` : `${ci.done}/${ci.total}`;
  }
  return null;
}

export function pullRequestTracker(
  chip: PullRequestChipData,
  build: BuildkiteBuildData | null = null,
): PullRequestTracker {
  const merged = chip.state === "MERGED";
  const closed = chip.state === "CLOSED";
  const ci = ciOf(chip);
  const ciFailed = !merged && ci.state === "FAILURE";
  const ciGreen = merged || ci.state === "SUCCESS";
  const reviewable = merged || (!chip.draft && ciGreen);
  const review = pullRequestReview(chip);
  const approved =
    merged || review?.kind === "approved" || (review === null && chip.state === "OPEN");
  const queued = !merged && chip.queuePosition != null;
  const approvals = chip.approvals;
  const sha = chip.mergeCommit ? chip.mergeCommit.slice(0, 7) : null;

  const steps: Array<TrackerStep> = [
    {
      id: "draft",
      label: chip.draft && !merged ? "Draft" : "Ready",
      detail: null,
      status: merged || !chip.draft ? "done" : closed ? "pending" : "active",
      href: null,
    },
    {
      id: "ci",
      label: "CI",
      detail: merged ? null : ciDetail(ci, build),
      status: ciFailed
        ? "failed"
        : ciGreen
          ? "done"
          : ci.state === "PENDING" && !closed
            ? "active"
            : "pending",
      href: ciFailed ? (build?.firstFailed?.url ?? ci.failingUrl ?? build?.url ?? null) : null,
    },
    {
      id: "reviewable",
      label: "Reviewable",
      detail: null,
      status: reviewable ? "done" : "pending",
      href: null,
    },
    {
      id: "approved",
      label: "Approved",
      detail:
        review?.kind === "changes"
          ? "Changes requested"
          : approvals && approvals.total > 0 && !merged
            ? `${Math.min(approvals.met, approvals.total)}/${approvals.total}`
            : null,
      status: approved
        ? "done"
        : review?.kind === "changes"
          ? "failed"
          : reviewable && !closed
            ? "active"
            : "pending",
      href: null,
    },
    {
      id: "queue",
      label: "In queue",
      detail: queued ? `#${chip.queuePosition}` : null,
      status: merged ? "done" : queued ? "active" : "pending",
      href: null,
    },
    {
      id: "merged",
      label: closed ? "Closed" : "Merged",
      detail: sha,
      status: merged ? "done" : closed ? "failed" : "pending",
      href: null,
    },
  ];
  const moving = steps.findIndex((step) => step.status === "failed" || step.status === "active");
  const waiting = steps.findIndex((step) => step.status === "pending");
  const current = moving >= 0 ? moving : waiting >= 0 ? waiting : steps.length - 1;
  const ciStep = steps[1]!;
  const tone: TrackerTone = merged
    ? "done"
    : steps.some((step) => step.status === "failed")
      ? "failed"
      : ci.state === "PENDING" || queued
        ? "running"
        : "waiting";
  return {
    steps,
    current,
    tone,
    headline: headline(),
    mergedAt: merged ? (chip.mergedAt ?? null) : null,
  };

  function headline() {
    if (merged) return sha ? `Merged ${sha}` : "Merged";
    if (closed) return "Closed without merging";
    if (ciFailed) return `CI failed · ${ciStep.detail}`;
    const ciPart =
      ci.state === "PENDING" ? `CI ${ciStep.detail}` : ci.state === "SUCCESS" ? "CI green" : null;
    if (chip.draft) return ciPart ? `Draft · ${ciPart}` : "Draft";
    if (ci.state === "PENDING") return ciPart!;
    if (queued) return `In merge queue #${chip.queuePosition}`;
    if (review?.kind === "changes") return "Changes requested";
    if (approved) return "Approved · ready to merge";
    if (!reviewable) return "Waiting for checks";
    return approvals && approvals.total > 0
      ? `Reviewable · ${approvals.met}/${approvals.total} approved`
      : "Reviewable";
  }
}
