import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useStore } from "zustand";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { stepThreadFindIndex } from "../chat/threadFind";
import { useThreadFindHighlights, type ThreadFindRange } from "../chat/threadFindHighlights";
import {
  CLOSED_THREAD_FIND,
  closeThreadFindIn,
  setThreadFindQuery,
  threadFindStoreOf,
  useThreadFindOpen,
} from "../chat/threadFindStore";
import {
  computeDotFindScrollDelta,
  reconcileDotFindSelection,
  type DotFindMatchRef,
} from "./dotFind.logic";

const FIND_SCROLL_VIEWPORT_SELECTOR =
  'pre, .chat-markdown-table-container [data-slot="scroll-area-viewport"]';

interface DotFindSelectionState {
  readonly query: string;
  readonly matches: ReadonlyArray<DotFindMatchRef>;
  readonly activeIndex: number;
  readonly stepId: number;
}

const EMPTY_SELECTION: DotFindSelectionState = {
  query: "",
  matches: [],
  activeIndex: 0,
  stepId: 0,
};

function sameMatches(
  a: ReadonlyArray<DotFindMatchRef>,
  b: ReadonlyArray<DotFindMatchRef>,
): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index]!.rowId !== b[index]!.rowId || a[index]!.occurrence !== b[index]!.occurrence) {
      return false;
    }
  }
  return true;
}

function rectForRange(range: Range): { readonly top: number; readonly bottom: number } {
  const rect = range.getBoundingClientRect();
  if (rect.height > 0) return rect;
  const row = range.startContainer.parentElement?.closest<HTMLElement>("[data-timeline-row-id]");
  return row ? row.getBoundingClientRect() : rect;
}

function revealRangeInContainer(
  container: HTMLElement,
  range: Range,
  bottomInset: number,
): boolean {
  for (
    let horizontalViewport = range.startContainer.parentElement?.closest<HTMLElement>(
      FIND_SCROLL_VIEWPORT_SELECTOR,
    );
    horizontalViewport;
    horizontalViewport = horizontalViewport.parentElement?.closest<HTMLElement>(
      FIND_SCROLL_VIEWPORT_SELECTOR,
    )
  ) {
    const rect = range.getBoundingClientRect();
    const viewport = horizontalViewport.getBoundingClientRect();
    if (rect.left < viewport.left) horizontalViewport.scrollLeft += rect.left - viewport.left - 16;
    else if (rect.right > viewport.right) {
      horizontalViewport.scrollLeft += rect.right - viewport.right + 16;
    }
  }
  const rect = range.getBoundingClientRect();
  const viewport = container.getBoundingClientRect();
  if (rect.height === 0 || viewport.height === 0) return false;
  const delta = computeDotFindScrollDelta(rect, viewport, bottomInset);
  if (Math.abs(delta) >= 1) {
    container.scrollTop += delta;
  }
  return true;
}

export function useDotFind(input: {
  readonly thread: ScopedThreadRef;
  readonly container: HTMLElement | null;
  readonly bottomInset: number;
}) {
  const { thread, container, bottomInset } = input;
  const threadKey = scopedThreadKey(thread);
  const open = useThreadFindOpen(thread, true);
  const store = threadFindStoreOf(useOwnerWindow());
  const stored = useStore(store);
  const state = open ? stored : CLOSED_THREAD_FIND;
  const query = state.query;
  const trimmedQuery = open ? query.trim() : "";

  const [selection, setSelection] = useState<DotFindSelectionState>(EMPTY_SELECTION);
  const lastScrolledKeyRef = useRef<string | null>(null);
  const lastResetTokenRef = useRef<string>("");

  const activeMatches = selection.query === trimmedQuery ? selection.matches : [];
  const activeIndex =
    selection.query === trimmedQuery && activeMatches.length > 0
      ? Math.min(selection.activeIndex, activeMatches.length - 1)
      : 0;
  const activeMatch = activeMatches[activeIndex] ?? null;
  const navigationId = state.navigationId + state.focusRequestId + selection.stepId;
  const resetToken = `${open ? 1 : 0}:${trimmedQuery}:${state.focusRequestId}`;

  const onMatchesChange = (ranges: ReadonlyArray<ThreadFindRange>) => {
    const nextMatches: ReadonlyArray<DotFindMatchRef> = ranges.map(({ rowId, occurrence }) => ({
      rowId,
      occurrence,
    }));
    const resetAnchor = lastResetTokenRef.current !== resetToken;
    lastResetTokenRef.current = resetToken;
    if (resetAnchor) lastScrolledKeyRef.current = null;

    const viewportRect = container?.getBoundingClientRect();
    const viewport = viewportRect
      ? {
          top: viewportRect.top,
          bottom: Math.max(viewportRect.top, viewportRect.bottom - bottomInset),
        }
      : { top: 0, bottom: 0 };
    const nextRects = ranges.map(({ range }) => rectForRange(range));

    setSelection((previous) => {
      const sameQuery = previous.query === trimmedQuery;
      const previousAnchor = sameQuery ? (previous.matches[previous.activeIndex] ?? null) : null;
      const nextIndex = reconcileDotFindSelection({
        previousAnchor,
        previousIndex: sameQuery ? previous.activeIndex : 0,
        nextMatches,
        nextRects,
        viewport,
        resetAnchor: resetAnchor || !sameQuery,
      });
      if (
        sameQuery &&
        previous.activeIndex === nextIndex &&
        sameMatches(previous.matches, nextMatches)
      ) {
        return previous;
      }
      return {
        query: trimmedQuery,
        matches: nextMatches,
        activeIndex: nextIndex,
        stepId: sameQuery ? previous.stepId : 0,
      };
    });
  };

  const onActiveRange = (range: Range | null) => {
    if (!range || !container || !activeMatch || !trimmedQuery) return;
    const matchKey = `${navigationId}:${trimmedQuery}:${activeMatch.rowId}:${activeMatch.occurrence}`;
    if (lastScrolledKeyRef.current === matchKey) return;
    if (revealRangeInContainer(container, range, bottomInset)) {
      lastScrolledKeyRef.current = matchKey;
    }
  };

  useThreadFindHighlights({
    container,
    query: trimmedQuery,
    activeRowId: activeMatch?.rowId ?? null,
    activeOccurrence: activeMatch?.occurrence ?? 0,
    navigationId,
    onActiveRange,
    onMatchesChange,
  });

  const step = (delta: number) => {
    if (activeMatches.length === 0) return;
    lastScrolledKeyRef.current = null;
    setSelection((previous) => {
      if (previous.query !== trimmedQuery || previous.matches.length === 0) return previous;
      return {
        ...previous,
        activeIndex: stepThreadFindIndex(previous.activeIndex, previous.matches.length, delta),
        stepId: previous.stepId + 1,
      };
    });
  };

  return {
    open,
    query,
    trimmedQuery,
    activeMatch,
    barProps: {
      open,
      query,
      matchCount: activeMatches.length,
      counting: false,
      status: null,
      activeIndex,
      navigationId,
      settled: selection.query === trimmedQuery,
      focusRequestId: state.focusRequestId,
      onRetry: () => {},
      onQueryChange: (nextQuery: string) => {
        setThreadFindQuery(threadKey, nextQuery);
      },
      onNext: () => step(1),
      onPrevious: () => step(-1),
      onClose: () => {
        closeThreadFindIn(threadKey);
      },
    },
  };
}
