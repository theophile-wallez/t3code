import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { SlackPullRequestPost } from "../sidebar/useSlackPullRequestPosts";
import {
  buildCards,
  cardsByStage,
  reviewStateOf,
  type BoardIssue,
  type BoardPullRequest,
  type BoardThread,
  type BuildCardsInput,
} from "./board.logic";

const NOW = Date.parse("2026-12-11T12:00:00Z");

function pr(number: number, extra: Partial<BoardPullRequest> = {}): BoardPullRequest {
  return {
    key: `acme/app#${number}`,
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    title: `feat(x): pr ${number}`,
    draft: false,
    state: "OPEN",
    author: "me",
    head: `t/eng-${number}-work`,
    base: "main",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    mergedAt: null,
    mergeCommit: null,
    reviewDecision: "REVIEW_REQUIRED",
    queue: null,
    autoMerge: false,
    reviewRequests: [],
    reviews: [],
    ci: { state: "success", url: null },
    checks: { total: 3, done: 3, failing: [] },
    lgtm: { state: "pending", missing: [] },
    ...extra,
  };
}

function post(
  reactions: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
  extra: Partial<SlackPullRequestPost> = {},
): SlackPullRequestPost {
  return {
    channelId: "C1",
    channelName: "eng-prs",
    ts: "1796995630.204669",
    url: "https://acme.slack.com/archives/C1/p1",
    authorName: "Me Myself",
    authorEmail: "me@example.com",
    postedAt: "",
    replies: 0,
    reactions: reactions.map(([name, users]) => ({ name, count: users.length, users })),
    ...extra,
  };
}

function issue(id: string, extra: Partial<BoardIssue> = {}): BoardIssue {
  return {
    id,
    title: `Issue ${id}`,
    url: `https://linear.app/acme/issue/${id}`,
    status: "In Progress",
    statusType: "started",
    ...extra,
  };
}

function thread(key: string, extra: Partial<BoardThread> = {}): BoardThread {
  return {
    key,
    environmentId: "env" as EnvironmentId,
    threadId: key as ThreadId,
    title: `Thread ${key}`,
    branch: null,
    issueKeys: [],
    pullRequestUrls: [],
    updatedAt: "2026-12-10T00:00:00Z",
    ...extra,
  };
}

function build(input: Partial<BuildCardsInput>) {
  return buildCards({
    assigned: [],
    referenced: {},
    tasks: [],
    prs: [],
    posts: {},
    threads: [],
    links: {},
    now: NOW,
    ...input,
  });
}

const stageOf = (cards: ReturnType<typeof build>, key: string) =>
  cards.find((card) => card.key === key)?.stage;

describe("reviewStateOf", () => {
  const ready = pr(1);
  it("maps each review reaction to its column", () => {
    expect(reviewStateOf(ready, null).verdict).toBe("requested");
    expect(reviewStateOf(ready, post([])).verdict).toBe("requested");
    expect(reviewStateOf(ready, post([["eyes", ["Alex"]]])).verdict).toBe("in_review");
    expect(reviewStateOf(ready, post([["speech_balloon", ["Alex"]]])).verdict).toBe(
      "changes_requested",
    );
    expect(reviewStateOf(ready, post([["comments", ["Alex"]]])).verdict).toBe("changes_requested");
    expect(reviewStateOf(ready, post([["white_check_mark", ["Alex"]]])).verdict).toBe("approved");
    expect(reviewStateOf(ready, post([["heavy_check_mark::skin-tone-2", ["Alex"]]])).verdict).toBe(
      "approved",
    );
  });

  it("lets a person's ✅ override their own 💬 and 👀", () => {
    const state = reviewStateOf(
      ready,
      post([
        ["eyes", ["Alex"]],
        ["speech_balloon", ["Alex"]],
        ["white_check_mark", ["Alex"]],
      ]),
    );
    expect(state).toMatchObject({ verdict: "approved", approved: ["Alex"], changes: [] });
  });

  it("puts one person's 💬 ahead of another's ✅", () => {
    const state = reviewStateOf(
      ready,
      post([
        ["white_check_mark", ["Pat"]],
        ["speech_balloon", ["Sam"]],
      ]),
    );
    expect(state).toMatchObject({ verdict: "changes_requested", changes: ["Sam"] });
  });

  it("puts GitHub's changes requested ahead of a Slack ✅", () => {
    const state = reviewStateOf(
      { ...ready, reviewDecision: "CHANGES_REQUESTED" },
      post([["white_check_mark", ["Pat"]]]),
    );
    expect(state.verdict).toBe("changes_requested");
  });

  it("ignores the poster's and the author's reactions", () => {
    const state = reviewStateOf(
      ready,
      post([
        ["white_check_mark", ["Me Myself"]],
        ["eyes", ["Author Alias"]],
      ]),
      new Set(["Author Alias"]),
    );
    expect(state.verdict).toBe("requested");
  });

  it("counts reactions on the same PR posted in another channel", () => {
    const state = reviewStateOf(
      ready,
      post([], { elsewhere: [post([["eyes", ["Ana"]]], { channelId: "C2", ts: "1.0" })] }),
    );
    expect(state).toMatchObject({ verdict: "in_review", reviewing: ["Ana"] });
  });

  it("flags a Slack-only approval so missing lgtm teams still show", () => {
    expect(reviewStateOf(ready, post([["white_check_mark", ["Pat"]]])).slackOnlyApproval).toBe(
      true,
    );
    expect(reviewStateOf({ ...ready, reviewDecision: "APPROVED" }, null).slackOnlyApproval).toBe(
      false,
    );
  });

  it("reads human GitHub reviews by the same rules", () => {
    const state = reviewStateOf(
      {
        ...ready,
        reviews: [
          { login: "jordan", state: "COMMENTED", submittedAt: "" },
          { login: "me", state: "COMMENTED", submittedAt: "" },
        ],
      },
      null,
    );
    expect(state).toMatchObject({ verdict: "in_review", reviewing: ["jordan"] });
  });
});

describe("buildCards stages", () => {
  it("keeps drafts in progress, whatever Slack says", () => {
    const draft = pr(10, { draft: true });
    const cards = build({
      prs: [draft],
      posts: { [draft.key]: post([["white_check_mark", ["Alex"]]]) },
    });
    expect(stageOf(cards, "issue:ENG-10")).toBe("in_progress");
  });

  it("puts a queued or GitHub-mergeable PR in Mergeable, and a merged one in Merged", () => {
    const cards = build({
      prs: [
        pr(11, { queue: { position: 2, state: "QUEUED" } }),
        pr(12, {
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          lgtm: { state: "success", missing: [] },
        }),
        pr(13, { state: "MERGED", mergedAt: "2026-12-10T00:00:00Z" }),
        pr(14, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "HAS_HOOKS",
          lgtm: { state: "none", missing: [] },
        }),
        pr(15, {
          reviewDecision: "APPROVED",
          mergeStateStatus: "UNSTABLE",
          ci: { state: "failure", url: null },
          lgtm: { state: "success", missing: [] },
        }),
      ],
    });
    expect(stageOf(cards, "issue:ENG-11")).toBe("mergeable");
    expect(stageOf(cards, "issue:ENG-12")).toBe("mergeable");
    expect(stageOf(cards, "issue:ENG-13")).toBe("merged");
    expect(stageOf(cards, "issue:ENG-14")).toBe("mergeable");
    expect(stageOf(cards, "issue:ENG-15")).toBe("mergeable");
  });

  it("keeps blocked or unapproved PRs out of Mergeable even when auto-merge is enabled", () => {
    const inReview = pr(101, {
      autoMerge: true,
      reviewDecision: "REVIEW_REQUIRED",
      mergeStateStatus: "BLOCKED",
      lgtm: { state: "pending", missing: ["team-a"] },
    });
    const changesRequested = pr(102, {
      autoMerge: true,
      reviewDecision: "APPROVED",
      mergeStateStatus: "CLEAN",
      lgtm: { state: "success", missing: [] },
    });
    const slackOnly = pr(103, {
      autoMerge: true,
      reviewDecision: "REVIEW_REQUIRED",
      mergeStateStatus: "BLOCKED",
      lgtm: { state: "none", missing: [] },
    });
    const cards = build({
      prs: [
        pr(100, {
          autoMerge: true,
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "BLOCKED",
          lgtm: { state: "pending", missing: ["team-a"] },
        }),
        inReview,
        changesRequested,
        slackOnly,
        pr(104, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "BLOCKED",
          lgtm: { state: "pending", missing: ["team-b"] },
        }),
        pr(105, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          lgtm: { state: "pending", missing: ["team-b"] },
        }),
        pr(106, {
          autoMerge: true,
          draft: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          lgtm: { state: "success", missing: [] },
        }),
        pr(107, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "BLOCKED",
          ci: { state: "pending", url: null },
          lgtm: { state: "success", missing: [] },
        }),
        pr(108, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "DIRTY",
          lgtm: { state: "success", missing: [] },
        }),
        pr(109, {
          autoMerge: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "BEHIND",
          lgtm: { state: "success", missing: [] },
        }),
        pr(110, {
          autoMerge: true,
          reviewDecision: null,
          mergeStateStatus: "CLEAN",
          lgtm: { state: "none", missing: [] },
        }),
        pr(111, {
          reviewDecision: null,
          mergeStateStatus: "UNSTABLE",
          reviews: [{ login: "alex", state: "APPROVED", submittedAt: "" }],
          ci: { state: "failure", url: null },
          lgtm: { state: "none", missing: [] },
        }),
        pr(112, {
          reviewDecision: null,
          mergeStateStatus: "CLEAN",
          reviews: [{ login: "alex", state: "APPROVED", submittedAt: "" }],
          lgtm: { state: "none", missing: [] },
        }),
      ],
      posts: {
        [inReview.key]: post([["eyes", ["Alex"]]]),
        [changesRequested.key]: post([["speech_balloon", ["Sam"]]]),
        [slackOnly.key]: post([["white_check_mark", ["Pat"]]]),
      },
    });
    expect(stageOf(cards, "issue:ENG-100")).toBe("review_requested");
    expect(stageOf(cards, "issue:ENG-101")).toBe("in_review");
    expect(stageOf(cards, "issue:ENG-102")).toBe("changes_requested");
    expect(stageOf(cards, "issue:ENG-103")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-104")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-105")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-106")).toBe("in_progress");
    expect(stageOf(cards, "issue:ENG-107")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-108")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-109")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-110")).toBe("review_requested");
    expect(stageOf(cards, "issue:ENG-111")).toBe("approved");
    expect(stageOf(cards, "issue:ENG-112")).toBe("mergeable");
  });

  it("moves merged work to Done once it settles or its issue completes", () => {
    const cards = build({
      assigned: [issue("ENG-15", { statusType: "completed", doneAt: "2026-12-10T00:00:00Z" })],
      prs: [
        pr(14, { state: "MERGED", mergedAt: "2026-12-02T00:00:00Z" }),
        pr(15, { state: "MERGED", mergedAt: "2026-12-10T00:00:00Z" }),
      ],
    });
    expect(stageOf(cards, "issue:ENG-14")).toBe("done");
    expect(stageOf(cards, "issue:ENG-15")).toBe("done");
  });

  it("drops finished issues after a week", () => {
    const cards = build({
      assigned: [issue("ENG-16", { statusType: "completed", doneAt: "2026-12-01T00:00:00Z" })],
    });
    expect(cards).toHaveLength(0);
  });

  it("gives a card the stage of its least advanced PR", () => {
    const approved = pr(20, { head: "t/eng-7-a", reviewDecision: "APPROVED" });
    const waiting = pr(21, { head: "t/eng-7-b" });
    const cards = build({ prs: [approved, waiting] });
    expect(stageOf(cards, "issue:ENG-7")).toBe("review_requested");
  });

  it("reads issue cards without PRs from Linear and their threads", () => {
    const cards = build({
      assigned: [
        issue("ENG-30", { statusType: "unstarted" }),
        issue("ENG-31", { statusType: "unstarted" }),
        issue("ENG-32", { statusType: "started" }),
      ],
      threads: [thread("t1", { branch: "t/eng-31-start" })],
    });
    expect(stageOf(cards, "issue:ENG-30")).toBe("backlog");
    expect(stageOf(cards, "issue:ENG-31")).toBe("in_progress");
    expect(stageOf(cards, "issue:ENG-32")).toBe("in_progress");
  });

  it("orders columns by latest activity", () => {
    const columns = cardsByStage(
      build({
        prs: [
          pr(40, { updatedAt: "2026-12-01T00:00:00Z" }),
          pr(41, { updatedAt: "2026-12-09T00:00:00Z" }),
        ],
      }),
    );
    expect(columns.review_requested.map((card) => card.key)).toEqual([
      "issue:ENG-41",
      "issue:ENG-40",
    ]);
  });
});

describe("buildCards joins", () => {
  it("joins PRs to issues by branch, title and Linear attachment", () => {
    const cards = build({
      assigned: [
        issue("ENG-1"),
        issue("ENG-2"),
        issue("ENG-3", { pullRequests: ["https://github.com/acme/app/pull/52"] }),
      ],
      prs: [
        pr(50, { head: "t/eng-1-thing" }),
        pr(51, { head: "feature", title: "fix: the thing (ENG-2)" }),
        pr(52, { head: "feature-b" }),
      ],
    });
    const prsOf = (key: string) =>
      cards.find((card) => card.key === key)?.prs.map((row) => row.pr.number);
    expect(prsOf("issue:ENG-1")).toEqual([50]);
    expect(prsOf("issue:ENG-2")).toEqual([51]);
    expect(prsOf("issue:ENG-3")).toEqual([52]);
  });

  it("trusts a title key only once Linear knows it", () => {
    const hashed = pr(55, { head: "fix-hash", title: "fix: use SHA-256 for keys" });
    expect(build({ prs: [hashed] }).map((card) => card.key)).toEqual(["pr:acme/app#55"]);
    const named = pr(56, { head: "fix-thing", title: "fix: the thing (ENG-77)" });
    expect(
      build({ prs: [named], referenced: { "ENG-77": issue("ENG-77") } }).map((card) => card.key),
    ).toEqual(["issue:ENG-77"]);
  });

  it("gives a PR naming no issue its own card, and moves it when attached by hand", () => {
    const loose = pr(60, { head: "t3/cleanup" });
    expect(build({ prs: [loose] }).map((card) => card.key)).toEqual(["pr:acme/app#60"]);
    const cards = build({
      assigned: [issue("ENG-9")],
      prs: [loose],
      links: { "pr:acme/app#60": "issue:ENG-9" },
    });
    expect(cards.map((card) => card.key)).toEqual(["issue:ENG-9"]);
    expect(cards[0]!.prs[0]!.pr.number).toBe(60);
  });

  it("creates a card for an issue a PR names even when it isn't assigned", () => {
    const cards = build({
      prs: [pr(70, { head: "t/des-12-tabs" })],
      referenced: { "DES-12": issue("DES-12", { title: "Tabs" }) },
    });
    expect(cards.map((card) => [card.key, card.title])).toEqual([["issue:DES-12", "Tabs"]]);
  });

  it("puts a keyless stack layer on the card of the keyed layer below it", () => {
    const bottom = pr(80, { head: "t/eng-8-base" });
    const top = pr(81, { head: "polish", base: "t/eng-8-base" });
    const cards = build({ prs: [bottom, top] });
    expect(cards.map((card) => card.key)).toEqual(["issue:ENG-8"]);
    expect(cards[0]!.prs.map((row) => [row.pr.number, row.stack?.position])).toEqual([
      [80, 1],
      [81, 2],
    ]);
  });

  it("joins threads by linked issue, linked PR, branch and by hand", () => {
    const work = pr(90, { head: "t/eng-90-work" });
    const cards = build({
      assigned: [issue("ENG-90"), issue("ENG-91")],
      tasks: [{ id: "x", title: "Write the doc", stage: "backlog", createdAt: NOW }],
      prs: [work],
      threads: [
        thread("a", { issueKeys: ["ENG-91"] }),
        thread("b", { pullRequestUrls: [work.url] }),
        thread("c", { branch: "t/eng-90-work" }),
        thread("d", { branch: "random" }),
        thread("e"),
      ],
      links: { "thread:e": "task:x" },
    });
    const threadsOf = (key: string) =>
      cards.find((card) => card.key === key)?.threads.map((each) => each.key);
    expect(threadsOf("issue:ENG-91")).toEqual(["a"]);
    expect(threadsOf("issue:ENG-90")?.toSorted()).toEqual(["b", "c"]);
    expect(threadsOf("task:x")).toEqual(["e"]);
    expect(stageOf(cards, "task:x")).toBe("in_progress");
  });
});
