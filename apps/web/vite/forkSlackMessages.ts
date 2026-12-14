import type { Plugin } from "vite-plus";

import {
  connectorsConfigured,
  openConnectorSession,
  reportIntegration,
} from "./forkConnectorsGateway";
import { plainSlackText } from "./forkSlackText";

// Fork-only: the Slack message a chat link points to, for its chip and hover card. Dev server only.
const ROUTE = "/__fork/slack-message.json";
const FRESH_MS = 10 * 60_000;

export interface SlackMessage {
  readonly channel: string;
  readonly author: string;
  readonly time: string;
  readonly text: string;
  readonly replies: number;
}

/** One message out of `slack_read_thread`'s text: its channel, author, time and quoted lines. */
export function parseSlackMessage(messages: string, ts: string): SlackMessage | null {
  const channel = /^Channel: (#?\S+)/m.exec(messages)?.[1] ?? "";
  let author = "";
  let time = "";
  let current: string | null = null;
  const lines: Array<string> = [];
  let replies = 0;
  for (const line of messages.split("\n")) {
    const from =
      /^From: (.+?) <[^>]*>/.exec(line) ??
      /^=== Message from (.+?) <[^>]*>(?: \([^)]*\))?(?: at (.+?))? ===$/.exec(line);
    if (from) {
      if (current === ts) break;
      author = from[1] ?? "";
      time = from[2]?.trim() ?? "";
      current = null;
      continue;
    }
    const at = /^Time: (.+)$/.exec(line)?.[1];
    if (at && current === null) time = at.trim();
    const messageTs = /^Message TS: (\S+)/.exec(line)?.[1];
    if (messageTs) {
      current = messageTs;
      continue;
    }
    if (current !== ts) continue;
    const count = /^>? ?Thread: (\d+) repl/.exec(line)?.[1];
    if (count) {
      replies = Number(count);
      continue;
    }
    if (!line.startsWith(">")) continue;
    if (!/^> Reactions:/.test(line)) lines.push(line.replace(/^> ?/, ""));
  }
  if (current !== ts && lines.length === 0) return null;
  const text = plainSlackText(lines.join("\n"));
  return { channel, author, time, text: text.slice(0, 800), replies };
}

export function forkSlackMessagesPlugin(): Plugin {
  const held = new Map<string, { at: number; message: Promise<SlackMessage | null> }>();
  const read = (channel: string, ts: string, threadTs: string | null) => {
    if (!connectorsConfigured()) return Promise.resolve(null);
    const key = `${channel}:${ts}`;
    const entry = held.get(key);
    if (entry && Date.now() - entry.at < FRESH_MS) return entry.message;
    const message = openConnectorSession("slack")
      .then((call) =>
        call("slack_read_thread", {
          channel_id: channel,
          message_ts: threadTs ?? ts,
          limit: 100,
          response_format: "detailed",
        }),
      )
      .then((answer) => {
        reportIntegration("Slack messages", null);
        return parseSlackMessage(String((answer as { messages?: string }).messages ?? ""), ts);
      })
      .catch((error: unknown) => {
        reportIntegration("Slack messages", error);
        held.delete(key);
        return null;
      });
    held.set(key, { at: Date.now(), message });
    return message;
  };
  return {
    name: "t3code-fork:slack-messages",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const channel = query.get("channel") ?? "";
        const ts = query.get("ts") ?? "";
        const threadTs = query.get("thread") || null;
        const valid =
          /^[CDG][A-Z0-9]{6,}$/.test(channel) &&
          /^\d{10}\.\d{6}$/.test(ts) &&
          (threadTs === null || /^\d{10}\.\d{6}$/.test(threadTs));
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        if (!valid) {
          response.statusCode = 400;
          return response.end(JSON.stringify({ error: "Expected channel, ts and thread" }));
        }
        void read(channel, ts, threadTs).then((message) => {
          response.end(JSON.stringify({ message }));
        });
      });
    },
  };
}
