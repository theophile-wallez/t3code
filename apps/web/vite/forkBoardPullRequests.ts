// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import type { Plugin } from "vite-plus";

import { forkConfigStamp, readForkConfig } from "./forkConfig";
import { reportIntegration } from "./forkConnectorsGateway";
import { withGithubDns } from "./forkGithubDns";

// Fork-only: every PR the viewer authored (optionally filtered by configured orgs), open or
// merged in the last two weeks, read in one GraphQL call for the board. Dev server only; `gh`
// supplies the login.
const ROUTE = "/__fork/board-prs.json";
const FRESH_MS = 45_000;
const MERGED_DAYS = 14;

const run = NodeUtil.promisify(NodeChildProcess.execFile);

export type BoardCheckState = "success" | "failure" | "pending" | "none";

export type BoardMergeStateStatus =
  | "BEHIND"
  | "BLOCKED"
  | "CLEAN"
  | "DIRTY"
  | "DRAFT"
  | "HAS_HOOKS"
  | "UNKNOWN"
  | "UNSTABLE";

export interface BoardPullRequest {
  /** Lowercased `owner/repo#number`, the key the Slack route uses too. */
  readonly key: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly draft: boolean;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly author: string | null;
  readonly head: string;
  readonly base: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt: string | null;
  readonly mergeCommit: string | null;
  readonly reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  readonly mergeStateStatus?: BoardMergeStateStatus | null;
  readonly queue: { readonly position: number; readonly state: string } | null;
  readonly autoMerge: boolean;
  /** Logins, and `team:slug` for teams. */
  readonly reviewRequests: ReadonlyArray<string>;
  /** Latest review per human reviewer; bots (linters, review apps) are left out. */
  readonly reviews: ReadonlyArray<{
    readonly login: string;
    readonly state: string;
    readonly submittedAt: string;
  }>;
  /** The main CI pipeline, or the whole rollup in repos without it. */
  readonly ci: { readonly state: BoardCheckState; readonly url: string | null };
  readonly checks: {
    readonly total: number;
    readonly done: number;
    readonly failing: ReadonlyArray<string>;
  };
  /** The owning-teams gate: which teams still have to approve. */
  readonly lgtm: { readonly state: BoardCheckState; readonly missing: ReadonlyArray<string> };
}

export interface BoardPullRequestsAnswer {
  readonly readAt: number;
  readonly viewer: string | null;
  readonly pullRequests: ReadonlyArray<BoardPullRequest>;
  readonly error?: string;
}

const QUERY = `query($open: String!, $merged: String!) {
  viewer { login }
  open: search(query: $open, type: ISSUE, first: 50) { nodes { ...pr } }
  merged: search(query: $merged, type: ISSUE, first: 30) { nodes { ...pr } }
}
fragment pr on PullRequest {
  number url title isDraft state headRefName baseRefName createdAt updatedAt mergedAt
  repository { nameWithOwner }
  author { login }
  mergeCommit { oid }
  reviewDecision
  mergeStateStatus
  isInMergeQueue
  mergeQueueEntry { position state }
  autoMergeRequest { enabledAt }
  reviewRequests(first: 20) { nodes { requestedReviewer {
    ... on User { login }
    ... on Team { slug }
  } } }
  latestReviews(first: 20) { nodes { author { login __typename } state submittedAt } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion title detailsUrl }
    ... on StatusContext { context state targetUrl }
  } } } } } }
}`;

interface GraphContext {
  readonly __typename: "CheckRun" | "StatusContext";
  readonly name?: string;
  readonly status?: string;
  readonly conclusion?: string | null;
  readonly title?: string | null;
  readonly detailsUrl?: string | null;
  readonly context?: string;
  readonly state?: string;
  readonly targetUrl?: string | null;
}

interface GraphPullRequest {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly isDraft: boolean;
  readonly state: BoardPullRequest["state"];
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt: string | null;
  readonly repository: { readonly nameWithOwner: string };
  readonly author: { readonly login: string } | null;
  readonly mergeCommit: { readonly oid: string } | null;
  readonly reviewDecision: BoardPullRequest["reviewDecision"];
  readonly mergeStateStatus?: BoardMergeStateStatus | null;
  readonly isInMergeQueue?: boolean;
  readonly mergeQueueEntry: { readonly position: number; readonly state: string } | null;
  readonly autoMergeRequest: { readonly enabledAt: string } | null;
  readonly reviewRequests: {
    readonly nodes: ReadonlyArray<{
      readonly requestedReviewer: { readonly login?: string; readonly slug?: string } | null;
    }>;
  };
  readonly latestReviews: {
    readonly nodes: ReadonlyArray<{
      readonly author: { readonly login: string; readonly __typename: string } | null;
      readonly state: string;
      readonly submittedAt: string;
    }>;
  };
  readonly commits: {
    readonly nodes: ReadonlyArray<{
      readonly commit: {
        readonly statusCheckRollup: {
          readonly state: string;
          readonly contexts: { readonly nodes: ReadonlyArray<GraphContext> };
        } | null;
      };
    }>;
  };
}

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"]);
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

function stateOf(context: GraphContext): BoardCheckState {
  if (context.__typename === "StatusContext") {
    const state = context.state ?? "";
    return state === "SUCCESS" ? "success" : FAILED.has(state) ? "failure" : "pending";
  }
  if (context.status !== "COMPLETED") return "pending";
  const conclusion = context.conclusion ?? "";
  return FAILED.has(conclusion) || conclusion === "ACTION_REQUIRED"
    ? "failure"
    : PASSED.has(conclusion)
      ? "success"
      : "pending";
}

const rollupState = (state: string | undefined): BoardCheckState =>
  !state ? "none" : state === "SUCCESS" ? "success" : FAILED.has(state) ? "failure" : "pending";

/** `waiting for review from @org/a, @org/b` names the teams still missing. */
export function lgtmMissingTeams(title: string | null | undefined): ReadonlyArray<string> {
  return [...(title ?? "").matchAll(/@[\w.-]+\/([\w.-]+)/g)].map((match) => match[1]!);
}

export function toBoardPullRequest(
  pr: GraphPullRequest,
  checks: { readonly ciCheck?: string; readonly lgtmCheck?: string } = {},
): BoardPullRequest {
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup ?? null;
  // Re-runs leave older contexts of the same name; the last one is the live one.
  const byName = new Map<string, GraphContext>();
  for (const context of rollup?.contexts.nodes ?? []) {
    byName.set(context.name ?? context.context ?? "", context);
  }
  const contexts = [...byName.values()];
  const named = (name: string) => (name ? byName.get(name) : undefined);
  const ci = named(checks.ciCheck ?? "");
  const lgtm = named(checks.lgtmCheck ?? "");
  const lgtmState = lgtm ? stateOf(lgtm) : "none";
  return {
    key: `${pr.repository.nameWithOwner.toLowerCase()}#${pr.number}`,
    repository: pr.repository.nameWithOwner,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    draft: pr.isDraft,
    state: pr.state,
    author: pr.author?.login ?? null,
    head: pr.headRefName,
    base: pr.baseRefName,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    mergeCommit: pr.mergeCommit?.oid ?? null,
    reviewDecision: pr.reviewDecision,
    mergeStateStatus: pr.mergeStateStatus ?? null,
    queue:
      pr.isInMergeQueue !== false && pr.mergeQueueEntry
        ? { position: pr.mergeQueueEntry.position, state: pr.mergeQueueEntry.state }
        : null,
    autoMerge: pr.autoMergeRequest !== null,
    reviewRequests: pr.reviewRequests.nodes.flatMap(({ requestedReviewer: reviewer }) =>
      reviewer?.login ? [reviewer.login] : reviewer?.slug ? [`team:${reviewer.slug}`] : [],
    ),
    reviews: pr.latestReviews.nodes.flatMap((review) =>
      review.author && review.author.__typename !== "Bot"
        ? [{ login: review.author.login, state: review.state, submittedAt: review.submittedAt }]
        : [],
    ),
    ci: ci
      ? { state: stateOf(ci), url: ci.detailsUrl ?? ci.targetUrl ?? null }
      : { state: rollupState(rollup?.state), url: null },
    checks: {
      total: contexts.length,
      done: contexts.filter((context) => stateOf(context) !== "pending").length,
      failing: contexts
        .filter((context) => stateOf(context) === "failure")
        .map((context) => context.name ?? context.context ?? "")
        .slice(0, 8),
    },
    lgtm: {
      state: lgtmState,
      missing: lgtmState === "success" ? [] : lgtmMissingTeams(lgtm?.title),
    },
  };
}

async function readBoardPullRequests(): Promise<BoardPullRequestsAnswer> {
  const { orgs, ciCheck, lgtmCheck } = readForkConfig().github;
  const orgFilter = orgs.length > 0 ? `${orgs.map((org) => `org:${org}`).join(" ")} ` : "";
  const since = new Date(Date.now() - MERGED_DAYS * 86_400_000).toISOString().slice(0, 10);
  const { stdout } = await withGithubDns("board PR read", () =>
    run(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${QUERY}`,
        "-f",
        `open=is:pr author:@me ${orgFilter}is:open archived:false sort:updated-desc`,
        "-f",
        `merged=is:pr author:@me ${orgFilter}is:merged merged:>=${since} sort:updated-desc`,
      ],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    ),
  );
  const answer = JSON.parse(stdout) as {
    data?: {
      viewer?: { login: string };
      open?: { nodes: ReadonlyArray<GraphPullRequest | Record<string, never>> };
      merged?: { nodes: ReadonlyArray<GraphPullRequest | Record<string, never>> };
    };
    errors?: ReadonlyArray<{ message: string }>;
  };
  if (!answer.data) throw new Error(answer.errors?.[0]?.message ?? "GitHub answered no data");
  const nodes = [...(answer.data.open?.nodes ?? []), ...(answer.data.merged?.nodes ?? [])];
  return {
    readAt: Date.now(),
    viewer: answer.data.viewer?.login ?? null,
    pullRequests: nodes
      .filter((node): node is GraphPullRequest => "number" in node)
      .map((pr) => toBoardPullRequest(pr, { ciCheck, lgtmCheck })),
  };
}

export function forkBoardPullRequestsPlugin(): Plugin {
  let held: { stamp: string; answer: BoardPullRequestsAnswer } | null = null;
  let reading: Promise<BoardPullRequestsAnswer> | null = null;
  const read = () => {
    const stamp = forkConfigStamp();
    reading ??= readBoardPullRequests()
      .then((answer) => {
        reportIntegration("GitHub board", null);
        held = { stamp, answer };
        return answer;
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
  return {
    name: "t3code-fork:board-prs",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (request, response) => {
        const force = new URL(request.url ?? "/", "http://local").searchParams.has("refresh");
        const stamp = forkConfigStamp();
        const fresh =
          held !== null &&
          held.stamp === stamp &&
          Date.now() - held.answer.readAt < FRESH_MS &&
          !force;
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        void (fresh ? Promise.resolve(held!.answer) : read()).then(
          (answer) => response.end(JSON.stringify(answer)),
          (error: unknown) => {
            reportIntegration("GitHub board", error);
            response.statusCode = 502;
            response.end(
              JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
            );
          },
        );
      });
    },
  };
}
