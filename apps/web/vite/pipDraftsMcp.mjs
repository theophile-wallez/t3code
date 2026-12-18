#!/usr/bin/env node
// Fork-only: the dot's `pip` MCP server. The dev server copies it to ~/.t3-dots/bin, and T3 gives
// it to the dot's agents. It writes drafts the chat shows as cards; it can't send them: only the
// user's click on Send does. Dependency-free on purpose: it runs outside the repo.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

const DOTS_DIR =
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots");
const DRAFTS_DIR = NodePath.join(DOTS_DIR, "drafts");
const REACTIONS_FILE = NodePath.join(DOTS_DIR, "reactions.json");
const MAX_LENGTH = 40_000;
const MAX_OPEN = 30;
const MAX_REACTIONS = 200;
const MAX_EMOJI_UTF16 = 16;
const LATEST_REACTION_PREFIX = "@latest:";
const DRAFT_ID = /^d_[a-z0-9]{4,24}$/;
// Matches dotReactionsModel.ts: Pi's message ids percent-encode their turn ids.
const EXPLICIT_MESSAGE_ID = /^[A-Za-z0-9_.:%-]{1,512}$/;
const SLACK_CHANNEL = /^[CDGU][A-Z0-9]{6,}$/;
const SLACK_TS = /^\d{10}\.\d{6}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const EMOJI_PATTERN = /\p{Extended_Pictographic}|\u{20E3}|^[\u{1F1E6}-\u{1F1FF}]{2}$/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

class ToolError extends Error {}

const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
const positive = (value) => {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

function readAll() {
  if (!NodeFS.existsSync(DRAFTS_DIR)) return [];
  return NodeFS.readdirSync(DRAFTS_DIR)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [JSON.parse(NodeFS.readFileSync(NodePath.join(DRAFTS_DIR, name), "utf8"))];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function read(id) {
  if (typeof id !== "string" || !DRAFT_ID.test(id)) throw new ToolError(`No draft ${id}.`);
  try {
    return JSON.parse(NodeFS.readFileSync(NodePath.join(DRAFTS_DIR, `${id}.json`), "utf8"));
  } catch {
    throw new ToolError(`No draft ${id}.`);
  }
}

function write(draft) {
  NodeFS.mkdirSync(DRAFTS_DIR, { recursive: true, mode: 0o700 });
  const file = NodePath.join(DRAFTS_DIR, `${draft.id}.json`);
  NodeFS.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(draft, null, 2), {
    mode: 0o600,
  });
  NodeFS.renameSync(`${file}.${process.pid}.tmp`, file);
}

function readReactions() {
  try {
    const raw = JSON.parse(NodeFS.readFileSync(REACTIONS_FILE, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeReactions(reactions) {
  const entries = Object.entries(reactions)
    .filter(
      ([, entry]) => entry && typeof entry === "object" && typeof entry.updatedAt === "number",
    )
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_REACTIONS);
  const pruned = Object.fromEntries(entries);
  NodeFS.mkdirSync(DOTS_DIR, { recursive: true, mode: 0o700 });
  const temp = `${REACTIONS_FILE}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temp, JSON.stringify(pruned, null, 2), { mode: 0o600 });
  NodeFS.renameSync(temp, REACTIONS_FILE);
}

function checkedReactionEmoji(value) {
  if (typeof value !== "string") {
    throw new ToolError(
      'emoji must be a single emoji (e.g. 👀, 👍, ✅, 🚀, 🎉, ❤️), or "" to remove it.',
    );
  }
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (trimmed.length > MAX_EMOJI_UTF16) {
    throw new ToolError(
      'emoji must be a single emoji (e.g. 👀, 👍, ✅, 🚀, 🎉, ❤️), or "" to remove it.',
    );
  }
  const segments = [...GRAPHEME_SEGMENTER.segment(trimmed)];
  if (segments.length !== 1 || !EMOJI_PATTERN.test(trimmed)) {
    throw new ToolError(
      'emoji must be a single emoji (e.g. 👀, 👍, ✅, 🚀, 🎉, ❤️), or "" to remove it.',
    );
  }
  return trimmed;
}

function checkedMessageId(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !EXPLICIT_MESSAGE_ID.test(value.trim())) {
    throw new ToolError("messageId must be a valid message id.");
  }
  return value.trim();
}

function checkedBody(body) {
  if (typeof body !== "string" || !body.trim()) throw new ToolError("body is empty.");
  if (body.length > MAX_LENGTH) throw new ToolError(`body is over ${MAX_LENGTH} characters.`);
  return body;
}

/** The destination from the tool's arguments, on top of what an update keeps. */
function destinationFrom(args, kind, base = {}) {
  if (kind === "slack") {
    const out = { ...base, kind: "slack" };
    const url = text(args.url);
    if (url) {
      const match = /slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(url);
      if (!match)
        throw new ToolError("url must be a Slack message link (…/archives/<channel>/p<ts>).");
      const threadTs = /[?&]thread_ts=(\d{10}\.\d{6})/.exec(url)?.[1];
      if (match[1] !== out.channel) out.channelName = null;
      out.channel = match[1];
      out.threadTs = threadTs ?? `${match[2]}.${match[3]}`;
      out.link = url;
    }
    if (text(args.channel) && text(args.channel) !== out.channel) {
      // A new channel drops the old one's name and thread unless they come with it.
      out.channel = text(args.channel);
      out.channelName = null;
      if (!url) out.threadTs = out.link = null;
    }
    if (text(args.threadTs)) out.threadTs = text(args.threadTs);
    if (text(args.channelName)) out.channelName = text(args.channelName);
    if (text(args.link)) out.link = text(args.link);
    if (!out.channel || !SLACK_CHANNEL.test(out.channel)) {
      throw new ToolError(
        "Slack needs channel (a C…/G…/D… channel id, or a U… user id for a DM) or url.",
      );
    }
    if (out.threadTs && !SLACK_TS.test(out.threadTs)) {
      throw new ToolError("threadTs must look like 1700000000.123456.");
    }
    if (out.link && !/^https:\/\/\S+$/.test(out.link))
      throw new ToolError("link must be an https URL.");
    return {
      kind: "slack",
      channel: out.channel,
      channelName: out.channelName ?? null,
      threadTs: out.threadTs ?? null,
      link: out.link ?? null,
    };
  }
  if (kind === "github") {
    const out = { ...base, kind: "github" };
    const url = text(args.url);
    if (url) {
      const match =
        /github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)(?:[^#]*#discussion_r(\d+))?/.exec(
          url,
        );
      if (!match) throw new ToolError("url must be a GitHub pull request or issue link.");
      if (match[1] !== out.repo || Number(match[3]) !== out.number) out.title = null;
      out.repo = match[1];
      out.type = match[2];
      out.number = Number(match[3]);
      out.replyToCommentId = match[4] ? Number(match[4]) : null;
    }
    const repo = text(args.repo) ?? out.repo;
    const number = positive(args.number) ?? out.number;
    if (!url && (repo !== out.repo || number !== out.number)) {
      // Another PR drops the old one's review thread and title unless they come with it.
      out.replyToCommentId = out.title = null;
    }
    out.repo = repo;
    out.number = number;
    if (positive(args.replyToCommentId)) out.replyToCommentId = positive(args.replyToCommentId);
    if (text(args.title)) out.title = text(args.title);
    if (!out.repo || !REPO.test(out.repo) || !out.number) {
      throw new ToolError("GitHub needs url, or repo (owner/name) and number.");
    }
    const replyToCommentId = out.replyToCommentId ?? null;
    return {
      kind: "github",
      repo: out.repo,
      number: out.number,
      type: out.type === "issues" && replyToCommentId === null ? "issues" : "pull",
      replyToCommentId,
      title: out.title ?? null,
    };
  }
  throw new ToolError('kind must be "slack" or "github".');
}

function where(destination) {
  if (destination.kind === "slack") {
    const name = destination.channelName ?? destination.channel;
    return destination.threadTs ? `a thread in ${name}` : name;
  }
  const subject = `${destination.repo}#${destination.number}`;
  return destination.replyToCommentId ? `a review thread on ${subject}` : subject;
}

function describe(draft) {
  const outcome =
    draft.status === "sent"
      ? ` -> ${draft.sentUrl}`
      : draft.status === "failed"
        ? ` (error: ${draft.error})`
        : "";
  const edited = draft.status === "sent" && draft.body.trim() !== draft.draftedBody.trim();
  return `${draft.id}  ${draft.status}${edited ? " (edited before sending)" : ""}  to ${where(draft.destination)}${outcome}`;
}

const DESTINATION_PROPERTIES = {
  url: {
    type: "string",
    description:
      "Slack: a message link, to reply in its thread. GitHub: the PR or issue URL; a review comment URL (#discussion_r<id>) replies in that review thread.",
  },
  channel: {
    type: "string",
    description: "Slack channel id (C…, G…, D…), or a user id (U…) for a DM.",
  },
  channelName: {
    type: "string",
    description: 'Slack: how the card names it, e.g. "#eng-team" or "DM with Alex".',
  },
  threadTs: {
    type: "string",
    description: "Slack: the parent message ts, to reply in its thread.",
  },
  link: {
    type: "string",
    description: "Slack: a permalink to the channel or thread, for the card.",
  },
  repo: { type: "string", description: "GitHub: owner/name." },
  number: { type: "integer", description: "GitHub: the PR or issue number." },
  replyToCommentId: {
    type: "integer",
    description: "GitHub: a PR review comment id; the reply joins its thread.",
  },
  title: { type: "string", description: "GitHub: the PR or issue title, for the card." },
};

const TOOLS = [
  {
    name: "draft_message",
    description:
      "Write a Slack message or a GitHub comment for the user to send. The app shows it in your chat as a card with the text in an editable field, where it goes, and a Send button. Nothing is posted unless the user clicks Send; then you're woken through Live events with the link, or the error. Use it instead of pasting drafts into your reply, then say in one short line what it's for. For GitHub, end the body with a blank line and `_Posted by <your model name>_`. Returns the draft id.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["slack", "github"] },
        body: {
          type: "string",
          description: "The message, in Markdown, written as the user, in their voice.",
        },
        ...DESTINATION_PROPERTIES,
      },
      required: ["kind", "body"],
    },
  },
  {
    name: "update_draft",
    description:
      "Change a draft you wrote that the user hasn't sent: its body, where it goes, or both. Replaces any edit the user made in the card.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        ...DESTINATION_PROPERTIES,
      },
      required: ["id"],
    },
  },
  {
    name: "discard_draft",
    description: "Withdraw a draft the user hasn't sent. The card shows it as discarded.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "list_drafts",
    description:
      "Your recent drafts with their status: draft, sending, sent (with its link), failed or discarded.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "react_message",
    description:
      "React to one of the user's messages in Pip's chat with a single emoji (Tapback pill on their message bubble), e.g. 👀 when picking up a task, 👍 or ✅ when done, 🚀 when shipping, 🎉 to celebrate, ❤️ to appreciate. Omit messageId to react to the user's most recent message in this thread. Pass emoji: \"\" to remove the reaction.",
    inputSchema: {
      type: "object",
      properties: {
        emoji: {
          type: "string",
          description:
            'A single emoji (e.g. 👀, 👍, ✅, 🚀, 🎉, ❤️), or an empty string "" to remove the reaction.',
        },
        messageId: {
          type: "string",
          description:
            "Optional id of the user message to react to. Omit to react to the user's most recent message in Pip's thread.",
        },
      },
      required: ["emoji"],
    },
  },
];

/** Settings → Fork features can switch Pip sub-features off; read them here too. */
function readFeatures() {
  try {
    return JSON.parse(NodeFS.readFileSync(NodePath.join(DOTS_DIR, "features.json"), "utf8"));
  } catch {
    return {};
  }
}

function draftCardsOff() {
  const values = readFeatures();
  return values.pip === false || values.pipDrafts === false;
}

function messageAcksOff() {
  const values = readFeatures();
  return values.pip === false || values.pipMessageAcks === false;
}

function callTool(name, args = {}) {
  const now = Date.now();
  if (draftCardsOff() && (name === "draft_message" || name === "update_draft")) {
    throw new ToolError(
      "Draft cards are switched off in the app. Put the draft in your reply after a --- line instead.",
    );
  }
  if (name === "draft_message") {
    const open = readAll().filter((draft) => draft.status === "draft" || draft.status === "failed");
    if (open.length >= MAX_OPEN) {
      throw new ToolError(`Already ${MAX_OPEN} unsent drafts: discard some first.`);
    }
    const body = checkedBody(args.body);
    const draft = {
      id: `d_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      destination: destinationFrom(args, args.kind),
      body,
      draftedBody: body,
      status: "draft",
      createdAt: now,
      updatedAt: now,
      threadId: text(process.env.T3CODE_THREAD_ID),
      sentAt: null,
      sentUrl: null,
      error: null,
    };
    write(draft);
    return `Drafted ${draft.id} to ${where(draft.destination)}. It's a card in your chat now; it's sent only if the user clicks Send, and Live events will tell you how it went.`;
  }
  if (name === "update_draft") {
    const draft = read(args.id);
    if (draft.status !== "draft" && draft.status !== "failed") {
      throw new ToolError(`${draft.id} is ${draft.status}, so it can't change.`);
    }
    const touchesDestination = Object.keys(DESTINATION_PROPERTIES).some(
      (key) => args[key] !== undefined,
    );
    const body = args.body === undefined ? draft.body : checkedBody(args.body);
    const next = {
      ...draft,
      destination: touchesDestination
        ? destinationFrom(args, draft.destination.kind, draft.destination)
        : draft.destination,
      body,
      draftedBody: args.body === undefined ? draft.draftedBody : body,
      status: "draft",
      error: null,
      updatedAt: now,
    };
    write(next);
    return `Updated. ${describe(next)}`;
  }
  if (name === "discard_draft") {
    const draft = read(args.id);
    if (draft.status !== "draft" && draft.status !== "failed") {
      throw new ToolError(`${draft.id} is ${draft.status}, so it can't be discarded.`);
    }
    write({ ...draft, status: "discarded", updatedAt: now });
    return `Discarded ${draft.id}.`;
  }
  if (name === "list_drafts") {
    const drafts = readAll().slice(0, 20);
    return drafts.length === 0 ? "No drafts." : drafts.map(describe).join("\n");
  }
  if (name === "react_message") {
    if (messageAcksOff()) {
      throw new ToolError("Message acknowledgments and reactions are switched off in the app.");
    }
    const emoji = checkedReactionEmoji(args.emoji);
    const messageId = checkedMessageId(args.messageId);
    const threadId = text(process.env.T3CODE_THREAD_ID);
    const reactions = readReactions();
    if (messageId) {
      if (emoji === "") {
        delete reactions[messageId];
        writeReactions(reactions);
        return `Removed reaction from message ${messageId}.`;
      }
      reactions[messageId] = { messageId, emoji, updatedAt: now, threadId };
      writeReactions(reactions);
      return `Reacted with ${emoji} to message ${messageId}.`;
    }
    // Strictly monotonic timestamp so back-to-back calls within one millisecond keep order.
    const maxLatest = Object.entries(reactions).reduce(
      (max, [key, entry]) =>
        key.startsWith(LATEST_REACTION_PREFIX) && typeof entry?.updatedAt === "number"
          ? Math.max(max, entry.updatedAt)
          : max,
      0,
    );
    const timestamp = Math.max(now, maxLatest + 1);
    const key = `${LATEST_REACTION_PREFIX}${timestamp}`;
    reactions[key] = { messageId: key, emoji, updatedAt: timestamp, threadId };
    writeReactions(reactions);
    return emoji === ""
      ? "Removed reaction from the user's latest message."
      : `Reacted with ${emoji} to the user's latest message.`;
  }
  throw new ToolError(`Unknown tool ${name}.`);
}

function reply(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message) {
  const { id, method, params } = message;
  // Notifications (no id) need no answer.
  if (id === undefined || id === null) return;
  if (method === "initialize") {
    return reply({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "pip", version: "1.0.0" },
        instructions:
          "Pip's chat tools: draft Slack/GitHub messages for the user to approve and send from a card, and react to the user's messages with a single emoji via react_message.",
      },
    });
  }
  if (method === "ping") return reply({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return reply({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") {
    try {
      const output = callTool(params?.name, params?.arguments ?? {});
      return reply({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: output }] } });
    } catch (error) {
      const known = error instanceof ToolError;
      return reply({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: known ? error.message : `Failed: ${error}` }],
          isError: true,
        },
      });
    }
  }
  reply({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } });
}

const lines = NodeReadline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  handle(message);
});
