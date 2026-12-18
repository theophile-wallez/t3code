import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import type { SlackPullRequestPost } from "./useSlackPullRequestPosts";

export type MyPullRequestGroup =
  | { readonly kind: "single"; readonly key: string; readonly entry: EnvironmentPullRequestEntry }
  | {
      readonly kind: "stack";
      readonly key: string;
      /** Top of the stack first, the layer on the trunk last. */
      readonly layers: ReadonlyArray<EnvironmentPullRequestEntry>;
      readonly base: string;
    };

/** When `owners` is empty, every repository matches; otherwise only repositories under those orgs. */
export function isOwnedRepository(repository: string, owners: ReadonlyArray<string> = []): boolean {
  if (owners.length === 0) return true;
  const lower = repository.toLowerCase();
  return owners.some((owner) => lower.startsWith(`${owner.toLowerCase()}/`));
}

/**
 * Chains open PRs whose base is another listed PR's head (a branch train), plus any the host
 * reports in one native stack. Groups are ordered by their most recent update.
 */
export function groupMyPullRequests(
  entries: ReadonlyArray<EnvironmentPullRequestEntry>,
): ReadonlyArray<MyPullRequestGroup> {
  const repoOf = (entry: EnvironmentPullRequestEntry) => entry.repository.toLowerCase();
  const keyOf = (entry: EnvironmentPullRequestEntry) => `${repoOf(entry)}#${entry.number}`;
  const byHead = new Map<string, EnvironmentPullRequestEntry>();
  for (const entry of entries) byHead.set(`${repoOf(entry)} ${entry.headBranch}`, entry);

  const parentKey = new Map<string, string>();
  const find = (key: string): string => {
    const parent = parentKey.get(key) ?? key;
    if (parent === key) return key;
    const root = find(parent);
    parentKey.set(key, root);
    return root;
  };
  const union = (left: string, right: string) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parentKey.set(a, b);
  };

  const below = new Map<string, EnvironmentPullRequestEntry>();
  const nativeStacks = new Map<string, string>();
  for (const entry of entries) {
    const parent = byHead.get(`${repoOf(entry)} ${entry.baseBranch}`);
    if (parent !== undefined && parent !== entry) {
      below.set(keyOf(entry), parent);
      union(keyOf(entry), keyOf(parent));
    }
    if (entry.stack !== undefined) {
      const stackKey = `${repoOf(entry)}@${entry.stack.number}`;
      const held = nativeStacks.get(stackKey);
      if (held === undefined) nativeStacks.set(stackKey, keyOf(entry));
      else union(keyOf(entry), held);
    }
  }

  const components = new Map<string, Array<EnvironmentPullRequestEntry>>();
  for (const entry of entries) {
    const root = find(keyOf(entry));
    const members = components.get(root);
    if (members === undefined) components.set(root, [entry]);
    else members.push(entry);
  }

  const depthOf = (entry: EnvironmentPullRequestEntry): number => {
    let depth = 0;
    const seen = new Set<string>();
    for (let current = below.get(keyOf(entry)); current; current = below.get(keyOf(current))) {
      if (seen.has(keyOf(current))) break;
      seen.add(keyOf(current));
      depth += 1;
    }
    return depth;
  };
  const positionOf = (entry: EnvironmentPullRequestEntry) =>
    entry.stack?.position ?? depthOf(entry);

  const groups = [...components.values()].map((members): MyPullRequestGroup => {
    if (members.length === 1) {
      const entry = members[0]!;
      return { kind: "single", key: keyOf(entry), entry };
    }
    const allNative = members.every((member) => member.stack !== undefined);
    const layers = members.toSorted((left, right) =>
      allNative
        ? positionOf(right) - positionOf(left)
        : depthOf(right) - depthOf(left) || right.number - left.number,
    );
    const bottom = layers.at(-1)!;
    return {
      kind: "stack",
      key: `stack:${keyOf(bottom)}`,
      layers,
      base: bottom.stack?.base ?? bottom.baseBranch,
    };
  });

  const newestOf = (group: MyPullRequestGroup) =>
    group.kind === "single"
      ? group.entry.updatedAt
      : group.layers.reduce(
          (newest, layer) => (layer.updatedAt > newest ? layer.updatedAt : newest),
          "",
        );
  return groups.toSorted((left, right) => newestOf(right).localeCompare(newestOf(left)));
}

export const REVIEW_WAIT_WARNING_MS = 15 * 60 * 60 * 1000;

export function groupEntries(
  group: MyPullRequestGroup,
): ReadonlyArray<EnvironmentPullRequestEntry> {
  return group.kind === "single" ? [group.entry] : group.layers;
}

/**
 * Picks the PRs waiting on review: posted for review and not approved on GitHub yet, oldest post
 * first. A single PR moves out of `rest`; a stack stays whole there so its train still reads.
 * `postedAt` gives the epoch ms of a PR's post, or null when it was not posted.
 */
export function partitionInReview(
  groups: ReadonlyArray<MyPullRequestGroup>,
  postedAt: (entry: EnvironmentPullRequestEntry) => number | null,
) {
  const inReview: Array<{ readonly entry: EnvironmentPullRequestEntry; readonly since: number }> =
    [];
  const rest: Array<MyPullRequestGroup> = [];
  for (const group of groups) {
    let waiting = false;
    for (const entry of groupEntries(group)) {
      const since = postedAt(entry);
      if (since === null || entry.reviewDecision === "approved") continue;
      inReview.push({ entry, since });
      waiting = true;
    }
    if (group.kind === "stack" || !waiting) rest.push(group);
  }
  return {
    inReview: inReview.toSorted((left, right) => left.since - right.since),
    rest,
  };
}

/** "45m", "6h", "2d 3h". */
export function formatWaitDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

const APPROVAL_REACTIONS = new Set([
  "white_check_mark",
  "heavy_check_mark",
  "ballot_box_with_check",
]);

/** 👀 and check marks, which the In review row spells out as names once Slack says who. */
export function isNamedReviewReaction(reaction: SlackPullRequestPost["reactions"][number]) {
  const name = reaction.name.split("::")[0]!;
  return reaction.users !== undefined && (name === "eyes" || APPROVAL_REACTIONS.has(name));
}

/**
 * Reads who is on a posted PR from its Slack reactions: 👀 means someone is reviewing it, a check
 * mark that they are done. The poster's own reactions don't count.
 */
export function slackReviewers(post: SlackPullRequestPost) {
  const usersOf = (names: (name: string) => boolean) =>
    new Set(
      post.reactions
        .filter((reaction) => names(reaction.name.split("::")[0]!))
        .flatMap((reaction) => reaction.users ?? [])
        .filter((user) => user !== post.authorName),
    );
  const approved = usersOf((name) => APPROVAL_REACTIONS.has(name));
  const reviewing = [...usersOf((name) => name === "eyes")].filter((user) => !approved.has(user));
  return { reviewing, approved: [...approved] };
}

/** "Alex", "Alex, Sam", "Alex, Sam +2": first names keep a sidebar line short. */
export function formatPeople(names: ReadonlyArray<string>, shown = 2): string {
  const first = names.slice(0, shown).map((name) => name.split(" ")[0]!);
  return names.length > shown ? `${first.join(", ")} +${names.length - shown}` : first.join(", ");
}

const TITLE_PREFIX = /^(\w+(?:\([^)]*\))?!?):\s+(.+)$/;

/** Splits a conventional-commit title: "feat(groups): sort" gives "feat(groups)" and "sort". */
export function splitTitlePrefix(title: string): { prefix: string | null; rest: string } {
  const match = TITLE_PREFIX.exec(title);
  return match ? { prefix: match[1]!, rest: match[2]! } : { prefix: null, rest: title };
}

/** Consecutive layers sharing a title prefix, in stack order, so a run reads as one theme. */
export function prefixRuns(
  layers: ReadonlyArray<EnvironmentPullRequestEntry>,
): ReadonlyArray<{ prefix: string | null; entries: ReadonlyArray<EnvironmentPullRequestEntry> }> {
  const runs: Array<{ prefix: string | null; entries: Array<EnvironmentPullRequestEntry> }> = [];
  for (const entry of layers) {
    const { prefix } = splitTitlePrefix(entry.title);
    const last = runs.at(-1);
    if (last && prefix !== null && last.prefix === prefix) last.entries.push(entry);
    else runs.push({ prefix, entries: [entry] });
  }
  return runs;
}

const BRANCH_ISSUE = /(?:^|\/)([a-z][a-z0-9]{1,9})-(\d{1,6})(?=-|$)/i;
const TITLE_ISSUES = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g;

/** Linear keys a PR points at: the branch's first (Linear's own branch names), then the title's. */
export function linearIssueKeys(
  entry: Pick<EnvironmentPullRequestEntry, "headBranch" | "title">,
): ReadonlyArray<string> {
  const branch = BRANCH_ISSUE.exec(entry.headBranch);
  const keys = [
    ...(branch ? [`${branch[1]!.toUpperCase()}-${branch[2]}`] : []),
    ...[...entry.title.matchAll(TITLE_ISSUES)].map((match) => match[1]!),
  ];
  return [...new Set(keys)];
}

export type MyPullRequestListItem =
  | { readonly kind: "group"; readonly group: MyPullRequestGroup }
  | {
      readonly kind: "theme";
      readonly prefix: string;
      readonly entries: ReadonlyArray<EnvironmentPullRequestEntry>;
    };

/**
 * Gathers the lone PRs that share a title prefix into one theme, placed where its newest PR
 * was. Stacks keep their own order, so their layers are themed inside the stack instead.
 */
export function themeLonePullRequests(
  groups: ReadonlyArray<MyPullRequestGroup>,
): ReadonlyArray<MyPullRequestListItem> {
  const prefixCounts = new Map<string, number>();
  for (const group of groups) {
    if (group.kind !== "single") continue;
    const { prefix } = splitTitlePrefix(group.entry.title);
    if (prefix !== null) prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  const items: Array<MyPullRequestListItem> = [];
  const themes = new Map<string, Array<EnvironmentPullRequestEntry>>();
  for (const group of groups) {
    const prefix = group.kind === "single" ? splitTitlePrefix(group.entry.title).prefix : null;
    if (group.kind !== "single" || prefix === null || prefixCounts.get(prefix)! < 2) {
      items.push({ kind: "group", group });
      continue;
    }
    const held = themes.get(prefix);
    if (held) held.push(group.entry);
    else {
      const entries = [group.entry];
      themes.set(prefix, entries);
      items.push({ kind: "theme", prefix, entries });
    }
  }
  return items;
}
