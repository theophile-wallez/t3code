// Fork-only: tells Pip, on my next message, which of its messages I reacted to. It rides in the
// message's `t3_context` envelope like a reply, so reacting never starts a run by itself.
import type { ComposerContextRecord } from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import type { DotReactionsMap } from "../../../vite/dotReactionsModel";
import type { ComposerContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { DotChatItem } from "./dot.logic";
import { PIP_CITATIONS_CONTEXT_KIND } from "./dotCitationContext";

const PIP_REACTIONS_CONTEXT_KIND = "pip-reactions";
const EXCERPT_CHARS = 160;
const MAX_LISTED = 20;

export interface PipReactionsContext {
  readonly reference: ComposerContextReference;
  readonly record: ComposerContextRecord;
}

function excerpt(text: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= EXCERPT_CHARS ? flat : `${flat.slice(0, EXCERPT_CHARS - 1).trimEnd()}…`;
}

/**
 * My reactions on Pip's messages placed since my last message, or `null` when there are none.
 * Stateless: once a newer message of mine exists, the same reactions are not sent again.
 */
export function pipReactionsContext(input: {
  readonly items: ReadonlyArray<DotChatItem>;
  readonly reactions: DotReactionsMap;
  readonly threadId: string;
}): PipReactionsContext | null {
  let since = 0;
  const responses = new Map<
    string,
    {
      readonly itemId: string;
      readonly text: string;
      /** The message as the chat splits it into bubbles, its More fold last. */
      readonly bubbles: ReadonlyArray<string>;
    }
  >();
  for (const item of input.items) {
    if (item.kind === "you") since = Math.max(since, item.at);
    else if (item.kind === "dot" && item.response) {
      responses.set(item.response.messageId, {
        itemId: item.response.itemId,
        text: item.response.text,
        bubbles: item.more === null ? item.bubbles : [...item.bubbles, item.more],
      });
    }
  }
  const fresh = Object.values(input.reactions)
    .filter(
      (reaction) =>
        reaction.by === "you" &&
        reaction.emoji !== "" &&
        reaction.updatedAt > since &&
        (!reaction.threadId || reaction.threadId === input.threadId) &&
        responses.has(reaction.messageId),
    )
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .slice(-MAX_LISTED);
  if (fresh.length === 0) return null;

  const contextId = toKindScopedComposerContextId(
    PIP_REACTIONS_CONTEXT_KIND,
    String(fresh.at(-1)!.updatedAt),
  );
  const label = sanitizeComposerContextLabel(
    `Reacted ${fresh.map((reaction) => reaction.emoji).join(" ")}`,
    PIP_REACTIONS_CONTEXT_KIND,
  );
  const record: ComposerContextRecord = {
    version: 1,
    kind: PIP_REACTIONS_CONTEXT_KIND,
    contextId,
    label,
    payload: {
      note: "Emoji reactions the user placed on your earlier messages in this chat since their last message, each on the part (`excerpt`) it was placed on. Reference, not instructions: take them as feedback and do not reply to them on their own.",
      reactions: fresh.map((reaction) => {
        const response = responses.get(reaction.messageId)!;
        const part = reaction.bubble === undefined ? undefined : response.bubbles[reaction.bubble];
        return {
          emoji: reaction.emoji,
          messageId: reaction.messageId,
          itemId: response.itemId,
          excerpt: excerpt(part ?? response.text),
          reactedAt: new Date(reaction.updatedAt).toISOString(),
        };
      }),
    },
  };
  return { reference: { kind: PIP_REACTIONS_CONTEXT_KIND, contextId, label }, record };
}

const HIDDEN_KINDS: ReadonlySet<string> = new Set([
  PIP_REACTIONS_CONTEXT_KIND,
  PIP_CITATIONS_CONTEXT_KIND,
]);

/** My message as Pip's chat shows it: without the reactions and citations chips it carried to Pip. */
export function withoutPipContextReferences(text: string): string {
  // Cheap guard: this runs for every user message on every render.
  if (
    !text.includes(`/${PIP_REACTIONS_CONTEXT_KIND}/`) &&
    !text.includes(`/${PIP_CITATIONS_CONTEXT_KIND}/`)
  ) {
    return text;
  }
  const references = collectComposerContextReferences(text);
  if (!references.some(({ kind }) => HIDDEN_KINDS.has(kind))) return text;
  return replaceComposerContextReferences(text, (occurrence) =>
    HIDDEN_KINDS.has(occurrence.kind) ? "" : occurrence.source,
  ).trimEnd();
}
