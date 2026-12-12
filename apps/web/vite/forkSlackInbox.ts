import type { Plugin } from "vite-plus";

import {
  connectorsConfigured,
  openConnectorSession,
  reportIntegration,
} from "./forkConnectorsGateway";
import {
  parseConversation,
  parseSearchHits,
  plainSlackText,
  type SearchHit,
} from "./forkSlackText";

// Fork-only: the DMs and @mentions waiting on the viewer, read through the connectors gateway.
// Slack's read state isn't exposed there, so "waiting" means nobody heard back from the viewer:
// a conversation drops out once they write in it after the message. Dev server only.
const ROUTE = "/__fork/slack-inbox.json";
const FRESH_MS = 60_000;
const WINDOW_DAYS = 3;
const PARALLEL = 6;

type Call = Awaited<ReturnType<typeof openConnectorSession>>;

export interface SlackInboxItem {
  /** The conversation: channel id plus thread ts, or the channel alone for a DM. */
  readonly key: string;
  readonly kind: "dm" | "mention";
  readonly ts: string;
  readonly url: string;
  readonly from: string;
  /** `#channel` for a mention; empty for a DM. */
  readonly channel: string;
  readonly text: string;
  /** Messages for the viewer since they last wrote in the conversation. */
  readonly count: number;
}

async function search(call: Call, args: Record<string, unknown>) {
  const after = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const answer = (await call("slack_search_public_and_private", {
    after,
    limit: 30,
    include_bots: false,
    include_context: false,
    response_format: "detailed",
    sort: "timestamp",
    sort_dir: "desc",
    ...args,
  })) as { results?: string };
  return parseSearchHits(answer.results ?? "");
}

async function readInbox(): Promise<{ items: Array<SlackInboxItem>; readAt: number }> {
  if (!connectorsConfigured()) return { items: [], readAt: Date.now() };
  const call = await openConnectorSession("slack");
  const profile = (await call("slack_read_user_profile", {})) as { result?: string };
  const myId = /^User ID: (\w+)/m.exec(profile.result ?? "")?.[1];
  const myEmail = /^Email: (\S+)/m.exec(profile.result ?? "")?.[1]?.toLowerCase();
  if (!myId || !myEmail) throw new Error("Could not read the Slack profile");

  const [dms, mentions] = await Promise.all([
    search(call, { filters: `to:<@${myId}>` }),
    search(call, { keywords: [`<@${myId}>`] }),
  ]);
  const conversations = new Map<string, { hits: Array<SearchHit>; kind: SlackInboxItem["kind"] }>();
  for (const [hits, kind] of [
    [dms, "dm"],
    [mentions, "mention"],
  ] as const) {
    for (const hit of hits) {
      if (hit.fromEmail === myEmail) continue;
      const threadTs = hit.threadTs ?? (hit.isDm ? null : hit.ts);
      const key = `${hit.channelId}:${threadTs ?? ""}`;
      const held = conversations.get(key);
      if (!held) conversations.set(key, { hits: [hit], kind: hit.isDm ? "dm" : kind });
      else if (!held.hits.some((each) => each.ts === hit.ts)) held.hits.push(hit);
    }
  }

  const queue = [...conversations.entries()];
  const items: Array<SlackInboxItem> = [];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [key, { hits, kind }] = next;
      const [channelId, threadTs] = key.split(":") as [string, string];
      const oldest = hits.reduce((low, hit) => (hit.ts < low ? hit.ts : low), hits[0]!.ts);
      let myLast = "0";
      try {
        const answer = (await (threadTs
          ? call("slack_read_thread", {
              channel_id: channelId,
              message_ts: threadTs,
              oldest,
              limit: 100,
              response_format: "detailed",
            })
          : call("slack_read_channel", {
              channel_id: channelId,
              oldest,
              limit: 100,
              response_format: "detailed",
            }))) as { messages?: string };
        for (const message of parseConversation(answer.messages ?? "")) {
          if (message.email === myEmail && message.ts > myLast) myLast = message.ts;
        }
      } catch {
        // Unreadable conversations still show: better a stale item than a missed message.
      }
      const waiting = hits
        .filter((hit) => hit.ts > myLast)
        .toSorted((a, b) => b.ts.localeCompare(a.ts));
      const latest = waiting[0];
      if (!latest) continue;
      items.push({
        key,
        kind,
        ts: latest.ts,
        url: latest.url,
        from: latest.fromName,
        channel: kind === "dm" ? "" : latest.channelLabel,
        text: plainSlackText(latest.text),
        count: waiting.length,
      });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { items: items.toSorted((a, b) => b.ts.localeCompare(a.ts)), readAt: Date.now() };
}

export function forkSlackInboxPlugin(): Plugin {
  let held: { items: Array<SlackInboxItem>; readAt: number } | null = null;
  let reading: Promise<{ items: Array<SlackInboxItem>; readAt: number; error?: string }> | null =
    null;
  const read = () => {
    reading ??= readInbox()
      .then((answer) => {
        reportIntegration("Slack DMs and mentions", null);
        return (held = answer);
      })
      .catch((error: unknown) => {
        reportIntegration("Slack DMs and mentions", error);
        return {
          ...(held ?? { items: [], readAt: 0 }),
          error: error instanceof Error ? error.message : String(error),
        };
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
  return {
    name: "t3code-fork:slack-inbox",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (_request, response) => {
        const fresh = held !== null && Date.now() - held.readAt < FRESH_MS;
        void (fresh ? Promise.resolve(held!) : read()).then((answer) => {
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(answer));
        });
      });
    },
  };
}
