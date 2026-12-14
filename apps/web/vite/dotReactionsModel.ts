// Fork-only: emoji reactions Pip places on user messages, shared by the dev server and the chat.
// No Node or app imports: both the Vite plugin and the browser bundle this file.

export const LATEST_REACTION_PREFIX = "@latest:";
export const MAX_REACTION_ENTRIES = 200;
const MAX_EMOJI_UTF16 = 16;
const CLOCK_SKEW_FALLBACK_MS = 5_000;

export const EXPLICIT_MESSAGE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
export const REACTION_KEY = /^(?:@latest:\d{1,16}(?:_\d{1,6})?|[A-Za-z0-9_.:-]{1,128})$/;

const EMOJI_PATTERN = /\p{Extended_Pictographic}|\u{20E3}|^[\u{1F1E6}-\u{1F1FF}]{2}$/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface DotMessageReaction {
  /** Real message id, or `@latest:<timestamp>` when Pip omitted `messageId`. */
  readonly messageId: string;
  /** Single emoji grapheme, or `""` for a removal tombstone on an `@latest:*` target. */
  readonly emoji: string;
  readonly updatedAt: number;
  /** The T3 thread that reacted, when its agent provided `T3CODE_THREAD_ID`. */
  readonly threadId: string | null;
}

export type DotReactionsMap = Readonly<Record<string, DotMessageReaction>>;

export interface DotReactionTargetItem {
  readonly kind: string;
  readonly id: string;
  readonly messageId?: string | undefined;
  readonly at: number;
  readonly queued?: boolean | undefined;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Validates a reaction emoji: `""` means remove; otherwise a single emoji grapheme
 * (e.g. `👀`, `👍`, `✅`, `🚀`, `🎉`, `❤️`). Returns `null` when invalid.
 */
export function validateReactionEmoji(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (trimmed.length > MAX_EMOJI_UTF16) return null;
  const segments = [...GRAPHEME_SEGMENTER.segment(trimmed)];
  if (segments.length !== 1) return null;
  if (!EMOJI_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function parseReaction(key: string, value: unknown): DotMessageReaction | null {
  if (!REACTION_KEY.test(key) || !value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const emoji = validateReactionEmoji(input.emoji);
  const updatedAt = time(input.updatedAt);
  if (emoji === null || updatedAt === null) return null;
  // Empty-string tombstones are only kept for `@latest:*` entries; explicit ids are deleted.
  if (emoji === "" && !key.startsWith(LATEST_REACTION_PREFIX)) return null;
  return {
    messageId: key,
    emoji,
    updatedAt,
    threadId: text(input.threadId),
  };
}

export function parseReactionsStore(value: unknown): Record<string, DotMessageReaction> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries: Array<DotMessageReaction> = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const parsed = parseReaction(key, raw);
    if (parsed) entries.push(parsed);
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  const pruned = entries.slice(0, MAX_REACTION_ENTRIES);
  return Object.fromEntries(pruned.map((entry) => [entry.messageId, entry]));
}

/**
 * Maps stored reactions (both explicit `messageId` keys and `@latest:*` omitted-id entries)
 * onto the timeline's `"you"` items, keyed by each item's stable `item.id`.
 */
export function resolveDotReactions(
  items: ReadonlyArray<DotReactionTargetItem>,
  reactions: DotReactionsMap,
  threadId?: string | null,
): Map<string, DotMessageReaction> {
  const youItems = items.filter((item) => item.kind === "you");
  if (youItems.length === 0) return new Map();

  const byMessageId = new Map<string, DotReactionTargetItem>();
  for (const item of youItems) {
    byMessageId.set(item.id, item);
    if (item.messageId) byMessageId.set(item.messageId, item);
  }

  const winners = new Map<string, { reaction: DotMessageReaction; explicit: boolean }>();

  const consider = (itemId: string, reaction: DotMessageReaction, explicit: boolean) => {
    const current = winners.get(itemId);
    if (
      !current ||
      reaction.updatedAt > current.reaction.updatedAt ||
      (reaction.updatedAt === current.reaction.updatedAt && explicit && !current.explicit)
    ) {
      winners.set(itemId, { reaction, explicit });
    }
  };

  for (const reaction of Object.values(reactions)) {
    if (threadId && reaction.threadId && reaction.threadId !== threadId) continue;

    if (reaction.messageId.startsWith(LATEST_REACTION_PREFIX)) {
      let target: DotReactionTargetItem | null = null;
      for (const item of youItems) {
        if (item.queued) continue;
        if (item.at <= reaction.updatedAt) target = item;
      }
      if (!target) {
        target =
          youItems.find(
            (item) => !item.queued && item.at <= reaction.updatedAt + CLOCK_SKEW_FALLBACK_MS,
          ) ?? null;
      }
      if (target) consider(target.id, reaction, false);
    } else {
      const target = byMessageId.get(reaction.messageId);
      if (target) consider(target.id, reaction, true);
    }
  }

  const resolved = new Map<string, DotMessageReaction>();
  for (const [itemId, { reaction }] of winners) {
    if (reaction.emoji) resolved.set(itemId, reaction);
  }
  return resolved;
}
