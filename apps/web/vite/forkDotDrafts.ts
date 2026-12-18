// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

import {
  DRAFT_ID,
  MAX_DRAFT_LENGTH,
  draftLink,
  draftWhere,
  isEditable,
  parseDraft,
  type DotDraft,
  type GithubDestination,
  type SlackDestination,
} from "./dotDraftsModel";
import {
  applyYourReaction,
  parseReactionsStore,
  type DotMessageReaction,
} from "./dotReactionsModel";
import { readForkConfig } from "./forkConfig";
import { openConnectorSession } from "./forkConnectorsGateway";
import type { DotEvent } from "./forkDotEvents";
import { wakeDot } from "./forkDotPump";

// Fork-only: messages the dot drafts for me. The dot writes them with its `pip` MCP server; the
// chat shows each as a card, and only my click on Send posts it, from here, as me. No agent tool
// can send one.

const DOTS_DIR =
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots");
const DRAFTS_DIR = NodePath.join(DOTS_DIR, "drafts");
const REACTIONS_FILE = NodePath.join(DOTS_DIR, "reactions.json");
const MCP_SOURCE = new URL("./pipDraftsMcp.mjs", import.meta.url);
const MCP_PATH = NodePath.join(DOTS_DIR, "bin", "pip-drafts-mcp.mjs");
/** Sent and discarded drafts stay in the chat this long. */
const KEPT_MS = 14 * 86_400_000;
/** A send that outlived its server never told us how it ended. */
const INTERRUPTED_MS = 2 * 60_000;

const draftFile = (dir: string, id: string) => NodePath.join(dir, `${id}.json`);

export async function readDraft(dir: string, id: string): Promise<DotDraft | null> {
  if (!DRAFT_ID.test(id)) return null;
  try {
    return parseDraft(JSON.parse(await NodeFSP.readFile(draftFile(dir, id), "utf8")));
  } catch {
    return null;
  }
}

export async function writeDraft(dir: string, draft: DotDraft) {
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = draftFile(dir, draft.id);
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify(draft, null, 2), { mode: 0o600 });
  await NodeFSP.rename(temp, file);
}

/** Every draft worth showing, oldest first; old finished ones are deleted. */
export async function listDrafts(dir: string, now: number): Promise<Array<DotDraft>> {
  const names = await NodeFSP.readdir(dir).catch(() => [] as Array<string>);
  const drafts: Array<DotDraft> = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const draft = await readDraft(dir, name.slice(0, -5));
    if (!draft) continue;
    if (
      (draft.status === "sent" || draft.status === "discarded") &&
      now - draft.updatedAt > KEPT_MS
    ) {
      await NodeFSP.rm(draftFile(dir, draft.id), { force: true });
      continue;
    }
    drafts.push(draft);
  }
  return drafts.sort((a, b) => a.createdAt - b.createdAt);
}

export async function readReactions(file: string): Promise<Record<string, DotMessageReaction>> {
  try {
    return parseReactionsStore(JSON.parse(await NodeFSP.readFile(file, "utf8")));
  } catch {
    return {};
  }
}

/** Saves or clears my reaction on one of Pip's messages; Pip sees it on its next run. */
export async function setYourReaction(
  file: string,
  input: {
    readonly messageId: unknown;
    readonly emoji: unknown;
    readonly threadId: unknown;
    readonly bubble?: unknown;
  },
  now: number,
): Promise<Record<string, DotMessageReaction>> {
  let raw: unknown = {};
  try {
    raw = JSON.parse(await NodeFSP.readFile(file, "utf8"));
  } catch {
    raw = {};
  }
  let next: Record<string, unknown>;
  try {
    next = applyYourReaction(raw, input, now);
  } catch (error) {
    throw draftError(error instanceof Error ? error.message : String(error), 400);
  }
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await NodeFSP.rename(temp, file);
  return parseReactionsStore(next);
}

export interface DraftSenders {
  /** Posts the message and returns its permalink. */
  readonly slack: (destination: SlackDestination, body: string) => Promise<string>;
  readonly github: (destination: GithubDestination, body: string) => Promise<string>;
}

/** An error the chat shows as is, with the HTTP status it answers with. */
function draftError(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : 400;
};

function checkedBody(body: unknown) {
  if (typeof body !== "string" || !body.trim()) throw draftError("The message is empty", 400);
  if (body.length > MAX_DRAFT_LENGTH) throw draftError("The message is too long", 400);
  return body;
}

async function editable(dir: string, id: string) {
  const draft = await readDraft(dir, id);
  if (!draft) throw draftError(`No such draft (${id || "missing id"})`, 404);
  if (!isEditable(draft)) throw draftError(`The draft is already ${draft.status}`, 409);
  return draft;
}

/** My edits, kept so a reload doesn't lose them. */
export async function saveDraftBody(dir: string, id: string, body: unknown, now: number) {
  const draft = await editable(dir, id);
  const next = { ...draft, body: checkedBody(body), updatedAt: now };
  await writeDraft(dir, next);
  return next;
}

export async function discardDraft(dir: string, id: string, now: number) {
  const draft = await editable(dir, id);
  const next = { ...draft, status: "discarded" as const, updatedAt: now };
  await writeDraft(dir, next);
  return next;
}

export async function restoreDraft(dir: string, id: string, now: number) {
  const draft = await readDraft(dir, id);
  if (!draft) throw draftError(`No such draft (${id || "missing id"})`, 404);
  if (draft.status !== "discarded") throw draftError(`The draft is ${draft.status}`, 409);
  const next = { ...draft, status: "draft" as const, updatedAt: now };
  await writeDraft(dir, next);
  return next;
}

/** A draft left "sending" by a server that stopped: say so rather than guess how it ended. */
export async function settleInterrupted(
  dir: string,
  draft: DotDraft,
  inFlight: ReadonlySet<string>,
  now: number,
) {
  if (draft.status !== "sending" || inFlight.has(draft.id)) return draft;
  if (now - draft.updatedAt < INTERRUPTED_MS) return draft;
  const next: DotDraft = {
    ...draft,
    status: "failed",
    error: "The send was interrupted. Check whether it was posted before you retry.",
    updatedAt: now,
  };
  await writeDraft(dir, next);
  return next;
}

function resultEvent(draft: DotDraft, at: number): DotEvent {
  const where = draftWhere(draft.destination);
  const edited = draft.body.trim() !== draft.draftedBody.trim();
  return {
    id: `draft:${draft.id}:${draft.status}:${at}`,
    at,
    source: "draft",
    text:
      draft.status === "sent"
        ? `Your draft ${draft.id} to ${where} was sent${edited ? " after an edit" : " as you wrote it"}: ${draft.sentUrl ?? draftLink(draft.destination, readForkConfig().slack.workspaceUrl)}${edited ? `\n  Sent text: "${draft.body.slice(0, 600)}"` : ""}`
        : `Your draft ${draft.id} to ${where} failed to send: ${draft.error ?? "unknown error"}. It stays in the chat to retry.`,
  };
}

/**
 * Sends a draft with the text I approved. Runs only from my click in the chat: the dot's tools
 * can write drafts but never send them.
 */
export async function sendDraft(input: {
  readonly dir: string;
  readonly id: string;
  readonly body: unknown;
  readonly senders: DraftSenders;
  readonly inFlight: Set<string>;
  readonly now: () => number;
}) {
  const { dir, id, inFlight, now } = input;
  const body = checkedBody(input.body);
  if (inFlight.has(id)) throw draftError("The draft is already sending", 409);
  inFlight.add(id);
  try {
    const draft = await editable(dir, id);
    const sending: DotDraft = { ...draft, body, status: "sending", error: null, updatedAt: now() };
    await writeDraft(dir, sending);
    let done: DotDraft;
    try {
      const destination = sending.destination;
      const url =
        destination.kind === "slack"
          ? await input.senders.slack(destination, body)
          : await input.senders.github(destination, body);
      done = { ...sending, status: "sent", sentUrl: url, sentAt: now(), updatedAt: now() };
    } catch (error) {
      done = {
        ...sending,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        updatedAt: now(),
      };
    }
    await writeDraft(dir, done);
    return { draft: done, event: resultEvent(done, now()) };
  } finally {
    inFlight.delete(id);
  }
}

/** The permalink in the Slack connector's answer, whatever shape it takes. */
export function slackPermalink(answer: string): string | null {
  return (
    /https:\/\/[\w.-]*slack\.com\/archives\/[A-Z0-9]+\/p\d+[^\s"'<>)\]]*/.exec(answer)?.[0] ?? null
  );
}

async function postSlack(destination: SlackDestination, body: string) {
  const session = await openConnectorSession("slack");
  const answer = await session.text("slack_send_message", {
    channel_id: destination.channel,
    message: body,
    ...(destination.threadTs ? { thread_ts: destination.threadTs } : {}),
  });
  return slackPermalink(answer) ?? draftLink(destination, readForkConfig().slack.workspaceUrl);
}

/** `gh api` with the request body on stdin, so the message never lands in argv. */
function ghApi(path: string, payload: unknown) {
  return new Promise<string>((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      "gh",
      ["api", "--method", "POST", path, "--input", "-"],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || stdout.trim() || error.message));
        else resolve(stdout);
      },
    );
    child.stdin?.end(JSON.stringify(payload));
  });
}

async function postGithub(destination: GithubDestination, body: string) {
  const path = destination.replyToCommentId
    ? `repos/${destination.repo}/pulls/${destination.number}/comments/${destination.replyToCommentId}/replies`
    : `repos/${destination.repo}/issues/${destination.number}/comments`;
  const answer = JSON.parse(await ghApi(path, { body })) as { html_url?: string };
  return answer.html_url ?? draftLink(destination);
}

async function installDraftsMcp() {
  await NodeFSP.mkdir(NodePath.dirname(MCP_PATH), { recursive: true, mode: 0o700 });
  await NodeFSP.mkdir(DRAFTS_DIR, { recursive: true, mode: 0o700 });
  await NodeFSP.copyFile(MCP_SOURCE, MCP_PATH);
  await NodeFSP.chmod(MCP_PATH, 0o700);
}

export function forkDotDraftsPlugin(): Plugin {
  const inFlight = new Set<string>();
  // For checking the card end to end without posting anywhere.
  const dryRun = process.env.T3CODE_FORK_DRAFTS_DRY_RUN === "1";
  const pretend = async (destination: SlackDestination | GithubDestination) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    return draftLink(destination, readForkConfig().slack.workspaceUrl);
  };
  const senders: DraftSenders = dryRun
    ? { slack: pretend, github: pretend }
    : { slack: postSlack, github: postGithub };

  const send = (response: import("node:http").ServerResponse, body: unknown, code = 200) => {
    response.statusCode = code;
    response.setHeader("content-type", "application/json");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(body));
  };

  return {
    name: "t3code-fork:dot-drafts",
    apply: "serve",
    async configureServer(server) {
      if (process.env.VITEST || server.config.mode === "test") return;
      await installDraftsMcp().catch(() => undefined);

      server.middlewares.use("/__fork/dot-drafts.json", (_request, response) => {
        const now = Date.now();
        void listDrafts(DRAFTS_DIR, now)
          .then((drafts) =>
            Promise.all(drafts.map((draft) => settleInterrupted(DRAFTS_DIR, draft, inFlight, now))),
          )
          .then((drafts) => send(response, { drafts }))
          .catch(() => send(response, { drafts: [] }));
      });

      server.middlewares.use("/__fork/dot-reactions.json", (request, response) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return send(response, { error: "GET only" }, 405);
        }
        void readReactions(REACTIONS_FILE)
          .then((reactions) => send(response, { reactions }))
          .catch(() => send(response, { reactions: {} }));
      });

      // Singular, so it never shadows the `.json` read above.
      server.middlewares.use("/__fork/dot-reaction", (request, response) => {
        if (
          request.method !== "POST" ||
          request.headers["x-fork-action"] !== "1" ||
          !request.headers["content-type"]?.startsWith("application/json")
        ) {
          return send(response, { error: "POST JSON with x-fork-action only" }, 405);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          void (async () => {
            try {
              const input = JSON.parse(raw || "{}") as Record<string, unknown>;
              const reactions = await setYourReaction(
                REACTIONS_FILE,
                {
                  messageId: input.messageId,
                  emoji: input.emoji,
                  threadId: input.threadId,
                  bubble: input.bubble,
                },
                Date.now(),
              );
              send(response, { reactions });
            } catch (error) {
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                statusOf(error),
              );
            }
          })();
        });
      });

      server.middlewares.use("/__fork/dot-drafts/", (request, response) => {
        const action = (request.url ?? "").replace(/^\//, "").split("?")[0];
        // A custom header and a JSON body force a CORS preflight, so other sites can't post.
        if (
          request.method !== "POST" ||
          request.headers["x-fork-action"] !== "1" ||
          !request.headers["content-type"]?.startsWith("application/json")
        ) {
          return send(response, { error: "POST JSON with x-fork-action only" }, 405);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          void (async () => {
            try {
              const input = JSON.parse(raw || "{}") as { id?: unknown; body?: unknown };
              const id = typeof input.id === "string" ? input.id : "";
              const now = Date.now();
              if (action === "send") {
                const result = await sendDraft({
                  dir: DRAFTS_DIR,
                  id,
                  body: input.body,
                  senders,
                  inFlight,
                  now: Date.now,
                });
                void wakeDot([result.event]).catch(() => undefined);
                return send(response, { draft: result.draft });
              }
              if (action === "save") {
                return send(response, {
                  draft: await saveDraftBody(DRAFTS_DIR, id, input.body, now),
                });
              }
              if (action === "discard") {
                return send(response, { draft: await discardDraft(DRAFTS_DIR, id, now) });
              }
              if (action === "restore") {
                return send(response, { draft: await restoreDraft(DRAFTS_DIR, id, now) });
              }
              send(response, { error: `Unknown draft action: ${action || "(empty)"}` }, 404);
            } catch (error) {
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                statusOf(error),
              );
            }
          })();
        });
      });
    },
  };
}
