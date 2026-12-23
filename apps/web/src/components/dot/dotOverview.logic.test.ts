import { describe, expect, it } from "vite-plus/test";

import type { ThreadPullRequestLink } from "@t3tools/contracts";

import type { PullRequestChipData } from "../references/referenceHooks";
import { formatAssistantCitationHref } from "@t3tools/shared/assistantCitations";

import { parseDotReply, type DotFeedEntry } from "./dot.logic";
import {
  answeredMessageIds,
  askReferences,
  asksForShip,
  buildOverview,
  openAsks,
  overviewAt,
  overviewNodeState,
  pipAsks,
  threadAt,
  overviewPullRequests,
  pullRequestProgress,
  topicMessage,
  topicMessageText,
  trailingQuestion,
  type OverviewAsk,
  type OverviewThread,
} from "./dotOverview.logic";

const DAY = 1_000_000;

function thread(id: string, patch: Partial<OverviewThread> = {}): OverviewThread {
  return {
    environmentId: "env",
    id,
    title: id,
    group: null,
    parentThreadId: null,
    running: false,
    queued: false,
    needsInput: null,
    failed: false,
    runningSince: null,
    createdAt: 0,
    startedAt: null,
    completedAt: null,
    lastVisitedAt: null,
    settledAt: null,
    settled: false,
    snoozed: false,
    archived: false,
    activityAt: DAY + 10,
    pullRequests: [],
    issues: [],
    ...patch,
  };
}

function ask(id: string, patch: Partial<OverviewAsk> = {}): OverviewAsk {
  return {
    id,
    headline: `${id}?`,
    body: id,
    at: DAY + 20,
    level: "question",
    answers: "yesNo",
    threadIds: [],
    prNumbers: [],
    ...patch,
  };
}

const GROUP = { id: "g1", name: "Workspace isolation" };

const overviewOf = (
  threads: ReadonlyArray<OverviewThread>,
  asks: ReadonlyArray<OverviewAsk> = [],
) => buildOverview({ threads, asks, pipName: "Pip", pipThreadId: "pip-home", dayStart: DAY });

describe("overviewNodeState", () => {
  it.each([
    ["a question waits, even mid-run", { needsInput: "input", running: true }, "needsYou"],
    ["running", { running: true, completedAt: DAY }, "running"],
    ["queued", { queued: true }, "queued"],
    ["settled beats an unread result", { settled: true, completedAt: DAY + 5 }, "done"],
    ["failed", { failed: true, completedAt: DAY + 5 }, "failed"],
    ["finished after my last visit", { completedAt: DAY + 5, lastVisitedAt: DAY + 1 }, "fresh"],
    ["finished before my last visit", { completedAt: DAY + 5, lastVisitedAt: DAY + 9 }, "idle"],
  ] as const)("%s", (_name, patch, state) => {
    expect(overviewNodeState(thread("t", patch))).toBe(state);
  });
});

describe("buildOverview", () => {
  it("groups threads by sidebar group and nests workers, without Pip's plumbing or friction", () => {
    const overview = overviewOf([
      thread("design", { group: GROUP, running: true }),
      thread("worker", { group: GROUP, parentThreadId: "design", needsInput: "input" }),
      thread("pip-home", { group: GROUP, running: true }),
      thread("Pip · Live event dispatcher", { running: true }),
      thread("triage", { parentThreadId: "Pip · Live event dispatcher", needsInput: "input" }),
      thread("fix", { group: { id: "f", name: "Friction fixes" }, needsInput: "input" }),
      thread("Friction: pre-commit lint", { group: GROUP, completedAt: DAY + 5 }),
      thread("loose", { completedAt: DAY + 5 }),
    ]);
    const topics = new Map(overview.topics.map((topic) => [topic.key, topic]));
    expect([...topics.keys()].toSorted()).toEqual(["g1", "loose"]);
    const isolation = topics.get("g1")!;
    expect(isolation.roots.map((root) => root.thread.id)).toEqual(["design"]);
    expect(isolation.roots[0]!.children.map((child) => child.thread.id)).toEqual(["worker"]);
    expect(isolation.counts).toMatchObject({ running: 1, needsYou: 1 });
    expect(overview.totals.running).toBe(1);
    expect(overview.waiting).toBe(1);
  });

  it("shows only what needs me in a group of Pip's own", () => {
    const own = { id: "own", name: "Pip's work" };
    const overview = overviewOf([
      thread("running", { group: own, running: true }),
      thread("idle", { group: own, completedAt: DAY + 1, lastVisitedAt: DAY + 2 }),
      thread("result", { group: own, completedAt: DAY + 5, lastVisitedAt: DAY + 1 }),
      thread("parent", { group: own, running: true }),
      thread("stuck", { group: own, parentThreadId: "parent", needsInput: "approval" }),
      thread("only-running", { group: { id: "own2", name: "Pip's chores" }, running: true }),
    ]);
    const topic = overview.topics.find((each) => each.key === "own")!;
    expect(topic.roots.map((root) => root.thread.id).toSorted()).toEqual(["parent", "result"]);
    expect(topic.roots.find((root) => root.thread.id === "parent")!.children).toHaveLength(1);
    expect(topic.counts).toMatchObject({ running: 1, needsYou: 1, fresh: 1, idle: 0 });
    expect(overview.topics.some((each) => each.key === "own2")).toBe(false);
  });

  it("leaves out what is snoozed, archived or settled before today, and folds old finished workers", () => {
    const overview = overviewOf([
      thread("snoozed", { snoozed: true }),
      thread("archived", { archived: true }),
      thread("settled-yesterday", { settled: true, settledAt: DAY - 1 }),
      thread("parent", { group: GROUP, running: true }),
      ...["a", "b", "c", "d"].map((id) =>
        thread(id, { group: GROUP, parentThreadId: "parent", settled: true, settledAt: DAY + 1 }),
      ),
    ]);
    expect(overview.topics.map((topic) => topic.key)).toEqual(["g1"]);
    const parent = overview.topics[0]!.roots[0]!;
    expect(parent.children).toHaveLength(2);
    expect(parent.folded).toHaveLength(2);
    expect(overview.topics[0]!.counts.done).toBe(4);
  });

  it("counts what waits on me: questions and Pip's asks, with fresh results apart", () => {
    const overview = overviewOf(
      [
        thread("design", { group: GROUP, running: true }),
        thread("worker", { group: GROUP, parentThreadId: "design", needsInput: "approval" }),
        thread("review", { completedAt: DAY + 5 }),
        thread("Pip · Session insights", { completedAt: DAY + 5 }),
      ],
      [ask("scope", { threadIds: ["design"] }), ask("general")],
    );
    expect(overview.moves.map((move) => move.kind).toSorted()).toEqual([
      "ask",
      "ask",
      "input",
      "result",
    ]);
    expect(overview.waiting).toBe(3);
    const byKey = new Map(overview.topics.map((topic) => [topic.key, topic]));
    expect(byKey.get("g1")!.asks.map((each) => each.id)).toEqual(["scope"]);
    expect(byKey.get("pip")!.asks.map((each) => each.id)).toEqual(["general"]);
  });

  it("moves topics whose work all finished today out of the open topics", () => {
    const overview = overviewOf([
      thread("shipped", { group: GROUP, settled: true, settledAt: DAY + 2 }),
      thread("open"),
    ]);
    expect(overview.topics.map((topic) => topic.key)).toEqual(["loose"]);
    expect(overview.wrapped.map((topic) => topic.key)).toEqual(["g1"]);
  });
});

describe("Pip's asks", () => {
  it.each([
    ["Done. Want me to open the PR?", "Want me to open the PR?"],
    ["Is it ok? I shipped it anyway.", "Is it ok?"],
    ["All green, nothing to do.", null],
  ])("trailingQuestion(%j)", (text, question) => {
    expect(trailingQuestion(text)).toBe(question);
  });

  it("knows a render waiting for my ship and the threads and PRs a reply names", () => {
    expect(asksForShip('If it looks right, say "ship".')).toBe(true);
    expect(asksForShip("It shipped.")).toBe(false);
    expect(
      askReferences(
        "See [the thread](t3-thread://v2/env/mcp:abc) and [#111325](https://github.com/o/r/pull/111325), plus #107502.",
      ),
    ).toEqual({ threadIds: ["mcp:abc"], prNumbers: [111325, 107502] });
  });

  it("closes a question once I wrote after it or Pip followed up on the same work", () => {
    const asks = [
      ask("answered", { at: DAY + 10 }),
      ask("followed-up", { at: DAY + 30, prNumbers: [111325] }),
      ask("other-pr", { at: DAY + 30, prNumbers: [107502] }),
      ask("still-open", { at: DAY + 50 }),
    ];
    const open = openAsks(asks, {
      mine: [DAY + 20],
      replies: [
        { id: "followed-up", at: DAY + 30, threadIds: [], prNumbers: [111325] },
        { id: "later", at: DAY + 40, threadIds: [], prNumbers: [111325] },
      ],
    });
    expect(open.map((each) => each.id)).toEqual(["other-pr", "still-open"]);
  });

  it("counts answering Pip's question form as replying, and keeps a form open until answered", () => {
    const reply = (id: string, at: number, text: string): DotFeedEntry => ({
      runId: id,
      at,
      completedAt: at,
      working: false,
      queued: false,
      failed: false,
      trigger: { kind: "session", threadId: "worker" as never },
      steered: [],
      earlier: [],
      reply: parseDotReply(text),
      response: { messageId: id, itemId: id as never, text },
      renders: [],
    });
    const form = (id: string, at: number, answeredAt: number | null, open = false) => ({
      id,
      at,
      question: `${id}?`,
      answeredAt,
      open,
    });
    const asks = pipAsks({
      feed: [
        reply("after-form", DAY + 40, "[ping] PR 5\n\nWhich storage should it use?"),
        reply("before-form", DAY + 10, "[ping] UM design\n\nSwitch PR 5 to a workspace check?"),
      ],
      forms: [form("answered", DAY + 20, DAY + 30), form("pending", DAY + 50, null, true)],
      dismissed: new Set(),
      now: DAY + 60,
    });
    expect(asks.map((each) => [each.id, each.answers])).toEqual([
      ["form:pending", "form"],
      ["after-form", "yesNo"],
    ]);
  });

  it("closes a question I replied to or cited, even from inside the run that asked it", () => {
    const ideas =
      "[fyi] A few ideas, the ones I'd do first at the top:\n\n1. Time scrubber\n\nShould I have the overview thread build those three?";
    // Pip asked at the end of a run that my quoted reply steered into, so it ended after my reply.
    const entry = (id: string): DotFeedEntry => ({
      runId: `run-${id}`,
      at: DAY,
      completedAt: DAY + 40,
      working: false,
      queued: false,
      failed: false,
      trigger: { kind: "session", threadId: "worker" as never },
      steered: [{ at: DAY + 30, text: "go for 1, 3, 4", attachments: [] }],
      earlier: [],
      reply: parseDotReply(ideas),
      response: { messageId: id, itemId: id as never, text: ideas },
      renders: [],
    });
    const feed = [entry("replied"), entry("cited"), entry("open")];
    const citation = formatAssistantCitationHref({
      version: 1,
      environmentId: "env" as never,
      threadId: "pip" as never,
      messageId: "cited" as never,
      text: "Time scrubber",
      start: 0,
      end: 13,
      prefix: "",
      suffix: "",
    });
    const answered = answeredMessageIds([
      {
        text: "[A few ideas](t3-context://v1/response/response_message-replied) go for 1, 3, 4",
        records: [{ kind: "response", citation: { messageId: "replied", text: "A few ideas" } }],
      },
      { text: `[Assistant quote](${citation}) yes, this one`, records: [] },
    ]);
    expect([...answered].toSorted()).toEqual(["cited", "replied"]);
    const asks = pipAsks({ feed, forms: [], answered, dismissed: new Set(), now: DAY + 60 });
    expect(asks.map((each) => each.id)).toEqual(["open"]);
  });

  it("finds what I sent from a topic, even one whose name has a colon", () => {
    const sent = topicMessage("Fix: login", " ship PR 5 ");
    expect(topicMessageText("Fix: login", sent)).toBe("ship PR 5");
    expect(topicMessageText("Other", sent)).toBeNull();
  });
});

describe("pull requests", () => {
  const chip = (patch: Partial<PullRequestChipData>): PullRequestChipData => ({
    title: "PR",
    state: "OPEN",
    draft: false,
    checks: { total: 10, done: 10, failed: 0 },
    ...patch,
  });

  it.each([
    ["draft", { draft: true }, "idle", "draft", 1],
    [
      "CI failing beats CI running",
      { checks: { total: 10, done: 4, failed: 2 } },
      "failed",
      "2 failing",
      2,
    ],
    ["CI running", { checks: { total: 10, done: 4, failed: 0 } }, "running", "CI 4/10", 2],
    ["waiting for review", {}, "waiting", "in review", 3],
    ["changes asked", { reviewDecision: "CHANGES_REQUESTED" }, "failed", "changes asked", 3],
    [
      "every code owner approved",
      { approvals: { met: 2, total: 2, missing: [] } },
      "running",
      "approved",
      4,
    ],
    [
      "in the merge queue",
      { reviewDecision: "APPROVED", queuePosition: 3 },
      "running",
      "in queue",
      4,
    ],
    ["merged", { state: "MERGED", draft: true }, "done", "merged", 4],
  ] as const)("%s", (_name, patch, tone, label, step) => {
    expect(pullRequestProgress(chip(patch as Partial<PullRequestChipData>))).toEqual({
      tone,
      label,
      step,
    });
  });

  it("keeps open PRs and ones merged in the last day", () => {
    const link = (
      number: number,
      snapshot: Record<string, string> | undefined,
    ): ThreadPullRequestLink =>
      ({
        host: "github.com",
        repository: "Org/Repo",
        number,
        url: `https://github.com/Org/Repo/pull/${number}`,
        source: "agent",
        linkedAt: "2026-12-01T00:00:00Z",
        ...(snapshot ? { snapshot } : {}),
      }) as unknown as ThreadPullRequestLink;
    const now = Date.parse("2026-12-23T12:00:00Z");
    const kept = overviewPullRequests(
      [
        link(1, undefined),
        link(2, { state: "closed" }),
        link(3, { state: "merged", mergedAt: "2026-12-23T08:00:00Z" }),
        link(4, { state: "merged", mergedAt: "2026-12-20T08:00:00Z" }),
        link(1, { state: "open" }),
      ],
      now,
    );
    expect(kept.map((pr) => `${pr.repo}#${pr.number}`)).toEqual(["org/repo#1", "org/repo#3"]);
  });
});

describe("replaying the day", () => {
  it("shows each thread as it stood at a time, from the times it carries", () => {
    const shipped = thread("shipped", {
      createdAt: DAY + 10,
      startedAt: DAY + 20,
      completedAt: DAY + 40,
      settled: true,
      settledAt: DAY + 50,
      activityAt: DAY + 50,
    });
    const stateAt = (at: number) => {
      const then = threadAt(shipped, at);
      return then === null ? null : overviewNodeState(then);
    };
    expect([5, 30, 45, 55].map((offset) => stateAt(DAY + offset))).toEqual([
      null,
      "running",
      "fresh",
      "done",
    ]);
    // Activity only moves when something happens, so a replay pulses on events, not on every tick.
    expect(threadAt(shipped, DAY + 30)!.activityAt).toBe(DAY + 20);

    const blocked = thread("blocked", {
      startedAt: DAY + 20,
      needsInput: "input",
      activityAt: DAY + 30,
    });
    expect(overviewNodeState(threadAt(blocked, DAY + 25)!)).toBe("running");
    expect(overviewNodeState(threadAt(blocked, DAY + 35)!)).toBe("needsYou");

    const input = {
      threads: [shipped, blocked],
      asks: [ask("later", { at: DAY + 60 })],
      pipName: "Pip",
      pipThreadId: "pip",
      dayStart: DAY,
    };
    expect(overviewAt(input, DAY + 35).waiting).toBe(1);
    expect(overviewAt(input, DAY + 65).waiting).toBe(2);
  });
});
