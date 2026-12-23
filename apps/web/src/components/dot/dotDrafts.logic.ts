import type { DotDraft, DraftStatus } from "../../../vite/dotDraftsModel";
import type { DotIdea } from "../../../vite/dotIdeasModel";
import type { DotChatItem } from "./dot.logic";

export interface DotDraftItem {
  readonly kind: "draft";
  readonly id: string;
  readonly at: number;
  readonly draft: DotDraft;
}

/** An idea from Pip's session review, shown in the chat where the review wrote it. */
export interface DotIdeaItem {
  readonly kind: "idea";
  readonly id: string;
  readonly at: number;
  readonly idea: DotIdea;
}

export type DotTimelineItem = DotChatItem | DotDraftItem | DotIdeaItem;

/**
 * The timeline with one card per idea, placed by when the review wrote it. Ideas older than the
 * loaded history stay out (the floating panel still lists pending ones), like old drafts do.
 */
export function withIdeas(
  timeline: ReadonlyArray<DotTimelineItem>,
  ideas: ReadonlyArray<DotIdea>,
  options?: { readonly oldestLoadedAt?: number | null },
): ReadonlyArray<DotTimelineItem> {
  const oldestLoadedAt = options?.oldestLoadedAt ?? null;
  const cards: Array<DotIdeaItem> = [];
  for (const idea of ideas) {
    const at = Date.parse(idea.createdAt);
    if (Number.isNaN(at) || (oldestLoadedAt !== null && at < oldestLoadedAt)) continue;
    cards.push({ kind: "idea", id: `idea:${idea.id}`, at, idea });
  }
  if (cards.length === 0) return timeline;
  cards.sort((a, b) => a.at - b.at);
  const merged: Array<DotTimelineItem> = [];
  let next = 0;
  for (const item of timeline) {
    // Typing stays last: a card never lands under Pip's typing dots.
    while (next < cards.length && (item.kind === "typing" || cards[next]!.at < item.at)) {
      merged.push(cards[next++]!);
    }
    merged.push(item);
  }
  merged.push(...cards.slice(next));
  return merged;
}

/** Finished drafts start collapsed so sent and discarded cards stay compact in the timeline. */
export function isDraftCollapsedByDefault(status: DraftStatus): boolean {
  return status === "sent" || status === "discarded";
}

/** Auto-collapse when a draft finishes (sent/discarded); auto-expand on restore or failure. */
export function nextDraftCollapsedState(
  previousStatus: DraftStatus,
  nextStatus: DraftStatus,
  currentCollapsed: boolean,
): boolean {
  if (previousStatus === nextStatus) return currentCollapsed;
  if (nextStatus === "sent" || nextStatus === "discarded") return true;
  if (nextStatus === "draft" || nextStatus === "failed") return false;
  return currentCollapsed;
}

/** Single-line preview of the first non-empty line for collapsed draft rows. */
export function draftBodyPreview(body: string): string | null {
  for (const rawLine of body.split("\n")) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    if (line.length > 0) return line;
  }
  return null;
}

/** A reply finishing this soon after a draft was written is the one that introduces it. */
const INTRODUCED_WITHIN_MS = 10 * 60_000;

export interface WithDraftsOptions {
  /**
   * Earliest loaded thread-run timestamp while older history pages remain unloaded. Finished
   * (`sent` / `discarded`) drafts older than this floor stay hidden until their era is loaded, so
   * they don't clump above the newest message and look like missing chat history. Active drafts
   * (`draft` / `sending` / `failed`) always remain visible.
   */
  readonly oldestLoadedAt?: number | null | undefined;
}

/**
 * Drafts woven into the chat. The dot writes a draft mid-run and says what it's for when the run
 * ends, so a draft goes right after that reply; otherwise where its time puts it. The typing
 * indicator stays last.
 */
export function withDrafts(
  items: ReadonlyArray<DotChatItem>,
  drafts: ReadonlyArray<DotDraft>,
  options?: WithDraftsOptions,
): Array<DotTimelineItem> {
  const oldestLoadedAt = options?.oldestLoadedAt ?? null;
  const after = new Map<number, Array<DotDraftItem>>();
  for (const draft of drafts) {
    if (
      oldestLoadedAt !== null &&
      isDraftCollapsedByDefault(draft.status) &&
      draft.createdAt < oldestLoadedAt
    ) {
      continue;
    }
    const item: DotDraftItem = {
      kind: "draft",
      id: `draft:${draft.id}`,
      at: draft.createdAt,
      draft,
    };
    let index = items.findIndex(
      (each) =>
        each.kind === "dot" &&
        each.at >= draft.createdAt &&
        each.at - draft.createdAt <= INTRODUCED_WITHIN_MS,
    );
    if (index === -1) {
      const later = items.findIndex((each) => each.at > draft.createdAt || each.kind === "typing");
      index = (later === -1 ? items.length : later) - 1;
    }
    after.set(index, [...(after.get(index) ?? []), item]);
  }
  const timeline: Array<DotTimelineItem> = [...(after.get(-1) ?? [])];
  items.forEach((item, index) => {
    timeline.push(item, ...(after.get(index) ?? []));
  });
  return timeline;
}
