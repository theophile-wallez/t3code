// @effect-diagnostics nodeBuiltinImport:off -- exercises the dev server's file store and the dot's MCP server.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { draftLink, parseDraft, type DotDraft } from "../../../vite/dotDraftsModel";
import {
  discardDraft,
  listDrafts,
  readDraft,
  restoreDraft,
  saveDraftBody,
  sendDraft,
  settleInterrupted,
  slackPermalink,
  writeDraft,
  type DraftSenders,
} from "../../../vite/forkDotDrafts";
import type { DotChatItem } from "./dot.logic";
import { withDrafts } from "./dotDrafts.logic";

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
    expect(tools).toEqual(["draft_message", "update_draft", "discard_draft", "list_drafts"]);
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
});
