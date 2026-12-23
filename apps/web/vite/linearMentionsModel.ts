// Fork-only: what the composer's @ menu offers from Linear, ranked. Pure, so it's tested alone;
// `forkLinearMentions.ts` reads Linear and serves it.

export const LINEAR_PROJECT_CONTEXT_KIND = "linear-project";
export const LINEAR_ISSUE_CONTEXT_KIND = "linear-issue";

/** Chips for these kinds carry all they need in their text, so they survive a recall. */
export function isLinearMentionKind(kind: string) {
  return kind === LINEAR_PROJECT_CONTEXT_KIND || kind === LINEAR_ISSUE_CONTEXT_KIND;
}

export interface LinearProject {
  readonly id: string;
  readonly name: string;
  /** The URL's last segment, e.g. `billing-revamp-0a1b2c3d4e5f`; Linear opens a project by it. */
  readonly slug: string;
  readonly url: string;
  readonly identifier: string;
  readonly status: string;
  readonly statusType: string;
  readonly updatedAt: string;
}

/** Why a project counts as mine: I lead it, I'm a member, or my open issues are in it. */
export interface MineReason {
  readonly role: "lead" | "member" | null;
  readonly openIssues: number;
}

export type MineProject = LinearProject & { readonly reason: MineReason };
export type LinearProjectMatch = LinearProject & { readonly mine: MineReason | null };

export interface LinearMentionIssue {
  /** The issue key, e.g. `ENG-42`. */
  readonly key: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  /** Empty for search hits: Linear's search doesn't say, and the chip reads it on its own. */
  readonly statusType: string;
  readonly project: string | null;
  readonly updatedAt: string;
}

/** Assigned to me, in a project I lead or belong to, or from the rest of the workspace. */
export type LinearIssueTier = "assigned" | "project" | "workspace";
export type LinearIssueMatch = LinearMentionIssue & { readonly tier: LinearIssueTier };

export interface MyLinearIssues {
  readonly assigned: ReadonlyArray<LinearMentionIssue>;
  readonly inMyProjects: ReadonlyArray<LinearMentionIssue>;
}

type Entity = Record<string, unknown>;

const RESULT_LIMIT = 8;
const EMPTY_QUERY_LIMIT = 5;
const DONE_TYPES: Record<string, true> = { completed: true, canceled: true };
const ISSUE_KEY = /^[a-z][a-z0-9]{1,9}-\d{1,6}$/i;
const TIER_ORDER: Record<LinearIssueTier, number> = { assigned: 0, project: 1, workspace: 2 };

export function isEntity(value: unknown): value is Entity {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A list field, which Linear windows as `{ items }` for some lists. */
export function entities(value: unknown): Array<Entity> {
  const list = Array.isArray(value) ? value : isEntity(value) ? value.items : undefined;
  return Array.isArray(list) ? list.filter(isEntity) : [];
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function nameOf(value: unknown) {
  return isEntity(value) && typeof value.name === "string" ? value.name : null;
}

export function toLinearProject(project: Entity): LinearProject | null {
  const url = text(project.url);
  const slug = /\/project\/([a-z0-9-]+)\/?$/i.exec(url)?.[1]?.toLowerCase() ?? "";
  if (typeof project.id !== "string" || typeof project.name !== "string" || !slug) return null;
  return {
    id: project.id,
    name: project.name,
    slug,
    url,
    identifier: text(project.identifier),
    status: nameOf(project.status) ?? "",
    statusType: text(project.statusType),
    updatedAt: text(project.updatedAt),
  };
}

/** An issue from ListIssues or SearchEntities; the URL is built when the answer has none. */
export function toLinearMentionIssue(issue: Entity, workspaceSlug: string) {
  const key = text(issue.identifier);
  if (!ISSUE_KEY.test(key) || issue.trashed === true) return null;
  const status = isEntity(issue.status) ? nameOf(issue.status) : text(issue.status);
  return {
    key,
    title: text(issue.title),
    url:
      text(issue.url) ||
      `https://linear.app/${workspaceSlug ? `${workspaceSlug}/` : ""}issue/${key}`,
    status: status ?? "",
    statusType: text(issue.statusType),
    project: nameOf(issue.project),
    updatedAt: text(issue.updatedAt),
  } satisfies LinearMentionIssue;
}

function fold(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** 0 for a name starting with the query, 1 for a word in it, 2 anywhere, 3 ignoring spaces. */
function matchScore(name: string, query: string) {
  const folded = fold(name);
  if (folded.startsWith(query)) return 0;
  const at = folded.indexOf(query);
  if (at > 0 && /[^\p{L}\p{N}]/u.test(folded[at - 1]!)) return 1;
  if (at > 0) return 2;
  return folded.replace(/[^\p{L}\p{N}]+/gu, "").includes(query.replace(/[^\p{L}\p{N}]+/gu, ""))
    ? 3
    : null;
}

/** 0 for projects I lead, 1 for the rest of mine, 2 for the workspace's. */
function projectTier(project: LinearProjectMatch) {
  if (project.mine === null) return 2;
  return project.mine.role === "lead" ? 0 : 1;
}

/**
 * Projects whose name holds `query`: those I lead, then the rest of mine, then the workspace's.
 * Within each, better name matches first, then the most recently updated; in the workspace,
 * open projects come before finished ones. An empty query lists only mine.
 */
export function rankLinearProjects(
  projects: {
    readonly mine: ReadonlyArray<MineProject>;
    readonly workspace: ReadonlyArray<LinearProject>;
  },
  rawQuery: string,
): Array<LinearProjectMatch> {
  const query = fold(rawQuery.trim());
  const mineIds = new Set(projects.mine.map((project) => project.id));
  const candidates: Array<LinearProjectMatch> = [
    ...projects.mine.map(({ reason, ...project }) => ({ ...project, mine: reason })),
    ...(query
      ? projects.workspace
          .filter((project) => !mineIds.has(project.id))
          .map((project) => ({ ...project, mine: null }))
      : []),
  ];
  return candidates
    .flatMap((project) => {
      const score = query ? matchScore(project.name, query) : 0;
      return score === null ? [] : [{ project, score }];
    })
    .toSorted(
      (a, b) =>
        projectTier(a.project) - projectTier(b.project) ||
        a.score - b.score ||
        (a.project.mine === null
          ? Number(DONE_TYPES[a.project.statusType] === true) -
            Number(DONE_TYPES[b.project.statusType] === true)
          : 0) ||
        b.project.updatedAt.localeCompare(a.project.updatedAt),
    )
    .slice(0, query ? RESULT_LIMIT : EMPTY_QUERY_LIMIT)
    .map(({ project }) => project);
}

/** -1 for the exact key, 0 for a key or key-number prefix, else how well the title matches. */
function issueScore(issue: LinearMentionIssue, query: string) {
  const key = issue.key.toLowerCase();
  if (key === query) return -1;
  if (key.startsWith(query) || key.slice(key.indexOf("-") + 1).startsWith(query)) return 0;
  const score = matchScore(issue.title, query);
  if (score !== null) return score + 1;
  // Every word somewhere, as in "bundles role".
  const title = fold(issue.title);
  const words = query.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length > 1 && words.every((word) => title.includes(word)) ? 5 : null;
}

/** A typed key Linear should be asked about even when none of my issues has it. */
export function linearIssueKeyQuery(rawQuery: string) {
  const query = rawQuery.trim();
  return ISSUE_KEY.test(query) ? query.toUpperCase() : null;
}

/**
 * Issues whose key or title holds `query`. An exact key comes first; then issues assigned to me,
 * then those in projects I lead or belong to, then Linear's search hits for the rest of the
 * workspace. Within mine, better matches first, then the most recently updated; search hits keep
 * Linear's relevance order behind better matches. An empty query lists only mine.
 */
export function rankLinearIssues(
  mine: MyLinearIssues,
  searchHits: ReadonlyArray<LinearMentionIssue>,
  rawQuery: string,
): Array<LinearIssueMatch> {
  const query = fold(rawQuery.trim());
  const seen = new Set<string>();
  const candidates: Array<LinearIssueMatch> = [];
  const add = (issues: ReadonlyArray<LinearMentionIssue>, tier: LinearIssueTier) => {
    for (const issue of issues) {
      if (seen.has(issue.key)) continue;
      seen.add(issue.key);
      candidates.push({ ...issue, tier });
    }
  };
  add(mine.assigned, "assigned");
  add(mine.inMyProjects, "project");
  if (query) add(searchHits, "workspace");
  return candidates
    .flatMap((issue) => {
      const score = query ? issueScore(issue, query) : 0;
      return score === null ? [] : [{ issue, score }];
    })
    .toSorted(
      (a, b) =>
        Number(a.score !== -1) - Number(b.score !== -1) ||
        TIER_ORDER[a.issue.tier] - TIER_ORDER[b.issue.tier] ||
        a.score - b.score ||
        (a.issue.tier === "workspace" ? 0 : b.issue.updatedAt.localeCompare(a.issue.updatedAt)),
    )
    .slice(0, query ? RESULT_LIMIT : EMPTY_QUERY_LIMIT)
    .map(({ issue }) => issue);
}
