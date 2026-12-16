// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { isObject } from "effect/Predicate";

// Fork-only: what a Buildkite build link shows next to it, read from `/__fork/buildkite-build.json`.

const BUILD_URL =
  /^https:\/\/buildkite\.com\/([\w.-]+)\/([\w.-]+)\/builds\/(\d{1,12})(?:[/?#]\S*)?$/;

export interface BuildkiteBuildTarget {
  readonly org: string;
  readonly pipeline: string;
  readonly number: string;
}

/** Mirrors `BuildkiteBuildSummary` in `vite/forkBuildkite.ts`. */
export interface BuildkiteBuildData {
  readonly state: string;
  readonly url: string;
  readonly createdAt: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly jobs: { readonly total: number; readonly done: number; readonly failed: number };
  readonly firstFailed: { readonly name: string; readonly url: string | null } | null;
}

export type BuildkiteTone = "running" | "passed" | "failed" | "neutral";

export interface BuildkiteBuildStatus {
  readonly tone: BuildkiteTone;
  readonly label: string;
  readonly detail: string | null;
  readonly job: BuildkiteBuildData["firstFailed"];
}

const ACTIVE_POLL_MS = 15_000;
const SLOW_POLL_MS = 60_000;
/** A finished build never changes; this only bounds how long a stale tab keeps it. */
const FINISHED_POLL_MS = 6 * 60 * 60_000;

export function parseBuildkiteBuildUrl(url: string): BuildkiteBuildTarget | null {
  const match = BUILD_URL.exec(url);
  return match ? { org: match[1]!, pipeline: match[2]!, number: match[3]! } : null;
}

export function buildkiteBuildEndpoint(target: BuildkiteBuildTarget) {
  return `/__fork/buildkite-build.json?${new URLSearchParams({ ...target })}`;
}

export function isBuildkiteBuildData(value: unknown): value is BuildkiteBuildData {
  return isObject(value) && typeof value.state === "string" && isObject(value.jobs);
}

/** Polls while a build moves, slowly while it waits on a person or a token, then stops. */
export function buildkitePollDelay(value: unknown) {
  if (!isObject(value)) return ACTIVE_POLL_MS;
  if (!isBuildkiteBuildData(value)) return "missing" in value ? FINISHED_POLL_MS : SLOW_POLL_MS;
  switch (value.state) {
    case "creating":
    case "scheduled":
    case "running":
    case "failing":
    case "canceling":
      return ACTIVE_POLL_MS;
    case "blocked":
      return SLOW_POLL_MS;
    default:
      return FINISHED_POLL_MS;
  }
}

function formatBuildDuration(ms: number) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function since(from: string | null, to: number) {
  const start = from ? Date.parse(from) : Number.NaN;
  return Number.isNaN(start) ? null : formatBuildDuration(to - start);
}

export function describeBuildkiteBuild(
  data: BuildkiteBuildData,
  now: number,
): BuildkiteBuildStatus {
  const { jobs } = data;
  const progress = jobs.total > 0 ? `${jobs.done}/${jobs.total}` : null;
  const elapsed = since(data.startedAt ?? data.createdAt, now);
  const failed = jobs.failed > 0 ? `${jobs.failed} failed` : null;
  const join = (...parts: ReadonlyArray<string | null>) =>
    parts.filter((part) => part !== null).join(" · ") || null;
  switch (data.state) {
    case "creating":
    case "scheduled":
      return { tone: "running", label: "Queued", detail: elapsed, job: null };
    case "running":
      return { tone: "running", label: "Running", detail: join(progress, elapsed), job: null };
    case "failing":
      return {
        tone: "failed",
        label: "Failing",
        detail: join(failed, progress, elapsed),
        job: data.firstFailed,
      };
    case "passed": {
      const finishedAt = data.finishedAt ? Date.parse(data.finishedAt) : Number.NaN;
      return {
        tone: "passed",
        label: "Passed",
        detail: Number.isNaN(finishedAt) ? null : since(data.startedAt, finishedAt),
        job: null,
      };
    }
    case "failed":
      return { tone: "failed", label: "Failed", detail: failed, job: data.firstFailed };
    case "blocked":
      return { tone: "neutral", label: "Blocked", detail: progress, job: null };
    case "canceling":
    case "canceled":
      return { tone: "neutral", label: "Canceled", detail: null, job: null };
    case "skipped":
    case "not_run":
      return { tone: "neutral", label: "Skipped", detail: null, job: null };
    default:
      return {
        tone: "neutral",
        label: data.state.charAt(0).toUpperCase() + data.state.slice(1).replaceAll("_", " "),
        detail: null,
        job: null,
      };
  }
}
