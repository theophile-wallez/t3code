// Fork-only: emoji reactions in Pip's chat, shared by the dev server and the chat. Pip places
// them on my messages with its MCP server; I place them on Pip's (`by: "you"`). No Node or app
// imports: both the Vite plugin and the browser bundle this file.

export const LATEST_REACTION_PREFIX = "@latest:";
export const MAX_REACTION_ENTRIES = 200;
const MAX_EMOJI_UTF16 = 16;
const CLOCK_SKEW_FALLBACK_MS = 5_000;

// Pi's message ids percent-encode their turn ids and run past 300 characters.
export const EXPLICIT_MESSAGE_ID = /^[A-Za-z0-9_.:%-]{1,512}$/;
export const REACTION_KEY =
  /^(?:@latest:\d{1,16}(?:_\d{1,6})?|[A-Za-z0-9_.:%-]{1,512}(?:#\d{1,2})?)$/;
/** The most bubbles one message shows, its More fold included. */
const MAX_BUBBLE = 99;

const EMOJI_PATTERN = /\p{Extended_Pictographic}|\u{20E3}|^[\u{1F1E6}-\u{1F1FF}]{2}$/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type DotReactionAuthor = "dot" | "you";

export interface DotMessageReaction {
  /** Real message id, or `@latest:<timestamp>` when Pip omitted `messageId`. */
  readonly messageId: string;
  /** Single emoji grapheme, or `""` for a removal tombstone on an `@latest:*` target. */
  readonly emoji: string;
  readonly updatedAt: number;
  /** Pip's thread: the agent's `T3CODE_THREAD_ID` for Pip's reactions, the chat's for mine. */
  readonly threadId: string | null;
  /** Who reacted: Pip on my message (stored without `by`), or me on one of Pip's. */
  readonly by: DotReactionAuthor;
  /**
   * Mine only: which bubble of Pip's message, in the order the chat splits it (its More fold
   * last). A message shows as several bubbles that read as separate messages. Absent on reactions
   * saved before bubbles had their own, which belong to the whole message.
   */
  readonly bubble?: number;
}

/** Where a reaction is stored: one entry per message, or per bubble for mine. */
export function reactionKey(messageId: string, bubble?: number): string {
  return bubble === undefined ? messageId : `${messageId}#${bubble}`;
}

function bubbleOf(value: unknown): number | undefined | null {
  if (value === undefined || value === null) return undefined;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_BUBBLE
    ? value
    : null;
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
  const by: DotReactionAuthor = input.by === "you" ? "you" : "dot";
  if (by === "you" && key.startsWith(LATEST_REACTION_PREFIX)) return null;
  const hash = key.indexOf("#");
  const bubble = hash === -1 ? undefined : Number(key.slice(hash + 1));
  if (bubble !== undefined && (by !== "you" || bubbleOf(bubble) === null)) return null;
  return {
    messageId: hash === -1 ? key : key.slice(0, hash),
    emoji,
    updatedAt,
    threadId: text(input.threadId),
    by,
    ...(bubble === undefined ? {} : { bubble }),
  };
}

/** Keeps the newest entries, as Pip's MCP server does, so both writers prune alike. */
function pruneRawReactions(raw: Record<string, unknown>): Record<string, unknown> {
  const updatedAt = (entry: unknown) =>
    time((entry as { updatedAt?: unknown } | null)?.updatedAt) ?? -1;
  const entries = Object.entries(raw)
    .filter(([, entry]) => updatedAt(entry) >= 0)
    .sort(([, a], [, b]) => updatedAt(b) - updatedAt(a))
    .slice(0, MAX_REACTION_ENTRIES);
  return Object.fromEntries(entries);
}

/**
 * My reaction on one of Pip's messages, applied to the raw `reactions.json` object. `""` removes
 * it. Other entries, including Pip's, pass through untouched. Throws on invalid input.
 */
export function applyYourReaction(
  raw: unknown,
  input: {
    readonly messageId: unknown;
    readonly emoji: unknown;
    readonly threadId: unknown;
    readonly bubble?: unknown;
  },
  now: number,
): Record<string, unknown> {
  const store: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : {};
  const messageId = typeof input.messageId === "string" ? input.messageId : "";
  if (!EXPLICIT_MESSAGE_ID.test(messageId) || messageId.startsWith(LATEST_REACTION_PREFIX)) {
    throw new Error("A reaction needs the id of one of Pip's messages");
  }
  const emoji = validateReactionEmoji(input.emoji);
  if (emoji === null) throw new Error("A reaction is a single emoji");
  const bubble = bubbleOf(input.bubble);
  if (bubble === null) throw new Error("A reaction names one bubble of the message");
  const key = reactionKey(messageId, bubble);
  if (emoji === "") delete store[key];
  else {
    store[key] = {
      messageId,
      emoji,
      updatedAt: now,
      threadId: text(input.threadId),
      by: "you",
      ...(bubble === undefined ? {} : { bubble }),
    };
  }
  return pruneRawReactions(store);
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
  return Object.fromEntries(
    pruned.map((entry) => [reactionKey(entry.messageId, entry.bubble), entry]),
  );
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
    if (reaction.by === "you") continue;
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

export interface DotYourReactionTargetItem {
  readonly kind: string;
  readonly id: string;
  readonly response?: { readonly messageId: string } | null | undefined;
}

/** The bubble a reaction saved for the whole message shows on. */
export const WHOLE_MESSAGE_BUBBLE = -1;

/**
 * My reactions on Pip's messages: for each timeline item that shows a message, by bubble
 * (`WHOLE_MESSAGE_BUBBLE` for one saved before bubbles had their own).
 */
export function resolveYourReactions(
  items: ReadonlyArray<DotYourReactionTargetItem>,
  reactions: DotReactionsMap,
  threadId?: string | null,
): Map<string, Map<number, DotMessageReaction>> {
  const itemByMessageId = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "dot" && item.response) itemByMessageId.set(item.response.messageId, item.id);
  }
  const resolved = new Map<string, Map<number, DotMessageReaction>>();
  for (const reaction of Object.values(reactions)) {
    if (reaction.by !== "you" || !reaction.emoji) continue;
    if (threadId && reaction.threadId && reaction.threadId !== threadId) continue;
    const itemId = itemByMessageId.get(reaction.messageId);
    if (itemId === undefined) continue;
    const byBubble = resolved.get(itemId) ?? new Map<number, DotMessageReaction>();
    byBubble.set(reaction.bubble ?? WHOLE_MESSAGE_BUBBLE, reaction);
    resolved.set(itemId, byBubble);
  }
  return resolved;
}
