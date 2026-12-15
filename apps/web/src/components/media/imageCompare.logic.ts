import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import type { Element, ElementContent, Root, RootContent } from "hast";

const BEFORE_ALT = /^before(?:\s*[:—–-]\s*|\s+|$)(.*)$/i;
const AFTER_ALT = /^after(?:\s*[:—–-]\s*|\s+|$)(.*)$/i;
const BEFORE_SUFFIX_ALT = /^(.+?)(?:\s*[:—–-]\s*|\s+)before$/i;
const AFTER_SUFFIX_ALT = /^(.+?)(?:\s*[:—–-]\s*|\s+)after$/i;
const COMBINED_BEFORE_AFTER_ALT =
  /\bbefore\b[\s\S]{0,16}(?:\b(?:vs\.?|versus|and)\b|[/→]|->)[\s\S]{0,16}\bafter\b/i;

export interface ParsedCompareAlt {
  readonly role: "before" | "after";
  readonly subject: string;
}

function unwrapParens(text: string): string {
  return text.startsWith("(") && text.endsWith(")") && text.length > 2
    ? text.slice(1, -1).trim()
    : text;
}

export function parseCompareAlt(alt: string): ParsedCompareAlt | null {
  const trimmed = alt.trim();
  if (!trimmed || COMBINED_BEFORE_AFTER_ALT.test(trimmed)) return null;
  const before = BEFORE_ALT.exec(trimmed);
  if (before) {
    return { role: "before", subject: unwrapParens(before[1]?.trim() ?? "") };
  }
  const after = AFTER_ALT.exec(trimmed);
  if (after) {
    return { role: "after", subject: unwrapParens(after[1]?.trim() ?? "") };
  }
  const beforeSuffix = BEFORE_SUFFIX_ALT.exec(trimmed);
  if (beforeSuffix) {
    return { role: "before", subject: unwrapParens(beforeSuffix[1]?.trim() ?? "") };
  }
  const afterSuffix = AFTER_SUFFIX_ALT.exec(trimmed);
  if (afterSuffix) {
    return { role: "after", subject: unwrapParens(afterSuffix[1]?.trim() ?? "") };
  }
  return null;
}

export function isBeforeAfterPair(beforeAlt: string, afterAlt: string): boolean {
  return (
    parseCompareAlt(beforeAlt)?.role === "before" && parseCompareAlt(afterAlt)?.role === "after"
  );
}

export function comparePairCaption(beforeAlt: string, afterAlt: string): string | null {
  const beforeSubject = parseCompareAlt(beforeAlt)?.subject ?? "";
  const afterSubject = parseCompareAlt(afterAlt)?.subject ?? "";
  if (!beforeSubject && !afterSubject) return null;
  if (!beforeSubject) return afterSubject;
  if (!afterSubject) return beforeSubject;
  if (beforeSubject.toLowerCase() === afterSubject.toLowerCase()) return afterSubject;
  return `${beforeSubject} → ${afterSubject}`;
}

export type CompareOrSingleImage<T> =
  | { readonly kind: "single"; readonly item: T }
  | {
      readonly kind: "compare";
      readonly before: T;
      readonly after: T;
      readonly caption: string | null;
    };

export function pairBeforeAfterImages<T>(
  items: ReadonlyArray<T>,
  getAlt: (item: T) => string,
): Array<CompareOrSingleImage<T>> {
  const result: Array<CompareOrSingleImage<T>> = [];
  for (let index = 0; index < items.length; index++) {
    const current = items[index]!;
    const next = items[index + 1];
    if (next !== undefined && isBeforeAfterPair(getAlt(current), getAlt(next))) {
      result.push({
        kind: "compare",
        before: current,
        after: next,
        caption: comparePairCaption(getAlt(current), getAlt(next)),
      });
      index += 1;
    } else {
      result.push({ kind: "single", item: current });
    }
  }
  return result;
}

export function clampComparePercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

const COMPARE_CONTAINER_TAGS = new Set(["blockquote", "details", "div", "li"]);

function isWhitespaceText(node: RootContent | ElementContent): boolean {
  return node.type === "text" && node.value.trim().length === 0;
}

function isSeparatorInParagraph(node: ElementContent): boolean {
  return isWhitespaceText(node) || (node.type === "element" && node.tagName === "br");
}

function isCompareCandidateImg(node: RootContent | ElementContent): node is Element {
  if (node.type !== "element" || node.tagName !== "img") return false;
  const src = typeof node.properties.src === "string" ? node.properties.src : "";
  if (!src || src.startsWith("t3-context://")) return false;
  const kind = mediaKindFromPath(src);
  return kind === null || kind === "image";
}

function imgAlt(node: Element): string {
  return typeof node.properties.alt === "string" ? node.properties.alt : "";
}

function compareDivNode(before: Element, after: Element): Element {
  return {
    type: "element",
    tagName: "div",
    properties: { dataImageCompare: "" },
    children: [before, after],
  };
}

function standaloneParagraphImg(node: RootContent | ElementContent): Element | null {
  if (node.type !== "element" || node.tagName !== "p") return null;
  let found: Element | null = null;
  for (const child of node.children) {
    if (isSeparatorInParagraph(child)) continue;
    if (!isCompareCandidateImg(child) || found !== null) return null;
    found = child;
  }
  return found;
}

function trimParagraphEdges(nodes: ReadonlyArray<ElementContent>): Array<ElementContent> {
  let start = 0;
  let end = nodes.length;
  while (start < end && isSeparatorInParagraph(nodes[start]!)) start += 1;
  while (end > start && isSeparatorInParagraph(nodes[end - 1]!)) end -= 1;
  const sliced = nodes.slice(start, end);
  if (sliced.length === 0) return sliced;
  const first = sliced[0]!;
  if (first.type === "text") {
    const trimmed = first.value.replace(/^\s+/, "");
    if (trimmed !== first.value) sliced[0] = { ...first, value: trimmed };
  }
  const last = sliced[sliced.length - 1]!;
  if (last.type === "text") {
    const trimmed = last.value.replace(/\s+$/, "");
    if (trimmed !== last.value) sliced[sliced.length - 1] = { ...last, value: trimmed };
  }
  return sliced.filter((node) => node.type !== "text" || node.value.length > 0);
}

/** Splits a paragraph containing one or more consecutive Before/After image pairs into blocks. */
function splitParagraphComparePairs(paragraph: Element): Array<Element> | null {
  const children = paragraph.children;
  const output: Array<Element> = [];
  let pending: Array<ElementContent> = [];
  let changed = false;

  const flushPending = () => {
    const trimmed = trimParagraphEdges(pending);
    pending = [];
    if (trimmed.length > 0) {
      output.push({ ...paragraph, children: trimmed });
    }
  };

  for (let index = 0; index < children.length; index++) {
    const current = children[index]!;
    if (isCompareCandidateImg(current) && parseCompareAlt(imgAlt(current))?.role === "before") {
      let nextIndex = index + 1;
      while (nextIndex < children.length && isSeparatorInParagraph(children[nextIndex]!)) {
        nextIndex += 1;
      }
      const next = children[nextIndex];
      if (
        next !== undefined &&
        isCompareCandidateImg(next) &&
        isBeforeAfterPair(imgAlt(current), imgAlt(next))
      ) {
        flushPending();
        output.push(compareDivNode(current, next));
        changed = true;
        index = nextIndex;
        continue;
      }
    }
    pending.push(current);
  }
  if (!changed) return null;
  flushPending();
  return output;
}

function hasBeforeImage(node: Root | Element): boolean {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "img") {
      if (isCompareCandidateImg(child) && parseCompareAlt(imgAlt(child))?.role === "before") {
        return true;
      }
      continue;
    }
    if (child.tagName === "p" || COMPARE_CONTAINER_TAGS.has(child.tagName)) {
      if (hasBeforeImage(child)) return true;
    }
  }
  return false;
}

function transformChildren(children: ReadonlyArray<ElementContent>): Array<ElementContent> | null {
  let changed = false;
  const output: Array<ElementContent> = [];

  for (let index = 0; index < children.length; index++) {
    const child = children[index]!;
    if (child.type === "element" && child.tagName === "p") {
      // 1. Pair inside the same paragraph (`![Before](a)\n![After](b)`).
      const split = splitParagraphComparePairs(child);
      if (split !== null) {
        output.push(...split);
        changed = true;
        continue;
      }
      // 2. Pair across two consecutive single-image paragraphs (`![Before](a)\n\n![After](b)`).
      const beforeImg = standaloneParagraphImg(child);
      if (beforeImg !== null && parseCompareAlt(imgAlt(beforeImg))?.role === "before") {
        let nextIndex = index + 1;
        while (nextIndex < children.length && isWhitespaceText(children[nextIndex]!)) {
          nextIndex += 1;
        }
        const nextChild = children[nextIndex];
        const afterImg = nextChild ? standaloneParagraphImg(nextChild) : null;
        if (afterImg !== null && isBeforeAfterPair(imgAlt(beforeImg), imgAlt(afterImg))) {
          output.push(compareDivNode(beforeImg, afterImg));
          changed = true;
          index = nextIndex;
          continue;
        }
      }
      output.push(child);
      continue;
    }

    if (
      child.type === "element" &&
      COMPARE_CONTAINER_TAGS.has(child.tagName) &&
      child.properties.dataImageCompare === undefined
    ) {
      const nextChildren = transformChildren(child.children);
      if (nextChildren !== null) {
        output.push({ ...child, children: nextChildren });
        changed = true;
        continue;
      }
    }

    output.push(child);
  }

  return changed ? output : null;
}

/**
 * Non-mutating HAST transform that pairs consecutive `Before` / `After` images into
 * `<div data-image-compare="">` islands. Returns `tree` unchanged when no pair is found.
 */
export function pairCompareImagesInHast(tree: Root): Root {
  if (!hasBeforeImage(tree)) return tree;
  const nextChildren = transformChildren(tree.children as ReadonlyArray<ElementContent>);
  return nextChildren === null ? tree : { ...tree, children: nextChildren };
}
