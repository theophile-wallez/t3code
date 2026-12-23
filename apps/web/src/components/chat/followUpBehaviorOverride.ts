import type { ComposerContextRecord } from "@t3tools/contracts";
import { createContext } from "react";
import type { ComposerContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Fork: a chat that answers follow-ups its own way, whatever the global setting says. */
export const FollowUpBehaviorOverride = createContext<"queue" | "steer" | null>(null);

/** Fork: a chat whose composer has no microphone, such as Pip's with dictation off. */
export const ComposerDictationOff = createContext(false);

/** Fork: lets a custom chat view (Pip) arm a user-message reply above T3's composer. */
export interface ForkComposerReply {
  readonly bannerItem: ComposerBannerStackItem;
  readonly formatPrompt: (prompt: string) => string;
  readonly consume: () => void;
}

export const ForkComposerReplyContext = createContext<ForkComposerReply | null>(null);

/** Fork: context a custom chat view (Pip) rides on the next message I send, as a chip. */
export interface ForkComposerAttachedContext {
  readonly reference: ComposerContextReference;
  readonly record: ComposerContextRecord;
}

/** Read once per send with the prompt being sent; each entry rides on it. */
export const ForkComposerAttachedContextContext = createContext<
  ((prompt: string) => ReadonlyArray<ForkComposerAttachedContext>) | null
>(null);
