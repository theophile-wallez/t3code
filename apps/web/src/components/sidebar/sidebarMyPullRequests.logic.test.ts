import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import {
  groupMyPullRequests,
  isOwnedRepository,
  linearIssueKeys,
  partitionInReview,
  prefixRuns,
  slackReviewers,
  themeLonePullRequests,
  type MyPullRequestGroup,
} from "./sidebarMyPullRequests.logic";

function pr(
  number: number,
  head: string,
  base: string,
  title = `feat(x): pr ${number}`,
  extra: Partial<EnvironmentPullRequestEntry> = {},
) {
  return {
    repository: "acme/app",
    number,
    headBranch: head,
    baseBranch: base,
    title,
    updatedAt: `2026-12-0${(number % 9) + 1}T00:00:00Z`,
    ...extra,
  } as EnvironmentPullRequestEntry;
}

const numbers = (group: MyPullRequestGroup) =>
  group.kind === "single" ? [group.entry.number] : group.layers.map((layer) => layer.number);

describe("isOwnedRepository", () => {
  it("matches every repository when no org filter is configured, and filters when set", () => {
    expect(isOwnedRepository("acme/app", [])).toBe(true);
    expect(isOwnedRepository("acme/app", ["acme"])).toBe(true);
    expect(isOwnedRepository("other/repo", ["acme"])).toBe(false);
    expect(isOwnedRepository("other/repo", ["acme", "other"])).toBe(true);
  });
});

describe("groupMyPullRequests", () => {
  it("chains a branch train top first and keeps a fork in the same stack", () => {
    const groups = groupMyPullRequests([
      pr(1, "a", "main"),
      pr(2, "b", "a"),
      pr(3, "c", "b"),
      pr(4, "d", "b"),
      pr(5, "lone", "main"),
    ]);
    const stack = groups.find((group) => group.kind === "stack")!;
    expect(numbers(stack).at(-1)).toBe(1);
    expect(numbers(stack).toSorted()).toEqual([1, 2, 3, 4]);
    expect(stack.kind === "stack" && stack.base).toBe("main");
    expect(groups.filter((group) => group.kind === "single").map(numbers)).toEqual([[5]]);
  });

  it("does not chain branches of the same name across repositories", () => {
    const groups = groupMyPullRequests([
      pr(1, "a", "main"),
      pr(2, "b", "a", "t", { repository: "acme/infra" }),
    ]);
    expect(groups.every((group) => group.kind === "single")).toBe(true);
  });
});

describe("partitionInReview", () => {
  const posted = new Map([
    [2, 100],
    [5, 50],
    [6, 10],
  ]);
  const postedAt = (entry: EnvironmentPullRequestEntry) => posted.get(entry.number) ?? null;

  it("lists posted, unapproved PRs oldest first; lone ones leave the list, stacks stay whole", () => {
    const groups = groupMyPullRequests([
      pr(1, "a", "main"),
      pr(2, "b", "a"),
      pr(5, "five", "main"),
      pr(6, "six", "main", "t", { reviewDecision: "approved" }),
    ]);
    const { inReview, rest } = partitionInReview(groups, postedAt);
    expect(inReview.map(({ entry }) => entry.number)).toEqual([5, 2]);
    expect(rest.flatMap(numbers).toSorted()).toEqual([1, 2, 6]);
  });
});

describe("title themes", () => {
  it("groups lone PRs sharing a prefix where the newest one was, and runs of stack layers", () => {
    const items = themeLonePullRequests([
      { kind: "single", key: "1", entry: pr(1, "a", "main", "fix(ui): one") },
      { kind: "single", key: "2", entry: pr(2, "b", "main", "feat(users): two") },
      { kind: "single", key: "3", entry: pr(3, "c", "main", "fix(ui): three") },
      { kind: "single", key: "4", entry: pr(4, "d", "main", "fix(auth,ui): four") },
    ]);
    expect(items.map((item) => (item.kind === "theme" ? item.prefix : item.group.key))).toEqual([
      "fix(ui)",
      "2",
      "4",
    ]);

    const runs = prefixRuns([
      pr(1, "a", "main", "feat(a): x"),
      pr(2, "b", "a", "feat(a): y"),
      pr(3, "c", "b", "feat(b): z"),
      pr(4, "d", "c", "feat(a): w"),
    ]);
    expect(runs.map((run) => [run.prefix, run.entries.length])).toEqual([
      ["feat(a)", 2],
      ["feat(b)", 1],
      ["feat(a)", 1],
    ]);
  });
});

describe("linearIssueKeys", () => {
  it("takes the branch's key first, then keys listed in the title", () => {
    expect(
      linearIssueKeys(pr(1, "t/eng-123-groups-preview", "main", "feat: x (ENG-200, ENG-123)")),
    ).toEqual(["ENG-123", "ENG-200"]);
    expect(linearIssueKeys(pr(2, "t3/tabs-focus-ring", "main", "fix(ui): tabs"))).toEqual([]);
  });
});

describe("slackReviewers", () => {
  it("drops the poster and anyone who already checked it off from the reviewers", () => {
    const post = {
      ts: "1",
      url: "",
      authorName: "Me",
      authorEmail: "",
      postedAt: "",
      replies: 0,
      reactions: [
        { name: "eyes", count: 3, users: ["Me", "Alex Kim", "Pat Lee"] },
        { name: "white_check_mark", count: 1, users: ["Pat Lee"] },
      ],
    };
    expect(slackReviewers(post)).toEqual({
      reviewing: ["Alex Kim"],
      approved: ["Pat Lee"],
    });
  });
});
