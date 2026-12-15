import type { Element, Root } from "hast";
import { describe, expect, it } from "vite-plus/test";

import {
  clampComparePercent,
  comparePairCaption,
  isBeforeAfterPair,
  pairBeforeAfterImages,
  pairCompareImagesInHast,
  parseCompareAlt,
} from "./imageCompare.logic";

const img = (alt: string, src: string): Element => ({
  type: "element",
  tagName: "img",
  properties: { alt, src },
  children: [],
});

const p = (...children: Element["children"]): Element => ({
  type: "element",
  tagName: "p",
  properties: {},
  children,
});

const br: Element = { type: "element", tagName: "br", properties: {}, children: [] };
const text = (value: string) => ({ type: "text" as const, value });

describe("imageCompare.logic", () => {
  it("parses natural Before / After alt variations and rejects look-alike words", () => {
    expect(parseCompareAlt("Before")).toEqual({ role: "before", subject: "" });
    expect(parseCompareAlt("BEFORE: dark mode")).toEqual({ role: "before", subject: "dark mode" });
    expect(parseCompareAlt("before - header")).toEqual({ role: "before", subject: "header" });
    expect(parseCompareAlt("After — dark mode")).toEqual({ role: "after", subject: "dark mode" });
    expect(parseCompareAlt("After (dark mode)")).toEqual({ role: "after", subject: "dark mode" });
    expect(parseCompareAlt("Before dark mode")).toEqual({ role: "before", subject: "dark mode" });
    expect(parseCompareAlt("Delete group before")).toEqual({
      role: "before",
      subject: "Delete group",
    });
    expect(parseCompareAlt("Delete group after")).toEqual({
      role: "after",
      subject: "Delete group",
    });
    expect(parseCompareAlt("Before vs. after")).toBeNull();
    expect(parseCompareAlt("Letter avatars dark mode before vs. after")).toBeNull();
    expect(parseCompareAlt("Beforehand")).toBeNull();
    expect(parseCompareAlt("Aftermath")).toBeNull();
    expect(parseCompareAlt("Dark mode")).toBeNull();
  });

  it("checks pair direction and builds clean shared captions", () => {
    expect(isBeforeAfterPair("Before: dark mode", "After: dark mode")).toBe(true);
    expect(isBeforeAfterPair("After: dark mode", "Before: dark mode")).toBe(false);
    expect(comparePairCaption("Before", "After")).toBeNull();
    expect(comparePairCaption("Before: dark mode", "After: Dark Mode")).toBe("Dark Mode");
    expect(comparePairCaption("Before: header", "After")).toBe("header");
    expect(comparePairCaption("Before: old pill", "After: new badge")).toBe("old pill → new badge");
  });

  it("pairs consecutive Before/After items and leaves unpaired items single", () => {
    const items = [
      { alt: "Overview", id: "o" },
      { alt: "Before: dark", id: "b1" },
      { alt: "After: dark", id: "a1" },
      { alt: "Before: light", id: "b2" },
      { alt: "After: light", id: "a2" },
      { alt: "Before: orphan", id: "b3" },
    ];
    expect(pairBeforeAfterImages(items, (item) => item.alt)).toEqual([
      { kind: "single", item: items[0] },
      { kind: "compare", before: items[1], after: items[2], caption: "dark" },
      { kind: "compare", before: items[3], after: items[4], caption: "light" },
      { kind: "single", item: items[5] },
    ]);
  });

  it("clamps compare percentages safely", () => {
    expect(clampComparePercent(-10)).toBe(0);
    expect(clampComparePercent(140)).toBe(100);
    expect(clampComparePercent(37.5)).toBe(37.5);
    expect(clampComparePercent(Number.NaN)).toBe(50);
  });

  it("pairs same-paragraph and hard-break Before/After images in HAST without mutating input", () => {
    const original: Root = {
      type: "root",
      children: [
        p(
          text("Contrast fix:\n"),
          img("Before: dark", "/tmp/b.png"),
          br,
          text("\n"),
          img("After: dark", "/tmp/a.png"),
          text("\nLooks crisp."),
        ),
      ],
    };
    const snapshot = structuredClone(original);
    const transformed = pairCompareImagesInHast(original);

    expect(original).toEqual(snapshot);
    expect(transformed.children).toHaveLength(3);
    expect(transformed.children[0]).toMatchObject({
      tagName: "p",
      children: [{ type: "text", value: "Contrast fix:" }],
    });
    expect(transformed.children[1]).toMatchObject({
      tagName: "div",
      properties: { dataImageCompare: "" },
      children: [img("Before: dark", "/tmp/b.png"), img("After: dark", "/tmp/a.png")],
    });
    expect(transformed.children[2]).toMatchObject({
      tagName: "p",
      children: [{ type: "text", value: "Looks crisp." }],
    });
  });

  it("pairs adjacent standalone Before/After paragraphs separated by a blank line", () => {
    const tree: Root = {
      type: "root",
      children: [
        p(img("Before: light", "/tmp/b.png")),
        text("\n"),
        p(img("After: light", "/tmp/a.png")),
      ],
    };
    const transformed = pairCompareImagesInHast(tree);
    expect(transformed.children).toHaveLength(1);
    expect(transformed.children[0]).toMatchObject({
      tagName: "div",
      properties: { dataImageCompare: "" },
      children: [img("Before: light", "/tmp/b.png"), img("After: light", "/tmp/a.png")],
    });
  });

  it("returns the same tree reference when no pair exists and ignores tables/links/videos", () => {
    const noPairs: Root = {
      type: "root",
      children: [
        p(img("Dark", "/tmp/d.png"), text("\n"), img("Light", "/tmp/l.png")),
        {
          type: "element",
          tagName: "table",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "tr",
              properties: {},
              children: [
                {
                  type: "element",
                  tagName: "td",
                  properties: {},
                  children: [img("Before", "/tmp/b.png"), img("After", "/tmp/a.png")],
                },
              ],
            },
          ],
        },
        p(img("Before", "/tmp/b.mp4"), text("\n"), img("After", "/tmp/a.mp4")),
      ],
    };
    expect(pairCompareImagesInHast(noPairs)).toBe(noPairs);
  });
});
