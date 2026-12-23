// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { linkCommandOnPath } from "./forkConfig";
import { withGithubDns } from "./forkGithubDns";

// Fork-only: watches are the dot's cheap, exact triggers. The dot writes one file per watch
// with `pip-watch`; the pump checks them without the model and wakes the dot only when one
// fires, carrying the note the dot left itself about what to do next.

const WATCH_DIR = NodePath.join(NodeOS.homedir(), ".t3-dots", "watches");
const CLI_SOURCE = new URL("./pipWatchCli.mjs", import.meta.url);
const CLI_PATH = NodePath.join(NodeOS.homedir(), ".t3-dots", "bin", "pip-watch.mjs");
const KEPT_FINISHED_MS = 3 * 86_400_000;
/** Minutes between checks unless the watch says otherwise. */
export const DEFAULT_EVERY_MINUTES = { pr: 1, command: 2 } as const;
/** Earlier defaults, moved once to the current ones; `--every` values that differ are kept. */
const OLD_DEFAULT_EVERY_MINUTES = { pr: 2, command: 5 } as const;
const CADENCE_MARKER = NodePath.join(WATCH_DIR, ".cadence-v2");
/** PRs per GraphQL read: one query covers every due watch at today's 40-watch cap. */
const PULL_REQUESTS_PER_QUERY = 40;
/** A tick can run a little early, which must not push a 1-minute watch to the next one. */
const DUE_SLACK_MS = 5_000;

const run = NodeUtil.promisify(NodeChildProcess.execFile);

export type WatchUntil = "merged" | "checks" | "review" | "activity";

export interface DotWatch {
  readonly id: string;
  readonly kind: "pr" | "command";
  readonly repo?: string;
  readonly number?: number;
  readonly until?: WatchUntil;
  readonly command?: string;
  /** PR watches ignore bots (review apps, linters) unless asked. */
  readonly bots?: boolean;
  /** Checks already failing when the watch began, so they don't fire it. */
  readonly baseline?: ReadonlyArray<string>;
  readonly note: string;
  readonly everyMinutes: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly status: "active" | "fired" | "expired" | "cancelled";
  readonly lastCheckedAt: number | null;
  readonly firedAt: number | null;
  readonly result: string | null;
  readonly error: string | null;
}

/** What `gh pr view --json` tells a PR watch. */
export interface PullRequestView {
  readonly title?: string;
  readonly draft?: boolean;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly createdAt?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly head?: string;
  readonly base?: string;
  readonly headSha?: string;
  readonly mergedAt?: string | null;
  readonly mergeCommit?: string | null;
  readonly reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  readonly mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly queuePosition?: number | null;
  readonly unresolvedThreads?: number;
  readonly requestedReviewers?: ReadonlyArray<string>;
  /** The latest `lgtm` check run's summary on the head commit; only chip reads ask for it. */
  readonly lgtmSummary?: string | null;
  readonly author: { readonly login: string; readonly bot?: boolean } | null;
  readonly statusCheckRollup: ReadonlyArray<{
    readonly __typename?: string;
    readonly name?: string;
    readonly context?: string;
    readonly status?: string;
    readonly conclusion?: string | null;
    readonly state?: string;
    readonly detailsUrl?: string | null;
    readonly targetUrl?: string | null;
    /** Only chip reads ask: GitHub answers it per pull request. */
    readonly isRequired?: boolean;
  }>;
  readonly reviews: ReadonlyArray<{
    readonly author: { readonly login: string; readonly bot?: boolean } | null;
    readonly state: string;
    readonly submittedAt: string;
  }>;
  readonly comments: ReadonlyArray<{
    readonly author: { readonly login: string; readonly bot?: boolean } | null;
    readonly createdAt: string;
  }>;
}

const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

type Check = PullRequestView["statusCheckRollup"][number];
const checkName = (check: Check) => check.name ?? check.context ?? "a check";

/** A re-run cancels the run it replaces; GitHub hides that cancelled run, and so do we. */
function currentChecks(view: PullRequestView) {
  const runs = new Map<string, number>();
  for (const check of view.statusCheckRollup)
    runs.set(checkName(check), (runs.get(checkName(check)) ?? 0) + 1);
  return view.statusCheckRollup.filter(
    (check) => check.conclusion !== "CANCELLED" || runs.get(checkName(check)) === 1,
  );
}

/** The outcome a PR watch fires with, or null while what it waits for hasn't happened. */
function failingChecks(view: PullRequestView) {
  return currentChecks(view)
    .filter((check) => FAILED.has(check.conclusion ?? check.state ?? ""))
    .map(checkName);
}

/** GitHub Actions run ids behind a PR's failing checks; other CI can't be re-run from here. */
function failingActionRuns(view: PullRequestView) {
  const ids = currentChecks(view)
    .filter((check) => FAILED.has(check.conclusion ?? check.state ?? ""))
    .flatMap((check) => {
      const match = /\/actions\/runs\/(\d+)/.exec(checkUrl(check) ?? "");
      return match ? [match[1]!] : [];
    });
  return [...new Set(ids)];
}

export async function rerunFailedActions(repo: string, view: PullRequestView) {
  const runs = failingActionRuns(view);
  for (const id of runs) {
    await run("gh", ["run", "rerun", id, "--failed", "-R", repo], { timeout: 30_000 });
  }
  return runs.length;
}

const checkUrl = (check: Check) => check.detailsUrl ?? check.targetUrl ?? null;

/** The approval gate; the PR tracker shows it as the Approved step, not as CI. */
const APPROVAL_CHECK = "lgtm";
const BUILDKITE_BUILD = /^https:\/\/buildkite\.com\/[\w.-]+\/[\w.-]+\/builds\/\d+/;
const REQUIRED_FRESH_MS = 6 * 60 * 60_000;
/** Required check names per repo, learned from chip reads; the pump has no per-PR way to ask. */
const requiredChecks = new Map<
  string,
  { readonly names: ReadonlySet<string>; readonly at: number }
>();

function learnRequiredChecks(repo: string, view: PullRequestView) {
  if (!view.statusCheckRollup.some((check) => check.isRequired !== undefined)) return;
  const names = view.statusCheckRollup.filter((check) => check.isRequired).map(checkName);
  requiredChecks.set(repo.toLowerCase(), { names: new Set(names), at: Date.now() });
}

/** The repo's required check names, or null until a chip read learned them (or they went stale). */
export function knownRequiredChecks(repo: string, now = Date.now()) {
  const known = requiredChecks.get(repo.toLowerCase());
  return known && now - known.at < REQUIRED_FRESH_MS ? known.names : null;
}

export type CiState = "PENDING" | "FAILURE" | "SUCCESS";

/**
 * What gates review besides approval: the required checks without the approval check, or every
 * check but it when the repo requires none. Non-required failures (review bots) don't count.
 */
export function ciSummary(
  checks: ReadonlyArray<Check>,
  required: ReadonlySet<string> | ((check: Check) => boolean),
) {
  const isRequired =
    typeof required === "function" ? required : (check: Check) => required.has(checkName(check));
  const gates = checks.filter((check) => checkName(check).toLowerCase() !== APPROVAL_CHECK);
  const requiredGates = gates.filter(isRequired);
  const counted = requiredGates.length > 0 ? requiredGates : gates;
  const failing = counted.filter((check) => FAILED.has(check.conclusion ?? check.state ?? ""));
  const running = counted.filter((check) => !checkDone(check));
  const total = counted.length;
  const done = total - running.length;
  const state: CiState | null =
    total === 0
      ? null
      : failing.length > 0
        ? "FAILURE"
        : running.length > 0
          ? "PENDING"
          : "SUCCESS";
  return {
    state,
    total,
    done,
    failed: failing.length,
    failing: failing.map(checkName).slice(0, 4),
    failingUrl: failing.map(checkUrl).find((url) => url !== null) ?? null,
    build:
      [...failing, ...running, ...counted]
        .map(checkUrl)
        .find((url) => url !== null && BUILDKITE_BUILD.test(url)) ?? null,
  };
}

function checkDone(check: Check) {
  return check.__typename === "StatusContext" || check.state !== undefined
    ? check.state !== "PENDING" && check.state !== "EXPECTED"
    : check.status === "COMPLETED";
}

export interface PullRequestApprovals {
  readonly met: number;
  readonly total: number;
  /** One entry per unmet requirement: its owner teams, joined with "or". */
  readonly missing: ReadonlyArray<string>;
}

/**
 * Counts the code-owner requirements the `lgtm` check reports as met. GitHub's reviewDecision
 * says APPROVED once any owner approves, while lgtm still waits on the other teams. Each
 * top-level line is one requirement (`- ✅ N files: any of @a, @b (ok: …)`); identical team
 * sets count once. Null when the summary lists none, so callers fall back to reviewDecision.
 */
export function parseLgtmApprovals(
  summary: string | null | undefined,
): PullRequestApprovals | null {
  if (!summary) return null;
  const groups = new Map<string, { readonly teams: string; met: boolean }>();
  for (const line of summary.split("\n")) {
    if (!/^- \S+ \d+ files?:/u.test(line)) continue;
    const match = /^- (\S+) \d+ files?: any of ([^()]+?)(?: \(.*\))?\s*$/u.exec(line);
    // A requirement in a shape we don't know would skew the count: show none instead.
    if (!match) return null;
    const teams = match[2]!
      .split(",")
      .map((team) => team.trim())
      .filter(Boolean);
    if (teams.length === 0) continue;
    const key = teams.toSorted().join(",");
    const group = groups.get(key) ?? { teams: teams.join(" or "), met: true };
    group.met &&= match[1] === "✅";
    groups.set(key, group);
  }
  if (groups.size === 0) return null;
  const missing = [...groups.values()].filter((group) => !group.met).map((group) => group.teams);
  return { met: groups.size - missing.length, total: groups.size, missing };
}

/** What a PR chip in the chat shows: its title, where it stands, and how far its checks got. */
export function pullRequestSummary(view: PullRequestView) {
  const checks = currentChecks(view);
  const failing = checks.filter((check) => FAILED.has(check.conclusion ?? check.state ?? ""));
  // Each reviewer's latest verdict; a comment doesn't undo an approval.
  const verdicts = new Map<string, string>();
  for (const review of view.reviews) {
    const login = review.author?.login;
    if (!login || review.author?.bot || login === view.author?.login) continue;
    if (review.state === "COMMENTED" && verdicts.has(login)) continue;
    verdicts.set(login, review.state);
  }
  for (const login of view.requestedReviewers ?? []) verdicts.set(login, "PENDING");
  return {
    title: view.title ?? "",
    state: view.state,
    draft: view.draft === true,
    author: view.author?.login ?? null,
    createdAt: view.createdAt ?? null,
    additions: view.additions ?? null,
    deletions: view.deletions ?? null,
    head: view.head ?? null,
    base: view.base ?? null,
    headSha: view.headSha ?? null,
    mergedAt: view.mergedAt ?? null,
    mergeCommit: view.mergeCommit ?? null,
    ci: ciSummary(checks, (check) => check.isRequired === true),
    reviewDecision: view.reviewDecision ?? null,
    approvals: parseLgtmApprovals(view.lgtmSummary),
    mergeable: view.mergeable ?? null,
    queuePosition: view.queuePosition ?? null,
    unresolvedThreads: view.unresolvedThreads ?? 0,
    reviewers: [...verdicts].map(([login, state]) => ({ login, state })).slice(0, 10),
    linear: [
      ...new Set(
        `${view.title ?? ""} ${view.head ?? ""}`
          .toUpperCase()
          .match(/\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g) ?? [],
      ),
    ].slice(0, 4),
    checks: {
      total: checks.length,
      done: checks.filter(checkDone).length,
      failed: failing.length,
      failing: failing.map(checkName).slice(0, 8),
      running: checks
        .filter((check) => !checkDone(check))
        .map(checkName)
        .slice(0, 8),
      links: Object.fromEntries(
        [...failing, ...checks.filter((check) => !checkDone(check))]
          .slice(0, 16)
          .flatMap((check) => {
            const url = checkUrl(check);
            return url ? [[checkName(check), url]] : [];
          }),
      ),
    },
  };
}

export function evaluatePullRequest(watch: DotWatch, view: PullRequestView): string | null {
  if (view.state === "MERGED") return "merged";
  if (view.state === "CLOSED") return "closed without merging";
  const since = watch.createdAt;
  const author = view.author?.login;
  const counts = (who: { readonly login: string; readonly bot?: boolean } | null) =>
    who?.login !== author && (watch.bots === true || who?.bot !== true);
  switch (watch.until) {
    case "merged":
      return null;
    case "checks": {
      const checks = currentChecks(view);
      if (checks.length === 0) return null;
      const known = new Set(watch.baseline ?? []);
      const failed = failingChecks(view).filter((name) => !known.has(name));
      if (failed.length > 0) return `checks failing: ${failed.slice(0, 5).join(", ")}`;
      const pending = checks.some((check) => !checkDone(check));
      if (pending) return null;
      return known.size > 0
        ? `checks settled (still failing from before: ${[...known].join(", ")})`
        : "checks are green";
    }
    case "review":
    case "activity": {
      const review = view.reviews.find(
        (each) => Date.parse(each.submittedAt) > since && counts(each.author),
      );
      if (review) {
        return `${review.author?.login ?? "someone"} reviewed: ${review.state.toLowerCase().replace(/_/g, " ")}`;
      }
      if (watch.until === "review") return null;
      const comment = view.comments.find(
        (each) => Date.parse(each.createdAt) > since && counts(each.author),
      );
      return comment ? `${comment.author?.login ?? "someone"} commented` : null;
    }
    default:
      return null;
  }
}

function sanitize(value: Partial<DotWatch>): DotWatch | null {
  if (typeof value.id !== "string" || !/^w_[\w-]+$/.test(value.id)) return null;
  if (typeof value.note !== "string" || !value.note.trim()) return null;
  const base = {
    id: value.id,
    note: value.note.trim().slice(0, 500),
    everyMinutes: Math.min(
      24 * 60,
      Math.max(
        1,
        Number(value.everyMinutes) ||
          DEFAULT_EVERY_MINUTES[value.kind === "command" ? "command" : "pr"],
      ),
    ),
    createdAt: Number(value.createdAt) || Date.now(),
    expiresAt: Number(value.expiresAt) || Date.now() + 7 * 86_400_000,
    status: value.status ?? "active",
    lastCheckedAt: value.lastCheckedAt ?? null,
    firedAt: value.firedAt ?? null,
    result: value.result ?? null,
    error: value.error ?? null,
  } as const;
  if (
    value.kind === "pr" &&
    typeof value.repo === "string" &&
    /^[\w.-]+\/[\w.-]+$/.test(value.repo) &&
    Number.isInteger(value.number) &&
    ["merged", "checks", "review", "activity"].includes(value.until ?? "")
  ) {
    return {
      ...base,
      ...(value.bots === true ? { bots: true } : {}),
      ...(Array.isArray(value.baseline)
        ? { baseline: value.baseline.filter((name) => typeof name === "string").slice(0, 50) }
        : {}),
      kind: "pr",
      repo: value.repo,
      number: value.number as number,
      until: value.until as WatchUntil,
    };
  }
  if (value.kind === "command" && typeof value.command === "string" && value.command.trim()) {
    return { ...base, kind: "command", command: value.command };
  }
  return null;
}

export async function readWatches(): Promise<Array<DotWatch>> {
  const names = await NodeFSP.readdir(WATCH_DIR).catch(() => [] as Array<string>);
  const watches = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        try {
          return sanitize(
            JSON.parse(await NodeFSP.readFile(NodePath.join(WATCH_DIR, name), "utf8")),
          );
        } catch {
          return null;
        }
      }),
  );
  return watches.filter((watch) => watch !== null).toSorted((a, b) => b.createdAt - a.createdAt);
}

async function writeWatch(watch: DotWatch) {
  const file = NodePath.join(WATCH_DIR, `${watch.id}.json`);
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify(watch, null, 2), { mode: 0o600 });
  await NodeFSP.rename(temp, file);
}

/** Only the chips ask for it: the summary lists every owned file, too heavy for the pump. */
const LGTM_FIELDS = `lgtm: checkSuites(last: 5, filterBy: { checkName: "lgtm" }) { nodes {
    checkRuns(last: 1, filterBy: { checkName: "lgtm" }) { nodes { summary } }
  } }`;

const pullRequestFields = (
  fragment: string,
  requiredFor: number | null,
) => `fragment ${fragment} on PullRequest {
  title
  isDraft
  state
  createdAt
  additions
  deletions
  headRefName
  baseRefName
  headRefOid
  mergedAt
  mergeCommit { oid }
  reviewDecision
  mergeable
  mergeQueueEntry { position }
  reviewThreads(first: 100) { nodes { isResolved } }
  reviewRequests(first: 20) { nodes { requestedReviewer {
    ... on User { login }
    ... on Team { slug }
  } } }
  author { login __typename }
  reviews(last: 50) { nodes { author { login __typename } state submittedAt } }
  comments(last: 50) { nodes { author { login __typename } createdAt } }
  commits(last: 1) { nodes { commit { ${requiredFor === null ? "" : LGTM_FIELDS} statusCheckRollup { contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion detailsUrl ${requiredFor === null ? "" : `isRequired(pullRequestNumber: ${requiredFor})`} }
    ... on StatusContext { context state targetUrl ${requiredFor === null ? "" : `isRequired(pullRequestNumber: ${requiredFor})`} }
  } } } } } }
}`;

/** Asked for in every GitHub query, so the pump knows its budget without spending any. */
export const RATE_LIMIT_FIELDS = "rateLimit { limit remaining resetAt cost }";

export interface GithubRateLimit {
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: string;
  readonly cost: number;
}

/** Below this share of the hourly budget the pump reads GitHub less often... */
const LOW_BUDGET_SHARE = 0.2;
/** ...and below this one it waits for the budget to reset. */
const EXHAUSTED_SHARE = 0.05;
const LOW_BUDGET_GAP_MS = 5 * 60_000;

/**
 * When the pump may read GitHub again after a read that reported `rate`. GraphQL's budget is
 * shared with everything else `gh` does for the user, so the pump slows down well before it.
 */
export function githubNotBefore(rate: GithubRateLimit | null, readAt: number): number {
  if (!rate || rate.limit <= 0) return 0;
  const share = rate.remaining / rate.limit;
  if (share >= LOW_BUDGET_SHARE) return 0;
  const reset = Date.parse(rate.resetAt);
  if (share < EXHAUSTED_SHARE && Number.isFinite(reset)) return Math.max(readAt, reset);
  return readAt + LOW_BUDGET_GAP_MS;
}

/** The latest budget GitHub reported, and what the pump spent of it in the last hour. */
const github = {
  rate: null as GithubRateLimit | null,
  notBefore: 0,
  spent: [] as Array<{ readonly at: number; readonly cost: number }>,
};

export function noteGithubRate(rate: GithubRateLimit | null | undefined, at = Date.now()) {
  if (!rate) return;
  github.rate = rate;
  const next = githubNotBefore(rate, at);
  github.notBefore = next === 0 ? 0 : Math.max(github.notBefore, next);
  github.spent = [
    ...github.spent.filter((each) => at - each.at < 3_600_000),
    { at, cost: rate.cost },
  ];
}

/** Whether the pump's own GitHub reads may run now; people's reads (chips) always run. */
export const githubReady = (now = Date.now()) => now >= github.notBefore;

export function githubBudget(now = Date.now()) {
  return {
    limit: github.rate?.limit ?? null,
    remaining: github.rate?.remaining ?? null,
    resetAt: github.rate?.resetAt ?? null,
    pausedUntil: github.notBefore > now ? github.notBefore : null,
    spentLastHour: github.spent
      .filter((each) => now - each.at < 3_600_000)
      .reduce((sum, each) => sum + each.cost, 0),
  };
}

/** Runs a GraphQL query through `gh`, keeping its data even when some fields failed. */
export async function githubGraphql<T>(
  query: string,
): Promise<T & { rateLimit?: GithubRateLimit }> {
  let stdout: string;
  try {
    ({ stdout } = await withGithubDns("GitHub GraphQL read", () =>
      run("gh", ["api", "graphql", "-f", `query=${query}`], {
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
      }),
    ));
  } catch (error) {
    // `gh` exits non-zero when any alias failed (a deleted PR), but still prints what it read.
    const partial = (error as { stdout?: string }).stdout;
    if (!partial?.trim().startsWith("{")) throw error;
    stdout = partial;
  }
  const body = JSON.parse(stdout) as { data?: T & { rateLimit?: GithubRateLimit } };
  if (!body.data) throw new Error("GitHub answered without data");
  noteGithubRate(body.data.rateLimit);
  return body.data;
}

export interface PullRequestRef {
  readonly repo: string;
  readonly number: number;
}

const refKey = (ref: PullRequestRef) => `${ref.repo}#${ref.number}`;

/**
 * One query for many PRs, each under its own alias. Repo names are validated by `sanitize`.
 * Chip reads (`approvals`) give each PR its own fragment: `isRequired` needs the PR's number.
 */
export function pullRequestsQuery(refs: ReadonlyArray<PullRequestRef>, approvals = false) {
  const aliases = refs.map((ref, index) => {
    const [owner, name] = ref.repo.split("/");
    if (!/^[\w.-]+$/.test(owner ?? "") || !/^[\w.-]+$/.test(name ?? "")) {
      throw new Error(`Bad repository ${ref.repo}`);
    }
    if (!Number.isInteger(ref.number)) throw new Error(`Bad pull request number ${ref.number}`);
    const fragment = approvals ? `PullRequestFields${index}` : "PullRequestFields";
    return `pr${index}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${ref.number}) { ...${fragment} } }`;
  });
  const fragments = approvals
    ? refs.map((ref, index) => pullRequestFields(`PullRequestFields${index}`, ref.number))
    : [pullRequestFields("PullRequestFields", null)];
  return `query {\n  ${RATE_LIMIT_FIELDS}\n  ${aliases.join("\n  ")}\n}\n${fragments.join("\n")}`;
}

/** Reads every PR in as few queries as possible; a PR GitHub can't find maps to an error. */
async function readPullRequests(
  refs: ReadonlyArray<PullRequestRef>,
  approvals = false,
): Promise<Map<string, PullRequestView | Error>> {
  const unique = [...new Map(refs.map((ref) => [refKey(ref), ref])).values()];
  const views = new Map<string, PullRequestView | Error>();
  for (let start = 0; start < unique.length; start += PULL_REQUESTS_PER_QUERY) {
    const chunk = unique.slice(start, start + PULL_REQUESTS_PER_QUERY);
    const data = await githubGraphql<Record<string, { pullRequest: unknown } | null>>(
      pullRequestsQuery(chunk, approvals),
    );
    chunk.forEach((ref, index) => {
      const pr = data[`pr${index}`]?.pullRequest;
      views.set(refKey(ref), pr ? toView(pr) : new Error(`${refKey(ref)} not found`));
    });
  }
  return views;
}

interface GraphAuthor {
  readonly login: string;
  readonly __typename: string;
}

const person = (author: GraphAuthor | null) =>
  author ? { login: author.login, bot: author.__typename === "Bot" } : null;

/** One PR, for the chat's chips: unlike `gh pr view`, it says which authors are bots. */
export async function readPullRequest(repo: string, number: number): Promise<PullRequestView> {
  const view = (await readPullRequests([{ repo, number }], true)).get(`${repo}#${number}`);
  if (!view || view instanceof Error) throw view ?? new Error(`${repo}#${number} not found`);
  learnRequiredChecks(repo, view);
  return view;
}

function toView(pr: any): PullRequestView {
  return {
    title: pr.title,
    draft: pr.isDraft,
    state: pr.state,
    createdAt: pr.createdAt,
    additions: pr.additions,
    deletions: pr.deletions,
    head: pr.headRefName,
    base: pr.baseRefName,
    headSha: pr.headRefOid,
    mergedAt: pr.mergedAt ?? null,
    mergeCommit: pr.mergeCommit?.oid ?? null,
    reviewDecision: pr.reviewDecision,
    mergeable: pr.mergeable,
    queuePosition: pr.mergeQueueEntry?.position ?? null,
    unresolvedThreads: pr.reviewThreads.nodes.filter(
      (thread: { isResolved: boolean }) => !thread.isResolved,
    ).length,
    requestedReviewers: pr.reviewRequests.nodes.flatMap(
      (request: { requestedReviewer: { login?: string; slug?: string } | null }) => {
        const reviewer = request.requestedReviewer;
        return reviewer?.login ? [reviewer.login] : reviewer?.slug ? [`team:${reviewer.slug}`] : [];
      },
    ),
    author: person(pr.author),
    lgtmSummary:
      (pr.commits.nodes[0]?.commit.lgtm?.nodes ?? [])
        .flatMap((suite: { checkRuns: { nodes: Array<{ summary: string | null }> } }) =>
          suite.checkRuns.nodes.map((checkRun) => checkRun.summary),
        )
        .findLast((summary: string | null) => Boolean(summary)) ?? null,
    statusCheckRollup:
      pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? ([] as Array<never>),
    reviews: pr.reviews.nodes.map(
      (review: { author: GraphAuthor | null; state: string; submittedAt: string }) => ({
        ...review,
        author: person(review.author),
      }),
    ),
    comments: pr.comments.nodes.map(
      (comment: { author: GraphAuthor | null; createdAt: string }) => ({
        ...comment,
        author: person(comment.author),
      }),
    ),
  };
}

async function checkCommand(watch: DotWatch) {
  try {
    const { stdout } = await run("/bin/sh", ["-c", watch.command!], {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
      cwd: NodeOS.homedir(),
    });
    return stdout.trim().slice(0, 400) || "the condition is met";
  } catch (error) {
    // A non-zero exit means "not yet"; only a timeout or a missing shell is a real problem.
    if (error && typeof error === "object" && "code" in error && typeof error.code === "number") {
      return null;
    }
    throw error;
  }
}

export interface FiredWatch {
  readonly id: string;
  readonly at: number;
  readonly text: string;
}

/**
 * Checks the watches that are due, records what happened, and returns the ones that fired or
 * ran out of time. Finished watches are kept a few days so the app can show them, then removed.
 */
export async function runWatches(now: number): Promise<Array<FiredWatch>> {
  const fired: Array<FiredWatch> = [];
  const due: Array<DotWatch> = [];
  for (const watch of await readWatches()) {
    if (watch.status !== "active") {
      if (now - (watch.firedAt ?? watch.createdAt) > KEPT_FINISHED_MS) {
        await NodeFSP.rm(NodePath.join(WATCH_DIR, `${watch.id}.json`), { force: true });
      }
      continue;
    }
    if (now >= watch.expiresAt) {
      await writeWatch({ ...watch, status: "expired", firedAt: now });
      fired.push({
        id: `watch:${watch.id}`,
        at: now,
        text: `Your watch ran out of time without firing (${watch.id}): ${watch.note}`,
      });
      continue;
    }
    if (watchDue(watch, now)) due.push(watch);
  }
  const pullRequestWatches = due.filter((watch) => watch.kind === "pr");
  // Every due PR in one GraphQL read; on a low budget they wait, and keep their place.
  let views: Map<string, PullRequestView | Error> | Error = new Map();
  if (pullRequestWatches.length > 0 && githubReady(now)) {
    views = await readPullRequests(
      pullRequestWatches.map((watch) => ({ repo: watch.repo!, number: watch.number! })),
    ).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  }
  for (const watch of due) {
    try {
      let result: string | null;
      let seen = watch;
      if (watch.kind === "pr") {
        if (views instanceof Error) throw views;
        const view = views.get(`${watch.repo}#${watch.number}`);
        if (!view) continue;
        if (view instanceof Error) throw view;
        // The first look learns which checks were already red, so only new failures fire.
        if (watch.until === "checks" && watch.baseline === undefined) {
          seen = { ...watch, baseline: failingChecks(view) };
        }
        result = evaluatePullRequest(seen, view);
      } else {
        result = await checkCommand(watch);
      }
      if (result === null) {
        await writeWatch({ ...seen, lastCheckedAt: now, error: null });
        continue;
      }
      await writeWatch({ ...seen, lastCheckedAt: now, status: "fired", firedAt: now, result });
      const subject = watch.kind === "pr" ? `${watch.repo}#${watch.number}` : "your command";
      fired.push({
        id: `watch:${watch.id}`,
        at: now,
        text: `Your watch fired (${watch.id}): ${subject}, ${result}. You planned: ${watch.note}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeWatch({ ...watch, lastCheckedAt: now, error: message.slice(0, 300) });
    }
  }
  return fired;
}

export const watchDue = (watch: DotWatch, now: number) =>
  watch.lastCheckedAt === null ||
  now - watch.lastCheckedAt >= watch.everyMinutes * 60_000 - DUE_SLACK_MS;

/** A watch made with an earlier default cadence, moved to today's. */
export function withCurrentCadence(watch: DotWatch): DotWatch {
  return watch.status === "active" && watch.everyMinutes === OLD_DEFAULT_EVERY_MINUTES[watch.kind]
    ? { ...watch, everyMinutes: DEFAULT_EVERY_MINUTES[watch.kind] }
    : watch;
}

/** Once per machine: later watches with the same `--every` were asked for, so they stay. */
export async function migrateWatchCadence() {
  if (await NodeFSP.stat(CADENCE_MARKER).catch(() => null)) return;
  await NodeFSP.mkdir(WATCH_DIR, { recursive: true, mode: 0o700 });
  for (const watch of await readWatches()) {
    const current = withCurrentCadence(watch);
    if (current !== watch) await writeWatch(current);
  }
  await NodeFSP.writeFile(CADENCE_MARKER, String(Date.now()), { mode: 0o600 });
}

/** Keeps `~/.t3-dots/bin/pip-watch.mjs` in step with the copy in the fork, as `pip-watch` on PATH. */
export async function installWatchCli() {
  await NodeFSP.mkdir(NodePath.dirname(CLI_PATH), { recursive: true, mode: 0o700 });
  await NodeFSP.mkdir(WATCH_DIR, { recursive: true, mode: 0o700 });
  await NodeFSP.copyFile(CLI_SOURCE, CLI_PATH);
  await NodeFSP.chmod(CLI_PATH, 0o700);
  await linkCommandOnPath("pip-watch", CLI_PATH);
}
