import { describe, expect, it } from "vite-plus/test";

import {
  computeDotFindScrollDelta,
  dotTextMatchesQuery,
  pickInitialDotFindIndex,
  reconcileDotFindSelection,
} from "./dotFind.logic";

describe("dotFind.logic", () => {
  it("matches queries case-insensitively with smart-quote and whitespace folding", () => {
    expect(dotTextMatchesQuery("Found a SpiceDB timeout on pod-3.", "spicedb")).toBe(true);
    expect(dotTextMatchesQuery("Pip’s   ready", "pip's ready")).toBe(true);
    expect(dotTextMatchesQuery("Nothing to see here", "spicedb")).toBe(false);
    expect(dotTextMatchesQuery("Anything", "   ")).toBe(false);
    expect(dotTextMatchesQuery(null, "spicedb")).toBe(false);
  });

  it("picks the first in-viewport match, else nearest above viewport, else first below", () => {
    const viewport = { top: 0, bottom: 500 };

    // First match inside viewport wins over earlier off-screen matches.
    expect(
      pickInitialDotFindIndex(
        [
          { top: -900, bottom: -880 },
          { top: -200, bottom: -180 },
          { top: 120, bottom: 140 },
          { top: 320, bottom: 340 },
        ],
        viewport,
      ),
    ).toBe(2);

    // Scrolled at bottom (newest messages): picks most recent match above viewport.
    expect(
      pickInitialDotFindIndex(
        [
          { top: -1500, bottom: -1480 },
          { top: -800, bottom: -780 },
          { top: -120, bottom: -100 },
        ],
        viewport,
      ),
    ).toBe(2);

    // Scrolled at top (oldest messages): picks first match below viewport.
    expect(
      pickInitialDotFindIndex(
        [
          { top: 700, bottom: 720 },
          { top: 1200, bottom: 1220 },
        ],
        viewport,
      ),
    ).toBe(0);

    expect(pickInitialDotFindIndex([], viewport)).toBe(0);
  });

  it("keeps the active (rowId, occurrence) anchor across live updates and resets on fresh queries", () => {
    const viewport = { top: 0, bottom: 500 };
    const nextMatches = [
      { rowId: "r1:dot", occurrence: 0 },
      { rowId: "r2:you", occurrence: 0 },
      { rowId: "r3:dot", occurrence: 0 },
      { rowId: "r3:dot", occurrence: 1 },
    ];
    const nextRects = [
      { top: -600, bottom: -580 },
      { top: -300, bottom: -280 },
      { top: 100, bottom: 120 },
      { top: 200, bottom: 220 },
    ];

    // Live update prepends a match; anchor stays on r3:dot#1 (now index 3).
    expect(
      reconcileDotFindSelection({
        previousAnchor: { rowId: "r3:dot", occurrence: 1 },
        previousIndex: 2,
        nextMatches,
        nextRects,
        viewport,
        resetAnchor: false,
      }),
    ).toBe(3);

    // Anchor occurrence removed; falls back to same row first.
    expect(
      reconcileDotFindSelection({
        previousAnchor: { rowId: "r3:dot", occurrence: 5 },
        previousIndex: 3,
        nextMatches,
        nextRects,
        viewport,
        resetAnchor: false,
      }),
    ).toBe(2);

    // Anchor row removed completely; clamps previous index into range.
    expect(
      reconcileDotFindSelection({
        previousAnchor: { rowId: "gone", occurrence: 0 },
        previousIndex: 9,
        nextMatches,
        nextRects,
        viewport,
        resetAnchor: false,
      }),
    ).toBe(3);

    // Resetting anchor picks viewport-relative match (index 2).
    expect(
      reconcileDotFindSelection({
        previousAnchor: { rowId: "r1:dot", occurrence: 0 },
        previousIndex: 0,
        nextMatches,
        nextRects,
        viewport,
        resetAnchor: true,
      }),
    ).toBe(2);
  });

  it("computes scroll delta above, below composer inset, already visible, and for tall matches", () => {
    const viewport = { top: 0, bottom: 600, height: 600 };
    const composerInset = 120;

    // Already comfortably inside [96, 384] -> no scroll.
    expect(
      computeDotFindScrollDelta({ top: 180, bottom: 200, height: 20 }, viewport, composerInset),
    ).toBe(0);

    // Above viewport -> negative delta brings top to margin (96).
    expect(
      computeDotFindScrollDelta({ top: -200, bottom: -180, height: 20 }, viewport, composerInset),
    ).toBe(-296);

    // Hidden behind floating composer -> positive delta brings bottom above bottom - inset - margin (384).
    expect(
      computeDotFindScrollDelta({ top: 500, bottom: 520, height: 20 }, viewport, composerInset),
    ).toBe(136);

    // Match taller than usable height aligns top without oscillating.
    expect(
      computeDotFindScrollDelta({ top: 100, bottom: 700, height: 600 }, viewport, composerInset),
    ).toBe(100);
  });
});
