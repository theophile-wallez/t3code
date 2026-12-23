// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

import {
  diffWorld,
  formatEvents,
  mergeSnapshots,
  type DotEvent,
  type PullRequestState,
  type WorldSnapshot,
} from "./forkDotEvents";
import {
  ciSummary,
  githubBudget,
  githubGraphql,
  githubReady,
  installWatchCli,
  knownRequiredChecks,
  migrateWatchCadence,
  pullRequestSummary,
  RATE_LIMIT_FIELDS,
  readPullRequest,
  readWatches,
  rerunFailedActions,
  runWatches,
} from "./forkDotWatches";
import { forkFeatureRuns } from "./forkFeatures";
import { healGithubDns } from "./forkGithubDns";

const CHIP_TTL_MS = 60_000;
/** While checks run, a chip refreshes four times as often, so its ring moves with CI. */
const RUNNING_TTL_MS = 15_000;
const chips = new Map<
  string,
  { at: number; value: Promise<ReturnType<typeof pullRequestSummary>>; running: boolean }
>();

/** The chat's PR chips, at most one `gh` read per PR a minute however many bubbles show it. */
function pullRequestChip(repo: string, number: number) {
  const key = `${repo}#${number}`;
  const cached = chips.get(key);
  if (cached && Date.now() - cached.at < (cached.running ? RUNNING_TTL_MS : CHIP_TTL_MS))
    return cached.value;
  const value = readPullRequest(repo, number).then(pullRequestSummary);
  const entry = { at: Date.now(), value, running: false };
  chips.set(key, entry);
  value
    .then((summary) => {
      entry.running = summary.state === "OPEN" && summary.checks.done < summary.checks.total;
    })
    .catch(() => chips.delete(key));
  return value;
}

// Fork-only: the dot's senses. The always-on dev server watches GitHub, Slack and Calendar,
// and wakes the dot through its "Live events" webhook job on the local T3 server. It keeps
// running with the window closed, as long as the desktop app's server is up. Dev server only.
const DIR = NodePath.join(NodeOS.homedir(), ".t3-dots");
const CONFIG_FILE = NodePath.join(DIR, "pump.json");
const STATE_FILE = NodePath.join(DIR, "pump-state.json");
const LOCK_FILE = NodePath.join(DIR, "pump.lock");
const SERVER_RUNTIME = NodePath.join(NodeOS.homedir(), ".t3", "userdata", "server-runtime.json");
/** Watches and the wider world are both checked every tick. */
const TICK_MS = 60_000;
const POLL_MS = TICK_MS;
const MAX_PENDING = 60;
const STALE_MS = 6 * 60 * 60_000;
const SOON_MS = 10 * 60_000;
const KEPT_RECENT = 30;

/**
 * Slack and Calendar answer from the dev server's own caches (60 s for the inbox and review
 * posts, 60 s for meetings), so a tick costs at most one gateway read each. A failing source,
 * a rate limit included, waits twice as long after each failure, up to this.
 */
const MAX_SOURCE_BACKOFF_MS = 15 * 60_000;

/** When a source that failed `failures` times in a row may be read again. */
export function sourceRetryAt(failures: number, failedAt: number) {
  if (failures <= 0) return failedAt;
  return failedAt + Math.min(MAX_SOURCE_BACKOFF_MS, TICK_MS * 2 ** (failures - 1));
}

export interface PumpConfig {
  readonly enabled: boolean;
  /** Switched off in the dot's settings: the self-heal leaves the pump off. */
  readonly userDisabled: boolean;
  /** `/api/hooks/<task>/<token>` on the local T3 server. */
  readonly hookPath: string | null;
  readonly origin: string | null;
  readonly sources: {
    readonly github: boolean;
    readonly slack: boolean;
    readonly calendar: boolean;
  };
  readonly minGapMinutes: number;
  /** 2 since the gap's default dropped from 5 minutes to 1. */
  readonly version?: number;
}

interface PumpState {
  /** The hook this state was learned for; a new one starts from a fresh look at the world. */
  hookPath: string | null;
  snapshot: WorldSnapshot | null;
  pending: Array<DotEvent>;
  recent: Array<DotEvent & { readonly delivered: boolean }>;
  announced: Array<string>;
  lastPollAt: number | null;
  lastSentAt: number | null;
  lastError: string | null;
}

const DEFAULT_CONFIG: PumpConfig = {
  enabled: false,
  userDisabled: false,
  hookPath: null,
  origin: null,
  sources: { github: true, slack: true, calendar: true },
  // No version here: `readJson` merges these defaults into an older file, which must look old.
  minGapMinutes: 1,
};

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return { ...fallback, ...(JSON.parse(await NodeFSP.readFile(file, "utf8")) as T) };
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, value: unknown) {
  await NodeFSP.mkdir(DIR, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await NodeFSP.rename(temp, file);
}

/** One pump per machine: a worktree's dev server must not wake the dot a second time. */
async function holdLock(): Promise<boolean> {
  await NodeFSP.mkdir(DIR, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // `wx` fails if the file exists, so two servers starting together can't both win.
      await NodeFSP.writeFile(LOCK_FILE, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      const holder = Number((await NodeFSP.readFile(LOCK_FILE, "utf8").catch(() => "")).trim());
      if (holder === process.pid) return true;
      try {
        if (holder) {
          process.kill(holder, 0);
          return false;
        }
      } catch {
        // The holder is gone.
      }
      await NodeFSP.rm(LOCK_FILE, { force: true });
    }
  }
  return false;
}

/** Only well-formed local hook paths, so a bad config can't send the events elsewhere. */
const HOOK_PATH = /^\/api\/hooks\/[\w%.-]+\/[\w-]+$/;
const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/;

export function sanitizeConfig(value: PumpConfig): PumpConfig {
  // A config from before version 2 kept the old 5-minute default; an explicit choice stays.
  const gap = Number(
    (value.version ?? 1) < 2 && Number(value.minGapMinutes) === 5 ? 1 : value.minGapMinutes,
  );
  return {
    enabled: value.enabled === true,
    userDisabled: value.userDisabled === true,
    hookPath:
      typeof value.hookPath === "string" && HOOK_PATH.test(value.hookPath) ? value.hookPath : null,
    origin:
      typeof value.origin === "string" && LOCAL_ORIGIN.test(value.origin) ? value.origin : null,
    sources: {
      github: value.sources?.github !== false,
      slack: value.sources?.slack !== false,
      calendar: value.sources?.calendar !== false,
    },
    minGapMinutes: Number.isFinite(gap) ? Math.min(120, Math.max(1, gap)) : 1,
    version: 2,
  };
}

/**
 * The config that points the pump at the dot's enabled Live events job, or null when nothing
 * changes. Only an explicit switch-off in the dot's settings keeps it off.
 */
export function healPumpConfig(config: PumpConfig, hookPath: string): PumpConfig | null {
  if (config.userDisabled || !HOOK_PATH.test(hookPath)) return null;
  if (config.enabled && config.hookPath === hookPath) return null;
  return { ...config, enabled: true, hookPath };
}

/** Pauses an enabled pump when the Live events job is disabled, without setting `userDisabled`. */
export function pausePumpForDisabledJob(config: PumpConfig): PumpConfig | null {
  if (!config.enabled) return null;
  return { ...config, enabled: false };
}

const OPEN_PRS_PER_PAGE = 50;
const MAX_OPEN_PR_PAGES = 6;
const REVIEWS_PER_PR = 30;
const COMMENTS_PER_PR = 20;

const PULL_REQUEST_FIELDS = `number title url isDraft mergeable headRefOid repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion }
    ... on StatusContext { context state }
  } } } } } }
  reviews(last: ${REVIEWS_PER_PR}) { nodes { id author { login __typename } state submittedAt } }
  comments(last: ${COMMENTS_PER_PR}) { nodes { id author { login __typename } createdAt } }`;

interface GraphActor {
  readonly login: string;
  readonly __typename?: string;
}

export interface GraphPullRequest {
  updatedAt?: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  mergeable: string;
  headRefOid?: string;
  repository: { nameWithOwner: string };
  author?: { login: string } | null;
  commits?: {
    nodes: Array<{
      commit: {
        statusCheckRollup: {
          state: string;
          contexts?: {
            nodes: Array<{
              __typename?: string;
              name?: string;
              context?: string;
              status?: string;
              conclusion?: string | null;
              state?: string;
            }>;
          };
        } | null;
      };
    }>;
  };
  reviews?: {
    nodes: Array<{
      id: string;
      author: GraphActor | null;
      state: string;
      submittedAt: string | null;
    }>;
  };
  comments?: {
    nodes: Array<{
      id: string;
      author: GraphActor | null;
      createdAt: string;
    }>;
  };
}

interface GraphSearchPage {
  nodes: Array<GraphPullRequest>;
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
}

type GraphAnswer = Record<string, GraphSearchPage | { login: string }>;

const isBotActor = (actor: GraphActor | null | undefined) =>
  actor?.__typename === "Bot" || Boolean(actor?.login.endsWith("[bot]"));

/**
 * `required` is the repo's required check names once a chip read learned them; until then the
 * state has no `ci`, so nothing about reviewability is inferred.
 */
export function toPullRequestState(
  pr: GraphPullRequest,
  required: ReadonlySet<string> | null = null,
): PullRequestState {
  const reviewEvents = (pr.reviews?.nodes ?? []).flatMap((review) => {
    if (!review.id || !review.author || review.state === "PENDING" || !review.submittedAt) {
      return [];
    }
    if (isBotActor(review.author)) return [];
    return [
      {
        id: review.id,
        author: review.author.login,
        state: review.state,
        submittedAt: review.submittedAt,
      },
    ];
  });
  const comments = (pr.comments?.nodes ?? []).flatMap((comment) => {
    if (!comment.id || !comment.author || !comment.createdAt) return [];
    if (isBotActor(comment.author)) return [];
    return [
      {
        id: comment.id,
        author: comment.author.login,
        createdAt: comment.createdAt,
      },
    ];
  });
  const reviews: Record<string, string> = {};
  for (const review of reviewEvents) {
    reviews[review.author] = review.state;
  }
  const rollup = pr.commits?.nodes[0]?.commit.statusCheckRollup;
  const ci = required && rollup?.contexts ? ciSummary(rollup.contexts.nodes, required) : null;
  return {
    url: pr.url,
    title: pr.title,
    repo: pr.repository.nameWithOwner,
    number: pr.number,
    draft: pr.isDraft,
    mergeable: pr.mergeable,
    ...(pr.headRefOid ? { headSha: pr.headRefOid } : {}),
    checks: rollup?.state ?? null,
    ...(ci ? { ci: ci.state, ciFailing: ci.failing } : {}),
    reviews,
    reviewEvents,
    comments,
  };
}

export async function readGithubWith(runQuery: <T>(query: string) => Promise<T>, now = Date.now()) {
  const since = new Date(now - 3 * 86_400_000).toISOString().slice(0, 10);
  const data = await runQuery<GraphAnswer>(`query {
    ${RATE_LIMIT_FIELDS}
    viewer { login }
    open: search(query: "is:pr is:open author:@me archived:false sort:updated-desc", type: ISSUE, first: ${OPEN_PRS_PER_PAGE}) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on PullRequest { ${PULL_REQUEST_FIELDS} } }
    }
    merged: search(query: "is:pr is:merged author:@me merged:>=${since} sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { url } } }
    requested: search(query: "is:pr is:open user-review-requested:@me archived:false sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { url title updatedAt author { login } } } }
  }`);
  const openPage = data.open as GraphSearchPage;
  const openNodes = [...openPage.nodes];
  let pageInfo = openPage.pageInfo;
  for (
    let page = 1;
    page < MAX_OPEN_PR_PAGES && pageInfo?.hasNextPage && pageInfo.endCursor;
    page += 1
  ) {
    const nextData = await runQuery<Record<string, GraphSearchPage>>(`query {
      ${RATE_LIMIT_FIELDS}
      open: search(query: "is:pr is:open author:@me archived:false sort:updated-desc", type: ISSUE, first: ${OPEN_PRS_PER_PAGE}, after: ${JSON.stringify(pageInfo.endCursor)}) {
        pageInfo { hasNextPage endCursor }
        nodes { ... on PullRequest { ${PULL_REQUEST_FIELDS} } }
      }
    }`);
    const nextPage = nextData.open;
    if (!nextPage) break;
    openNodes.push(...nextPage.nodes);
    pageInfo = nextPage.pageInfo;
  }
  const nodes = (key: string) => (data[key] as GraphSearchPage).nodes;
  const pullRequests: Record<string, PullRequestState> = {};
  const unknownRepos = new Map<string, number>();
  for (const pr of openNodes) {
    if (!pr.url) continue;
    const repo = pr.repository.nameWithOwner;
    const required = knownRequiredChecks(repo, now);
    if (!required) unknownRepos.set(repo, pr.number);
    pullRequests[pr.url] = toPullRequestState(pr, required);
  }
  return {
    me: (data.viewer as { login: string }).login,
    /** One PR per repo whose required checks a chip read should learn before the next tick. */
    unknownRepos: [...unknownRepos].map(([repo, number]) => ({ repo, number })),
    pullRequests,
    merged: nodes("merged").flatMap((pr) => (pr.url ? [pr.url] : [])),
    reviewRequests: nodes("requested").flatMap((pr) =>
      pr.url
        ? [
            {
              url: pr.url,
              title: pr.title,
              updatedAt: pr.updatedAt,
              author: pr.author?.login ?? "someone",
            },
          ]
        : [],
    ),
  };
}

const readGithub = async () => {
  const world = await readGithubWith(githubGraphql);
  for (const ref of world.unknownRepos) void pullRequestChip(ref.repo, ref.number).catch(() => {});
  return world;
};

let selfOrigin = "http://127.0.0.1:5733";

async function readSelf<T>(path: string): Promise<T> {
  const response = await fetch(`${selfOrigin}${path}`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const body = (await response.json()) as T & { error?: string };
  if (body.error) throw new Error(body.error);
  return body;
}

async function readSlack(pullRequestUrls: ReadonlyArray<string>) {
  const inbox = await readSelf<{
    items: Array<{
      key: string;
      ts: string;
      kind: string;
      from: string;
      channel: string;
      text: string;
      url: string;
    }>;
  }>("/__fork/slack-inbox.json");
  const keys = pullRequestUrls.flatMap((url) => {
    const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    return match ? [`${match[1]!.toLowerCase()}#${match[2]}`] : [];
  });
  const posts = await readSelf<{
    posts: Record<
      string,
      { authorName: string; reactions: Array<{ name: string; users?: Array<string> }> }
    >;
  }>(`/__fork/slack-prs.json?watch=${encodeURIComponent(keys.join(","))}`);
  const reactions: Record<string, Record<string, Array<string>>> = {};
  for (const url of pullRequestUrls) {
    const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    const post = match ? posts.posts[`${match[1]!.toLowerCase()}#${match[2]}`] : undefined;
    if (!post) continue;
    // The viewer's own reactions on their own posts aren't news.
    reactions[url] = Object.fromEntries(
      post.reactions.map((reaction) => [
        reaction.name,
        (reaction.users ?? []).filter((user) => user !== post.authorName),
      ]),
    );
  }
  return {
    slack: inbox.items.map((item) => ({
      id: `${item.key}@${item.ts}`,
      kind: item.kind,
      from: item.from,
      channel: item.channel,
      text: item.text,
      url: item.url,
    })),
    reactions,
  };
}

async function readMeetings() {
  const answer = await readSelf<{
    meetings: Array<{
      id: string;
      summary: string;
      start: string;
      url: string;
      meetUrl: string | null;
    }>;
  }>("/__fork/next-meetings.json");
  return answer.meetings.map((meeting) => ({
    id: meeting.id,
    summary: meeting.summary,
    start: meeting.start,
    url: meeting.meetUrl ?? meeting.url,
  }));
}

async function hookOrigin(config: PumpConfig) {
  const runtime = await readJson<{ origin?: string }>(SERVER_RUNTIME, {});
  const origin = runtime.origin ?? config.origin;
  return origin && LOCAL_ORIGIN.test(origin) ? origin : null;
}

/** Set while a dev server runs the pump, so other fork features can wake the dot at once. */
let wakeNow: ((events: ReadonlyArray<DotEvent>) => Promise<void>) | null = null;

/** Wakes the dot through Live events now, skipping the gap between deliveries. */
export function wakeDot(events: ReadonlyArray<DotEvent>) {
  return wakeNow ? wakeNow(events) : Promise.resolve();
}

export function forkDotPumpPlugin(): Plugin {
  let config: PumpConfig = DEFAULT_CONFIG;
  let state: PumpState = {
    hookPath: null,
    snapshot: null,
    pending: [],
    recent: [],
    announced: [],
    lastPollAt: null,
    lastSentAt: null,
    lastError: null,
  };
  let owner = false;
  let featureOff = false;
  let polling: Promise<void> | null = null;
  const backoff = new Map<string, { failures: number; retryAt: number }>();

  const deliver = async (force: boolean) => {
    // Events held through a long pause are stale by the time the dot could act on them.
    state.pending = state.pending.filter((event) => Date.now() - event.at < STALE_MS);
    if (!config.hookPath || state.pending.length === 0) return;
    const gap = config.minGapMinutes * 60_000;
    // Ticks drift by a few ms, which must not hold a 1-minute gap back to the next one.
    if (!force && state.lastSentAt !== null && Date.now() - state.lastSentAt < gap - 5_000) return;
    const origin = await hookOrigin(config);
    if (!origin) throw new Error("The local T3 server's address is unknown");
    const batch = state.pending.slice();
    const response = await fetch(`${origin}${config.hookPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: batch
          .map((event) => event.id)
          .join("|")
          .slice(0, 400),
        count: batch.length,
        sources: [...new Set(batch.map((event) => event.source))].join(", "),
        events: formatEvents(batch),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const outcome = response.headers.get("x-t3-hook-outcome") ?? String(response.status);
    if (response.status === 404 || response.status === 410) {
      // The job is gone (the dot was released or rehomed elsewhere): stop until reconfigured.
      config = { ...config, enabled: false };
      await writeJson(CONFIG_FILE, config);
      state.pending = [];
      throw new Error("The dot's Live events job no longer exists, so the pump stopped");
    }
    if (outcome === "disabled") {
      // Paused on purpose: stop polling until the job is enabled again, so watches aren't lost.
      config = { ...config, enabled: false };
      await writeJson(CONFIG_FILE, config);
      state.pending = [];
      throw new Error("The dot's Live events job is disabled, so the pump paused");
    }
    if (!response.ok) throw new Error(`The dot's event job refused the delivery: ${outcome}`);
    const sent = new Set(batch.map((event) => event.id));
    state.pending = state.pending.filter((event) => !sent.has(event.id));
    state.recent = state.recent.map((event) =>
      sent.has(event.id) ? { ...event, delivered: true } : event,
    );
    state.lastSentAt = Date.now();
  };

  const poll = async () => {
    // Another dev server may have changed the config; the file is the truth.
    config = sanitizeConfig(await readJson(CONFIG_FILE, DEFAULT_CONFIG));
    if (!config.enabled || !config.hookPath) return;
    // Off in the fork's settings: no watches, no reads, no deliveries.
    featureOff = !(await forkFeatureRuns("pipLiveEvents"));
    if (featureOff) return;
    const wasOwner = owner;
    owner = await holdLock();
    if (!owner) return;
    if (!wasOwner) state = await readJson(STATE_FILE, state);
    if (state.hookPath !== config.hookPath) {
      state = { ...state, hookPath: config.hookPath, snapshot: null, pending: [] };
    }
    // Command watches, the dot's sweeps and every other `gh` or `curl` share the system resolver:
    // clearing a stale "no such host" here unblinds them all within a tick.
    await healGithubDns("dot pump tick");
    const at = Date.now();
    const errors: Array<string> = [];
    const fired = await runWatches(at).catch((error: unknown) => {
      errors.push(`Watches: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    });
    if (fired.length > 0) {
      const added = fired.map((watch) => ({ ...watch, source: "watch" as const }));
      state.pending = [...state.pending, ...added].slice(-MAX_PENDING);
      state.recent = [
        ...added.map((event) => ({ ...event, delivered: false })),
        ...state.recent,
      ].slice(0, KEPT_RECENT);
    }
    // A tick that comes early (a config change) only checks watches; a fired watch goes out at once.
    if (state.lastPollAt !== null && at - state.lastPollAt < POLL_MS - 5_000) {
      try {
        await deliver(fired.length > 0);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
      state.lastError = errors.length > 0 ? errors.join("; ") : null;
      await writeJson(STATE_FILE, state);
      return;
    }
    const attempt = async <T>(name: string, on: boolean, read: () => Promise<T>) => {
      const held = backoff.get(name);
      if (!on || (held && at < held.retryAt)) return null;
      try {
        const value = await read();
        backoff.delete(name);
        return value;
      } catch (error) {
        const failures = (held?.failures ?? 0) + 1;
        backoff.set(name, { failures, retryAt: sourceRetryAt(failures, at) });
        errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    };
    // A low GitHub budget skips this read; check current time since runWatches may have updated it.
    const github = await attempt("GitHub", config.sources.github && githubReady(), readGithub);
    const known = github?.pullRequests ?? state.snapshot?.pullRequests ?? {};
    const [slack, meetings] = await Promise.all([
      attempt("Slack", config.sources.slack, () => readSlack(Object.keys(known))),
      attempt("Calendar", config.sources.calendar, readMeetings),
    ]);
    const next: WorldSnapshot = {
      at,
      pullRequests: github?.pullRequests ?? null,
      merged: github?.merged ?? null,
      reviewRequests: github?.reviewRequests ?? null,
      slack: slack?.slack ?? null,
      reactions: slack?.reactions ?? null,
      meetings: meetings ?? null,
    };
    if (state.snapshot) {
      const fresh = diffWorld(state.snapshot, next, github?.me ?? "", new Set(state.announced));
      const queued = new Set(state.pending.map((event) => event.id));
      const added = fresh.filter((event) => !queued.has(event.id));
      state.pending = [...state.pending, ...added].slice(-MAX_PENDING);
      state.recent = [
        ...added.map((event) => ({ ...event, delivered: false })),
        ...state.recent,
      ].slice(0, KEPT_RECENT);
      state.announced = [
        ...state.announced,
        ...added.filter((event) => event.source === "calendar").map((event) => event.id.slice(4)),
      ].slice(-50);
    } else {
      // The first look only learns how things are, so nothing already there counts as new.
      state.announced = (next.meetings ?? [])
        .filter((meeting) => Date.parse(meeting.start) - at <= SOON_MS)
        .map((meeting) => meeting.id);
    }
    state.snapshot = mergeSnapshots(state.snapshot, next);
    state.lastPollAt = at;
    try {
      await deliver(fired.length > 0);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    state.lastError = errors.length > 0 ? errors.join("; ") : null;
    await writeJson(STATE_FILE, state);
  };

  const tick = () => {
    polling ??= poll()
      .catch((error: unknown) => {
        state.lastError = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        polling = null;
      });
    return polling;
  };

  const status = () => ({
    enabled: config.enabled,
    userDisabled: config.userDisabled,
    featureOff,
    configured: config.hookPath !== null,
    sources: config.sources,
    minGapMinutes: config.minGapMinutes,
    owner,
    lastPollAt: state.lastPollAt,
    lastSentAt: state.lastSentAt,
    lastError: state.lastError,
    tickSeconds: TICK_MS / 1000,
    github: githubBudget(),
    backoff: Object.fromEntries(
      [...backoff].map(([name, held]) => [
        name,
        { failures: held.failures, retryAt: held.retryAt },
      ]),
    ),
    pending: state.pending.length,
    recent: state.recent.slice(0, 12),
  });

  const send = (response: import("node:http").ServerResponse, body: unknown, code = 200) => {
    response.statusCode = code;
    response.setHeader("content-type", "application/json");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(body));
  };

  return {
    name: "t3code-fork:dot-pump",
    apply: "serve",
    async configureServer(server) {
      // Test runs start a Vite server too; only the real dev server may wake the dot.
      if (process.env.VITEST || server.config.mode === "test") return;
      server.httpServer?.once("listening", () => {
        const address = server.httpServer?.address();
        if (address && typeof address === "object") selfOrigin = `http://127.0.0.1:${address.port}`;
      });
      config = sanitizeConfig(await readJson(CONFIG_FILE, DEFAULT_CONFIG));
      state = await readJson(STATE_FILE, state);
      await installWatchCli().catch(() => undefined);
      await migrateWatchCadence().catch(() => undefined);
      wakeNow = async (events) => {
        config = sanitizeConfig(await readJson(CONFIG_FILE, DEFAULT_CONFIG));
        if (!config.enabled || !config.hookPath) return;
        const wasOwner = owner;
        owner = await holdLock();
        if (!owner) return;
        if (!wasOwner) state = await readJson(STATE_FILE, state);
        state.pending = [...state.pending, ...events].slice(-MAX_PENDING);
        state.recent = [
          ...events.map((event) => ({ ...event, delivered: false })),
          ...state.recent,
        ].slice(0, KEPT_RECENT);
        await deliver(true).catch((error: unknown) => {
          state.lastError = error instanceof Error ? error.message : String(error);
        });
        await writeJson(STATE_FILE, state);
      };
      const timer = setInterval(() => void tick(), TICK_MS);
      // The first look waits for the dev server to answer its own feeds.
      const first = setTimeout(() => void tick(), 20_000);
      server.httpServer?.once("close", () => {
        clearInterval(timer);
        clearTimeout(first);
        wakeNow = null;
      });

      server.middlewares.use("/__fork/dot-pump/status.json", (_request, response) => {
        send(response, status());
      });

      server.middlewares.use("/__fork/dot-pump/config", (request, response) => {
        if (request.method !== "POST") return send(response, { error: "POST only" }, 405);
        // A JSON body makes cross-site pages preflight, which the dev server's CORS refuses.
        if (!request.headers["content-type"]?.startsWith("application/json")) {
          return send(response, { error: "JSON only" }, 415);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          void (async () => {
            try {
              const patch = JSON.parse(raw || "{}") as Partial<PumpConfig> & {
                pokeNow?: boolean;
                /** The dot's enabled Live events job: heal the pump towards it. */
                ensureHookPath?: string;
                /** The dot's Live events job is disabled: pause without marking userDisabled. */
                pauseForDisabledJob?: boolean;
              };
              config = sanitizeConfig(await readJson(CONFIG_FILE, DEFAULT_CONFIG));
              if (patch.pauseForDisabledJob === true) {
                const paused = pausePumpForDisabledJob(config);
                if (paused) {
                  config = paused;
                  await writeJson(CONFIG_FILE, config);
                }
                return send(response, status());
              }
              if (typeof patch.ensureHookPath === "string") {
                const healed = healPumpConfig(config, patch.ensureHookPath);
                if (healed) {
                  config = healed;
                  await writeJson(CONFIG_FILE, config);
                  void tick();
                }
                return send(response, status());
              }
              config = {
                ...config,
                ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
                ...(typeof patch.userDisabled === "boolean"
                  ? { userDisabled: patch.userDisabled }
                  : {}),
                ...(patch.hookPath === null || typeof patch.hookPath === "string"
                  ? { hookPath: patch.hookPath }
                  : {}),
                ...(patch.origin === null || typeof patch.origin === "string"
                  ? { origin: patch.origin }
                  : {}),
                ...(patch.sources ? { sources: { ...config.sources, ...patch.sources } } : {}),
                ...(typeof patch.minGapMinutes === "number"
                  ? { minGapMinutes: Math.min(120, Math.max(1, patch.minGapMinutes)) }
                  : {}),
              };
              config = sanitizeConfig(config);
              await writeJson(CONFIG_FILE, config);
              if (config.enabled) void tick();
              send(response, status());
            } catch (error) {
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                400,
              );
            }
          })();
        });
      });

      server.middlewares.use("/__fork/dot-watches.json", (_request, response) => {
        void readWatches()
          .then((watches) => send(response, { watches }))
          .catch(() => send(response, { watches: [] }));
      });

      server.middlewares.use("/__fork/dot-pr.json", (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const repo = query.get("repo") ?? "";
        const number = Number(query.get("number"));
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(number) || number <= 0) {
          return send(response, { error: "Expected repo=owner/name&number=N" }, 400);
        }
        void pullRequestChip(repo, number)
          .then((summary) => send(response, summary))
          .catch(() => send(response, { error: "Unavailable" }, 502));
      });

      server.middlewares.use("/__fork/pr-rerun.json", (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const repo = query.get("repo") ?? "";
        const number = Number(query.get("number"));
        // A custom header forces a CORS preflight, so other sites can't fire this.
        if (request.method !== "POST" || request.headers["x-fork-action"] !== "1") {
          return send(response, { error: "POST with x-fork-action only" }, 405);
        }
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(number) || number <= 0) {
          return send(response, { error: "Expected repo=owner/name&number=N" }, 400);
        }
        void readPullRequest(repo, number)
          .then((view) => rerunFailedActions(repo, view))
          .then((rerun) => {
            chips.delete(`${repo}#${number}`);
            send(response, { rerun });
          })
          .catch((error: unknown) =>
            send(response, { error: error instanceof Error ? error.message : String(error) }, 502),
          );
      });

      server.middlewares.use("/__fork/dot-memory.json", (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const wanted = (query.get("path") ?? "").replace(/^~(?=\/)/, NodeOS.homedir());
        const resolved = NodePath.resolve(wanted);
        if (
          !resolved.startsWith(`${DIR}${NodePath.sep}`) ||
          NodePath.basename(resolved) !== "memory.md"
        ) {
          return send(response, { error: "Only dot memory files" }, 400);
        }
        void NodeFSP.realpath(resolved)
          .then(async (real) => {
            const root = await NodeFSP.realpath(DIR);
            if (!real.startsWith(`${root}${NodePath.sep}`))
              throw new Error("Outside the dots folder");
            const stat = await NodeFSP.stat(real);
            return { text: await NodeFSP.readFile(real, "utf8"), updatedAt: stat.mtimeMs };
          })
          .catch(() => ({ text: null, updatedAt: null }))
          .then((answer) => send(response, answer));
      });
    },
  };
}
