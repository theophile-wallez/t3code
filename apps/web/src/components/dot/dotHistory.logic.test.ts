import { describe, expect, it } from "vite-plus/test";

import type { DotChatItem, DotFeedEntry } from "./dot.logic";
import {
  countVisibleDotChatItems,
  createDotHistoryAutoLoadState,
  DOT_INITIAL_AUTO_LOAD_MAX_PAGES,
  DOT_INITIAL_MIN_VISIBLE_ITEMS,
  DOT_SCROLL_BATCH_MAX_PAGES,
  DOT_SCROLL_BATCH_MIN_NEW_ITEMS,
  dotOldestLoadedAt,
  transitionDotHistoryAutoLoad,
  type DotHistoryAutoLoadSnapshot,
} from "./dotHistory.logic";

const baseSnapshot = (
  overrides: Partial<DotHistoryAutoLoadSnapshot> = {},
): DotHistoryAutoLoadSnapshot => ({
  threadKey: "env-1:thread-1",
  ready: true,
  feedLoaded: true,
  visibleCount: 1,
  hasMoreHistory: true,
  historyCursor: "cursor-1",
  loading: false,
  error: null,
  ...overrides,
});

const feedEntry = (runId: string, at: number): DotFeedEntry => ({
  runId,
  at,
  completedAt: at + 1_000,
  working: false,
  queued: false,
  failed: false,
  trigger: { kind: "job", title: "Live events", taskId: "job-1" },
  steered: [],
  earlier: [],
  reply: { level: "quiet", headline: "calm", lead: "calm", body: "" },
  response: null,
  renders: [],
});

describe("dotHistory.logic", () => {
  it("counts visible chat items excluding the typing indicator", () => {
    const items: Array<DotChatItem> = [
      { kind: "you", id: "y1", at: 1_000, text: "hi", attachments: [] },
      {
        kind: "dot",
        id: "d1",
        at: 2_000,
        level: "fyi",
        bubbles: ["hey"],
        more: null,
        source: null,
        session: null,
        response: null,
      },
      { kind: "typing", id: "typing", at: 3_000, since: 3_000 },
    ];
    expect(countVisibleDotChatItems(null)).toBe(0);
    expect(countVisibleDotChatItems(items)).toBe(2);
  });

  it("computes the loaded history timestamp floor only while older history remains unloaded", () => {
    const entries = [feedEntry("r2", 20_000), feedEntry("r1", 10_000)];
    expect(dotOldestLoadedAt(entries, false)).toBeNull();
    expect(dotOldestLoadedAt(entries, true)).toBe(10_000);
    expect(dotOldestLoadedAt([], true)).toBe(Number.POSITIVE_INFINITY);
    expect(dotOldestLoadedAt(null, true)).toBe(Number.POSITIVE_INFINITY);
  });

  it("waits until the live stream is ready, then backfills pages until enough visible items exist", () => {
    let state = createDotHistoryAutoLoadState("env-1:thread-1");

    // Cached snapshot before live stream attaches: must not fire yet.
    const cached = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ ready: false, visibleCount: 1, historyCursor: "c1" }),
    });
    expect(cached.shouldLoad).toBe(false);
    state = cached.state;

    // Live stream attaches with 1 visible item (9 quiet Live events filled the initial 10 turns).
    const page1 = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ ready: true, visibleCount: 1, historyCursor: "c1" }),
    });
    expect(page1.shouldLoad).toBe(true);
    state = page1.state;

    // While loading, never double-fire.
    const inFlight = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ loading: true, visibleCount: 1, historyCursor: "c1" }),
    });
    expect(inFlight.shouldLoad).toBe(false);
    state = inFlight.state;

    // Page 1 returns 12 visible items (still below threshold) -> load page 2.
    const page2 = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ visibleCount: 12, historyCursor: "c2" }),
    });
    expect(page2.shouldLoad).toBe(true);
    state = page2.state;

    // Page 2 brings us to the threshold -> stop initial backfill cleanly.
    const settled = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({
        visibleCount: DOT_INITIAL_MIN_VISIBLE_ITEMS,
        historyCursor: "c3",
      }),
    });
    expect(settled.shouldLoad).toBe(false);
    expect(settled.state.initialDone).toBe(true);
  });

  it("caps initial backfill after DOT_INITIAL_AUTO_LOAD_MAX_PAGES of quiet-only pages", () => {
    let state = createDotHistoryAutoLoadState("env-1:thread-1");
    let loads = 0;

    for (let page = 1; page <= DOT_INITIAL_AUTO_LOAD_MAX_PAGES + 3; page++) {
      const next = transitionDotHistoryAutoLoad(state, {
        type: "sync",
        snapshot: baseSnapshot({ visibleCount: 0, historyCursor: `c${page}` }),
      });
      state = next.state;
      if (next.shouldLoad) loads += 1;
    }

    expect(loads).toBe(DOT_INITIAL_AUTO_LOAD_MAX_PAGES);
    expect(state.initialDone).toBe(true);
  });

  it("never re-requests an unchanged cursor automatically, and stops on error until manual retry", () => {
    let state = createDotHistoryAutoLoadState("env-1:thread-1");

    const first = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ visibleCount: 1, historyCursor: "stuck" }),
    });
    expect(first.shouldLoad).toBe(true);
    state = first.state;

    // Same cursor again after load finishes: stops instead of looping.
    const duplicate = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({ visibleCount: 1, historyCursor: "stuck" }),
    });
    expect(duplicate.shouldLoad).toBe(false);
    state = duplicate.state;

    // Error keeps auto-load stopped.
    const errored = transitionDotHistoryAutoLoad(state, {
      type: "scroll-near-top",
      snapshot: baseSnapshot({ visibleCount: 1, historyCursor: "stuck", error: "network" }),
    });
    expect(errored.shouldLoad).toBe(false);
    state = errored.state;

    // Manual retry always fires even on the same cursor.
    const retried = transitionDotHistoryAutoLoad(state, {
      type: "manual-load",
      snapshot: baseSnapshot({ visibleCount: 1, historyCursor: "stuck", error: "network" }),
    });
    expect(retried.shouldLoad).toBe(true);
  });

  it("continues a scroll-to-top batch past quiet-only pages until real messages appear or the cap is reached", () => {
    let state = createDotHistoryAutoLoadState("env-1:thread-1");

    // Start already past initial threshold.
    state = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({
        visibleCount: DOT_INITIAL_MIN_VISIBLE_ITEMS,
        historyCursor: "c1",
      }),
    }).state;
    expect(state.initialDone).toBe(true);

    // User scrolls near top -> starts batch at baseline 25.
    const scrollTrigger = transitionDotHistoryAutoLoad(state, {
      type: "scroll-near-top",
      snapshot: baseSnapshot({
        visibleCount: DOT_INITIAL_MIN_VISIBLE_ITEMS,
        historyCursor: "c1",
      }),
    });
    expect(scrollTrigger.shouldLoad).toBe(true);
    state = scrollTrigger.state;

    // Page 1 was all [quiet] (0 new visible items) -> automatically continues.
    const quietPage = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({
        visibleCount: DOT_INITIAL_MIN_VISIBLE_ITEMS,
        historyCursor: "c2",
      }),
    });
    expect(quietPage.shouldLoad).toBe(true);
    state = quietPage.state;

    // Page 2 brings enough visible messages -> batch completes.
    const revealed = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({
        visibleCount: DOT_INITIAL_MIN_VISIBLE_ITEMS + DOT_SCROLL_BATCH_MIN_NEW_ITEMS,
        historyCursor: "c3",
      }),
    });
    expect(revealed.shouldLoad).toBe(false);
    expect(revealed.state.batch).toBeNull();
  });

  it("caps manual and scroll batches at DOT_SCROLL_BATCH_MAX_PAGES and resets on thread switch", () => {
    let state = createDotHistoryAutoLoadState("env-1:thread-1");
    const manual = transitionDotHistoryAutoLoad(state, {
      type: "manual-load",
      snapshot: baseSnapshot({ visibleCount: 10, historyCursor: "c1" }),
    });
    expect(manual.shouldLoad).toBe(true);
    state = manual.state;

    let totalPages = 1;
    for (let page = 2; page <= DOT_SCROLL_BATCH_MAX_PAGES + 3; page++) {
      const next = transitionDotHistoryAutoLoad(state, {
        type: "sync",
        snapshot: baseSnapshot({ visibleCount: 10, historyCursor: `c${page}` }),
      });
      state = next.state;
      if (next.shouldLoad) totalPages += 1;
    }
    expect(totalPages).toBe(DOT_SCROLL_BATCH_MAX_PAGES);
    expect(state.batch).toBeNull();

    // Switching to another thread resets initialDone so the new thread backfills cleanly.
    const switched = transitionDotHistoryAutoLoad(state, {
      type: "sync",
      snapshot: baseSnapshot({
        threadKey: "env-1:thread-2",
        visibleCount: 1,
        historyCursor: "other-c1",
      }),
    });
    expect(switched.shouldLoad).toBe(true);
    expect(switched.state.threadKey).toBe("env-1:thread-2");
    expect(switched.state.initialPagesLoaded).toBe(1);
  });
});
