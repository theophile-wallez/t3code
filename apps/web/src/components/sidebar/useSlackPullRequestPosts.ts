import { useEffect, useState } from "react";

// Served by the fork's Vite plugin (apps/web/vite/forkSlackPullRequests.ts); absent from builds.
const ENDPOINT = "/__fork/slack-prs.json";
const POLL_MS = 2 * 60_000;

export interface SlackPullRequestPost {
  readonly channelId?: string;
  readonly channelName?: string;
  readonly ts: string;
  readonly url: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly postedAt: string;
  readonly replies: number;
  readonly reactions: ReadonlyArray<{
    readonly name: string;
    readonly count: number;
    /** Who reacted, for the watched PRs once the dev server has read them. */
    readonly users?: ReadonlyArray<string>;
  }>;
  /** Older posts of the same PR in other review channels; their reactions count too. */
  readonly elsewhere?: ReadonlyArray<SlackPullRequestPost>;
}

export interface SlackPullRequestPosts {
  readonly channel: string;
  /** Keyed by lowercased `owner/repo#number`. */
  readonly posts: Readonly<Record<string, SlackPullRequestPost>>;
}

const EMOJI: Readonly<Record<string, string>> = {
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  ballot_box_with_check: "☑️",
  eyes: "👀",
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  x: "❌",
  speech_balloon: "💬",
  comments: "💬",
  left_speech_bubble: "🗨️",
  bookmark: "🔖",
  rocket: "🚀",
  tada: "🎉",
  pray: "🙏",
  heart: "❤️",
  fire: "🔥",
  raised_hands: "🙌",
  ok_hand: "👌",
  hourglass_flowing_sand: "⏳",
  hourglass: "⌛",
  warning: "⚠️",
  question: "❓",
  white_circle: "⚪",
  large_green_circle: "🟢",
  red_circle: "🔴",
};

export function slackEmoji(name: string): string | null {
  return EMOJI[name.split("::")[0]!] ?? null;
}

export function slackPostKey(repository: string, number: number) {
  return `${repository.toLowerCase()}#${number}`;
}

/** `watch` lists the post keys whose reactors to read; each costs the dev server a Slack call. */
export function useSlackPullRequestPosts(watch: string): SlackPullRequestPosts | null {
  return useDevServerJson<SlackPullRequestPosts>(`${ENDPOINT}?${new URLSearchParams({ watch })}`);
}

/**
 * Polls one of the fork's dev-server routes while the window is visible, and on focus. A build
 * folder has no such routes, so the answer stays null and the sidebar shows nothing extra.
 */
/** Null reads nothing, for a feature that is off. */
export function useDevServerJson<T>(url: string | null, pollMs = POLL_MS): T | null {
  const [answer, setAnswer] = useState<T | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Slack and Linear are external systems polled through the dev server.
  useEffect(() => {
    if (url === null) return;
    let cancelled = false;
    const read = async () => {
      try {
        const response = await fetch(url);
        if (!response.ok || !response.headers.get("content-type")?.includes("json")) return;
        const value = (await response.json()) as T;
        if (!cancelled) setAnswer(value);
      } catch {
        // Offline or no dev server: keep what was shown.
      }
    };
    void read();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, pollMs);
    const onFocus = () => void read();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [url, pollMs]);
  return url === null ? null : answer;
}
