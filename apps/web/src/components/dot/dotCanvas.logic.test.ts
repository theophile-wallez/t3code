import { describe, expect, it } from "vite-plus/test";

import {
  WRAPPED_KEY,
  layoutCanvas,
  recentEvents,
  topicAttention,
  type CanvasNode,
} from "./dotCanvas.logic";
import { buildOverview, type OverviewAsk, type OverviewThread } from "./dotOverview.logic";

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

const group = (id: string) => ({ id, name: `Topic ${id}` });

function layoutOf(
  threads: ReadonlyArray<OverviewThread>,
  options: {
    readonly asks?: ReadonlyArray<OverviewAsk>;
    readonly expanded?: ReadonlyArray<string>;
    readonly branchParents?: ReadonlyMap<string, string>;
  } = {},
) {
  const overview = buildOverview({
    threads,
    asks: options.asks ?? [],
    pipName: "Pip",
    pipThreadId: "pip-home",
    dayStart: DAY,
  });
  return layoutCanvas({
    overview,
    expanded: new Set(options.expanded ?? []),
    ...(options.branchParents ? { branchParents: options.branchParents } : {}),
  });
}

const visibleAt = (nodes: ReadonlyArray<CanvasNode>, tier: number) =>
  nodes.filter((node) => node.tier <= tier).map((node) => node.id);

describe("layoutCanvas", () => {
  it("zoomed out, keeps only topics and the path to what waits on me", () => {
    const layout = layoutOf([
      thread("design", { group: group("a"), running: true }),
      thread("worker", { group: group("a"), parentThreadId: "design", needsInput: "input" }),
      thread("sibling", { group: group("a"), parentThreadId: "design", running: true }),
      thread("other", { group: group("b"), running: true }),
    ]);
    expect(visibleAt(layout.nodes, 0).toSorted()).toEqual(
      ["pip", "thread:design", "thread:worker", "topic:a", "topic:b"].toSorted(),
    );
    expect(visibleAt(layout.nodes, 1)).toContain("thread:sibling");
    const zoomedOutEdges = layout.edges.filter((edge) => edge.tier === 0).map((edge) => edge.to);
    expect(zoomedOutEdges).toEqual(expect.arrayContaining(["thread:design", "thread:worker"]));
    expect(zoomedOutEdges).not.toContain("thread:sibling");
  });

  it("folds finished threads into one leaf per topic until the topic is opened", () => {
    const threads = [
      thread("open", { group: group("a"), running: true }),
      thread("done-1", { group: group("a"), settled: true, settledAt: DAY + 1 }),
      thread("done-2", { group: group("a"), settled: true, settledAt: DAY + 2 }),
    ];
    const folded = layoutOf(threads);
    expect(folded.byId.get("fold:a")).toMatchObject({ kind: "fold", count: 2 });
    expect(folded.byId.has("thread:done-1")).toBe(false);
    const expanded = layoutOf(threads, { expanded: ["a"] });
    expect(expanded.byId.has("fold:a")).toBe(false);
    expect(expanded.byId.has("thread:done-1")).toBe(true);
  });

  it("folds several topics finished today into one stub", () => {
    const threads = [
      thread("open"),
      ...["x", "y", "z"].map((id) =>
        thread(id, { group: group(id), settled: true, settledAt: DAY + 1 }),
      ),
    ];
    const layout = layoutOf(threads);
    expect(layout.byId.get(`fold:${WRAPPED_KEY}`)).toMatchObject({ count: 3, tier: 0 });
    expect(layout.byId.has("topic:x")).toBe(false);
    expect(layoutOf(threads, { expanded: [WRAPPED_KEY] }).byId.has("topic:x")).toBe(true);
  });

  it("hangs a thread I branched off another node under it, across topics", () => {
    const layout = layoutOf(
      [thread("source", { group: group("a"), running: true }), thread("branch", { running: true })],
      { branchParents: new Map([["branch", "source"]]) },
    );
    expect(layout.byId.get("thread:branch")).toMatchObject({
      parentId: "thread:source",
      topicKey: "a",
    });
    expect(layout.byId.has("topic:loose")).toBe(false);
  });

  it("keeps a branch on the canvas once the thread it came from is settled and folded", () => {
    const layout = layoutOf(
      [
        thread("source", { group: group("a"), settled: true, settledAt: DAY + 1 }),
        thread("other", { group: group("a"), running: true }),
        thread("branch", { running: true }),
      ],
      { branchParents: new Map([["branch", "source"]]) },
    );
    expect(layout.byId.get("thread:branch")).toMatchObject({ parentId: "topic:loose" });
  });

  it("leaves siblings where they were when one of them changes state", () => {
    const threads = ["a", "b", "c", "d"].map((id) =>
      thread(id, { group: group("g"), running: true }),
    );
    const before = layoutOf(threads);
    const after = layoutOf(
      threads.map((each) =>
        each.id === "c" ? { ...each, running: false, needsInput: "input" as const } : each,
      ),
    );
    for (const id of ["thread:a", "thread:b", "thread:d"]) {
      const { x, y } = before.byId.get(id)!;
      expect(after.byId.get(id)).toMatchObject({ x, y });
    }
  });

  it("puts each topic's what-waits-on-me first in line, and Pip's asks on the topic they name", () => {
    const layout = layoutOf([thread("design", { group: group("a"), running: true })], {
      asks: [
        {
          id: "q",
          headline: "Ship it?",
          body: "",
          at: DAY,
          level: "question",
          answers: "ship",
          threadIds: ["design"],
          prNumbers: [],
        },
      ],
    });
    expect(layout.byId.get("ask:q")).toMatchObject({ kind: "ask", parentId: "topic:a", tier: 0 });
    const topic = layout.byId.get("topic:a");
    expect(topic?.kind === "topic" && topicAttention(topic.topic)).toBe(1);
  });

  it("hangs Pip's questions about nothing in particular straight off Pip", () => {
    const layout = layoutOf([thread("design", { group: group("a"), running: true })], {
      asks: [
        {
          id: "general",
          headline: "Take tomorrow off?",
          body: "",
          at: DAY,
          level: "question",
          answers: "yesNo",
          threadIds: [],
          prNumbers: [],
        },
      ],
    });
    expect(layout.byId.get("ask:general")).toMatchObject({ parentId: "pip", tier: 0 });
    expect(layout.byId.has("topic:pip")).toBe(false);
  });
});

describe("recentEvents", () => {
  it("lists what happened newest first, without Pip's own plumbing", () => {
    const layout = layoutOf([
      thread("finished", { completedAt: DAY + 30, lastVisitedAt: DAY + 40 }),
      thread("asking", { needsInput: "input", activityAt: DAY + 50 }),
      thread("started", { running: true, runningSince: DAY + 20 }),
      thread("Pip · Live event dispatcher", { running: true, runningSince: DAY + 60 }),
    ]);
    expect(recentEvents(layout, 5).map((event) => [event.kind, event.title])).toEqual([
      ["needsYou", "asking"],
      ["finished", "finished"],
      ["started", "started"],
    ]);
  });
});
