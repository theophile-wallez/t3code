import { useEffect, useRef, useState } from "react";

import {
  parseReactionsStore,
  validateReactionEmoji,
  type DotReactionsMap,
} from "../../../vite/dotReactionsModel";
import { forkPost } from "../../forkFeatures/forkPost";

const POLL_IDLE_MS = 4_000;
const POLL_ACTIVE_MS = 1_000;
const EMPTY_REACTIONS: DotReactionsMap = {};

export interface DotReactions {
  readonly reactions: DotReactionsMap;
  /** Sets my reaction on one of Pip's messages; `""` removes it. Resolves to whether it saved. */
  readonly react: (messageId: string, emoji: string) => Promise<boolean>;
}

/**
 * Reactions in Pip's chat, polled from the dev server's `~/.t3-dots/reactions.json`: Pip's on my
 * messages, written by its MCP server, and mine on Pip's. Polls faster while Pip is running so
 * its reactions pop onto bubbles mid-turn.
 */
export function useDotReactions(
  enabled: boolean,
  active: boolean,
  threadId: string | null = null,
): DotReactions {
  const [reactions, setReactions] = useState<DotReactionsMap>(EMPTY_REACTIONS);
  const lastRaw = useRef<string>("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reactions live in ~/.t3-dots/reactions.json written by the pip MCP server; the dev server is polled for updates.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const read = async () => {
      try {
        const response = await fetch("/__fork/dot-reactions.json");
        if (!response.ok || !response.headers.get("content-type")?.includes("json")) return;
        const text = await response.text();
        if (cancelled || text === lastRaw.current) return;
        const parsed = JSON.parse(text) as { reactions?: unknown };
        lastRaw.current = text;
        setReactions(parseReactionsStore(parsed.reactions));
      } catch {
        // Offline or no dev server: keep what was shown.
      }
    };
    void read();
    const onVisible = () => {
      if (document.visibilityState === "visible") void read();
    };
    const interval = window.setInterval(onVisible, active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, active]);

  const react = async (messageId: string, emoji: string) => {
    const checked = validateReactionEmoji(emoji);
    if (checked === null) return false;
    const previous = reactions;
    // Shown at once; the poll or the answer below settles it.
    setReactions((current) => {
      const next = { ...current };
      if (checked === "") delete next[messageId];
      else
        next[messageId] = { messageId, emoji: checked, updatedAt: Date.now(), threadId, by: "you" };
      return next;
    });
    try {
      const response = await forkPost("/__fork/dot-reaction", {
        messageId,
        emoji: checked,
        threadId,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { reactions?: unknown };
      lastRaw.current = "";
      setReactions(parseReactionsStore(body.reactions));
      return true;
    } catch {
      setReactions(previous);
      return false;
    }
  };

  return { reactions: enabled ? reactions : EMPTY_REACTIONS, react };
}
