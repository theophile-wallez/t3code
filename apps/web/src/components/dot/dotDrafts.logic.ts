import type { DotDraft, DraftStatus } from "../../../vite/dotDraftsModel";
import type { DotChatItem } from "./dot.logic";

export interface DotDraftItem {
  readonly kind: "draft";
  readonly id: string;
  readonly at: number;
  readonly draft: DotDraft;
}

export type DotTimelineItem = DotChatItem | DotDraftItem;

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
