// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";

import type { PullRequestChipData } from "../references/referenceHooks";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";

import type { DotFeedEntry } from "./dot.logic";

// Fork-only: the data behind Pip's canvas. Every open topic (a sidebar group, Pip itself, loose
// threads) with its threads as a tree, what waits on me, and the topics that finished today.

export interface OverviewPullRequest {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
}

const GITHUB_PULL_REQUEST = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/;
/** A merged PR stays on the canvas this long, so I see it land. */
const MERGED_KEPT_MS = 24 * 60 * 60_000;

/** A thread's GitHub PRs still worth showing: open ones and ones merged in the last day. */
export function overviewPullRequests(
  links: ReadonlyArray<ThreadPullRequestLink>,
  now: number,
): ReadonlyArray<OverviewPullRequest> {
  const byKey = new Map<string, OverviewPullRequest>();
  for (const link of visibleThreadPullRequests(links)) {
    const state = link.snapshot?.state;
    if (state === "closed") continue;
    if (state === "merged" && !(now - Date.parse(link.snapshot?.mergedAt ?? "") < MERGED_KEPT_MS))
      continue;
    const match = GITHUB_PULL_REQUEST.exec(link.url);
    if (!match) continue;
    const pr = { repo: match[1]!.toLowerCase(), number: Number(match[2]), url: link.url };
    byKey.set(`${pr.repo}#${pr.number}`, pr);
  }
  return [...byKey.values()];
}

export type PullRequestTone = "idle" | "running" | "failed" | "waiting" | "done";

export interface PullRequestProgress {
  readonly tone: PullRequestTone;
  readonly label: string;
  /** 1 draft, 2 CI, 3 review, 4 approved or merging; `PULL_REQUEST_STEPS` once merged. */
  readonly step: number;
}

export const PULL_REQUEST_STEPS = 4;

/** Where a PR stands on its way to merged, in one word or two. */
export function pullRequestProgress(chip: PullRequestChipData): PullRequestProgress {
  if (chip.state === "MERGED") return { tone: "done", label: "merged", step: PULL_REQUEST_STEPS };
  if (chip.state === "CLOSED") return { tone: "idle", label: "closed", step: 0 };
  if (chip.draft) return { tone: "idle", label: "draft", step: 1 };
  const { checks } = chip;
  if (checks.failed > 0) return { tone: "failed", label: `${checks.failed} failing`, step: 2 };
  if (checks.done < checks.total)
    return { tone: "running", label: `CI ${checks.done}/${checks.total}`, step: 2 };
  if (chip.reviewDecision === "CHANGES_REQUESTED")
    return { tone: "failed", label: "changes asked", step: 3 };
  const approved =
    chip.reviewDecision === "APPROVED" ||
    (chip.approvals != null &&
      chip.approvals.total > 0 &&
      chip.approvals.met >= chip.approvals.total);
  if (!approved) return { tone: "waiting", label: "in review", step: 3 };
  return { tone: "running", label: chip.queuePosition != null ? "in queue" : "approved", step: 4 };
}

export type OverviewNodeState =
  | "needsYou"
  | "running"
  | "queued"
  | "failed"
  | "fresh"
  | "idle"
  | "done";

export interface OverviewThread {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly group: { readonly id: string; readonly name: string } | null;
  readonly parentThreadId: string | null;
  readonly running: boolean;
  readonly queued: boolean;
  readonly needsInput: "approval" | "input" | null;
  readonly failed: boolean;
  /** When the run under way started. */
  readonly runningSince: number | null;
  readonly createdAt: number;
  /** When its latest run started, running or not: replaying the day needs it. */
  readonly startedAt: number | null;
  /** When its latest run ended; `null` while one runs or when it never ran. */
  readonly completedAt: number | null;
  readonly lastVisitedAt: number | null;
  readonly settledAt: number | null;
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly archived: boolean;
  readonly activityAt: number;
  readonly pullRequests: ReadonlyArray<OverviewPullRequest>;
  readonly issues: ReadonlyArray<{ readonly key: string; readonly url: string }>;
}

export interface OverviewNode {
  readonly thread: OverviewThread;
  readonly state: OverviewNodeState;
  readonly children: ReadonlyArray<OverviewNode>;
  /** Children finished today that the tree folds into a "+N done" node until I open it. */
  readonly folded: ReadonlyArray<OverviewNode>;
}

/** Something Pip said that waits on my answer. */
export interface OverviewAsk {
  readonly id: string;
  readonly headline: string;
  /** Pip's whole message, Markdown. */
  readonly body: string;
  readonly at: number;
  readonly level: "ping" | "question";
  /**
   * Yes/No, Ship/Not yet when Pip waits for my "ship" on something I looked at, or a pending
   * question form of Pip's that I answer in its thread.
   */
  readonly answers: "yesNo" | "ship" | "form";
  readonly threadIds: ReadonlyArray<string>;
  readonly prNumbers: ReadonlyArray<number>;
}

/** `today` holds what I pinned to keep near Pip, wherever its group is. */
export type OverviewTopicKind = "group" | "pip" | "loose" | "today";

export interface OverviewTopic {
  readonly key: string;
  readonly name: string;
  readonly kind: OverviewTopicKind;
  readonly roots: ReadonlyArray<OverviewNode>;
  readonly counts: Readonly<Record<OverviewNodeState, number>>;
  readonly asks: ReadonlyArray<OverviewAsk>;
  readonly lastActivityAt: number;
  readonly pullRequests: ReadonlyArray<OverviewPullRequest>;
  /** Nothing left open: it only had work that finished today. */
  readonly wrapped: boolean;
}

export type OverviewMove =
  | { readonly kind: "input"; readonly topicKey: string; readonly thread: OverviewThread }
  | { readonly kind: "ask"; readonly topicKey: string; readonly ask: OverviewAsk }
  | { readonly kind: "result"; readonly topicKey: string; readonly thread: OverviewThread };

export interface Overview {
  readonly moves: ReadonlyArray<OverviewMove>;
  /** Threads stopped on me plus Pip's open questions: what the switch and the amber glow count. */
  readonly waiting: number;
  readonly topics: ReadonlyArray<OverviewTopic>;
  readonly wrapped: ReadonlyArray<OverviewTopic>;
  readonly totals: Readonly<Record<OverviewNodeState, number>>;
}

export const PIP_TOPIC_KEY = "pip";
const TODAY_TOPIC_KEY = "__today";
/** How many threads I can pin near Pip at once. */
export const MAX_PINS = 5;
const LOOSE_TOPIC_KEY = "loose";
/** Done children each node still shows before folding the rest into a count. */
const DONE_CHILDREN_SHOWN = 2;

const ATTENTION: ReadonlyArray<OverviewNodeState> = ["needsYou", "fresh"];
const NEEDS_ME: ReadonlyArray<OverviewNodeState> = ["needsYou", "fresh", "failed"];
const ORDER: Record<OverviewNodeState, number> = {
  needsYou: 0,
  failed: 1,
  fresh: 2,
  running: 3,
  queued: 4,
  idle: 5,
  done: 6,
};

function emptyCounts(): Record<OverviewNodeState, number> {
  return { needsYou: 0, running: 0, queued: 0, failed: 0, fresh: 0, idle: 0, done: 0 };
}

export function overviewNodeState(thread: OverviewThread): OverviewNodeState {
  if (thread.needsInput) return "needsYou";
  if (thread.running) return "running";
  if (thread.queued) return "queued";
  if (thread.settled) return "done";
  if (thread.failed) return "failed";
  if (
    thread.completedAt !== null &&
    (thread.lastVisitedAt === null || thread.completedAt > thread.lastVisitedAt)
  ) {
    return "fresh";
  }
  return "idle";
}

function compareNodes(a: OverviewNode, b: OverviewNode) {
  return ORDER[a.state] - ORDER[b.state] || b.thread.activityAt - a.thread.activityAt;
}

const FRICTION = /^friction\b/i;

/**
 * The overview at `now`: `dayStart` is local midnight. `pipName` names Pip's own threads
 * ("Pip · dot", "Pip · Live event dispatcher"), which form the Pip topic whatever their group.
 */
export function buildOverview(input: {
  readonly threads: ReadonlyArray<OverviewThread>;
  readonly asks: ReadonlyArray<OverviewAsk>;
  readonly pipName: string;
  readonly pipThreadId: string;
  readonly dayStart: number;
  /** Threads I pinned, in pin order: they leave their topic for a Today cluster. */
  readonly pins?: ReadonlyArray<string>;
}): Overview {
  const pipPrefix = `${input.pipName} ·`;
  const ownGroup = `${input.pipName.toLowerCase()}'s `;
  // Pip's own plumbing (its home, dispatcher, insights runs), friction fixes (Pip's business: one
  // that needs me reaches me as Pip's ask) and every worker under them never show.
  const all = new Map(input.threads.map((thread) => [thread.id, thread]));
  const plumbing = new Map<string, boolean>();
  const isPlumbing = (thread: OverviewThread): boolean => {
    const known = plumbing.get(thread.id);
    if (known !== undefined) return known;
    plumbing.set(thread.id, false);
    const parent = thread.parentThreadId === null ? undefined : all.get(thread.parentThreadId);
    const result =
      thread.id === input.pipThreadId ||
      thread.title.startsWith(pipPrefix) ||
      FRICTION.test(thread.title) ||
      (thread.group !== null && FRICTION.test(thread.group.name)) ||
      (parent !== undefined && isPlumbing(parent));
    plumbing.set(thread.id, result);
    return result;
  };
  const byId = new Map<string, OverviewThread>();
  for (const thread of input.threads) {
    if (isPlumbing(thread)) continue;
    // Settled threads count only on the day they settled; snoozed and archived ones not at all.
    if (thread.archived || thread.snoozed) continue;
    if (thread.settled && (thread.settledAt ?? thread.activityAt) < input.dayStart) continue;
    byId.set(thread.id, thread);
  }
  const pins = (input.pins ?? []).filter((id) => byId.has(id)).slice(0, MAX_PINS);
  const pinned = new Set(pins);
  const childrenOf = new Map<string, Array<OverviewThread>>();
  const roots: Array<OverviewThread> = [];
  for (const thread of byId.values()) {
    if (pinned.has(thread.id)) roots.push(thread);
    else if (thread.parentThreadId !== null && byId.has(thread.parentThreadId)) {
      const list = childrenOf.get(thread.parentThreadId) ?? [];
      list.push(thread);
      childrenOf.set(thread.parentThreadId, list);
    } else if (thread.parentThreadId === null || !thread.settled) {
      // A finished child whose parent left the overview is noise, not a topic of its own.
      roots.push(thread);
    }
  }

  const nodeOf = (thread: OverviewThread): OverviewNode => {
    const children = (childrenOf.get(thread.id) ?? []).map(nodeOf).toSorted(compareNodes);
    const open = children.filter((child) => child.state !== "done");
    const done = children.filter((child) => child.state === "done");
    return {
      thread,
      state: overviewNodeState(thread),
      children: [...open, ...done.slice(0, DONE_CHILDREN_SHOWN)],
      folded: done.slice(DONE_CHILDREN_SHOWN),
    };
  };

  const topicKeyOf = (thread: OverviewThread) =>
    pinned.has(thread.id) ? TODAY_TOPIC_KEY : (thread.group?.id ?? LOOSE_TOPIC_KEY);

  // A group of Pip's own ("Pip's work") is its to-do list: only what needs me shows.
  const needsMe = (node: OverviewNode): OverviewNode | null => {
    const children = node.children.flatMap((child) => needsMe(child) ?? []);
    if (!NEEDS_ME.includes(node.state) && children.length === 0) return null;
    return { ...node, children, folded: [] };
  };

  const buckets = new Map<
    string,
    { name: string; kind: OverviewTopicKind; own?: boolean; nodes: Array<OverviewNode> }
  >();
  for (const thread of roots) {
    const key = topicKeyOf(thread);
    const bucket = buckets.get(key) ?? {
      name:
        key === TODAY_TOPIC_KEY
          ? "Pinned today"
          : key === LOOSE_TOPIC_KEY
            ? "Loose threads"
            : thread.group!.name,
      kind: key === TODAY_TOPIC_KEY ? "today" : key === LOOSE_TOPIC_KEY ? "loose" : "group",
      nodes: [],
    };
    bucket.own = bucket.kind === "group" && bucket.name.toLowerCase().startsWith(ownGroup);
    const node = bucket.own ? needsMe(nodeOf(thread)) : nodeOf(thread);
    if (node) bucket.nodes.push(node);
    buckets.set(key, bucket);
  }

  // An ask belongs to the topic of a thread or PR it names; otherwise it stays with Pip.
  const threadTopic = new Map<string, string>();
  const prTopic = new Map<number, string>();
  for (const [key, bucket] of buckets) {
    const visit = (node: OverviewNode) => {
      threadTopic.set(node.thread.id, key);
      for (const pr of node.thread.pullRequests) prTopic.set(pr.number, key);
      node.children.forEach(visit);
    };
    bucket.nodes.forEach(visit);
  }
  const asksByTopic = new Map<string, Array<OverviewAsk>>();
  const askTopic = (ask: OverviewAsk) => {
    for (const id of ask.threadIds) {
      const key = threadTopic.get(id);
      if (key && key !== PIP_TOPIC_KEY) return key;
    }
    for (const number of ask.prNumbers) {
      const key = prTopic.get(number);
      if (key && key !== PIP_TOPIC_KEY) return key;
    }
    return PIP_TOPIC_KEY;
  };
  for (const ask of input.asks) {
    const key = askTopic(ask);
    if (!buckets.has(key)) buckets.set(key, { name: input.pipName, kind: "pip", nodes: [] });
    const list = asksByTopic.get(key) ?? [];
    list.push(ask);
    asksByTopic.set(key, list);
  }

  const totals = emptyCounts();
  const topics: Array<OverviewTopic> = [];
  for (const [key, bucket] of buckets) {
    const counts = emptyCounts();
    const pullRequests = new Map<string, OverviewPullRequest>();
    let lastActivityAt = 0;
    const asks = (asksByTopic.get(key) ?? []).toSorted((a, b) => b.at - a.at);
    if (bucket.nodes.length === 0 && asks.length === 0) continue;
    // Counts every thread under the topic, folded ones too; Pip's own groups count what shows.
    const visit = (node: OverviewNode | OverviewThread) => {
      const thread = "thread" in node ? node.thread : node;
      counts[overviewNodeState(thread)] += 1;
      lastActivityAt = Math.max(lastActivityAt, thread.activityAt);
      for (const pr of thread.pullRequests) pullRequests.set(`${pr.repo}#${pr.number}`, pr);
      if ("thread" in node && bucket.own) node.children.forEach(visit);
      else for (const child of childrenOf.get(thread.id) ?? []) visit(child);
    };
    for (const node of bucket.nodes) visit(bucket.own ? node : node.thread);
    for (const ask of asks) lastActivityAt = Math.max(lastActivityAt, ask.at);
    for (const state of Object.keys(counts) as Array<OverviewNodeState>) {
      totals[state] += counts[state];
    }
    topics.push({
      key,
      name: bucket.name,
      kind: bucket.kind,
      // Pins keep the order I pinned them in.
      roots:
        bucket.kind === "today"
          ? bucket.nodes.toSorted((a, b) => pins.indexOf(a.thread.id) - pins.indexOf(b.thread.id))
          : bucket.nodes.toSorted(compareNodes),
      counts,
      asks,
      lastActivityAt,
      pullRequests: [...pullRequests.values()],
      wrapped:
        asks.length === 0 &&
        bucket.kind !== "pip" &&
        bucket.kind !== "today" &&
        bucket.nodes.every((node) => node.state === "done"),
    });
  }

  const attention = (topic: OverviewTopic) =>
    topic.asks.length + ATTENTION.reduce((sum, state) => sum + topic.counts[state], 0);
  const sorted = topics.toSorted(
    (a, b) =>
      // Pip leads: it is where everything starts.
      Number(b.kind === "pip") - Number(a.kind === "pip") ||
      attention(b) - attention(a) ||
      b.counts.running - a.counts.running ||
      b.lastActivityAt - a.lastActivityAt,
  );

  const moves: Array<OverviewMove> = [];
  for (const topic of sorted) {
    const walk = (node: OverviewNode) => {
      if (node.state === "needsYou") {
        moves.push({ kind: "input", topicKey: topic.key, thread: node.thread });
      }
      node.children.forEach(walk);
    };
    topic.roots.forEach(walk);
  }
  for (const topic of sorted) {
    for (const ask of topic.asks) moves.push({ kind: "ask", topicKey: topic.key, ask });
  }
  for (const topic of sorted) {
    // Only roots: a fresh worker result reaches me through its parent, not on its own.
    for (const node of topic.roots) {
      if (node.state === "fresh" && topic.kind !== "pip") {
        moves.push({ kind: "result", topicKey: topic.key, thread: node.thread });
      }
    }
  }

  return {
    moves,
    waiting: moves.filter((move) => move.kind !== "result").length,
    topics: sorted.filter((topic) => !topic.wrapped),
    wrapped: sorted.filter((topic) => topic.wrapped),
    totals,
  };
}

/**
 * A thread as it stood at `at`, from the times it carries: created, its latest run started and
 * ended, settled, last opened. `null` before it existed. Only the latest run is known, so an
 * earlier run of the same thread replays as idle.
 */
export function threadAt(thread: OverviewThread, at: number): OverviewThread | null {
  if (thread.createdAt > at) return null;
  const started = thread.startedAt !== null && thread.startedAt <= at;
  const ended = thread.completedAt !== null && thread.completedAt <= at;
  // A thread stopped on me now stopped around its last activity, and worked until then.
  const waiting = thread.needsInput !== null && at >= thread.activityAt;
  const running =
    started &&
    (thread.completedAt !== null
      ? !ended
      : thread.running || (thread.needsInput !== null && !waiting));
  const settled = thread.settled && thread.settledAt !== null && thread.settledAt <= at;
  const events = [
    thread.createdAt,
    thread.startedAt,
    thread.completedAt,
    thread.settledAt,
    thread.lastVisitedAt,
    thread.activityAt,
  ];
  return {
    ...thread,
    running,
    queued: false,
    needsInput: waiting ? thread.needsInput : null,
    failed: thread.failed && ended,
    runningSince: running ? thread.startedAt : null,
    completedAt: ended ? thread.completedAt : null,
    lastVisitedAt:
      thread.lastVisitedAt !== null && thread.lastVisitedAt <= at ? thread.lastVisitedAt : null,
    settled,
    settledAt: settled ? thread.settledAt : null,
    // The last thing that happened by then, so activity only moves when something happens.
    activityAt: Math.max(...events.map((time) => (time !== null && time <= at ? time : 0))),
  };
}

/** The overview as it stood at `at`, for replaying the day. */
export function overviewAt(input: Parameters<typeof buildOverview>[0], at: number): Overview {
  return buildOverview({
    ...input,
    threads: input.threads.flatMap((thread) => threadAt(thread, at) ?? []),
    asks: input.asks.filter((ask) => ask.at <= at),
  });
}

/** When the work the overview shows happened today, for the marks along the replay slider. */
export function replayMarks(
  overview: Overview,
  dayStart: number,
): Array<{ readonly at: number; readonly kind: "started" | "finished" | "asked" }> {
  const marks: Array<{ at: number; kind: "started" | "finished" | "asked" }> = [];
  const visit = (node: OverviewNode) => {
    const { startedAt, completedAt } = node.thread;
    if (startedAt !== null && startedAt >= dayStart) marks.push({ at: startedAt, kind: "started" });
    if (completedAt !== null && completedAt >= dayStart) {
      marks.push({ at: completedAt, kind: "finished" });
    }
    node.children.forEach(visit);
  };
  for (const topic of [...overview.topics, ...overview.wrapped]) {
    topic.roots.forEach(visit);
    for (const ask of topic.asks) {
      if (ask.at >= dayStart) marks.push({ at: ask.at, kind: "asked" });
    }
  }
  return marks;
}

const THREAD_LINK = /t3-thread:\/\/v2\/[^/\s)]+\/([^\s)]+)/g;
const PR_LINK = /github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g;
const PR_HASH = /(?:^|[\s([])#(\d{3,7})\b/g;

/** The threads and PRs a Pip message names, which place its ask in a topic. */
export function askReferences(text: string) {
  const threadIds = new Set<string>();
  const prNumbers = new Set<number>();
  for (const match of text.matchAll(THREAD_LINK)) threadIds.add(decodeURIComponent(match[1]!));
  for (const match of text.matchAll(PR_LINK)) prNumbers.add(Number(match[1]));
  for (const match of text.matchAll(PR_HASH)) prNumbers.add(Number(match[1]));
  return { threadIds: [...threadIds], prNumbers: [...prNumbers] };
}

/**
 * The question a Pip reply ends on, if it ends on one: its last sentence with a `?`. A reply that
 * only reports something waits on nothing.
 */
export function trailingQuestion(text: string): string | null {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((each) => each.trim())
    .filter(Boolean);
  const last = paragraphs.at(-1);
  if (!last || !last.includes("?")) return null;
  const sentences = last.split(/(?<=[.!?])\s+/);
  const question = sentences.findLast((sentence) => sentence.trim().endsWith("?"));
  return question ? question.replace(/^[-*>\s]+/, "").trim() : null;
}

/** A question form Pip opened in its thread. */
export interface PipQuestionForm {
  readonly id: string;
  readonly at: number;
  readonly question: string;
  /** When I answered it; `null` while it waits, or when another thread's agent answered. */
  readonly answeredAt: number | null;
  readonly open: boolean;
}

/** One of my messages to Pip, with the context records it carried. */
export interface MyPipMessage {
  readonly text: string;
  readonly records: ReadonlyArray<unknown>;
}

/**
 * Pip's messages I answered by pointing at them: a reply to a bubble (a `response` record), a
 * selection I cited (a `t3-citation:` link, and the `pip-citations` record beside it). A reply can
 * land inside the very run that asked, before that run ends, so time alone misses it.
 */
export function answeredMessageIds(messages: ReadonlyArray<MyPipMessage>): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const { citation } of collectAssistantCitations(message.text)) {
      ids.add(citation.messageId as string);
    }
    for (const record of message.records) {
      if (typeof record !== "object" || record === null) continue;
      const { kind, citation, payload } = record as {
        kind?: unknown;
        citation?: { messageId?: unknown } | null;
        payload?: { messages?: ReadonlyArray<{ messageId?: unknown }> } | null;
      };
      if (kind === "response" && typeof citation?.messageId === "string") {
        ids.add(citation.messageId);
      }
      if (kind === "pip-citations") {
        for (const cited of payload?.messages ?? []) {
          if (typeof cited.messageId === "string") ids.add(cited.messageId);
        }
      }
    }
  }
  return ids;
}

/** Pip's questions older than this have either been answered elsewhere or gone stale. */
const ASK_WINDOW_MS = 36 * 60 * 60_000;

/**
 * What Pip still waits on me for: its question forms still open, and its replies that end on a
 * question, a ping or a request for my "ship" that nothing resolved since. Answering a form counts
 * as replying.
 */
export function pipAsks(input: {
  /** Pip's feed, newest first. */
  readonly feed: ReadonlyArray<DotFeedEntry>;
  readonly forms: ReadonlyArray<PipQuestionForm>;
  /** Pip's messages I replied to or cited: each closes the question it asked, whenever I did. */
  readonly answered?: ReadonlySet<string>;
  readonly dismissed: ReadonlySet<string>;
  readonly now: number;
}): Array<OverviewAsk> {
  const mine: Array<number> = [];
  const replies: Array<{
    id: string;
    at: number;
    threadIds: Array<string>;
    prNumbers: Array<number>;
  }> = [];
  const asks: Array<OverviewAsk> = [];
  for (const entry of input.feed) {
    if (entry.trigger.kind === "you") mine.push(entry.at);
    for (const steer of entry.steered) mine.push(steer.at);
    if (!entry.reply || !entry.response || entry.working || entry.reply.level === "quiet") continue;
    const at = entry.completedAt ?? entry.at;
    const id = entry.response.messageId;
    const refs = askReferences(entry.reply.body);
    replies.push({ id, at, ...refs });
    if (input.now - at > ASK_WINDOW_MS || input.dismissed.has(id)) continue;
    const ship = asksForShip(entry.reply.body);
    const question = ship ? null : trailingQuestion(entry.reply.body);
    if (entry.reply.level !== "ping" && question === null && !ship) continue;
    asks.push({
      id,
      headline: question ?? entry.reply.headline,
      body: entry.reply.body,
      at,
      level: entry.reply.level === "ping" ? "ping" : "question",
      answers: ship ? "ship" : "yesNo",
      ...refs,
    });
  }
  for (const form of input.forms) if (form.answeredAt !== null) mine.push(form.answeredAt);
  const forms = input.forms.flatMap((form): Array<OverviewAsk> =>
    form.open
      ? [
          {
            id: `form:${form.id}`,
            headline: form.question,
            body: form.question,
            at: form.at,
            level: "question",
            answers: "form",
            ...askReferences(form.question),
          },
        ]
      : [],
  );
  const answered = input.answered ?? new Set<string>();
  return [
    ...forms,
    ...openAsks(
      asks.filter((ask) => !answered.has(ask.id)),
      { mine, replies },
    ),
  ];
}

/**
 * Pip's questions still open. One is resolved once I wrote anything after it, or once a later Pip
 * reply about the same threads or PRs closed it.
 */
export function openAsks(
  asks: ReadonlyArray<OverviewAsk>,
  history: {
    /** When I sent each of my messages to Pip. */
    readonly mine: ReadonlyArray<number>;
    readonly replies: ReadonlyArray<{
      readonly id: string;
      readonly at: number;
      readonly threadIds: ReadonlyArray<string>;
      readonly prNumbers: ReadonlyArray<number>;
    }>;
  },
): Array<OverviewAsk> {
  const lastMine = Math.max(-Infinity, ...history.mine);
  return asks.filter(
    (ask) =>
      lastMine <= ask.at &&
      !history.replies.some(
        (reply) =>
          reply.id !== ask.id &&
          reply.at > ask.at &&
          (reply.threadIds.some((id) => ask.threadIds.includes(id)) ||
            reply.prNumbers.some((number) => ask.prNumbers.includes(number))),
      ),
  );
}

const SHIP_REQUEST = /\bsay\s+[“"'`*]*ship\b/i;

/** Whether a Pip reply waits for my "ship" (a render or change it showed me). */
export function asksForShip(text: string) {
  return SHIP_REQUEST.test(text);
}

/** What I type in a topic's composer reaches Pip as one line that names the topic. */
export function topicMessage(topic: string, text: string) {
  return `Re ${topic}: ${text.trim()}`;
}

/** What I said in a message sent from this topic's composer, or `null` for any other message. */
export function topicMessageText(topic: string, message: string): string | null {
  const prefix = `Re ${topic}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : null;
}
