import { createContext } from "react";

/** Fork: a chat that answers follow-ups its own way, whatever the global setting says. */
export const FollowUpBehaviorOverride = createContext<"queue" | "steer" | null>(null);

/** Fork: a chat whose composer has no microphone, such as Pip's with dictation off. */
export const ComposerDictationOff = createContext(false);
