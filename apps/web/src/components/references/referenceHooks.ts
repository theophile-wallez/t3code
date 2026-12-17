// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { toastManager } from "../ui/toast";
import { chipTitle } from "../dot/dot.logic";
import { useSyncExternalStore } from "react";

import {
  referenceSnapshot,
  referenceSnapshotVersion,
  refreshReference,
  subscribeReference,
  useReference,
  type StoreOptions,
} from "./referenceStore";

// Fork-only: what the reference chips read from the fork's dev-server endpoints (`gh`, and the
// Linear and Slack connectors), so any repo works, not only T3 projects. Absent from builds.

export interface PullRequestChipData {
  readonly title: string;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly draft: boolean;
  readonly author?: string | null;
  readonly createdAt?: string | null;
  readonly additions?: number | null;
  readonly deletions?: number | null;
  readonly head?: string | null;
  readonly base?: string | null;
  readonly reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  /** Code-owner requirements met per the `lgtm` check; absent when it can't be read. */
  readonly approvals?: {
    readonly met: number;
    readonly total: number;
    readonly missing: ReadonlyArray<string>;
  } | null;
  readonly mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN" | null;
  readonly queuePosition?: number | null;
  readonly unresolvedThreads?: number;
  /** Latest verdict per reviewer; `PENDING` for requested ones, `team:slug` for teams. */
  readonly reviewers?: ReadonlyArray<{ readonly login: string; readonly state: string }>;
  /** Linear keys named in the title or branch. */
  readonly linear?: ReadonlyArray<string>;
  readonly checks: {
    readonly total: number;
    readonly done: number;
    readonly failed: number;
    readonly failing?: ReadonlyArray<string>;
    readonly running?: ReadonlyArray<string>;
    /** Check name to its page, for the failing and running ones. */
    readonly links?: Readonly<Record<string, string>>;
  };
}

export interface LinearIssueData {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  /** Linear's workflow category: backlog, unstarted, started, completed, canceled, triage. */
  readonly statusType: string;
  readonly project: string | null;
  readonly milestone: string | null;
  readonly assignee?: string | null;
  readonly priority?: string | null;
  readonly labels?: ReadonlyArray<string>;
  readonly description?: string | null;
  readonly branch?: string | null;
  readonly pullRequests?: ReadonlyArray<string>;
}

export interface SlackMessageData {
  readonly channel: string;
  readonly author: string;
  readonly time: string;
  readonly text: string;
  readonly replies: number;
}

export interface PullRequestMediaImageData {
  readonly id: string;
  readonly alt: string;
  readonly proxyUrl: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly role?: "before" | "after" | undefined;
}

export interface PullRequestMediaData {
  readonly repo: string;
  readonly number: number;
  readonly images: ReadonlyArray<PullRequestMediaImageData>;
  readonly totalImages: number;
}

export type PullRequestReview =
  | { readonly kind: "approved" }
  | {
      readonly kind: "partial";
      readonly met: number;
      readonly total: number;
      readonly hint: string;
    }
  | { readonly kind: "changes" }
  | { readonly kind: "review"; readonly hint: string | null }
  | null;

/**
 * An open PR's review state. The `lgtm` check decides approval: GitHub says APPROVED once any
 * owner approves, even while another owner team still has to. Without lgtm, reviewDecision.
 */
export function pullRequestReview(chip: PullRequestChipData | null): PullRequestReview {
  if (chip?.state !== "OPEN") return null;
  if (chip.reviewDecision === "CHANGES_REQUESTED") return { kind: "changes" };
  const approvals = chip.approvals;
  if (approvals && approvals.total > 0) {
    if (approvals.met >= approvals.total) return { kind: "approved" };
    const hint = `Waiting on ${approvals.missing.join(", ")}`;
    return approvals.met > 0
      ? { kind: "partial", met: approvals.met, total: approvals.total, hint }
      : { kind: "review", hint };
  }
  if (chip.reviewDecision === "APPROVED") return { kind: "approved" };
  if (chip.reviewDecision === "REVIEW_REQUIRED") return { kind: "review", hint: null };
  return null;
}

export type PullRequestPhase = "loading" | "running" | "failing" | "passed" | "merged" | "closed";

export function pullRequestPhase(chip: PullRequestChipData | null): PullRequestPhase {
  if (!chip) return "loading";
  if (chip.state === "MERGED") return "merged";
  if (chip.state === "CLOSED") return "closed";
  if (chip.checks.failed > 0) return "failing";
  return chip.checks.done < chip.checks.total ? "running" : "passed";
}

const RUNNING_POLL_MS = 15_000;
const SETTLED_POLL_MS = 60_000;
const CLOSED_POLL_MS = 10 * 60_000;

export const pullRequestUrl = (repo: string, number: number) =>
  `/__fork/dot-pr.json?repo=${encodeURIComponent(repo.toLowerCase())}&number=${number}`;

/** Toasts when a PR on screen fails, goes green or merges, so nobody has to keep watching it. */
function announce(previous: unknown, next: unknown, repo: string, number: number) {
  const before = pullRequestPhase(previous as PullRequestChipData | null);
  const after = pullRequestPhase(next as PullRequestChipData | null);
  if (before === after || before === "loading") return;
  emitPhasePulse(`${repo.toLowerCase()}#${number}`, after);
  const chip = next as PullRequestChipData;
  const title = `${chipTitle(chip.title)} (${repo}#${number})`;
  if (after === "failing" && before !== "failing") {
    toastManager.add({
      type: "error",
      title: "CI failed",
      description: `${title}: ${(chip.checks.failing ?? []).slice(0, 3).join(", ")}`,
    });
  } else if (after === "passed" && before === "running") {
    toastManager.add({ type: "success", title: "CI passed", description: title });
  } else if (after === "merged") {
    toastManager.add({ type: "success", title: "Merged", description: title });
  }
}

const pullRequestOptions = new Map<string, StoreOptions>();

function optionsFor(repo: string, number: number) {
  const normalizedRepo = repo.toLowerCase();
  const key = `${normalizedRepo}#${number}`;
  let options = pullRequestOptions.get(key);
  if (!options) {
    options = {
      delay: (value) => {
        const phase = pullRequestPhase(value as PullRequestChipData | null);
        return phase === "running" || phase === "loading"
          ? RUNNING_POLL_MS
          : phase === "merged" || phase === "closed"
            ? CLOSED_POLL_MS
            : SETTLED_POLL_MS;
      },
      onAnswer: (previous, next) => announce(previous, next, normalizedRepo, number),
    };
    pullRequestOptions.set(key, options);
  }
  return options;
}

export function usePullRequestChip(repo: string, number: number) {
  return useReference<PullRequestChipData>(pullRequestUrl(repo, number), optionsFor(repo, number))
    .value;
}

export function usePullRequestChipState(repo: string, number: number): PullRequestChipEntry {
  const { value, loaded } = useReference<PullRequestChipData>(
    pullRequestUrl(repo, number),
    optionsFor(repo, number),
  );
  return { chip: value, loaded };
}

export interface PullRequestChipEntry {
  readonly chip: PullRequestChipData | null;
  readonly loaded: boolean;
}

/**
 * Reads each PR's latest store snapshot. Takes `versionKey` explicitly so React Compiler includes
 * the external-store revision in its memoization guard instead of caching only on `pullRequests`.
 */
function readPullRequestChips(
  pullRequests: ReadonlyArray<{ readonly repo: string; readonly number: number }>,
  _versionKey: string,
): ReadonlyArray<PullRequestChipEntry> {
  return pullRequests.map((pr) => {
    const snapshot = referenceSnapshot(pullRequestUrl(pr.repo, pr.number));
    return {
      chip: (snapshot?.value ?? null) as PullRequestChipData | null,
      loaded: snapshot?.loaded ?? false,
    };
  });
}

/** Each PR's live chip metadata and load state, sharing the same single-poll cache as inline chips. */
export function usePullRequestChips(
  pullRequests: ReadonlyArray<{ readonly repo: string; readonly number: number }>,
): ReadonlyArray<PullRequestChipEntry> {
  const versionKey = useSyncExternalStore(
    (listener) => {
      const stops = pullRequests.map((pr) =>
        subscribeReference(
          pullRequestUrl(pr.repo, pr.number),
          optionsFor(pr.repo, pr.number),
          listener,
        ),
      );
      return () => {
        for (const stop of stops) stop();
      };
    },
    () =>
      pullRequests
        .map((pr) => referenceSnapshotVersion(pullRequestUrl(pr.repo, pr.number)))
        .join(","),
  );
  return readPullRequestChips(pullRequests, versionKey);
}

/** Each PR's phase, in order, read through the same polls as their chips. */
export function usePullRequestPhases(
  pullRequests: ReadonlyArray<{ readonly repo: string; readonly number: number }>,
): ReadonlyArray<PullRequestPhase> {
  const joined = useSyncExternalStore(
    (listener) => {
      const stops = pullRequests.map((pr) =>
        subscribeReference(
          pullRequestUrl(pr.repo, pr.number),
          optionsFor(pr.repo, pr.number),
          listener,
        ),
      );
      return () => {
        for (const stop of stops) stop();
      };
    },
    () =>
      pullRequests
        .map((pr) =>
          pullRequestPhase(
            (referenceSnapshot(pullRequestUrl(pr.repo, pr.number))?.value ??
              null) as PullRequestChipData | null,
          ),
        )
        .join(","),
  );
  return joined === "" ? [] : (joined.split(",") as Array<PullRequestPhase>);
}

export function refreshPullRequest(repo: string, number: number) {
  refreshReference(pullRequestUrl(repo, number));
}

const PR_MEDIA_OPTIONS: StoreOptions = { delay: () => 10 * 60_000 };

export const pullRequestMediaUrl = (repo: string, number: number) =>
  `/__fork/dot-pr-media.json?repo=${encodeURIComponent(repo.toLowerCase())}&number=${number}`;

export function usePullRequestMedia(
  repo: string,
  number: number,
  enabled = true,
): { readonly media: PullRequestMediaData | null; readonly loaded: boolean } {
  const { value, loaded } = useReference<PullRequestMediaData>(
    enabled ? pullRequestMediaUrl(repo, number) : null,
    PR_MEDIA_OPTIONS,
  );
  return { media: value, loaded };
}

export interface PullRequestPhasePulse {
  readonly phase: PullRequestPhase;
  readonly seq: number;
}

const phasePulses = new Map<string, PullRequestPhasePulse>();
const phasePulseListeners = new Map<string, Set<() => void>>();

function emitPhasePulse(key: string, phase: PullRequestPhase) {
  const prev = phasePulses.get(key);
  phasePulses.set(key, { phase, seq: (prev?.seq ?? 0) + 1 });
  const listeners = phasePulseListeners.get(key);
  if (listeners) {
    for (const listener of listeners) listener();
  }
}

/** Fires a monotonic pulse snapshot when a PR flips CI/merge phase live on screen. */
export function usePullRequestPhasePulse(
  repo: string,
  number: number,
): PullRequestPhasePulse | null {
  const key = `${repo.toLowerCase()}#${number}`;
  return useSyncExternalStore(
    (listener) => {
      let set = phasePulseListeners.get(key);
      if (!set) {
        set = new Set();
        phasePulseListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set?.size === 0) phasePulseListeners.delete(key);
      };
    },
    () => phasePulses.get(key) ?? null,
  );
}

interface LinearIssuesAnswer {
  readonly issues: Readonly<Record<string, LinearIssueData>>;
  /** Keys Linear couldn't be asked about, with a few words on why. */
  readonly unreachable?: Readonly<Record<string, string>>;
}

const LINEAR_OPTIONS: StoreOptions = {
  // Retry soon while Linear or the dev server is unreachable.
  delay: (value) => {
    const answer = value as LinearIssuesAnswer | null;
    return answer && !answer.unreachable ? 5 * 60_000 : 30_000;
  },
};
export const linearIssueUrl = (id: string) =>
  `/__fork/linear-issues.json?${new URLSearchParams({ ids: id })}`;

/**
 * `issue` is null while loading, and once loaded when the key is no Linear issue (`UTF-8`,
 * `SHA-256`) or Linear couldn't be reached; `unreachable` then says why.
 */
export function useLinearIssue(id: string) {
  const { value, loaded } = useReference<LinearIssuesAnswer>(linearIssueUrl(id), LINEAR_OPTIONS);
  const issue = value?.issues[id] ?? null;
  const unreachable =
    issue || !loaded
      ? null
      : value
        ? (value.unreachable?.[id] ?? null)
        : "Dev server didn't answer";
  return { issue, loaded, unreachable };
}

const STATUSES_OPTIONS: StoreOptions = { delay: () => 60 * 60_000 };

export function useLinearStatuses(team: string | null) {
  return (
    useReference<{
      statuses: ReadonlyArray<{ readonly name: string; readonly type: string }>;
    }>(
      team ? `/__fork/linear-statuses.json?${new URLSearchParams({ team })}` : null,
      STATUSES_OPTIONS,
    ).value?.statuses ?? null
  );
}

const SLACK_OPTIONS: StoreOptions = { delay: () => 10 * 60_000 };

export const slackMessageUrl = (channel: string, ts: string, threadTs: string | null) => {
  const query = new URLSearchParams({ channel, ts, ...(threadTs ? { thread: threadTs } : {}) });
  return `/__fork/slack-message.json?${query}`;
};

export function useSlackMessage(channel: string, ts: string, threadTs: string | null) {
  const { value, loaded } = useReference<{ message: SlackMessageData | null }>(
    slackMessageUrl(channel, ts, threadTs),
    SLACK_OPTIONS,
  );
  return { message: value?.message ?? null, loaded };
}
