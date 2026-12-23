// oxlint-disable effecttsgo/node-builtin-import -- exercises the dev server's file store and the dot's MCP server.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_PROOF,
  DESKTOP_FRONTEND_WATCH_PATH,
  frontendProof,
} from "@t3tools/shared/devProxy";
import { createServer } from "vite-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { desktopFrontendPlugin } from "../../../vite/desktopFrontend";
import { draftLink, parseDraft, type DotDraft } from "../../../vite/dotDraftsModel";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import {
  LATEST_REACTION_PREFIX,
  parseReactionsStore,
  resolveDotReactions,
  resolveYourReactions,
  WHOLE_MESSAGE_BUBBLE,
  validateReactionEmoji,
} from "../../../vite/dotReactionsModel";
import { forkDesktopActionsPlugin, resolveRequestOrigin } from "../../../vite/forkDesktopActions";
import {
  discardDraft,
  listDrafts,
  readDraft,
  readReactions,
  restoreDraft,
  saveDraftBody,
  sendDraft,
  setYourReaction,
  settleInterrupted,
  slackPermalink,
  writeDraft,
  type DraftSenders,
} from "../../../vite/forkDotDrafts";
import {
  forkPost,
  resetForkOriginCacheForTest,
  resolveForkPostUrl,
} from "../../forkFeatures/forkPost";
import { splitReply, type DotChatItem } from "./dot.logic";
import { pipCitationsContext } from "./dotCitationContext";
import { pipReactionsContext } from "./dotReactionContext";
import {
  draftBodyPreview,
  isDraftCollapsedByDefault,
  nextDraftCollapsedState,
  withDrafts,
} from "./dotDrafts.logic";

const MCP_SERVER = NodeURL.fileURLToPath(
  new URL("../../../vite/pipDraftsMcp.mjs", import.meta.url),
);

const slackDraft = (overrides: Partial<DotDraft> = {}): DotDraft => ({
  id: "d_slack1",
  destination: {
    kind: "slack",
    channel: "C0123ABCD",
    channelName: "#eng-team",
    threadTs: "1700000000.000100",
    link: null,
  },
  body: "Shipping it today",
  draftedBody: "Shipping it today",
  status: "draft",
  createdAt: 1_000,
  updatedAt: 1_000,
  threadId: null,
  sentAt: null,
  sentUrl: null,
  error: null,
  ...overrides,
});

const githubDraft = (overrides: Partial<DotDraft> = {}): DotDraft =>
  slackDraft({
    id: "d_github1",
    destination: {
      kind: "github",
      repo: "acme/app",
      number: 7,
      type: "pull",
      replyToCommentId: 42,
      title: null,
    },
    body: "Good catch, fixed.\n\n_Posted by Claude_",
    draftedBody: "Good catch, fixed.\n\n_Posted by Claude_",
    ...overrides,
  });

let dir: string;

beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "dot-drafts-"));
});

afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

function senders(overrides: Partial<DraftSenders> = {}) {
  return {
    slack: vi.fn<DraftSenders["slack"]>(
      async () => "https://acme.slack.com/archives/C0123ABCD/p1700000001000200",
    ),
    github: vi.fn<DraftSenders["github"]>(
      async () => "https://github.com/acme/app/pull/7#discussion_r43",
    ),
    ...overrides,
  };
}

const send = (id: string, body: unknown, using: DraftSenders, inFlight = new Set<string>()) =>
  sendDraft({ dir, id, body, senders: using, inFlight, now: () => 5_000 });

describe("draft store", () => {
  it("reads back what it wrote, and refuses unsafe destinations", async () => {
    await writeDraft(dir, slackDraft());
    expect(await readDraft(dir, "d_slack1")).toEqual(slackDraft());
    expect(await readDraft(dir, "../pump")).toBeNull();
    expect(
      parseDraft({ ...slackDraft(), destination: { kind: "slack", channel: "#general" } }),
    ).toBeNull();
    expect(
      parseDraft({ ...githubDraft(), destination: { kind: "github", repo: "acme", number: 7 } }),
    ).toBeNull();
  });

  it("lists oldest first and forgets finished drafts after two weeks", async () => {
    const day = 86_400_000;
    await writeDraft(dir, slackDraft({ id: "d_newer1", createdAt: 3_000 }));
    await writeDraft(dir, slackDraft({ id: "d_older1", createdAt: 2_000 }));
    await writeDraft(dir, slackDraft({ id: "d_gone01", status: "sent", updatedAt: 0 }));
    await writeDraft(dir, slackDraft({ id: "d_kept01", status: "draft", updatedAt: 0 }));
    const listed = await listDrafts(dir, 15 * day);
    expect(listed.map((draft) => draft.id)).toEqual(["d_kept01", "d_older1", "d_newer1"]);
    expect(await readDraft(dir, "d_gone01")).toBeNull();
  });

  it("keeps my edits, discards and restores, but never touches a sent draft", async () => {
    await writeDraft(dir, slackDraft());
    expect((await saveDraftBody(dir, "d_slack1", "Shipping it tomorrow", 2_000)).body).toBe(
      "Shipping it tomorrow",
    );
    await expect(saveDraftBody(dir, "d_slack1", "  ", 2_000)).rejects.toThrow("empty");
    expect((await discardDraft(dir, "d_slack1", 3_000)).status).toBe("discarded");
    await expect(saveDraftBody(dir, "d_slack1", "again", 3_500)).rejects.toThrow("discarded");
    expect((await restoreDraft(dir, "d_slack1", 4_000)).status).toBe("draft");

    await writeDraft(dir, slackDraft({ id: "d_sent01", status: "sent" }));
    await expect(discardDraft(dir, "d_sent01", 5_000)).rejects.toMatchObject({ status: 409 });
    await expect(saveDraftBody(dir, "d_nope01", "hi", 5_000)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("says a send that outlived its server was interrupted, instead of guessing", async () => {
    const sending = slackDraft({ status: "sending", updatedAt: 0 });
    await writeDraft(dir, sending);
    expect(await settleInterrupted(dir, sending, new Set(["d_slack1"]), 10 * 60_000)).toBe(sending);
    expect(await settleInterrupted(dir, sending, new Set(), 30_000)).toBe(sending);
    const settled = await settleInterrupted(dir, sending, new Set(), 10 * 60_000);
    expect(settled.status).toBe("failed");
    expect((await readDraft(dir, "d_slack1"))?.error).toMatch(/interrupted/);
  });
});

describe("sending a draft", () => {
  it("posts the text I approved to Slack, and tells the dot it went out edited", async () => {
    await writeDraft(dir, slackDraft());
    const using = senders();
    const { draft, event } = await send("d_slack1", "Shipping it today 🚀", using);
    expect(using.slack).toHaveBeenCalledWith(slackDraft().destination, "Shipping it today 🚀");
    expect(using.github).not.toHaveBeenCalled();
    expect(draft).toMatchObject({
      status: "sent",
      body: "Shipping it today 🚀",
      sentUrl: "https://acme.slack.com/archives/C0123ABCD/p1700000001000200",
      sentAt: 5_000,
    });
    expect(event.source).toBe("draft");
    expect(event.text).toContain("d_slack1 to a thread in #eng-team was sent after an edit");
    expect(event.text).toContain("Shipping it today 🚀");
    expect((await readDraft(dir, "d_slack1"))?.status).toBe("sent");
    await expect(send("d_slack1", "twice", using)).rejects.toMatchObject({ status: 409 });
    expect(using.slack).toHaveBeenCalledTimes(1);
  });

  it("replies in the GitHub review thread and keeps the signature the dot wrote", async () => {
    await writeDraft(dir, githubDraft());
    const using = senders();
    const { draft, event } = await send("d_github1", githubDraft().body, using);
    expect(using.github).toHaveBeenCalledWith(githubDraft().destination, githubDraft().body);
    expect(draft.body).toMatch(/_Posted by Claude_$/);
    expect(event.text).toContain("as you wrote it");
    expect(event.text).toContain("#discussion_r43");
  });

  it("keeps a failed draft editable, and tells the dot why", async () => {
    await writeDraft(dir, githubDraft());
    const using = senders({
      github: vi.fn<DraftSenders["github"]>(async () => {
        throw new Error("HTTP 422: Validation Failed");
      }),
    });
    const { draft, event } = await send("d_github1", "Fixed.", using);
    expect(draft).toMatchObject({ status: "failed", error: "HTTP 422: Validation Failed" });
    expect(event.text).toContain("failed to send: HTTP 422");
    const retried = await send("d_github1", "Fixed!", senders());
    expect(retried.draft).toMatchObject({ status: "sent", error: null, body: "Fixed!" });
  });

  it("never sends an empty message, or one already on its way", async () => {
    await writeDraft(dir, slackDraft());
    const using = senders();
    await expect(send("d_slack1", "   ", using)).rejects.toMatchObject({ status: 400 });
    await expect(send("d_slack1", "hi", using, new Set(["d_slack1"]))).rejects.toMatchObject({
      status: 409,
    });
    expect(using.slack).not.toHaveBeenCalled();
  });

  it("finds the posted message's permalink in the connector's answer", () => {
    expect(
      slackPermalink(
        'Message sent. Link: https://acme.slack.com/archives/C0123ABCD/p1700000001000200?thread_ts=1700000000.000100 ("ok")',
      ),
    ).toBe(
      "https://acme.slack.com/archives/C0123ABCD/p1700000001000200?thread_ts=1700000000.000100",
    );
    expect(slackPermalink('{"ok":true}')).toBeNull();
    expect(draftLink(slackDraft().destination, "https://acme.slack.com")).toBe(
      "https://acme.slack.com/archives/C0123ABCD/p1700000000000100",
    );
    // A link to another channel than the one it posts to never reaches the card.
    const elsewhere = {
      ...slackDraft().destination,
      link: "https://acme.slack.com/archives/C0999ZZZZ/p1700000000000100",
    };
    expect(draftLink(elsewhere, "https://acme.slack.com")).toBe(
      "https://acme.slack.com/archives/C0123ABCD/p1700000000000100",
    );
  });
});

describe("drafts in the chat", () => {
  const dotSays = (id: string, at: number): DotChatItem => ({
    kind: "dot",
    id,
    at,
    level: "fyi",
    bubbles: [id],
    more: null,
    source: null,
    session: null,
    response: null,
  });

  it("goes right after the reply that introduces it, before the typing dots", () => {
    const items: Array<DotChatItem> = [
      { kind: "you", id: "ask", at: 1_000, text: "draft it", attachments: [] },
      dotSays("intro", 70_000),
      dotSays("later", 3_600_000),
      { kind: "typing", id: "typing", at: 3_700_000, since: 3_700_000 },
    ];
    const timeline = withDrafts(items, [
      slackDraft({ id: "d_first1", createdAt: 60_000 }),
      slackDraft({ id: "d_quiet1", createdAt: 3_650_000 }),
    ]);
    expect(timeline.map((item) => item.id)).toEqual([
      "ask",
      "intro",
      "draft:d_first1",
      "later",
      "draft:d_quiet1",
      "typing",
    ]);
  });

  it("hides finished drafts older than the loaded history window while keeping active drafts", () => {
    const items: Array<DotChatItem> = [dotSays("latest", 2_000_000)];
    const drafts: Array<DotDraft> = [
      slackDraft({ id: "d_old_sent", status: "sent", createdAt: 100_000 }),
      slackDraft({ id: "d_old_discarded", status: "discarded", createdAt: 150_000 }),
      slackDraft({ id: "d_old_unsent", status: "draft", createdAt: 160_000 }),
      slackDraft({ id: "d_old_failed", status: "failed", createdAt: 170_000 }),
      slackDraft({ id: "d_in_window_sent", status: "sent", createdAt: 1_950_000 }),
    ];

    const partial = withDrafts(items, drafts, { oldestLoadedAt: 1_900_000 });
    expect(partial.map((item) => item.id)).toEqual([
      "draft:d_old_unsent",
      "draft:d_old_failed",
      "latest",
      "draft:d_in_window_sent",
    ]);

    const full = withDrafts(items, drafts, { oldestLoadedAt: null });
    expect(full.map((item) => item.id)).toEqual([
      "draft:d_old_sent",
      "draft:d_old_discarded",
      "draft:d_old_unsent",
      "draft:d_old_failed",
      "latest",
      "draft:d_in_window_sent",
    ]);
  });

  it("defaults finished drafts to collapsed and transitions collapse state cleanly", () => {
    expect(isDraftCollapsedByDefault("sent")).toBe(true);
    expect(isDraftCollapsedByDefault("discarded")).toBe(true);
    expect(isDraftCollapsedByDefault("draft")).toBe(false);
    expect(isDraftCollapsedByDefault("sending")).toBe(false);
    expect(isDraftCollapsedByDefault("failed")).toBe(false);

    expect(nextDraftCollapsedState("draft", "sent", false)).toBe(true);
    expect(nextDraftCollapsedState("sending", "sent", false)).toBe(true);
    expect(nextDraftCollapsedState("failed", "sent", false)).toBe(true);
    expect(nextDraftCollapsedState("draft", "discarded", false)).toBe(true);
    expect(nextDraftCollapsedState("failed", "discarded", false)).toBe(true);
    expect(nextDraftCollapsedState("discarded", "draft", true)).toBe(false);
    expect(nextDraftCollapsedState("sending", "failed", true)).toBe(false);
    expect(nextDraftCollapsedState("draft", "sending", true)).toBe(true);
    expect(nextDraftCollapsedState("sent", "sent", false)).toBe(false);
    expect(nextDraftCollapsedState("draft", "draft", true)).toBe(true);

    expect(draftBodyPreview("\n  First   line  \nSecond line")).toBe("First line");
    expect(draftBodyPreview("   \n\t  ")).toBeNull();
  });
});

describe("the dot's pip MCP server", () => {
  /** The server keeps drafts in `drafts/` under the dots folder it's given. */
  const store = () => NodePath.join(dir, "drafts");

  const talk = (messages: ReadonlyArray<object>) =>
    new Promise<Array<{ id: number; result?: any; error?: unknown }>>((resolve, reject) => {
      const child = NodeChildProcess.spawn(process.execPath, [MCP_SERVER], {
        env: { ...process.env, T3CODE_FORK_DOTS_DIR: dir, T3CODE_THREAD_ID: "thread-pip" },
      });
      const answers: Array<{ id: number; result?: any }> = [];
      let buffer = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        answers.push(...lines.filter(Boolean).map((line) => JSON.parse(line)));
        if (answers.length === messages.filter((message) => "id" in message).length) {
          child.kill();
          resolve(answers);
        }
      });
      child.on("error", reject);
      for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
    });

  const call = (id: number, name: string, args: object) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });

  it("writes drafts the chat can show, and offers no way to send them", async () => {
    const answers = await talk([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      call(3, "draft_message", {
        kind: "github",
        url: "https://github.com/acme/app/pull/7#discussion_r42",
        body: "Fixed.\n\n_Posted by Claude_",
      }),
      call(4, "draft_message", {
        kind: "slack",
        url: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100",
        channelName: "#eng-team",
        body: "On it",
      }),
      call(5, "draft_message", { kind: "slack", channel: "#general", body: "hi" }),
    ]);
    expect(answers[0]?.result.serverInfo.name).toBe("pip");
    const tools = answers[1]?.result.tools.map((tool: { name: string }) => tool.name);
    expect(tools).toEqual([
      "draft_message",
      "update_draft",
      "discard_draft",
      "list_drafts",
      "react_message",
    ]);
    expect(answers[4]?.result.isError).toBe(true);

    const drafts = await listDrafts(store(), 0);
    expect(drafts.map((draft) => draft.destination)).toEqual([
      {
        kind: "github",
        repo: "acme/app",
        number: 7,
        type: "pull",
        replyToCommentId: 42,
        title: null,
      },
      {
        kind: "slack",
        channel: "C0123ABCD",
        channelName: "#eng-team",
        threadTs: "1700000000.000100",
        link: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100",
      },
    ]);
    expect(
      drafts.every((draft) => draft.status === "draft" && draft.threadId === "thread-pip"),
    ).toBe(true);
  });

  it("refuses new drafts while draft cards are switched off", async () => {
    await NodeFSP.writeFile(
      NodePath.join(dir, "features.json"),
      JSON.stringify({ pipDrafts: false }),
    );
    const answers = await talk([
      call(1, "draft_message", { kind: "slack", channel: "C0123ABCD", body: "hi" }),
      call(2, "list_drafts", {}),
    ]);
    expect(answers[0]?.result.content[0].text).toMatch(/switched off/);
    expect(answers[0]?.result.isError).toBe(true);
    expect(answers[1]?.result.content[0].text).toBe("No drafts.");
  });

  it("updates and discards only drafts that weren't sent", async () => {
    await writeDraft(store(), slackDraft());
    await writeDraft(store(), slackDraft({ id: "d_sent01", status: "sent" }));
    const answers = await talk([
      call(1, "update_draft", { id: "d_slack1", body: "Shipping Monday", channel: "C0999ZZZZ" }),
      call(2, "discard_draft", { id: "d_sent01" }),
      call(3, "list_drafts", {}),
    ]);
    expect(answers[0]?.result.isError).toBeUndefined();
    expect(await readDraft(store(), "d_slack1")).toMatchObject({
      body: "Shipping Monday",
      draftedBody: "Shipping Monday",
      destination: { channel: "C0999ZZZZ", threadTs: null, channelName: null },
    });
    expect(answers[1]?.result.isError).toBe(true);
    expect((await readDraft(store(), "d_sent01"))?.status).toBe("sent");
    expect(answers[2]?.result.content[0].text).toContain("d_slack1  draft");
  });

  it("writes, updates, and removes emoji reactions via react_message (explicit id and latest)", async () => {
    const reactionsFile = NodePath.join(dir, "reactions.json");
    const answers = await talk([
      call(1, "react_message", { emoji: "👀", messageId: "msg-1" }),
      call(2, "react_message", { emoji: "✅", messageId: "msg-1" }),
      call(3, "react_message", { emoji: "🚀" }),
      call(4, "react_message", { emoji: "not-an-emoji" }),
      call(5, "react_message", { emoji: "👀👍" }),
      call(6, "react_message", { emoji: "👍", messageId: "../escape" }),
    ]);
    expect(answers[0]?.result.isError).toBeUndefined();
    expect(answers[1]?.result.isError).toBeUndefined();
    expect(answers[2]?.result.isError).toBeUndefined();
    expect(answers[3]?.result.isError).toBe(true);
    expect(answers[4]?.result.isError).toBe(true);
    expect(answers[5]?.result.isError).toBe(true);

    const saved = await readReactions(reactionsFile);
    expect(saved["msg-1"]).toMatchObject({
      messageId: "msg-1",
      emoji: "✅",
      threadId: "thread-pip",
    });
    const latestKeys = Object.keys(saved).filter((key) => key.startsWith(LATEST_REACTION_PREFIX));
    expect(latestKeys).toHaveLength(1);
    expect(saved[latestKeys[0]!]).toMatchObject({ emoji: "🚀", threadId: "thread-pip" });

    // Clearing explicit messageId removes the entry; clearing omitted messageId appends a tombstone.
    const removed = await talk([
      call(1, "react_message", { emoji: "", messageId: "msg-1" }),
      call(2, "react_message", { emoji: "" }),
    ]);
    expect(removed[0]?.result.isError).toBeUndefined();
    expect(removed[1]?.result.isError).toBeUndefined();
    const afterRemove = await readReactions(reactionsFile);
    expect(afterRemove["msg-1"]).toBeUndefined();
    const tombstones = Object.values(afterRemove).filter(
      (entry) => entry.messageId.startsWith(LATEST_REACTION_PREFIX) && entry.emoji === "",
    );
    expect(tombstones).toHaveLength(1);
  });

  it("keeps my reactions on Pip's messages when Pip reacts to mine", async () => {
    const reactionsFile = NodePath.join(dir, "reactions.json");
    await setYourReaction(
      reactionsFile,
      { messageId: "pip-msg", emoji: "❤️", threadId: "thread-pip" },
      1_700_000_000_000,
    );
    const answers = await talk([call(1, "react_message", { emoji: "👀", messageId: "msg-1" })]);
    expect(answers[0]?.result.isError).toBeUndefined();
    const saved = await readReactions(reactionsFile);
    expect(saved["pip-msg"]).toMatchObject({ emoji: "❤️", by: "you" });
    expect(saved["msg-1"]).toMatchObject({ emoji: "👀", by: "dot" });
  });

  it("refuses react_message when pipMessageAcks is switched off", async () => {
    await NodeFSP.writeFile(
      NodePath.join(dir, "features.json"),
      JSON.stringify({ pipMessageAcks: false }),
    );
    const answers = await talk([call(1, "react_message", { emoji: "👀" })]);
    expect(answers[0]?.result.isError).toBe(true);
    expect(answers[0]?.result.content[0].text).toMatch(/switched off/);
  });
});

describe("dot reactions model", () => {
  it("validates single emoji graphemes and removal", () => {
    expect(validateReactionEmoji("")).toBe("");
    expect(validateReactionEmoji("   ")).toBe("");
    expect(validateReactionEmoji("👀")).toBe("👀");
    expect(validateReactionEmoji("👍🏽")).toBe("👍🏽");
    expect(validateReactionEmoji("❤️")).toBe("❤️");
    expect(validateReactionEmoji("🇫🇷")).toBe("🇫🇷");
    expect(validateReactionEmoji("a")).toBeNull();
    expect(validateReactionEmoji("ok")).toBeNull();
    expect(validateReactionEmoji("👀👍")).toBeNull();
    expect(validateReactionEmoji(42)).toBeNull();
  });

  it("resolves explicit and @latest reactions without jumping to newer or queued messages", () => {
    const items = [
      { kind: "you", id: "r1:you", messageId: "m1", at: 1_000 },
      { kind: "dot", id: "r1:dot", at: 1_500 },
      { kind: "you", id: "r2:you", messageId: "m2", at: 5_000 },
      { kind: "you", id: "r3:you", messageId: "m3", at: 5_002, queued: true },
    ];
    const store = parseReactionsStore({
      "@latest:1050": { emoji: "👀", updatedAt: 1_050, threadId: "thread-pip" },
      "@latest:5010": { emoji: "🚀", updatedAt: 5_010, threadId: "thread-pip" },
      "@latest:5020": { emoji: "🎉", updatedAt: 5_020, threadId: "other-thread" },
    });
    const resolved = resolveDotReactions(items, store, "thread-pip");
    // @latest:1050 stays glued to m1; @latest:5010 binds to m2 (skipping queued m3); other-thread ignored.
    expect(resolved.get("r1:you")?.emoji).toBe("👀");
    expect(resolved.get("r2:you")?.emoji).toBe("🚀");
    expect(resolved.get("r3:you")).toBeUndefined();

    // A newer @latest tombstone clears m2 while keeping m1 intact.
    const cleared = resolveDotReactions(
      items,
      parseReactionsStore({
        ...store,
        "@latest:5030": { emoji: "", updatedAt: 5_030, threadId: "thread-pip" },
      }),
      "thread-pip",
    );
    expect(cleared.get("r1:you")?.emoji).toBe("👀");
    expect(cleared.get("r2:you")).toBeUndefined();

    // An explicit messageId overrides an older @latest reaction on the same message.
    const explicit = resolveDotReactions(
      items,
      parseReactionsStore({
        ...store,
        m1: { emoji: "✅", updatedAt: 1_200, threadId: "thread-pip" },
      }),
      "thread-pip",
    );
    expect(explicit.get("r1:you")?.emoji).toBe("✅");
  });

  it("round-trips my reaction on a Pip message through reactions.json: set, switch, remove", async () => {
    const file = NodePath.join(dir, "reactions.json");
    await NodeFSP.writeFile(
      file,
      JSON.stringify({ u1: { messageId: "u1", emoji: "👀", updatedAt: 1_000, threadId: "t" } }),
    );
    const items = [
      { kind: "you", id: "r1:you", messageId: "u1", at: 500 },
      { kind: "dot", id: "r1:dot", at: 900, response: { messageId: "a1" } },
    ];

    await setYourReaction(file, { messageId: "a1", emoji: "👍", threadId: "t" }, 2_000);
    let saved = await readReactions(file);
    expect(saved.a1).toEqual({
      messageId: "a1",
      emoji: "👍",
      updatedAt: 2_000,
      threadId: "t",
      by: "you",
    });
    expect(
      resolveYourReactions(items, saved, "t").get("r1:dot")?.get(WHOLE_MESSAGE_BUBBLE)?.emoji,
    ).toBe("👍");
    // Mine never lands on my own bubble as if Pip had reacted; Pip's stays on mine.
    const pips = resolveDotReactions(items, saved, "t");
    expect([...pips.entries()].map(([id, r]) => [id, r.emoji])).toEqual([["r1:you", "👀"]]);

    await setYourReaction(file, { messageId: "a1", emoji: "🎉", threadId: "t" }, 3_000);
    saved = await readReactions(file);
    expect(saved.a1?.emoji).toBe("🎉");

    await setYourReaction(file, { messageId: "a1", emoji: "", threadId: "t" }, 4_000);
    saved = await readReactions(file);
    expect(saved.a1).toBeUndefined();
    expect(saved.u1?.emoji).toBe("👀");
    expect(resolveYourReactions(items, saved, "t").size).toBe(0);

    // A real Pi assistant message id: percent-encoded and over 300 characters.
    const piMessageId =
      "message:provider:pi:native-item:provider-turn%3Aprovider%3Api%3Anative-turn%3Aprovider-thread%253Aprovider%253Api%253Anative-thread%253Apending%25253Arun%25253Athread%25253A00000000-0000-4000-8000-000000000000%25253Aordinal%25253A1090%253Aattempt%253Arun-attempt%253AKaowPyuL5zLx6seTUheiN1%253A1%3Am2%3Ac0";
    await setYourReaction(file, { messageId: piMessageId, emoji: "❤️", threadId: "t" }, 4_500);
    expect((await readReactions(file))[piMessageId]).toMatchObject({ emoji: "❤️", by: "you" });

    // Each bubble of one message keeps its own reaction.
    await setYourReaction(file, { messageId: "a1", emoji: "👀", threadId: "t", bubble: 0 }, 4_600);
    await setYourReaction(file, { messageId: "a1", emoji: "🙏", threadId: "t", bubble: 1 }, 4_700);
    const byBubble = resolveYourReactions(items, await readReactions(file), "t").get("r1:dot");
    expect([...(byBubble ?? new Map()).entries()].map(([bubble, r]) => [bubble, r.emoji])).toEqual([
      [1, "🙏"],
      [0, "👀"],
    ]);
    await setYourReaction(file, { messageId: "a1", emoji: "", threadId: "t", bubble: 0 }, 4_800);
    expect((await readReactions(file))["a1#1"]?.emoji).toBe("🙏");
    expect((await readReactions(file))["a1#0"]).toBeUndefined();
    await expect(
      setYourReaction(file, { messageId: "a1", emoji: "👍", threadId: "t", bubble: 1.5 }, 4_900),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      setYourReaction(file, { messageId: "../escape", emoji: "👍", threadId: "t" }, 5_000),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      setYourReaction(
        file,
        { messageId: `${LATEST_REACTION_PREFIX}9`, emoji: "👍", threadId: "t" },
        5_000,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      setYourReaction(file, { messageId: "a1", emoji: "ok", threadId: "t" }, 5_000),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("what Pip learns from my reactions and quotes", () => {
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-pip");
  const dotItem = (id: string, at: number, messageId: string, text: string): DotChatItem => ({
    kind: "dot",
    id,
    at,
    level: "chat",
    bubbles: [text],
    more: null,
    source: null,
    session: null,
    response: { messageId, itemId: TurnItemId.make(`item-${messageId}`), text },
  });
  const items: ReadonlyArray<DotChatItem> = [
    dotItem("r0:dot", 500, "a0", "Morning."),
    { kind: "you", id: "r1:you", messageId: "u1", at: 1_000, text: "hi", attachments: [] },
    dotItem("r1:dot", 1_500, "a1", "Shipped #42.\n\nAll checks are green."),
    dotItem("r2:dot", 1_600, "a2", "Next up: the flaky test."),
  ];
  const reaction = (messageId: string, emoji: string, updatedAt: number) => ({
    messageId,
    emoji,
    updatedAt,
    threadId,
    by: "you" as const,
  });

  it("carries only my reactions since my last message, with the item to reread, in t3_context", () => {
    const context = pipReactionsContext({
      items,
      threadId,
      reactions: parseReactionsStore({
        a0: reaction("a0", "👍", 900),
        a1: reaction("a1", "🎉", 2_000),
        a2: reaction("a2", "👀", 2_100),
        u1: { messageId: "u1", emoji: "✅", updatedAt: 2_200, threadId },
      }),
    });
    expect(context).not.toBeNull();
    const { reference, record } = context!;
    expect(reference.label).toBe("Reacted 🎉 👀");
    expect(record).toMatchObject({
      kind: "pip-reactions",
      payload: {
        reactions: [
          {
            emoji: "🎉",
            messageId: "a1",
            itemId: "item-a1",
            excerpt: "Shipped #42. All checks are green.",
          },
          { emoji: "👀", messageId: "a2", itemId: "item-a2" },
        ],
      },
    });

    // The provider gets the record in the same envelope as replies; Pip's chat hides the chip.
    const prompt = `Thanks! ${formatComposerContextReference({
      kind: reference.kind,
      contextId: ComposerContextId.make(reference.contextId),
      label: reference.label,
    })}`;
    const projected = projectComposerContextForProvider({ text: prompt, records: [record] });
    expect(projected).toContain('<t3_context version="1">');
    expect(projected).toContain('<context kind="pip-reactions"');
    expect(projected).toContain('"itemId":"item-a1"');
    expect(splitReply(prompt).text).toBe("Thanks!");

    // Once I have sent a newer message, the same reactions are not sent again.
    expect(
      pipReactionsContext({
        items: [
          ...items,
          { kind: "you", id: "r3:you", messageId: "u3", at: 3_000, text: "ok", attachments: [] },
        ],
        threadId,
        reactions: parseReactionsStore({ a1: reaction("a1", "🎉", 2_000) }),
      }),
    ).toBeNull();
  });

  it("names the item of each of Pip's messages my inline citations quote, and nothing else", () => {
    const cite = (messageId: string, citedThreadId = threadId) =>
      serializeAssistantCitation({
        version: 1,
        environmentId,
        threadId: citedThreadId,
        messageId: MessageId.make(messageId),
        text: "checks are green",
        start: 18,
        end: 34,
        prefix: "Shipped #42.\nAll ",
        suffix: ".",
      });
    const prompt = `${cite("a1")} ${cite("a1", ThreadId.make("elsewhere"))} ${cite("gone")} Yes`;
    expect(pipCitationsContext({ items, threadId, prompt })?.record).toMatchObject({
      kind: "pip-citations",
      payload: { messages: [{ messageId: "a1", itemId: "item-a1" }] },
    });
    expect(pipCitationsContext({ items, threadId, prompt: "Yes" })).toBeNull();
    expect(pipCitationsContext({ items, threadId, prompt: `${cite("gone")} Yes` })).toBeNull();
  });
});

describe("desktop custom-frontend POST bridge for /__fork/*", () => {
  afterEach(() => {
    resetForkOriginCacheForTest();
  });

  it("derives the live request origin for loopback, IPv6, and forwarded HTTPS proxies", () => {
    expect(resolveRequestOrigin({ headers: { host: "127.0.0.1:5733" } })).toBe(
      "http://127.0.0.1:5733",
    );
    expect(resolveRequestOrigin({ headers: { host: "[::1]:5734" } })).toBe("http://[::1]:5734");
    expect(
      resolveRequestOrigin({
        headers: {
          host: "127.0.0.1:5733",
          "x-forwarded-host": "dev.example.ts.net",
          "x-forwarded-proto": "https, http",
        },
      }),
    ).toBe("https://dev.example.ts.net");
    expect(resolveRequestOrigin({ headers: { host: "bad host/path" } })).toBeNull();
  });

  it("resolves and caches Vite origin on desktop protocols, keeping relative paths on http/https", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "/__fork/origin.json") {
        return new Response(JSON.stringify({ origin: "http://127.0.0.1:5733" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    expect(
      await resolveForkPostUrl("/__fork/dot-drafts/send", {
        protocol: "http:",
        fetchImpl: fetchMock,
      }),
    ).toBe("/__fork/dot-drafts/send");
    expect(fetchMock).not.toHaveBeenCalled();

    const first = await forkPost(
      "/__fork/dot-drafts/send",
      { id: "d_slack1", body: "hi" },
      { protocol: "t3code:", fetchImpl: fetchMock },
    );
    expect(first.status).toBe(200);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/__fork/origin.json");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://127.0.0.1:5733/__fork/dot-drafts/send",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
      }),
    );

    // Second call reuses the cached origin without re-fetching /__fork/origin.json.
    await forkPost(
      "/__fork/dot-drafts/save",
      { id: "d_slack1", body: "hi" },
      { protocol: "t3code:", fetchImpl: fetchMock },
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "http://127.0.0.1:5733/__fork/dot-drafts/save",
      expect.objectContaining({ method: "POST" }),
    );

    // A network error clears the cached origin so the next call re-discovers it.
    const failingFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      forkPost(
        "/__fork/dot-drafts/send",
        { id: "d_slack1", body: "hi" },
        { protocol: "t3code:", fetchImpl: failingFetch },
      ),
    ).rejects.toThrow("Failed to fetch");

    let attempts = 0;
    const recoveringFetch = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === "/__fork/origin.json") {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ origin: "http://127.0.0.1:5734" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    expect(
      await resolveForkPostUrl("/__fork/dot-drafts/send", {
        protocol: "t3code:",
        fetchImpl: recoveringFetch,
      }),
    ).toBe("/__fork/dot-drafts/send");
    expect(
      await resolveForkPostUrl("/__fork/dot-drafts/send", {
        protocol: "t3code:",
        fetchImpl: recoveringFetch,
      }),
    ).toBe("http://127.0.0.1:5734/__fork/dot-drafts/send");
  });

  it("signs GET /__fork/origin.json and allows desktop-only CORS preflight and POST on /__fork/*", async () => {
    const root = NodePath.join(dir, "web");
    await NodeFSP.mkdir(root, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, "index.html"), "<!doctype html>");

    const received: Array<unknown> = [];
    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [
        desktopFrontendPlugin(NodePath.join(dir, "keys")),
        forkDesktopActionsPlugin(),
        {
          name: "test:echo-fork-post",
          configureServer(srv) {
            srv.middlewares.use("/__fork/dot-drafts/send", (req, res) => {
              let raw = "";
              req.on("data", (chunk: Buffer) => {
                raw += chunk.toString("utf8");
              });
              req.on("end", () => {
                received.push(JSON.parse(raw || "{}"));
                res.statusCode = 200;
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ ok: true }));
              });
            });
          },
        },
      ],
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null },
    });

    let watchResponse: Response | undefined;
    try {
      await server.listen();
      const origin = new URL(server.resolvedUrls!.local[0]!).origin;

      // 1. Signed GET /__fork/origin.json passes Electron's ML-DSA verification.
      const watchChallenge = NodeCrypto.randomBytes(16).toString("hex");
      watchResponse = await fetch(`${origin}${DESKTOP_FRONTEND_WATCH_PATH}`, {
        headers: { [DESKTOP_FRONTEND_HEADER]: watchChallenge },
      });
      const instance = watchResponse.headers.get(DESKTOP_FRONTEND_HEADER)!;
      const publicKey = NodeCrypto.createPublicKey({
        format: "der",
        type: "spki",
        key: Buffer.from(watchResponse.headers.get(DESKTOP_FRONTEND_KEY)!, "base64url"),
      });

      const originChallenge = NodeCrypto.randomBytes(16).toString("hex");
      const originResponse = await fetch(`${origin}/__fork/origin.json`, {
        headers: { [DESKTOP_FRONTEND_HEADER]: originChallenge },
      });
      expect(originResponse.status).toBe(200);
      const originBytes = Buffer.from(await originResponse.arrayBuffer());
      const digest = NodeCrypto.createHash("sha256").update(originBytes).digest("hex");
      const proof = frontendProof(
        originChallenge,
        instance,
        "/__fork/origin.json",
        originResponse.status,
        originResponse.headers.get("content-type") ?? "",
        digest,
      );
      expect(
        NodeCrypto.verify(
          null,
          proof,
          publicKey,
          Buffer.from(originResponse.headers.get(DESKTOP_FRONTEND_PROOF)!, "base64url"),
        ),
      ).toBe(true);
      expect(JSON.parse(originBytes.toString("utf8"))).toEqual({ origin });

      // 2. Desktop CORS preflight succeeds for explicit desktop origins and stripped Origin.
      for (const [sentOrigin, expectedAcao] of [
        ["t3code://app", "t3code://app"],
        ["t3code-dev://app", "t3code-dev://app"],
        [undefined, "t3code://app"],
      ] as const) {
        const preflight = await fetch(`${origin}/__fork/dot-drafts/send`, {
          method: "OPTIONS",
          headers: {
            ...(sentOrigin ? { origin: sentOrigin } : {}),
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type, x-fork-action",
            "access-control-request-private-network": "true",
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe(expectedAcao);
        expect(preflight.headers.get("access-control-allow-headers")).toContain("x-fork-action");
        expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
      }

      // 3. Untrusted web origins and sandboxed iframes do NOT get ACAO on preflight or POST.
      for (const badOrigin of ["https://evil.example", "null"]) {
        const preflight = await fetch(`${origin}/__fork/dot-drafts/send`, {
          method: "OPTIONS",
          headers: {
            origin: badOrigin,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type, x-fork-action",
          },
        });
        expect(preflight.headers.get("access-control-allow-origin")).toBeNull();

        const blockedPost = await fetch(`${origin}/__fork/dot-drafts/send`, {
          method: "POST",
          headers: {
            origin: badOrigin,
            "content-type": "application/json",
            "x-fork-action": "1",
          },
          body: JSON.stringify({ id: "d_slack1", body: "blocked" }),
        });
        expect(blockedPost.status).toBe(403);
        expect(blockedPost.headers.get("access-control-allow-origin")).toBeNull();
      }

      // 4. Actual POST from desktop (with or without stripped Origin) succeeds with ACAO.
      for (const sentOrigin of ["t3code://app", undefined] as const) {
        const response = await fetch(`${origin}/__fork/dot-drafts/send`, {
          method: "POST",
          headers: {
            ...(sentOrigin ? { origin: sentOrigin } : {}),
            "content-type": "application/json",
            "x-fork-action": "1",
          },
          body: JSON.stringify({ id: "d_slack1", body: "hello" }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("access-control-allow-origin")).toBe("t3code://app");
        expect(await response.json()).toEqual({ ok: true });
      }
      // 5. Same-origin browser POST still succeeds without desktop ACAO.
      const sameOriginPost = await fetch(`${origin}/__fork/dot-drafts/send`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-fork-action": "1",
        },
        body: JSON.stringify({ id: "d_slack1", body: "same-origin" }),
      });
      expect(sameOriginPost.status).toBe(200);
      expect(await sameOriginPost.json()).toEqual({ ok: true });
      expect(received).toHaveLength(3);
    } finally {
      await watchResponse?.body?.cancel();
      await server.close();
    }
  });
});
