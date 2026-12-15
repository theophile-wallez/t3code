import type { DotChatItem, DotFeedEntry } from "./dot.logic";

/**
 * Minimum visible chat items to backfill automatically on open when background `[quiet]` jobs
 * crowd out the server's initial 10-turn bounded snapshot.
 */
export const DOT_INITIAL_MIN_VISIBLE_ITEMS = 25;

/** Hard cap on initial auto-backfill pages so a long run of `[quiet]` jobs never loops unboundedly. */
export const DOT_INITIAL_AUTO_LOAD_MAX_PAGES = 6;

/** Minimum newly revealed visible items per scroll-to-top or manual "Load earlier" batch. */
export const DOT_SCROLL_BATCH_MIN_NEW_ITEMS = 5;

/** Hard cap on consecutive quiet pages fetched inside one scroll-to-top or manual load batch. */
export const DOT_SCROLL_BATCH_MAX_PAGES = 6;

/** Prefetch earlier history once the top sentinel comes within this distance of the scroll viewport top. */
export const DOT_HISTORY_PREFETCH_MARGIN_PX = 480;

export function countVisibleDotChatItems(items: ReadonlyArray<DotChatItem> | null): number {
  if (!items) return 0;
  let count = 0;
  for (const item of items) {
    if (item.kind !== "typing") count += 1;
  }
  return count;
}

/**
 * Timestamp floor of the currently loaded history window when older turns remain unloaded.
 * Returns `null` once all history is loaded (so every historical draft appears).
 */
export function dotOldestLoadedAt(
  entries: ReadonlyArray<DotFeedEntry> | null,
  hasMoreHistory: boolean,
): number | null {
  if (!hasMoreHistory) return null;
  if (!entries || entries.length === 0) return Number.POSITIVE_INFINITY;
  let oldest = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    if (entry.at < oldest) oldest = entry.at;
  }
  return oldest;
}

export interface DotHistoryAutoLoadBatch {
  readonly baselineVisibleCount: number;
  readonly pagesLoaded: number;
}

export interface DotHistoryAutoLoadState {
  readonly threadKey: string;
  readonly initialPagesLoaded: number;
  readonly initialDone: boolean;
  readonly batch: DotHistoryAutoLoadBatch | null;
  readonly lastRequestedCursor: string | null;
}

export interface DotHistoryAutoLoadSnapshot {
  readonly threadKey: string;
  /** True once the live thread stream has attached and registered its history handler. */
  readonly ready: boolean;
  readonly feedLoaded: boolean;
  readonly visibleCount: number;
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export type DotHistoryAutoLoadEvent =
  | { readonly type: "sync"; readonly snapshot: DotHistoryAutoLoadSnapshot }
  | { readonly type: "scroll-near-top"; readonly snapshot: DotHistoryAutoLoadSnapshot }
  | { readonly type: "manual-load"; readonly snapshot: DotHistoryAutoLoadSnapshot };

export function createDotHistoryAutoLoadState(threadKey: string): DotHistoryAutoLoadState {
  return {
    threadKey,
    initialPagesLoaded: 0,
    initialDone: false,
    batch: null,
    lastRequestedCursor: null,
  };
}

export function transitionDotHistoryAutoLoad(
  previous: DotHistoryAutoLoadState,
  event: DotHistoryAutoLoadEvent,
): { readonly state: DotHistoryAutoLoadState; readonly shouldLoad: boolean } {
  const { snapshot } = event;
  const base =
    previous.threadKey === snapshot.threadKey
      ? previous
      : createDotHistoryAutoLoadState(snapshot.threadKey);

  if (event.type === "manual-load") {
    if (snapshot.loading || !snapshot.hasMoreHistory) {
      return { state: base, shouldLoad: false };
    }
    return {
      state: {
        ...base,
        initialDone: true,
        batch: { baselineVisibleCount: snapshot.visibleCount, pagesLoaded: 1 },
        lastRequestedCursor: snapshot.historyCursor,
      },
      shouldLoad: true,
    };
  }

  if (!snapshot.ready || !snapshot.feedLoaded || snapshot.loading) {
    return { state: base, shouldLoad: false };
  }

  if (!snapshot.hasMoreHistory || snapshot.error !== null || snapshot.historyCursor === null) {
    return {
      state: { ...base, initialDone: true, batch: null },
      shouldLoad: false,
    };
  }

  if (event.type === "scroll-near-top") {
    if (
      !base.initialDone ||
      base.batch !== null ||
      snapshot.historyCursor === base.lastRequestedCursor
    ) {
      return { state: base, shouldLoad: false };
    }
    return {
      state: {
        ...base,
        batch: { baselineVisibleCount: snapshot.visibleCount, pagesLoaded: 1 },
        lastRequestedCursor: snapshot.historyCursor,
      },
      shouldLoad: true,
    };
  }

  // `sync`
  if (base.batch !== null) {
    const gained = snapshot.visibleCount - base.batch.baselineVisibleCount;
    if (
      gained >= DOT_SCROLL_BATCH_MIN_NEW_ITEMS ||
      base.batch.pagesLoaded >= DOT_SCROLL_BATCH_MAX_PAGES ||
      snapshot.historyCursor === base.lastRequestedCursor
    ) {
      return { state: { ...base, batch: null }, shouldLoad: false };
    }
    return {
      state: {
        ...base,
        batch: {
          baselineVisibleCount: base.batch.baselineVisibleCount,
          pagesLoaded: base.batch.pagesLoaded + 1,
        },
        lastRequestedCursor: snapshot.historyCursor,
      },
      shouldLoad: true,
    };
  }

  if (!base.initialDone) {
    if (
      snapshot.visibleCount >= DOT_INITIAL_MIN_VISIBLE_ITEMS ||
      base.initialPagesLoaded >= DOT_INITIAL_AUTO_LOAD_MAX_PAGES ||
      snapshot.historyCursor === base.lastRequestedCursor
    ) {
      return { state: { ...base, initialDone: true }, shouldLoad: false };
    }
    return {
      state: {
        ...base,
        initialPagesLoaded: base.initialPagesLoaded + 1,
        lastRequestedCursor: snapshot.historyCursor,
      },
      shouldLoad: true,
    };
  }

  return { state: base, shouldLoad: false };
}

/**
 * Checks whether the top history sentinel of a reversed-column Dot scroll container is within the
 * prefetch margin after the user has scrolled upward away from the newest messages.
 */
export function isDotHistorySentinelNearTop(
  container: Pick<
    HTMLElement,
    "scrollHeight" | "clientHeight" | "scrollTop" | "getBoundingClientRect"
  >,
  sentinel: Pick<HTMLElement, "getBoundingClientRect">,
  marginPx: number = DOT_HISTORY_PREFETCH_MARGIN_PX,
): boolean {
  if (container.scrollHeight <= container.clientHeight) return false;
  if (Math.abs(container.scrollTop) < 1) return false;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return false;
  const sentinelRect = sentinel.getBoundingClientRect();
  return sentinelRect.bottom >= containerRect.top - marginPx;
}
