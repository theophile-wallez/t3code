import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { BoardPullRequest } from "../../../vite/forkBoardPullRequests";
import { linearIssueKeys } from "../sidebar/sidebarMyPullRequests.logic";
import type { SlackPullRequestPost } from "../sidebar/useSlackPullRequestPosts";

// Fork-only: turns Linear issues, local tasks, PRs, Slack review posts and T3 threads into the
// board's cards, and works out the column each card belongs in. Pure, so the rules are tested.

export type { BoardPullRequest };

export const BOARD_STAGES = [
  "backlog",
  "in_progress",
  "review_requested",
  "in_review",
  "changes_requested",
  "approved",
  "mergeable",
  "merged",
  "done",
] as const;
export type BoardStage = (typeof BOARD_STAGES)[number];

export const BOARD_STAGE_LABELS: Readonly<Record<BoardStage, string>> = {
  backlog: "Backlog",
  in_progress: "In progress",
  review_requested: "Review requested",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  mergeable: "Mergeable",
  merged: "Merged",
  done: "Done",
};

/** Local tasks have no PR or issue to read a stage from, so they carry one of these. */
export type TaskStage = "backlog" | "in_progress" | "done";

/** Merged work stays in Merged this long, then counts as shipped until deploys are tracked. */
export const MERGED_SETTLE_MS = 7 * 86_400_000;
/** Finished cards leave the Done rail after this long. */
export const DONE_KEPT_MS = 7 * 86_400_000;

export interface BoardIssue {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  /** Linear's workflow category: backlog, unstarted, started, completed, canceled, triage. */
  readonly statusType: string;
  readonly project?: string | null;
  readonly branch?: string | null;
  readonly doneAt?: string | null;
  readonly updatedAt?: string | null;
  /** GitHub PR URLs attached to the issue in Linear. */
  readonly pullRequests?: ReadonlyArray<string>;
}

export interface BoardTask {
  readonly id: string;
  readonly title: string;
  readonly stage: TaskStage;
  readonly createdAt: number;
  readonly doneAt?: number | null;
}

export interface BoardThread {
  /** `environmentId/threadId`. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  /**
   * The branch of the thread's own worktree. Threads in a shared checkout are left out: they
   * record whatever branch the checkout was on, which says nothing about their work.
   */
  readonly branch: string | null;
  readonly issueKeys: ReadonlyArray<string>;
  readonly pullRequestUrls: ReadonlyArray<string>;
  readonly updatedAt: string;
}

export type ReviewVerdict = "requested" | "in_review" | "changes_requested" | "approved";

export interface ReviewState {
  readonly verdict: ReviewVerdict;
  /** Slack names and GitHub logins, by what they last said. */
  readonly reviewing: ReadonlyArray<string>;
  readonly changes: ReadonlyArray<string>;
  readonly approved: ReadonlyArray<string>;
  /** Approval came from Slack only, so GitHub's gates may still be missing. */
  readonly slackOnlyApproval: boolean;
}

export interface StackPosition {
  /** 1 is the layer on the trunk. */
  readonly position: number;
  readonly size: number;
  /** The PR this one is built on, when it is a listed PR. */
  readonly below: string | null;
}

export interface BoardPullRequestRow {
  readonly pr: BoardPullRequest;
  readonly post: SlackPullRequestPost | null;
  readonly review: ReviewState;
  readonly stage: BoardStage;
  readonly stack: StackPosition | null;
}

export interface BoardCard {
  /** `issue:ENG-1234`, `task:<uuid>` or `pr:owner/repo#123`. */
  readonly key: string;
  readonly kind: "issue" | "task" | "pr";
  readonly title: string;
  readonly url: string | null;
  readonly issue: BoardIssue | null;
  readonly task: BoardTask | null;
  readonly prs: ReadonlyArray<BoardPullRequestRow>;
  readonly threads: ReadonlyArray<BoardThread>;
  readonly stage: BoardStage;
  /** Epoch ms of the latest activity, to order a column. */
  readonly activeAt: number;
}

const stageRank = (stage: BoardStage) => BOARD_STAGES.indexOf(stage);

export function leastAdvanced(stages: ReadonlyArray<BoardStage>): BoardStage | null {
  if (stages.length === 0) return null;
  return stages.reduce((least, stage) => (stageRank(stage) < stageRank(least) ? stage : least));
}

const EYES = new Set(["eyes"]);
const CHANGES = new Set(["speech_balloon", "comments", "left_speech_bubble"]);
const APPROVALS = new Set(["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]);

const reactionBase = (name: string) => name.split("::")[0]!;

/**
 * Who is where on a PR. Per person, a ✅ wins over their own 💬 and 👀, and a 💬 over their 👀.
 * Across people, changes requested beats approved, which beats in review. Reactions from the
 * poster and from `ignore` (the PR author's Slack names) don't count. GitHub's decision and
 * human reviews feed the same verdict.
 */
export function reviewStateOf(
  pr: Pick<BoardPullRequest, "reviewDecision" | "reviews" | "author">,
  post: SlackPullRequestPost | null,
  ignore: ReadonlySet<string> = new Set(),
): ReviewState {
  const said = new Map<string, "eyes" | "changes" | "approved">();
  const weight = { eyes: 0, changes: 1, approved: 2 } as const;
  const say = (person: string, what: "eyes" | "changes" | "approved") => {
    const held = said.get(person);
    if (held === undefined || weight[what] > weight[held]) said.set(person, what);
  };
  for (const each of post ? [post, ...(post.elsewhere ?? [])] : []) {
    for (const reaction of each.reactions) {
      const name = reactionBase(reaction.name);
      const what = APPROVALS.has(name)
        ? "approved"
        : CHANGES.has(name)
          ? "changes"
          : EYES.has(name)
            ? "eyes"
            : null;
      if (what === null) continue;
      for (const user of reaction.users ?? []) {
        if (user === each.authorName || ignore.has(user)) continue;
        say(user, what);
      }
    }
  }
  const slackApproved = [...said.values()].includes("approved");
  for (const review of pr.reviews) {
    if (review.login === pr.author) continue;
    if (review.state === "APPROVED") say(review.login, "approved");
    else if (review.state === "CHANGES_REQUESTED") say(review.login, "changes");
    else if (review.state === "COMMENTED") say(review.login, "eyes");
  }
  const who = (what: "eyes" | "changes" | "approved") =>
    [...said].filter(([, said]) => said === what).map(([person]) => person);
  const changes = who("changes");
  const approved = who("approved");
  const reviewing = who("eyes");
  const verdict: ReviewVerdict =
    changes.length > 0 || pr.reviewDecision === "CHANGES_REQUESTED"
      ? "changes_requested"
      : approved.length > 0 || pr.reviewDecision === "APPROVED"
        ? "approved"
        : reviewing.length > 0
          ? "in_review"
          : "requested";
  return {
    verdict,
    reviewing,
    changes,
    approved,
    slackOnlyApproval: verdict === "approved" && slackApproved && pr.reviewDecision !== "APPROVED",
  };
}

const MERGEABLE_STATES = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

function isMergeable(pr: BoardPullRequest, review: ReviewState): boolean {
  if (!MERGEABLE_STATES.has(pr.mergeStateStatus ?? "")) return false;
  if (review.verdict !== "approved") return false;
  if (pr.lgtm.state !== "none" && pr.lgtm.state !== "success") return false;
  if (pr.reviewDecision === "APPROVED") return true;
  if (pr.reviewDecision !== null) return false;
  const hasGithubApproval = pr.reviews.some(
    (entry) => entry.login !== pr.author && entry.state === "APPROVED",
  );
  return hasGithubApproval && pr.ci.state !== "failure" && pr.ci.state !== "pending";
}

export function pullRequestStage(pr: BoardPullRequest, review: ReviewState): BoardStage {
  if (pr.state === "MERGED") return "merged";
  if (pr.draft) return "in_progress";
  if (pr.queue !== null || isMergeable(pr, review)) return "mergeable";
  return review.verdict === "requested" ? "review_requested" : review.verdict;
}

/** Linear keys a branch and title name: the branch's first (Linear's own branch names). */
export function issueKeysIn(branch: string | null, title = ""): ReadonlyArray<string> {
  return linearIssueKeys({ headBranch: branch ?? "", title });
}

/** Each listed PR's place in its branch train, for the trains of two layers or more. */
export function stackPositions(
  prs: ReadonlyArray<BoardPullRequest>,
): ReadonlyMap<string, StackPosition> {
  const open = prs.filter((pr) => pr.state === "OPEN");
  const byHead = new Map(open.map((pr) => [`${pr.repository.toLowerCase()} ${pr.head}`, pr]));
  const belowOf = (pr: BoardPullRequest) => {
    const below = byHead.get(`${pr.repository.toLowerCase()} ${pr.base}`);
    return below && below !== pr ? below : null;
  };
  const rootOf = (pr: BoardPullRequest) => {
    let depth = 0;
    let current = pr;
    const seen = new Set([pr.key]);
    for (let below = belowOf(current); below && !seen.has(below.key); below = belowOf(current)) {
      seen.add(below.key);
      current = below;
      depth += 1;
    }
    return { root: current.key, depth };
  };
  const placed = open.map((pr) => ({ pr, ...rootOf(pr) }));
  const sizes = new Map<string, number>();
  for (const each of placed) sizes.set(each.root, (sizes.get(each.root) ?? 0) + 1);
  const positions = new Map<string, StackPosition>();
  for (const each of placed) {
    const size = sizes.get(each.root)!;
    if (size < 2) continue;
    positions.set(each.pr.key, {
      position: each.depth + 1,
      size,
      below: belowOf(each.pr)?.key ?? null,
    });
  }
  return positions;
}

export interface BuildCardsInput {
  /** Issues assigned to the viewer, on the board even without PRs. */
  readonly assigned: ReadonlyArray<BoardIssue>;
  /** Issues PRs point at, by key, read when they are not assigned. */
  readonly referenced: Readonly<Record<string, BoardIssue>>;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly prs: ReadonlyArray<BoardPullRequest>;
  /** Keyed by lowercased `owner/repo#number`. */
  readonly posts: Readonly<Record<string, SlackPullRequestPost>>;
  readonly threads: ReadonlyArray<BoardThread>;
  /** `pr:<key>` or `thread:<key>` to the card key it was attached to by hand. */
  readonly links: Readonly<Record<string, string>>;
  /** Slack names of the viewer, whose reactions on their own PRs don't count. */
  readonly selfNames?: ReadonlySet<string>;
  readonly now: number;
}

const ISSUE_DONE = new Set(["completed", "canceled", "duplicate"]);

/** Every card on the board, with the column it belongs in. */
export function buildCards(input: BuildCardsInput): ReadonlyArray<BoardCard> {
  const stacks = stackPositions(input.prs);
  const cards = new Map<
    string,
    {
      key: string;
      kind: BoardCard["kind"];
      issue: BoardIssue | null;
      task: BoardTask | null;
      prs: Array<BoardPullRequestRow>;
      threads: Array<BoardThread>;
    }
  >();
  const add = (
    key: string,
    kind: BoardCard["kind"],
    issue: BoardIssue | null,
    task: BoardTask | null = null,
  ) => {
    let card = cards.get(key);
    if (!card) {
      card = { key, kind, issue, task, prs: [], threads: [] };
      cards.set(key, card);
    }
    return card;
  };
  for (const issue of input.assigned) add(`issue:${issue.id}`, "issue", issue);
  for (const task of input.tasks) add(`task:${task.id}`, "task", null, task);

  const issueByPullRequestUrl = new Map<string, string>();
  for (const issue of [...input.assigned, ...Object.values(input.referenced)]) {
    for (const url of issue.pullRequests ?? []) {
      issueByPullRequestUrl.set(url.toLowerCase().replace(/\/$/, ""), issue.id);
    }
  }
  const issueCardFor = (id: string) => {
    const key = `issue:${id}`;
    if (cards.has(key)) return key;
    const issue = input.referenced[id] ?? null;
    add(key, "issue", issue);
    return key;
  };

  const prs = input.prs.filter((pr) => pr.state !== "CLOSED");
  const byKey = new Map(prs.map((pr) => [pr.key, pr]));
  const ownCard = (pr: BoardPullRequest): string | null => {
    const manual = input.links[`pr:${pr.key}`];
    if (manual && (cards.has(manual) || manual.startsWith("issue:"))) {
      return manual.startsWith("issue:") ? issueCardFor(manual.slice(6)) : manual;
    }
    // Title keys can be anything shaped like one (SHA-256), so they count once Linear knows
    // them; a branch key is Linear's own naming and counts right away.
    const known = issueKeysIn(pr.head, pr.title).find(
      (id) => cards.has(`issue:${id}`) || input.referenced[id] !== undefined,
    );
    const key = known ?? issueByPullRequestUrl.get(pr.url.toLowerCase()) ?? issueKeysIn(pr.head)[0];
    return key ? issueCardFor(key) : null;
  };
  const cardOfPr = new Map<string, string>();
  for (const pr of prs) {
    const own = ownCard(pr);
    if (own) cardOfPr.set(pr.key, own);
  }
  // A PR naming no issue joins the nearest layer below it that does; else its train's bottom.
  for (const pr of prs) {
    if (cardOfPr.has(pr.key)) continue;
    let card: string | null = null;
    let bottom = pr;
    const seen = new Set([pr.key]);
    for (
      let below = stacks.get(pr.key)?.below;
      below && !seen.has(below);
      below = stacks.get(below)?.below
    ) {
      seen.add(below);
      bottom = byKey.get(below) ?? bottom;
      card ??= cardOfPr.get(below) ?? null;
    }
    cardOfPr.set(pr.key, card ?? `pr:${bottom.key}`);
  }

  for (const pr of prs) {
    const key = cardOfPr.get(pr.key)!;
    const card = cards.get(key) ?? add(key, "pr", null);
    const post = input.posts[pr.key] ?? null;
    const review = reviewStateOf(pr, post, input.selfNames);
    card.prs.push({
      pr,
      post,
      review,
      stage: pullRequestStage(pr, review),
      stack: stacks.get(pr.key) ?? null,
    });
  }

  const headToCard = new Map(
    prs.map((pr) => [pr.head.toLowerCase(), cardOfPr.get(pr.key)!] as const),
  );
  const urlToCard = new Map(
    prs.map((pr) => [pr.url.toLowerCase(), cardOfPr.get(pr.key)!] as const),
  );
  for (const thread of input.threads) {
    const manual = input.links[`thread:${thread.key}`];
    const candidates = [
      manual,
      // A thread that links a whole stack still works in one worktree: its branch says where.
      thread.branch ? headToCard.get(thread.branch.toLowerCase()) : undefined,
      ...issueKeysIn(thread.branch).map((id) => `issue:${id}`),
      ...thread.issueKeys.map((id) => `issue:${id}`),
      ...thread.pullRequestUrls.map((url) => urlToCard.get(url.toLowerCase())),
    ];
    const key = candidates.find((candidate) => candidate !== undefined && cards.has(candidate));
    if (key) cards.get(key)!.threads.push(thread);
  }

  return [...cards.values()].flatMap((card): ReadonlyArray<BoardCard> => {
    const { issue, task } = card;
    const prs = card.prs.toSorted(
      (left, right) =>
        (left.stack?.position ?? 0) - (right.stack?.position ?? 0) ||
        right.pr.updatedAt.localeCompare(left.pr.updatedAt),
    );
    const stage = cardStage({ issue, task, prs, threads: card.threads }, input.now);
    const doneAt = issue?.doneAt ? Date.parse(issue.doneAt) : (task?.doneAt ?? null);
    if (stage === "done" && doneAt !== null && input.now - doneAt > DONE_KEPT_MS) return [];
    if (stage === "done" && prs.length > 0 && doneAt === null) {
      const lastMerge = Math.max(...prs.map((row) => Date.parse(row.pr.mergedAt ?? "")));
      if (input.now - lastMerge > MERGED_SETTLE_MS + DONE_KEPT_MS) return [];
    }
    const activity = [
      issue?.updatedAt ? Date.parse(issue.updatedAt) : 0,
      task?.createdAt ?? 0,
      task?.doneAt ?? 0,
      ...prs.map((row) => Date.parse(row.pr.updatedAt)),
      ...card.threads.map((thread) => Date.parse(thread.updatedAt)),
    ].filter((value) => Number.isFinite(value));
    const first = prs[0]?.pr;
    return [
      {
        key: card.key,
        kind: card.kind,
        title:
          task?.title ??
          issue?.title ??
          first?.title ??
          (card.key.startsWith("issue:") ? card.key.slice(6) : card.key),
        url: issue?.url ?? first?.url ?? null,
        issue,
        task,
        prs,
        threads: card.threads.toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
        stage,
        activeAt: Math.max(0, ...activity),
      },
    ];
  });
}

/**
 * A card with PRs takes the least advanced of them; merged work that has settled counts as
 * done. Without PRs, an issue reads its Linear status and a task its own stage, and a thread
 * started on either moves it out of the backlog.
 */
export function cardStage(
  card: {
    readonly issue: BoardIssue | null;
    readonly task: BoardTask | null;
    readonly prs: ReadonlyArray<Pick<BoardPullRequestRow, "stage" | "pr">>;
    readonly threads: ReadonlyArray<BoardThread>;
  },
  now: number,
): BoardStage {
  const issueDone = card.issue !== null && ISSUE_DONE.has(card.issue.statusType);
  const fromPrs = leastAdvanced(card.prs.map((row) => row.stage));
  if (fromPrs !== null) {
    if (fromPrs !== "merged") return fromPrs;
    if (issueDone || card.task?.stage === "done") return "done";
    const lastMerge = Math.max(...card.prs.map((row) => Date.parse(row.pr.mergedAt ?? "")));
    return now - lastMerge > MERGED_SETTLE_MS ? "done" : "merged";
  }
  if (card.task) {
    if (card.task.stage === "backlog" && card.threads.length > 0) return "in_progress";
    return card.task.stage;
  }
  if (card.issue) {
    if (issueDone) return "done";
    if (card.issue.statusType === "started" || card.threads.length > 0) return "in_progress";
    return "backlog";
  }
  return "in_progress";
}

/**
 * The viewer's Slack name, guessed as whoever posted most of the viewer's own PRs, so their
 * reactions on their own posts are ignored even when someone else posted for them.
 */
export function selfSlackNames(
  prs: ReadonlyArray<BoardPullRequest>,
  posts: Readonly<Record<string, SlackPullRequestPost>>,
): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const pr of prs) {
    const name = posts[pr.key]?.authorName;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const top = [...counts].toSorted((left, right) => right[1] - left[1])[0];
  return new Set(top ? [top[0]] : []);
}

/** Cards by column, most recent activity first. */
export function cardsByStage(
  cards: ReadonlyArray<BoardCard>,
): Readonly<Record<BoardStage, ReadonlyArray<BoardCard>>> {
  const columns: Record<BoardStage, Array<BoardCard>> = {
    backlog: [],
    in_progress: [],
    review_requested: [],
    in_review: [],
    changes_requested: [],
    approved: [],
    mergeable: [],
    merged: [],
    done: [],
  };
  for (const card of cards) columns[card.stage].push(card);
  for (const stage of BOARD_STAGES) columns[stage].sort((a, b) => b.activeAt - a.activeAt);
  return columns;
}

/** Issue keys PRs point at that aren't assigned, so their titles and attachments can be read. */
export function referencedIssueKeys(
  prs: ReadonlyArray<BoardPullRequest>,
  assigned: ReadonlyArray<BoardIssue>,
  links: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  const known = new Set(assigned.map((issue) => issue.id));
  const keys = new Set<string>();
  for (const pr of prs) {
    if (pr.state === "CLOSED") continue;
    for (const key of issueKeysIn(pr.head, pr.title)) keys.add(key);
  }
  for (const target of Object.values(links)) {
    if (target.startsWith("issue:")) keys.add(target.slice(6));
  }
  return [...keys].filter((key) => !known.has(key)).toSorted();
}
