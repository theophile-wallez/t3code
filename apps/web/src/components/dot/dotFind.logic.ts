import { countThreadSearchOccurrences } from "@t3tools/shared/threadSearch";

export const DOT_FIND_VIEW_MARGIN = 96;

export interface DotFindMatchRef {
  readonly rowId: string;
  readonly occurrence: number;
}

export interface DotFindRect {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

export function dotTextMatchesQuery(text: string | null | undefined, query: string): boolean {
  const normalized = query.trim();
  if (!text || normalized.length === 0) return false;
  return countThreadSearchOccurrences(text, normalized) > 0;
}

/**
 * Picks which match to select first in Pip chat:
 * 1. The first match intersecting the visible viewport (above the composer inset).
 * 2. Otherwise the nearest match above the viewport (most recent when scrolled to the bottom).
 * 3. Otherwise the first match below the viewport.
 */
export function pickInitialDotFindIndex(
  rects: ReadonlyArray<Pick<DotFindRect, "top" | "bottom">>,
  viewport: { readonly top: number; readonly bottom: number },
): number {
  if (rects.length === 0) return 0;
  let lastAbove = -1;
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]!;
    if (rect.bottom > viewport.top && rect.top < viewport.bottom) {
      return index;
    }
    if (rect.bottom <= viewport.top) {
      lastAbove = index;
    }
  }
  return lastAbove >= 0 ? lastAbove : 0;
}

/**
 * Keeps the user's current `(rowId, occurrence)` anchor when live DOM updates shift match counts,
 * and falls back to viewport-relative selection on a fresh query or explicit reset.
 */
export function reconcileDotFindSelection(input: {
  readonly previousAnchor: DotFindMatchRef | null;
  readonly previousIndex: number;
  readonly nextMatches: ReadonlyArray<DotFindMatchRef>;
  readonly nextRects: ReadonlyArray<Pick<DotFindRect, "top" | "bottom">>;
  readonly viewport: { readonly top: number; readonly bottom: number };
  readonly resetAnchor: boolean;
}): number {
  const { previousAnchor, previousIndex, nextMatches, nextRects, viewport, resetAnchor } = input;
  if (nextMatches.length === 0) return 0;
  if (!resetAnchor && previousAnchor !== null) {
    const anchored = nextMatches.findIndex(
      (match) =>
        match.rowId === previousAnchor.rowId && match.occurrence === previousAnchor.occurrence,
    );
    if (anchored !== -1) return anchored;
    const sameRow = nextMatches.findIndex((match) => match.rowId === previousAnchor.rowId);
    if (sameRow !== -1) return sameRow;
    return Math.min(Math.max(0, previousIndex), nextMatches.length - 1);
  }
  return pickInitialDotFindIndex(nextRects, viewport);
}

/**
 * Vertical scroll delta to bring `rect` inside `viewport` above `bottomInset`.
 * Aligns the top for matches taller than the visible band so repeated passes never oscillate.
 */
export function computeDotFindScrollDelta(
  rect: DotFindRect,
  viewport: DotFindRect,
  bottomInset: number,
  marginPx: number = DOT_FIND_VIEW_MARGIN,
): number {
  if (rect.height <= 0 || viewport.height <= 0) return 0;
  const usableHeight = Math.max(0, viewport.height - bottomInset);
  const margin = Math.min(marginPx, Math.max(0, (usableHeight - rect.height) / 2));
  const top = viewport.top + margin;
  const bottom = viewport.bottom - margin - bottomInset;
  if (rect.top < top) return rect.top - top;
  if (rect.bottom > bottom) return Math.min(rect.bottom - bottom, rect.top - top);
  return 0;
}
