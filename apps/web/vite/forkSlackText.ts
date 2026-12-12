// Fork-only: reads the plain-text answers of the connectors gateway's Slack tools. Their format
// is the gateway's, not Slack's API, so it is pinned by
// src/components/sidebar/forkIntegrationParsers.test.ts.

export interface SearchHit {
  readonly channelId: string;
  readonly channelLabel: string;
  readonly isDm: boolean;
  readonly fromName: string;
  readonly fromEmail: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly url: string;
  readonly text: string;
  readonly replies: number;
}

function field(block: string, pattern: RegExp) {
  return pattern.exec(block)?.slice(1) ?? null;
}

export function parseSearchHits(results: string): Array<SearchHit> {
  return results.split(/^### Result \d+ of \d+$/m).flatMap((block) => {
    const channel = field(block, /^Channel: (.+?) \(ID: (\w+)\)$/m);
    const from = field(block, /^From: (.+?) <([^>]*)>/m);
    const ts = field(block, /^Message_ts: (\S+)$/m)?.[0];
    const url = field(block, /^Permalink: \[link\]\((\S+)\)$/m)?.[0];
    if (!channel || !from || !ts || !url) return [];
    const text = /^Text: *\n((?:>.*\n?)+)/m.exec(block)?.[1] ?? "";
    return [
      {
        channelId: channel[1]!,
        channelLabel: channel[0]!,
        isDm: channel[1]!.startsWith("D") || channel[0]!.startsWith("DM"),
        fromName: from[0]!,
        fromEmail: from[1]!.toLowerCase(),
        ts,
        threadTs: /[?&]thread_ts=(\d+\.\d+)/.exec(url)?.[1] ?? null,
        url,
        text: text.replace(/^> ?/gm, "").trim(),
        replies: Number(field(block, /^Reply count: (\d+)$/m)?.[0] ?? 0),
      },
    ];
  });
}

/** Author email and ts of each message in a read_channel or read_thread answer. */
export function parseConversation(messages: string): Array<{ email: string; ts: string }> {
  const out: Array<{ email: string; ts: string }> = [];
  let email: string | null = null;
  for (const line of messages.split("\n")) {
    const author =
      /^=== Message from .+? <([^>]*)>/.exec(line) ?? /^From: .+? <([^>]*)>/.exec(line);
    if (author) email = author[1]!.toLowerCase();
    const ts = /^Message TS: (\S+)/.exec(line)?.[1];
    if (ts && email !== null) out.push({ email, ts });
  }
  return out;
}

/** Slack markup to plain text: `<@U1|Alex>` → `@Alex`, `<url|label>` → `label`. */
export function plainSlackText(text: string): string {
  return text
    .replace(/<@\w+\|([^>]+)>/g, "@$1")
    .replace(/<@\w+>/g, "@someone")
    .replace(/<#\w+\|([^>]+)>/g, "#$1")
    .replace(/<[^|>]+\|([^>]+)>/g, "$1")
    .replace(/<([^>]+)>/g, "$1")
    .replace(/[*_~]/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

const REACTION_LINE = /^:([^:\s]+): × (\d+) — (.+)$/;

/** Reads `:eyes: × 2 — alex.kim (U1), sam.chen (U2)` into counts and users. */
export function parseReactions(
  text: string,
): Map<string, { count: number; users: Array<{ id: string; handle: string }> }> {
  const reactions = new Map<
    string,
    { count: number; users: Array<{ id: string; handle: string }> }
  >();
  for (const line of text.split("\n")) {
    const match = REACTION_LINE.exec(line.trim());
    if (!match) continue;
    reactions.set(match[1]!, {
      count: Number(match[2]),
      users: [...match[3]!.matchAll(/([^,()]+?) \((\w+)\)/g)].map((user) => ({
        handle: user[1]!.trim(),
        id: user[2]!,
      })),
    });
  }
  return reactions;
}
