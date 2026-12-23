// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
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
import { forkFeatureRuns } from "./forkFeatures";
import {
  entities,
  isEntity,
  linearIssueKeyQuery,
  rankLinearIssues,
  rankLinearProjects,
  toLinearMentionIssue,
  toLinearProject,
  type LinearMentionIssue,
  type LinearProject,
  type MineProject,
  type MyLinearIssues,
} from "./linearMentionsModel";

// Fork-only: Linear projects and issues for the composer's @ menu, mine first. Mine and the
// workspace's projects are kept on disk, served at once and refreshed behind; the rest of the
// workspace's issues come from Linear's search, asked once per query.
const ROUTE = "/__fork/linear-mentions.json";
const CACHE_FILE = NodePath.join(
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots"),
  "cache",
  "linear-mentions.json",
);
const MINE_FRESH_MS = 10 * 60_000;
const ISSUES_FRESH_MS = 5 * 60_000;
const WORKSPACE_FRESH_MS = 6 * 60 * 60_000;
const SEARCH_FRESH_MS = 10 * 60_000;
const SEARCHES_KEPT = 100;
/** How long a failed read or search waits before Linear is asked again. */
const RETRY_MS = 60_000;
const LIST_PAGE = 50;
const PARALLEL = 6;
const ASSIGNED_CAP = 100;
const PROJECT_ISSUES_CAP = 150;
const PROJECTS_READ = 10;
const OPEN = { statusType: { $not: ["completed", "canceled", "duplicate"] } };
const PROJECT_SELECTION = {
  name: true,
  identifier: true,
  url: true,
  updatedAt: true,
  status: true,
  statusType: true,
};
const ISSUE_SELECTION = {
  identifier: true,
  title: true,
  url: true,
  status: true,
  statusType: true,
  project: true,
  updatedAt: true,
};

interface Cache {
  readonly mineAt: number;
  readonly workspaceAt: number;
  readonly issuesAt: number;
  readonly mine: ReadonlyArray<MineProject>;
  readonly workspace: ReadonlyArray<LinearProject>;
  readonly issues: MyLinearIssues;
}

/** The part of a connector session these reads use. */
interface Call {
  readonly structured: (
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

async function readMineProjects(call: Call): Promise<Cache["mine"]> {
  const involved = (filter: Record<string, unknown>) =>
    call.structured("ListProjects", {
      view: { type: "All" },
      filter,
      orderBy: "updatedAt",
      limit: LIST_PAGE,
      select: PROJECT_SELECTION,
    });
  const assignedProjects = async () => {
    const ids: Array<unknown> = [];
    for (let skip = 0; skip < ASSIGNED_CAP; skip += LIST_PAGE) {
      const page = entities(
        (
          await call.structured("ListIssues", {
            view: { type: "All" },
            filter: { assignee: { $is: "current" }, ...OPEN },
            orderBy: "updatedAt",
            limit: LIST_PAGE,
            skip,
            select: { identifier: true, project: true },
          })
        ).issues,
      );
      ids.push(...page.map((issue) => (isEntity(issue.project) ? issue.project.id : null)));
      if (page.length < LIST_PAGE) break;
    }
    return ids;
  };
  const [led, memberOf, issueProjects] = await Promise.all([
    involved({ lead: { $is: "current" } }),
    involved({ members: { $contains: "current" } }),
    assignedProjects(),
  ]);
  const openIssues = new Map<string, number>();
  for (const id of issueProjects) {
    if (typeof id === "string") openIssues.set(id, (openIssues.get(id) ?? 0) + 1);
  }
  const mine = new Map<string, MineProject>();
  // A project I lead and belong to counts as led.
  for (const [answer, role] of [
    [memberOf, "member"],
    [led, "lead"],
  ] as const) {
    for (const entity of entities(answer.projects)) {
      const project = toLinearProject(entity);
      if (project) {
        mine.set(project.id, {
          ...project,
          reason: { role, openIssues: openIssues.get(project.id) ?? 0 },
        });
      }
    }
  }
  const viaIssues = [...openIssues.keys()].filter((id) => !mine.has(id));
  if (viaIssues.length > 0) {
    const answer = await call.structured("RetrieveEntities", {
      entities: viaIssues.map((id) => ({ type: "Project", id })),
      selectByType: { Project: PROJECT_SELECTION },
    });
    for (const entity of entities(answer.entities)) {
      const project = entity.trashed === true ? null : toLinearProject(entity);
      if (project) {
        mine.set(project.id, {
          ...project,
          reason: { role: null, openIssues: openIssues.get(project.id) ?? 0 },
        });
      }
    }
  }
  return [...mine.values()];
}

async function readWorkspaceProjects(call: Call): Promise<Cache["workspace"]> {
  const page = (skip: number) =>
    call.structured("ListProjects", {
      view: { type: "All" },
      orderBy: "updatedAt",
      limit: LIST_PAGE,
      skip,
      select: PROJECT_SELECTION,
    });
  const first = await page(0);
  const total = typeof first.totalCount === "number" ? first.totalCount : LIST_PAGE;
  const pages: Array<Array<Record<string, unknown>>> = [entities(first.projects)];
  const skips: Array<number> = [];
  for (let skip = LIST_PAGE; skip < total; skip += LIST_PAGE) skips.push(skip);
  const worker = async () => {
    for (let skip = skips.shift(); skip !== undefined; skip = skips.shift()) {
      pages[skip / LIST_PAGE] = entities((await page(skip)).projects);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  // Pages read while projects move can repeat one; the first (most recent) copy wins.
  const byId = new Map<string, LinearProject>();
  for (const entity of pages.flat()) {
    const project = toLinearProject(entity);
    if (project && !byId.has(project.id)) byId.set(project.id, project);
  }
  return [...byId.values()];
}

/** Open issues, most recently updated first, up to `cap`. */
async function listOpenIssues(
  call: Call,
  view: Record<string, unknown>,
  filter: object,
  cap: number,
) {
  const workspaceSlug = readForkConfig().linear.workspaceSlug;
  const issues: Array<LinearMentionIssue> = [];
  for (let skip = 0; skip < cap; skip += LIST_PAGE) {
    const page = entities(
      (
        await call.structured("ListIssues", {
          view,
          filter: { ...filter, ...OPEN },
          orderBy: "updatedAt",
          limit: LIST_PAGE,
          skip,
          select: ISSUE_SELECTION,
        })
      ).issues,
    );
    for (const entity of page) {
      const issue = toLinearMentionIssue(entity, workspaceSlug);
      if (issue) issues.push(issue);
    }
    if (page.length < LIST_PAGE) break;
  }
  return issues;
}

async function readMyIssues(call: Call, projects: Cache["mine"]): Promise<MyLinearIssues> {
  const involved = projects
    .filter((project) => project.reason.role !== null)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, PROJECTS_READ);
  const [assigned, ...perProject] = await Promise.all([
    listOpenIssues(call, { type: "All" }, { assignee: { $is: "current" } }, ASSIGNED_CAP),
    ...involved.map((project) =>
      listOpenIssues(call, { type: "Project", projectId: project.id }, {}, PROJECT_ISSUES_CAP),
    ),
  ]);
  return {
    assigned,
    inMyProjects: perProject.flat().toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}

async function searchIssues(query: string) {
  const call = await openConnectorSession("linear");
  const answer = await call.structured("SearchEntities", {
    queries: [query],
    entityType: "Issue",
  });
  const workspaceSlug = readForkConfig().linear.workspaceSlug;
  return entities(answer.results).flatMap((entity) => {
    const issue = toLinearMentionIssue(entity, workspaceSlug);
    return issue ? [issue] : [];
  });
}

function parseCache(text: string): Cache | null {
  const saved = JSON.parse(text) as Partial<Cache>;
  if (!Array.isArray(saved.mine) || !Array.isArray(saved.workspace)) return null;
  const issues = isEntity(saved.issues) ? saved.issues : null;
  return {
    mineAt: Number(saved.mineAt) || 0,
    workspaceAt: Number(saved.workspaceAt) || 0,
    issuesAt: Number(saved.issuesAt) || 0,
    mine: saved.mine,
    workspace: saved.workspace,
    issues: {
      assigned: Array.isArray(issues?.assigned) ? issues.assigned : [],
      inMyProjects: Array.isArray(issues?.inMyProjects) ? issues.inMyProjects : [],
    },
  };
}

export function forkLinearMentionsPlugin(): Plugin {
  let cache: Cache = {
    mineAt: 0,
    workspaceAt: 0,
    issuesAt: 0,
    mine: [],
    workspace: [],
    issues: { assigned: [], inMyProjects: [] },
  };
  let loaded: Promise<void> | null = null;
  let mineRead: Promise<void> | null = null;
  let issuesRead: Promise<void> | null = null;
  let workspaceRead: Promise<void> | null = null;
  const searches = new Map<
    string,
    { at: number; hits: ReadonlyArray<LinearMentionIssue>; failed: boolean }
  >();
  const searching = new Map<string, Promise<void>>();
  const failedAt = { mine: 0, issues: 0, workspace: 0 };
  let saving: Promise<void> = Promise.resolve();
  const load = () =>
    (loaded ??= NodeFSP.readFile(CACHE_FILE, "utf8")
      .then((text) => {
        cache = parseCache(text) ?? cache;
      })
      .catch(() => undefined));
  // Reads finishing together save one after another, so none renames another's temp file.
  const save = () =>
    (saving = saving
      .catch(() => undefined)
      .then(async () => {
        await NodeFSP.mkdir(NodePath.dirname(CACHE_FILE), { recursive: true, mode: 0o700 });
        const temp = `${CACHE_FILE}.${process.pid}.tmp`;
        await NodeFSP.writeFile(temp, JSON.stringify(cache), { mode: 0o600 });
        await NodeFSP.rename(temp, CACHE_FILE);
      }));
  const track = (name: keyof typeof failedAt, read: Promise<void>, done: () => void) =>
    read
      .then(() => {
        reportIntegration("Linear", null);
        return save().catch(() => undefined);
      })
      .catch((error: unknown) => {
        failedAt[name] = Date.now();
        reportIntegration("Linear", error);
      })
      .finally(done);
  const due = (name: keyof typeof failedAt, at: number, freshMs: number, now: number) =>
    now - at > freshMs && now - failedAt[name] > RETRY_MS;
  const refresh = () => {
    const now = Date.now();
    if (!mineRead && due("mine", cache.mineAt, MINE_FRESH_MS, now)) {
      mineRead = track(
        "mine",
        openConnectorSession("linear")
          .then(readMineProjects)
          .then((mine) => {
            cache = { ...cache, mine, mineAt: Date.now() };
          }),
        () => {
          mineRead = null;
        },
      );
    }
    // The issues in my projects wait for the projects I'm in.
    if (!issuesRead && (due("issues", cache.issuesAt, ISSUES_FRESH_MS, now) || mineRead)) {
      issuesRead = track(
        "issues",
        (mineRead ?? Promise.resolve())
          .then(() => openConnectorSession("linear"))
          .then((call) => readMyIssues(call, cache.mine))
          .then((issues) => {
            cache = { ...cache, issues, issuesAt: Date.now() };
          }),
        () => {
          issuesRead = null;
        },
      );
    }
    if (!workspaceRead && due("workspace", cache.workspaceAt, WORKSPACE_FRESH_MS, now)) {
      workspaceRead = track(
        "workspace",
        openConnectorSession("linear")
          .then(readWorkspaceProjects)
          .then((workspace) => {
            cache = { ...cache, workspace, workspaceAt: Date.now() };
          }),
        () => {
          workspaceRead = null;
        },
      );
    }
  };
  const remember = (key: string, hits: ReadonlyArray<LinearMentionIssue>, failed: boolean) => {
    searches.delete(key);
    searches.set(key, { at: Date.now(), hits, failed });
    for (const old of searches.keys()) {
      if (searches.size <= SEARCHES_KEPT) break;
      searches.delete(old);
    }
  };
  /** Linear's search hits for `query`, or null while it's being asked. */
  const searchHits = (query: string) => {
    const key = query.toLowerCase();
    const found = searches.get(key);
    if (found && Date.now() - found.at < (found.failed ? RETRY_MS : SEARCH_FRESH_MS)) {
      return found.hits;
    }
    if (!searching.has(key)) {
      searching.set(
        key,
        searchIssues(query)
          .then((hits) => remember(key, hits, false))
          .catch((error: unknown) => {
            // A failed search answers with no hits for a while, so the menu stops waiting on it.
            remember(key, found?.hits ?? [], true);
            reportIntegration("Linear", error);
          })
          .finally(() => searching.delete(key)),
      );
    }
    return found?.hits ?? null;
  };
  const answer = async (rawQuery: string) => {
    if (!connectorsConfigured() || !(await forkFeatureRuns("composerLinearMentions"))) {
      return { projects: [], issues: [], complete: true, searching: false };
    }
    const query = rawQuery.trim();
    await load();
    refresh();
    // The first read ever waits for mine, which take a few seconds; the workspace follows.
    if (cache.mineAt === 0 && mineRead) await mineRead;
    if (cache.issuesAt === 0 && issuesRead) await issuesRead;
    const keyQuery = linearIssueKeyQuery(query);
    const needsSearch =
      query.length >= 2 &&
      (keyQuery === null ||
        ![...cache.issues.assigned, ...cache.issues.inMyProjects].some(
          (issue) => issue.key === keyQuery,
        ));
    const hits = needsSearch ? searchHits(query) : [];
    return {
      projects: rankLinearProjects(cache, query),
      issues: rankLinearIssues(cache.issues, hits ?? [], query),
      complete: cache.workspaceAt > 0,
      searching: hits === null,
    };
  };
  return {
    name: "t3code-fork:linear-mentions",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams.get("q") ?? "";
        void answer(query.slice(0, 100))
          .then((body) => {
            response.setHeader("content-type", "application/json");
            response.setHeader("cache-control", "no-store");
            response.end(JSON.stringify(body));
          })
          .catch(() => {
            response.statusCode = 502;
            response.end();
          });
      });
    },
  };
}
