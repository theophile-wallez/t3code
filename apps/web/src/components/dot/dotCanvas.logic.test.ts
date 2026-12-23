import { describe, expect, it } from "vite-plus/test";

import {
  lensFocus,
  messageNeedsExpanding,
  messagePreview,
  placeLabels,
  WRAPPED_KEY,
  layoutCanvas,
  recentEvents,
  topicAttention,
  type CanvasNode,
  type LabelItem,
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

const group = (id: string) => ({ id, name: `Topic ${id}` });

function layoutOf(
  threads: ReadonlyArray<OverviewThread>,
  options: {
    readonly asks?: ReadonlyArray<OverviewAsk>;
    readonly expanded?: ReadonlyArray<string>;
    readonly branchParents?: ReadonlyMap<string, string>;
    readonly pins?: ReadonlyArray<string>;
  } = {},
) {
  const overview = buildOverview({
    threads,
    asks: options.asks ?? [],
    pipName: "Pip",
    pipThreadId: "pip-home",
    dayStart: DAY,
    pins: options.pins ?? [],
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

  it("folds finished work into a leaf that opens in place and folds back", () => {
    const threads = [
      thread("open", { group: group("a"), running: true }),
      thread("done-1", { group: group("a"), settled: true, settledAt: DAY + 1 }),
      thread("done-2", { group: group("a"), settled: true, settledAt: DAY + 2 }),
      ...[1, 2, 3, 4].map((index) =>
        thread(`worker-${index}`, {
          group: group("a"),
          parentThreadId: "open",
          settled: true,
          settledAt: DAY + index,
        }),
      ),
    ];
    const folded = layoutOf(threads);
    expect(folded.byId.get("fold:a")).toMatchObject({
      kind: "fold",
      count: 2,
      open: false,
      titles: expect.arrayContaining(["done-1", "done-2"]),
    });
    expect(folded.byId.has("thread:done-1")).toBe(false);
    // Under a thread, two finished workers show and the rest fold.
    const workers = (layout: ReturnType<typeof layoutOf>) =>
      [1, 2, 3, 4].filter((index) => layout.byId.has(`thread:worker-${index}`)).length;
    expect(folded.byId.get("fold:open")).toMatchObject({ count: 2, foldKey: "thread:open" });
    expect(workers(folded)).toBe(2);

    const opened = layoutOf(threads, { expanded: ["a", "thread:open"] });
    expect(opened.byId.has("thread:done-1")).toBe(true);
    expect(workers(opened)).toBe(4);
    expect(opened.byId.get("fold:a")).toMatchObject({ open: true });
    expect(opened.byId.get("fold:open")).toMatchObject({ open: true, count: 2 });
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

describe("placeLabels", () => {
  const item = (id: string, x: number, patch: Partial<LabelItem> = {}): LabelItem => ({
    id,
    x,
    y: 0,
    angle: Math.PI,
    label: { w: 140, h: 20 },
    card: null,
    radius: 9,
    priority: 50,
    ...patch,
  });

  it("moves a topic's label off the thread growing out past it, and hides what has no room", () => {
    const topic = item("topic", -240, { priority: 60 });
    const child = item("child", -400);
    const edge = [
      [-240, 0],
      [-400, 0],
    ] as const;
    const spots = placeLabels([topic, child], [edge], 0.8);
    // Due west, the far side is where its thread grows: the label sits over the branch instead.
    const label = spots.get("topic")!;
    expect(label.dy + 20).toBeLessThanOrEqual(-9);
    expect(-240 * 0.8 + label.dx).toBeGreaterThan(-400 * 0.8 + 9);
    expect(spots.get("child")).toEqual({ dx: -155, dy: -10 });

    const crowd = [-240, -232, -224, -216, -208].map((x, index) =>
      item(`n${index}`, x, { angle: 0, priority: 50 - index }),
    );
    const crowded = placeLabels(crowd, [], 1);
    expect([...crowded.values()].filter((spot) => spot === null).length).toBeGreaterThan(0);
    expect(crowded.get("n0")).not.toBeNull();
  });
});

describe("messagePreview", () => {
  it("starts at the first content past an introduction, and says when there is more", () => {
    const text =
      "A few ideas, the ones I'd do first at the top:\n\n1. **Time scrubber:** replay the day.\n2. Lenses.";
    expect(messagePreview(text)).toBe("1. **Time scrubber:** replay the day.\n2. Lenses.");
    expect(messageNeedsExpanding(text)).toBe(true);
    expect(messagePreview("Steps:\n- one: first")).toBe("- one: first");
    expect(messagePreview("Shipped.")).toBe("Shipped.");
    expect(messageNeedsExpanding("Shipped.")).toBe(false);
  });
});

describe("lensFocus", () => {
  it("lights what a lens matches and the path up to Pip, and nothing else", () => {
    const layout = layoutOf([
      thread("parent", { group: group("a"), running: true, runningSince: DAY }),
      thread("red", {
        group: group("a"),
        parentThreadId: "parent",
        completedAt: DAY + 5,
        pullRequests: [{ repo: "o/r", number: 7, url: "https://github.com/o/r/pull/7" }],
      }),
      thread("old", { group: group("b"), completedAt: DAY - 50, activityAt: DAY - 50 }),
    ]);
    const context = { dayStart: DAY, failingCi: new Set(["o/r#7"]) };

    const red = lensFocus(layout, "red", context);
    expect(red.count).toBe(1);
    expect([...red.lit].toSorted()).toEqual(
      ["pip", "thread:parent", "thread:red", "topic:a"].toSorted(),
    );
    expect(lensFocus(layout, "running", context).count).toBe(1);
    expect(lensFocus(layout, "today", context).lit.has("thread:old")).toBe(false);
    expect(lensFocus(layout, "waiting", context).count).toBe(0);
  });
});

describe("pins", () => {
  it("moves pinned threads into a Today cluster above Pip, in pin order, children and all", () => {
    const threads = [
      ...["a", "b", "c", "d"].map((key) =>
        thread(`root-${key}`, { group: group(key), running: true, runningSince: DAY }),
      ),
      thread("worker", { group: group("a"), parentThreadId: "root-a", completedAt: DAY + 1 }),
      thread("helper", { group: group("a"), parentThreadId: "worker", running: true }),
      thread("finished", { group: group("b"), settled: true, settledAt: DAY + 2 }),
    ];
    const pinned = ["finished", "worker"];
    const layout = layoutOf(threads, { pins: pinned });
    const today = layout.byId.get("topic:__today")!;
    expect(today.angle).toBeCloseTo(-Math.PI / 2);
    expect(Math.hypot(today.x, today.y)).toBeLessThan(200);

    const parentOf = (id: string) => {
      const node = layout.byId.get(`thread:${id}`);
      return node && "parentId" in node ? node.parentId : null;
    };
    // A finished thread I pinned still shows; the pinned worker brings its own worker along.
    expect([parentOf("finished"), parentOf("worker"), parentOf("helper")]).toEqual([
      "topic:__today",
      "topic:__today",
      "thread:worker",
    ]);
    const order = (ids: ReadonlyArray<string>) =>
      ids
        .map((id) => layout.byId.get(`thread:${id}`)!)
        .toSorted((x, y) => x.angle - y.angle)
        .map((node) => node.id);
    expect(order(pinned)).toEqual(["thread:finished", "thread:worker"]);
    expect(order(["worker", "finished"])).toEqual(order(pinned));
    // Unpinned, the same layout puts the worker back under its parent.
    expect(layoutOf(threads).byId.get("thread:worker")).toMatchObject({
      parentId: "thread:root-a",
    });
  });
});

describe("live edges", () => {
  it("flows along every edge above running work, and stops once nothing below runs", () => {
    const threads = [
      thread("lead", { group: group("a"), completedAt: DAY + 1 }),
      thread("worker", { group: group("a"), parentThreadId: "lead", running: true }),
      thread("idle", { group: group("a"), completedAt: DAY + 2 }),
    ];
    const liveEdges = (layout: ReturnType<typeof layoutOf>) =>
      layout.edges.filter((edge) => edge.live).map((edge) => edge.to);
    expect(liveEdges(layoutOf(threads)).toSorted()).toEqual(
      ["thread:lead", "thread:worker", "topic:a"].toSorted(),
    );
    const finished = threads.map((each) =>
      each.id === "worker" ? { ...each, running: false, completedAt: DAY + 3 } : each,
    );
    expect(liveEdges(layoutOf(finished))).toEqual([]);
  });
});
