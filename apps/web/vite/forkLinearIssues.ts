// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

import { readForkConfig } from "./forkConfig";
import {
  connectorsConfigured,
  openConnectorSession,
  reportIntegration,
} from "./forkConnectorsGateway";
import { createLinearIssueCache, parseSavedIssues } from "./linearIssueCache";

// Fork-only: serves the Linear issues the sidebar's PRs link to, read through the connectors
// gateway. Dev server only.
const ROUTE = "/__fork/linear-issues.json";
const STATUSES_ROUTE = "/__fork/linear-statuses.json";
const ACTION_ROUTE = "/__fork/linear-action.json";
const MINE_ROUTE = "/__fork/linear-mine.json";
const MINE_FRESH_MS = 2 * 60_000;
/** The board keeps finished issues this long, then lets them go. */
const BOARD_DONE_DAYS = 7;
const ISSUE_KEY = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;
/** The chips' last answers, so a restarted dev server shows them at once. */
const CACHE_FILE = NodePath.join(
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots"),
  "cache",
  "linear-issues.json",
);
const SAVE_DELAY_MS = 2_000;

interface LinearIssue {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  readonly statusType: string;
  readonly project: string | null;
  readonly milestone: string | null;
  readonly assignee: string | null;
  readonly priority: string | null;
  readonly labels: ReadonlyArray<string>;
  readonly description: string | null;
  readonly branch: string | null;
  /** GitHub pull requests attached to the issue. */
  readonly pullRequests: ReadonlyArray<string>;
}

function isSavedIssue(value: unknown): value is LinearIssue {
  return (
    isEntity(value) &&
    typeof value.title === "string" &&
    typeof value.statusType === "string" &&
    Array.isArray(value.labels) &&
    Array.isArray(value.pullRequests)
  );
}

// Linear's MCP takes UUIDs and answers in YAML text; its `structuredContent` holds the same
// answer as JSON. The fields we select, per DescribeEntityTypes:
const ISSUE_SELECTION = {
  identifier: true,
  title: true,
  url: true,
  status: true,
  statusType: true,
  project: true,
  projectMilestone: true,
  assignee: true,
  priority: true,
  labels: true,
  description: true,
  gitBranchName: true,
  attachments: { select: { url: true } },
  pullRequests: { select: { url: true } },
};
const MINE_SELECTION = {
  identifier: true,
  title: true,
  url: true,
  status: true,
  statusType: true,
  project: true,
  gitBranchName: true,
  updatedAt: true,
  completedAt: true,
  canceledAt: true,
};
const DONE_TYPES = ["completed", "canceled", "duplicate"];
/** Linear's workflow order of status types; within one, by `position`. */
const STATUS_TYPE_ORDER = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
];
const LIST_PAGE = 50;

type Entity = Record<string, unknown>;

function isEntity(value: unknown): value is Entity {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isEntity(value) ? value[key] : undefined;
}

/** A list field, which Linear windows as `{ page, items }` for some lists. */
function entities(value: unknown): Array<Entity> {
  const list = Array.isArray(value) ? value : field(value, "items");
  return Array.isArray(list) ? list.filter(isEntity) : [];
}

function entityName(value: unknown) {
  const name = field(value, "name");
  return typeof name === "string" ? name : null;
}

/** The issue a `RetrieveEntities` answer holds, or null for no such (or a trashed) issue. */
export function retrievedIssue(answer: Record<string, unknown>) {
  const [issue] = entities(answer.entities);
  return issue && issue.trashed !== true ? issue : null;
}

/**
 * The issues a batched `RetrieveEntities` answer holds, by the key each was asked for. Linear
 * answers a moved issue under its new key; `unmatched` lists those, to ask for one at a time.
 */
export function retrievedIssues(answer: Record<string, unknown>, ids: ReadonlyArray<string>) {
  const byKey = new Map<string, Entity>();
  let unmatched = false;
  for (const issue of entities(answer.entities)) {
    const key = issue.identifier;
    if (typeof key === "string" && ids.includes(key)) {
      if (issue.trashed !== true) byKey.set(key, issue);
    } else unmatched = true;
  }
  return { byKey, unmatched: unmatched ? ids.filter((id) => !byKey.has(id)) : [] };
}

/** A team's statuses in Linear's workflow order, as the issue card's status menu lists them. */
export function teamStatuses(answer: Record<string, unknown>) {
  const [team] = entities(answer.entities);
  return entities(team?.issueStates)
    .map((state) => ({
      name: String(state.name ?? ""),
      type: String(state.stateType ?? ""),
      position: Number(state.position ?? 0),
    }))
    .toSorted(
      (a, b) =>
        STATUS_TYPE_ORDER.indexOf(a.type) - STATUS_TYPE_ORDER.indexOf(b.type) ||
        a.position - b.position,
    )
    .map(({ name, type }) => ({ name, type }));
}

/** A few words on why Linear couldn't be read, for the hover card. */
function linearUnreachableReason(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/connector_connection_unavailable/.test(message)) return "Linear isn't connected (401)";
  const status = /answered (\d{3})/.exec(message)?.[1];
  if (status === "401" || status === "403") return `Linear refused access (${status})`;
  if (status) return `Linear answered ${status}`;
  if (/headersHelper/.test(message)) return "No connectors credential";
  if (/not configured/.test(message)) return "Linear isn't configured";
  if (/fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|network/i.test(message)) return "Network error";
  return message.slice(0, 80);
}

export function toLinearIssue(issue: Entity, id: string, workspaceSlug: string) {
  const priority = typeof issue.priority === "string" ? issue.priority : null;
  const description = typeof issue.description === "string" ? issue.description : "";
  const fallbackUrl = workspaceSlug
    ? `https://linear.app/${workspaceSlug}/issue/${id}`
    : `https://linear.app/issue/${id}`;
  return {
    id: String(issue.id),
    title: String(issue.title ?? ""),
    url: String(issue.url ?? fallbackUrl),
    status: String(issue.status ?? ""),
    statusType: String(issue.statusType ?? ""),
    project: entityName(issue.project),
    milestone: entityName(issue.projectMilestone),
    assignee: entityName(issue.assignee),
    priority: priority && priority !== "No priority" ? priority : null,
    labels: entities(issue.labels)
      .map(entityName)
      .filter((name) => name !== null)
      .slice(0, 6),
    description: description.trim() ? description.trim().slice(0, 400) : null,
    branch: typeof issue.gitBranchName === "string" ? issue.gitBranchName : null,
    pullRequests: [
      ...new Set(
        [...entities(issue.pullRequests), ...entities(issue.attachments)]
          .map((link) => String(link.url ?? ""))
          .filter((url) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/.test(url)),
      ),
    ].slice(0, 6),
  } satisfies LinearIssue;
}

/** One of my issues, as the composer's autocomplete or (with `board`) the board shows it. */
export interface MineIssue {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  readonly statusType: string;
  readonly project?: string | null;
  readonly branch?: string | null;
  readonly updatedAt?: string;
  readonly doneAt?: string | null;
}

export function toMineIssue(issue: Entity, board: boolean): MineIssue {
  const doneAt = issue.completedAt ?? issue.canceledAt;
  return {
    id: String(issue.identifier ?? issue.id),
    title: String(issue.title ?? ""),
    url: String(issue.url ?? ""),
    status: String(issue.status ?? ""),
    statusType: String(issue.statusType ?? ""),
    ...(board
      ? {
          project: entityName(issue.project),
          branch: typeof issue.gitBranchName === "string" ? issue.gitBranchName : null,
          updatedAt: String(issue.updatedAt ?? ""),
          doneAt: typeof doneAt === "string" ? doneAt : null,
        }
      : {}),
  };
}

/** Up to 10 issues in one Linear call, by key; keys missing from the answer are no issue. */
async function retrieveIssues(ids: ReadonlyArray<string>) {
  const workspaceSlug = readForkConfig().linear.workspaceSlug;
  const call = await openConnectorSession("linear");
  const retrieve = (keys: ReadonlyArray<string>) =>
    call.structured("RetrieveEntities", {
      entities: keys.map((id) => ({ type: "Issue", id })),
      selectByType: { Issue: ISSUE_SELECTION },
    });
  const { byKey, unmatched } = retrievedIssues(await retrieve(ids), ids);
  for (const id of unmatched) {
    const issue = retrievedIssue(await retrieve([id]));
    if (issue) byKey.set(id, issue);
  }
  return new Map([...byKey].map(([id, issue]) => [id, toLinearIssue(issue, id, workspaceSlug)]));
}

function readSavedIssues() {
  try {
    return parseSavedIssues(JSON.parse(NodeFS.readFileSync(CACHE_FILE, "utf8")), isSavedIssue);
  } catch {
    return [];
  }
}

export function forkLinearIssuesPlugin(): Plugin {
  let saving = false;
  const save = () => {
    saving = false;
    const temp = `${CACHE_FILE}.${process.pid}.tmp`;
    void NodeFSP.mkdir(NodePath.dirname(CACHE_FILE), { recursive: true, mode: 0o700 })
      .then(() =>
        NodeFSP.writeFile(temp, JSON.stringify({ issues: cache.saved() }), { mode: 0o600 }),
      )
      .then(() => NodeFSP.rename(temp, CACHE_FILE))
      .catch(() => undefined);
  };
  const cache = createLinearIssueCache<LinearIssue>({
    retrieve: retrieveIssues,
    unreachableReason: linearUnreachableReason,
    known: readSavedIssues(),
    onRead: (error) => reportIntegration("Linear", error),
    onChange: () => {
      if (saving) return;
      saving = true;
      setTimeout(save, SAVE_DELAY_MS);
    },
  });
  const readIssues = async (ids: ReadonlyArray<string>) => {
    if (ids.length === 0) return { issues: {} };
    if (!connectorsConfigured()) {
      const reason = linearUnreachableReason("Linear is not configured");
      return { issues: {}, unreachable: Object.fromEntries(ids.map((id) => [id, reason])) };
    }
    return cache.read(ids);
  };
  const statuses = new Map<string, Promise<unknown>>();
  // My open issues, for the composer's issue-key autocomplete; with `?board`, also the ones done
  // in the last week, with what the board shows.
  const mine = new Map<"composer" | "board", { at: number; read: Promise<unknown> }>();
  const readMine = (scope: "composer" | "board") => {
    if (!connectorsConfigured()) return Promise.resolve({ issues: [] });
    const cached = mine.get(scope);
    if (cached && Date.now() - cached.at < MINE_FRESH_MS) return cached.read;
    const board = scope === "board";
    const cap = board ? 250 : 100;
    const open = { statusType: { $not: DONE_TYPES } };
    const recentlyDone = `-P${BOARD_DONE_DAYS}D`;
    const filter = {
      assignee: { $is: "current" },
      ...(board
        ? {
            $or: [
              open,
              { completedAt: { $after: recentlyDone } },
              { canceledAt: { $after: recentlyDone } },
            ],
          }
        : open),
    };
    const read = openConnectorSession("linear").then(async (call) => {
      const issues: Array<MineIssue> = [];
      // ListIssues returns at most 50 per page.
      for (let skip = 0; skip < cap; skip += LIST_PAGE) {
        const page = entities(
          (
            await call.structured("ListIssues", {
              view: { type: "All" },
              filter,
              orderBy: "updatedAt",
              limit: LIST_PAGE,
              skip,
              select: MINE_SELECTION,
            })
          ).issues,
        );
        issues.push(...page.map((issue) => toMineIssue(issue, board)));
        if (page.length < LIST_PAGE) break;
      }
      return { issues };
    });
    mine.set(scope, { at: Date.now(), read });
    read.catch(() => mine.delete(scope));
    return read;
  };
  const act = async (id: string, body: { action?: string; status?: string }) => {
    if (body.action !== "assign-me" && !(body.action === "status" && body.status)) {
      throw new Error("Unknown action");
    }
    const call = await openConnectorSession("linear");
    const issue = retrievedIssue(
      await call.structured("RetrieveEntities", {
        entities: [{ type: "Issue", id }],
        selectByType: {
          Issue: {
            identifier: true,
            team: { select: { issueStates: { select: { id: true, name: true } } } },
          },
        },
      }),
    );
    if (!issue) throw new Error(`No issue ${id}`);
    if (body.action === "assign-me") {
      const userId = field((await call.structured("GetCurrentUser", {})).user, "id");
      if (typeof userId !== "string") throw new Error("Linear didn't say who you are");
      await call.structured("UpdateIssue", { issue: { id: issue.id }, assignee: { id: userId } });
    } else {
      const state = entities(field(issue.team, "issueStates")).find(
        (candidate) => candidate.name === body.status,
      );
      if (!state) throw new Error(`No status "${body.status}" in ${id}'s team`);
      await call.structured("UpdateIssue", { issue: { id: issue.id }, state: { id: state.id } });
    }
    cache.forget(id);
  };
  const send = (response: import("node:http").ServerResponse, body: unknown, code = 200) => {
    response.statusCode = code;
    response.setHeader("content-type", "application/json");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(body));
  };
  return {
    name: "t3code-fork:linear-issues",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(MINE_ROUTE, (request, response) => {
        const board = new URL(request.url ?? "/", "http://local").searchParams.has("board");
        void readMine(board ? "board" : "composer")
          .then((answer) => send(response, answer))
          .catch(() => send(response, { error: "Unavailable" }, 502));
      });
      server.middlewares.use(STATUSES_ROUTE, (request, response) => {
        const team = new URL(request.url ?? "/", "http://local").searchParams.get("team") ?? "";
        if (!/^[A-Z][A-Z0-9]{1,9}$/.test(team)) return send(response, { error: "Bad team" }, 400);
        if (!connectorsConfigured()) return send(response, { statuses: [] });
        let read = statuses.get(team);
        if (!read) {
          read = openConnectorSession("linear").then(async (call) =>
            teamStatuses(
              await call.structured("RetrieveEntities", {
                entities: [{ type: "Team", id: team }],
                selectByType: {
                  Team: {
                    issueStates: { select: { name: true, stateType: true, position: true } },
                  },
                },
              }),
            ),
          );
          statuses.set(team, read);
          read.catch(() => statuses.delete(team));
        }
        void read
          .then((list) => send(response, { statuses: list }))
          .catch(() => send(response, { error: "Unavailable" }, 502));
      });
      server.middlewares.use(ACTION_ROUTE, (request, response) => {
        const id = new URL(request.url ?? "/", "http://local").searchParams.get("id") ?? "";
        // A custom header forces a CORS preflight, so other sites can't change issues.
        if (request.method !== "POST" || request.headers["x-fork-action"] !== "1") {
          return send(response, { error: "POST with x-fork-action only" }, 405);
        }
        if (!ISSUE_KEY.test(id)) return send(response, { error: "Bad issue key" }, 400);
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
        });
        request.on("end", () => {
          let body: { action?: string; status?: string } = {};
          try {
            body = JSON.parse(raw || "{}");
          } catch {
            return send(response, { error: "Bad JSON" }, 400);
          }
          void act(id, body)
            .then(() => send(response, { ok: true }))
            .catch((error: unknown) =>
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                502,
              ),
            );
        });
      });
      server.middlewares.use(ROUTE, (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const ids = [
          ...new Set((query.get("ids") ?? "").split(",").filter((id) => ISSUE_KEY.test(id))),
        ].slice(0, 100);
        void readIssues(ids).then((answer) => {
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(answer));
        });
      });
    },
  };
}
