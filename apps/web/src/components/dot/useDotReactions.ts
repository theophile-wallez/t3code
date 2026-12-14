import { useEffect, useRef, useState } from "react";

import { parseReactionsStore, type DotReactionsMap } from "../../../vite/dotReactionsModel";

const POLL_IDLE_MS = 4_000;
const POLL_ACTIVE_MS = 1_000;
const EMPTY_REACTIONS: DotReactionsMap = {};

/**
 * Reactions Pip placed on user messages, polled from the dev server's `~/.t3-dots/reactions.json`.
 * Polls faster while Pip is actively running so reactions pop onto bubbles mid-turn.
 */
export function useDotReactions(enabled: boolean, active: boolean): DotReactionsMap {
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

  return enabled ? reactions : EMPTY_REACTIONS;
}
