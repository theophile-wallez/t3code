import { describe, expect, it } from "vite-plus/test";

import { diffWorld, mergeSnapshots, type WorldSnapshot } from "../../../vite/forkDotEvents";
import {
  DEFAULT_EVERY_MINUTES,
  evaluatePullRequest,
  githubNotBefore,
  githubReady,
  noteGithubRate,
  parseLgtmApprovals,
  pullRequestsQuery,
  watchDue,
  withCurrentCadence,
  pullRequestSummary,
  type DotWatch,
  type PullRequestView,
  type WatchUntil,
} from "../../../vite/forkDotWatches";
import {
  healPumpConfig,
  pausePumpForDisabledJob,
  readGithubWith,
  sanitizeConfig,
  sourceRetryAt,
  toPullRequestState,
  type GraphPullRequest,
  type PumpConfig,
} from "../../../vite/forkDotPump";
import { agendaOf } from "./dot.logic";

const pr = (overrides: Partial<NonNullable<WorldSnapshot["pullRequests"]>[string]> = {}) => ({
  url: "https://github.com/acme/app/pull/7",
  title: "feat: things",
  repo: "acme/app",
  number: 7,
  draft: false,
  mergeable: "MERGEABLE",
  checks: "SUCCESS",
  reviews: {},
  ...overrides,
});

const world = (overrides: Partial<WorldSnapshot> = {}): WorldSnapshot => ({
  at: Date.parse("2026-12-10T10:00:00Z"),
  pullRequests: { [pr().url]: pr() },
  merged: [],
  reviewRequests: [],
  slack: [],
  reactions: {},
  meetings: [],
  ...overrides,
});

describe("diffWorld", () => {
  it("reports reviews by others, failing checks, conflicts and merges", () => {
    const before = world();
    const after = world({
      pullRequests: {
        [pr().url]: pr({
          checks: "FAILURE",
          mergeable: "CONFLICTING",
          reviews: { alex: "CHANGES_REQUESTED", me: "COMMENTED" },
        }),
      },
    });
    const texts = diffWorld(before, after, "me", new Set()).map((event) => event.text);
    expect(texts).toEqual([
      expect.stringContaining("alex requested changes on"),
      expect.stringContaining("Checks are failing"),
      expect.stringContaining("has merge conflicts"),
    ]);

    const merged = diffWorld(
      before,
      world({ pullRequests: {}, merged: [pr().url] }),
      "me",
      new Set(),
    );
    expect(merged.map((event) => event.text)).toEqual([expect.stringContaining("merged")]);
  });

  it("calls checks green again after a failure, even through a pending run", () => {
    const failing = mergeSnapshots(
      null,
      world({ pullRequests: { [pr().url]: pr({ checks: "FAILURE" }) } }),
    );
    const pending = mergeSnapshots(
      failing,
      world({ pullRequests: { [pr().url]: pr({ checks: "PENDING" }) } }),
    );
    const green = world({ pullRequests: { [pr().url]: pr({ checks: "SUCCESS" }) } });
    expect(diffWorld(pending, green, "me", new Set()).map((event) => event.text)).toEqual([
      expect.stringContaining("Checks are green again"),
    ]);
  });

  it("pings once when a PR becomes reviewable, and not again for a push's re-run", () => {
    const at = (minutes: number) => Date.parse("2026-12-10T10:00:00Z") + minutes * 60_000;
    const snap = (minutes: number, patch: Parameters<typeof pr>[0]) =>
      world({ at: at(minutes), pullRequests: { [pr().url]: pr({ headSha: "a1", ...patch }) } });
    const draft = mergeSnapshots(null, snap(0, { draft: true, ci: "SUCCESS" }));
    const ready = snap(1, { ci: "SUCCESS" });
    expect(diffWorld(draft, ready, "me", new Set()).map((event) => event.text)).toEqual([
      expect.stringContaining("is reviewable"),
    ]);
    const reviewable = mergeSnapshots(draft, ready);
    const rerun = mergeSnapshots(reviewable, snap(2, { headSha: "b2", ci: "PENDING" }));
    expect(diffWorld(rerun, snap(3, { headSha: "b2", ci: "SUCCESS" }), "me", new Set())).toEqual(
      [],
    );
    // Back to draft re-arms it.
    const redraft = mergeSnapshots(rerun, snap(4, { draft: true, ci: "SUCCESS" }));
    expect(redraft.pullRequests?.[pr().url]?.wasReviewable).toBe(false);
  });

  it("pings a required check failing on a head once, not its retry failing again", () => {
    const at = (minutes: number) => Date.parse("2026-12-10T10:00:00Z") + minutes * 60_000;
    const snap = (minutes: number, patch: Parameters<typeof pr>[0]) =>
      world({ at: at(minutes), pullRequests: { [pr().url]: pr({ headSha: "a1", ...patch }) } });
    const running = mergeSnapshots(null, snap(0, { draft: true, ci: "PENDING" }));
    const red = snap(1, { draft: true, ci: "FAILURE", ciFailing: ["test"] });
    expect(diffWorld(running, red, "me", new Set()).map((event) => event.text)).toEqual([
      expect.stringContaining("Required checks failed on"),
    ]);
    const retrying = mergeSnapshots(
      mergeSnapshots(running, red),
      snap(2, { draft: true, ci: "PENDING" }),
    );
    expect(
      diffWorld(
        retrying,
        snap(3, { draft: true, ci: "FAILURE", ciFailing: ["test"] }),
        "me",
        new Set(),
      ),
    ).toEqual([]);
    // Another check failing on that head is news.
    expect(
      diffWorld(
        retrying,
        snap(3, { draft: true, ci: "FAILURE", ciFailing: ["test", "lint"] }),
        "me",
        new Set(),
      ),
    ).toHaveLength(1);
  });

  it("still reports Slack review reactions when GitHub failed to read", () => {
    const before = world({ reactions: { [pr().url]: { eyes: [] } } });
    const after = world({ pullRequests: null, reactions: { [pr().url]: { eyes: ["Alex"] } } });
    expect(diffWorld(before, after, "me", new Set()).map((event) => event.text)).toEqual([
      expect.stringContaining("Alex started reviewing"),
    ]);
  });

  it("announces a conflict once per head, through UNKNOWN mergeability reads", () => {
    const at = (mergeable: string, headSha: string, minutes: number) =>
      world({
        at: world().at + minutes * 60_000,
        pullRequests: { [pr().url]: pr({ mergeable, headSha }) },
      });
    const reads = [
      at("MERGEABLE", "a", 0),
      at("CONFLICTING", "a", 1),
      at("UNKNOWN", "a", 2),
      at("CONFLICTING", "a", 3),
      at("UNKNOWN", "b", 4),
      at("CONFLICTING", "b", 5),
    ];
    let snapshot = mergeSnapshots(null, reads[0]!);
    const ids: Array<string> = [];
    for (const next of reads.slice(1)) {
      ids.push(...diffWorld(snapshot, next, "me", new Set()).map((event) => event.id));
      snapshot = mergeSnapshots(snapshot, next);
    }
    expect(ids).toEqual([`gh:conflict:${pr().url}:a`, `gh:conflict:${pr().url}:b`]);
  });

  it("infers nothing from a source that failed to read", () => {
    expect(diffWorld(world(), world({ pullRequests: null, slack: null }), "me", new Set())).toEqual(
      [],
    );
    const kept = mergeSnapshots(world(), world({ pullRequests: null }));
    expect(kept.pullRequests).toEqual(world().pullRequests);
  });

  it("reports new Slack items, review reactions, review requests and soon meetings once", () => {
    const before = world({ reactions: { [pr().url]: { eyes: [] } } });
    const after = world({
      slack: [{ id: "C1:1@1", kind: "dm", from: "Ana", channel: "", text: "hey", url: "u" }],
      reactions: { [pr().url]: { eyes: ["Alex"] } },
      reviewRequests: [{ url: "https://github.com/acme/app/pull/9", title: "fix", author: "bo" }],
      meetings: [
        { id: "m1", summary: "1:1", start: "2026-12-10T10:08:00Z", url: "meet" },
        { id: "m2", summary: "Later", start: "2026-12-10T12:00:00Z", url: "meet" },
      ],
    });
    const texts = diffWorld(before, after, "me", new Set()).map((event) => event.text);
    expect(texts).toEqual([
      expect.stringContaining("bo asked for your review"),
      'Slack DM from Ana: "hey" (u)',
      expect.stringContaining("Alex started reviewing"),
      "Meeting in 8 min: [1:1](meet)",
    ]);
    expect(
      diffWorld(before, after, "me", new Set(["m1"])).some((e) => e.source === "calendar"),
    ).toBe(false);
  });

  it("fires distinct events for repeated COMMENTED reviews from the same reviewer", () => {
    const base = world({
      pullRequests: {
        [pr().url]: pr({ reviewEvents: [], comments: [] }),
      },
    });
    const firstReview = {
      id: "PRR_1",
      author: "alex",
      state: "COMMENTED",
      submittedAt: "2026-12-10T10:05:00Z",
    };
    const afterFirst = world({
      at: Date.parse("2026-12-10T10:06:00Z"),
      pullRequests: {
        [pr().url]: pr({
          reviews: { alex: "COMMENTED" },
          reviewEvents: [firstReview],
          comments: [],
        }),
      },
    });
    const events1 = diffWorld(base, afterFirst, "me", new Set());
    expect(events1).toHaveLength(1);
    expect(events1[0]?.id).toBe(`gh:review:${pr().url}:PRR_1`);
    expect(events1[0]?.text).toContain("alex commented on");

    // Unchanged snapshot does not re-fire.
    expect(diffWorld(afterFirst, afterFirst, "me", new Set())).toEqual([]);

    // Second COMMENTED review from the same reviewer fires a second distinct event.
    const secondReview = {
      id: "PRR_2",
      author: "alex",
      state: "COMMENTED",
      submittedAt: "2026-12-10T12:59:00Z",
    };
    const afterSecond = world({
      at: Date.parse("2026-12-10T13:00:00Z"),
      pullRequests: {
        [pr().url]: pr({
          reviews: { alex: "COMMENTED" },
          reviewEvents: [
            firstReview,
            secondReview,
            {
              id: "PRR_bot",
              author: "ci-bot",
              state: "COMMENTED",
              submittedAt: "2026-12-10T12:59:30Z",
              bot: true,
            },
            { id: "PRR_me", author: "me", state: "COMMENTED", submittedAt: "2026-12-10T12:59:45Z" },
            {
              id: "PRR_old",
              author: "sam",
              state: "COMMENTED",
              submittedAt: "2026-12-09T09:00:00Z",
            },
          ],
          comments: [],
        }),
      },
    });
    const events2 = diffWorld(afterFirst, afterSecond, "me", new Set());
    expect(events2).toHaveLength(1);
    expect(events2[0]?.id).toBe(`gh:review:${pr().url}:PRR_2`);
    expect(events2[0]?.text).toContain("alex commented on");
  });

  it("fires on new human PR comments without re-firing on unchanged snapshots or bot comments", () => {
    const before = world({
      pullRequests: {
        [pr().url]: pr({
          reviewEvents: [],
          comments: [{ id: "IC_1", author: "sam", createdAt: "2026-12-10T09:00:00Z" }],
        }),
      },
    });
    const after = world({
      at: Date.parse("2026-12-10T10:10:00Z"),
      pullRequests: {
        [pr().url]: pr({
          reviewEvents: [],
          comments: [
            { id: "IC_1", author: "sam", createdAt: "2026-12-10T09:00:00Z" },
            { id: "IC_bot", author: "lgtm-bot", createdAt: "2026-12-10T10:05:00Z", bot: true },
            { id: "IC_me", author: "me", createdAt: "2026-12-10T10:06:00Z" },
            { id: "IC_2", author: "alex", createdAt: "2026-12-10T10:07:00Z" },
          ],
        }),
      },
    });
    const events = diffWorld(before, after, "me", new Set());
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toBe(`gh:comment:${pr().url}:IC_2`);
    expect(events[0]?.text).toContain("alex commented on");

    // Re-reading the same comment IDs (including edited comments) does not re-fire.
    expect(diffWorld(after, after, "me", new Set())).toEqual([]);

    // Upgrading from a legacy snapshot without `comments` does not replay historical comments.
    const legacy = world({
      at: Date.parse("2026-12-10T10:00:00Z"),
      pullRequests: { [pr().url]: pr() },
    });
    const upgraded = diffWorld(legacy, after, "me", new Set());
    expect(upgraded.map((event) => event.id)).toEqual([`gh:comment:${pr().url}:IC_2`]);
  });
});

describe("agendaOf", () => {
  it("reads the agenda section up to the next heading", () => {
    expect(agendaOf("# Pip\n\n## Agenda\n- Watch #7\n- Prep 1:1\n\n## Notes\nold")).toBe(
      "- Watch #7\n- Prep 1:1",
    );
    expect(agendaOf("## Notes\nnothing")).toBeNull();
    expect(agendaOf(null)).toBeNull();
  });
});

describe("evaluatePullRequest", () => {
  const watch = (until: WatchUntil): DotWatch => ({
    id: "w_1",
    kind: "pr",
    repo: "o/r",
    number: 1,
    until,
    note: "rebase",
    everyMinutes: 2,
    createdAt: Date.parse("2026-12-11T10:00:00Z"),
    expiresAt: Date.parse("2026-12-18T10:00:00Z"),
    status: "active",
    lastCheckedAt: null,
    firedAt: null,
    result: null,
    error: null,
  });
  const view = (patch: Partial<PullRequestView> = {}): PullRequestView => ({
    state: "OPEN",
    author: { login: "me" },
    statusCheckRollup: [],
    reviews: [],
    comments: [],
    ...patch,
  });

  it("sums up checks for the chat's PR chips", () => {
    expect(
      pullRequestSummary(
        view({
          title: "Share a skill",
          statusCheckRollup: [
            { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "CANCELLED" },
            { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
            { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" },
            { __typename: "CheckRun", name: "lgtm", status: "QUEUED", conclusion: null },
            { __typename: "StatusContext", context: "ci", state: "PENDING" },
          ],
        }),
      ),
    ).toMatchObject({
      title: "Share a skill",
      state: "OPEN",
      draft: false,
      checks: { total: 4, done: 2, failed: 1, failing: ["test"], running: ["lgtm", "ci"] },
    });
  });

  it("gates CI on required checks without the approval check, so review bots never turn it red", () => {
    const summary = pullRequestSummary(
      view({
        statusCheckRollup: [
          {
            __typename: "CheckRun",
            name: "buildkite/dashboard-prs",
            status: "IN_PROGRESS",
            conclusion: null,
            detailsUrl: "https://buildkite.com/acme/app-prs/builds/12#job",
            isRequired: true,
          },
          {
            __typename: "CheckRun",
            name: "lgtm",
            status: "COMPLETED",
            conclusion: "FAILURE",
            isRequired: true,
          },
          {
            __typename: "CheckRun",
            name: "review-bot",
            status: "COMPLETED",
            conclusion: "FAILURE",
            isRequired: false,
          },
        ],
      }),
    );
    expect(summary.ci).toEqual({
      state: "PENDING",
      total: 1,
      done: 0,
      failed: 0,
      failing: [],
      failingUrl: null,
      build: "https://buildkite.com/acme/app-prs/builds/12#job",
    });
  });

  it("counts code-owner requirements from the lgtm summary, not GitHub's reviewDecision", () => {
    const summary = [
      "**lgtm**: missing required reviews.",
      "",
      "Files and requirements (37 owned: 33 ok, 4 pending): ",
      "- ⏳ 4 files: any of @acme/design-system (missing)",
      "  - `ui/meta.json`",
      "- ✅ 33 files: any of @acme/iam, @acme/billing (ok: approved by @eric for @acme/iam)",
      "- ✅ 1 file: any of @acme/billing, @acme/iam (ok: approved by @eric for @acme/iam)",
    ].join("\n");
    expect(parseLgtmApprovals(summary)).toEqual({
      met: 1,
      total: 2,
      missing: ["@acme/design-system"],
    });
    expect(parseLgtmApprovals(summary.replace("⏳", "✅"))).toMatchObject({ met: 2, total: 2 });
    // No requirements, or one in a shape we don't know: no count rather than a wrong one.
    expect(parseLgtmApprovals("**lgtm**: mergeable.")).toBeNull();
    expect(parseLgtmApprovals(`${summary}\n- ⏳ 2 files: needs a second reviewer`)).toBeNull();
    expect(parseLgtmApprovals(null)).toBeNull();
  });

  it("fires on a merge or close whatever it waits for", () => {
    expect(evaluatePullRequest(watch("review"), view({ state: "MERGED" }))).toBe("merged");
    expect(evaluatePullRequest(watch("merged"), view())).toBeNull();
  });

  it("waits for checks to settle, but reports a failure at once", () => {
    const running = {
      __typename: "CheckRun",
      name: "build",
      status: "IN_PROGRESS",
      conclusion: null,
    };
    const green = {
      __typename: "CheckRun",
      name: "lint",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    };
    expect(
      evaluatePullRequest(watch("checks"), view({ statusCheckRollup: [running, green] })),
    ).toBeNull();
    expect(evaluatePullRequest(watch("checks"), view({ statusCheckRollup: [green] }))).toBe(
      "checks are green",
    );
    expect(
      evaluatePullRequest(
        watch("checks"),
        view({ statusCheckRollup: [running, { ...green, name: "test", conclusion: "FAILURE" }] }),
      ),
    ).toBe("checks failing: test");
  });

  it("ignores bots unless asked, and checks that were already red", () => {
    const bot = {
      author: { login: "reviewbot", bot: true },
      state: "COMMENTED",
      submittedAt: "2026-12-11T11:00:00Z",
    };
    expect(evaluatePullRequest(watch("review"), view({ reviews: [bot] }))).toBeNull();
    expect(evaluatePullRequest({ ...watch("review"), bots: true }, view({ reviews: [bot] }))).toBe(
      "reviewbot reviewed: commented",
    );
    const labeler = {
      __typename: "CheckRun",
      name: "labeler",
      status: "COMPLETED",
      conclusion: "FAILURE",
    };
    const build = {
      __typename: "CheckRun",
      name: "build",
      status: "IN_PROGRESS",
      conclusion: null,
    };
    const red = { ...watch("checks"), baseline: ["labeler"] };
    expect(evaluatePullRequest(red, view({ statusCheckRollup: [labeler, build] }))).toBeNull();
    expect(
      evaluatePullRequest(
        red,
        view({
          statusCheckRollup: [labeler, { ...build, status: "COMPLETED", conclusion: "SUCCESS" }],
        }),
      ),
    ).toBe("checks settled (still failing from before: labeler)");
  });

  it("only counts reviews and comments by others, after the watch began", () => {
    const old = {
      author: { login: "sam" },
      state: "APPROVED",
      submittedAt: "2026-12-11T09:00:00Z",
    };
    const mine = {
      author: { login: "me" },
      state: "COMMENTED",
      submittedAt: "2026-12-11T11:00:00Z",
    };
    expect(evaluatePullRequest(watch("review"), view({ reviews: [old, mine] }))).toBeNull();
    expect(
      evaluatePullRequest(
        watch("review"),
        view({
          reviews: [{ ...old, submittedAt: "2026-12-11T11:00:00Z", state: "CHANGES_REQUESTED" }],
        }),
      ),
    ).toBe("sam reviewed: changes requested");
    expect(
      evaluatePullRequest(
        watch("activity"),
        view({ comments: [{ author: { login: "alex" }, createdAt: "2026-12-11T12:00:00Z" }] }),
      ),
    ).toBe("alex commented");
  });
});

describe("healPumpConfig", () => {
  const hook = "/api/hooks/scheduled-task%3Aabc/token-1";
  const config = (patch: Partial<PumpConfig> = {}): PumpConfig => ({
    enabled: false,
    userDisabled: false,
    hookPath: null,
    origin: null,
    sources: { github: true, slack: true, calendar: true },
    minGapMinutes: 5,
    ...patch,
  });

  it("turns on an unconfigured, off or repointed pump, but never one the user switched off", () => {
    expect(healPumpConfig(config(), hook)).toMatchObject({ enabled: true, hookPath: hook });
    expect(healPumpConfig(config({ hookPath: hook }), hook)).toMatchObject({ enabled: true });
    expect(
      healPumpConfig(config({ enabled: true, hookPath: "/api/hooks/old/token-0" }), hook),
    ).toMatchObject({ hookPath: hook });
    expect(healPumpConfig(config({ enabled: true, hookPath: hook }), hook)).toBeNull();
    expect(healPumpConfig(config({ userDisabled: true }), hook)).toBeNull();
    expect(healPumpConfig(config(), "https://elsewhere.example/api/hooks/a/b")).toBeNull();
  });

  it("pauses an enabled pump when the Live events job is disabled without blocking self-heal", () => {
    const paused = pausePumpForDisabledJob(config({ enabled: true, hookPath: hook }));
    expect(paused).toMatchObject({ enabled: false, userDisabled: false, hookPath: hook });
    expect(pausePumpForDisabledJob(config({ enabled: false, hookPath: hook }))).toBeNull();
    expect(healPumpConfig(paused!, hook)).toMatchObject({ enabled: true, hookPath: hook });
  });
});

describe("readGithubWith", () => {
  const graphPr = (number: number, patch: Partial<GraphPullRequest> = {}): GraphPullRequest => ({
    number,
    title: `feat: change ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    isDraft: false,
    mergeable: "MERGEABLE",
    repository: { nameWithOwner: "acme/app" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    reviews: { nodes: [] },
    comments: { nodes: [] },
    ...patch,
  });

  it("asks only for direct reviews and does not replay older requests revealed by dropping teams", async () => {
    const direct = { ...graphPr(101), updatedAt: "2026-12-10T09:00:00Z" };
    const fresh = { ...graphPr(102), updatedAt: "2026-12-10T10:00:15Z" };
    const current = await readGithubWith(async <T>(query: string) => {
      expect(query).toContain('requested: search(query: "is:pr is:open user-review-requested:@me ');
      return {
        viewer: { login: "me" },
        open: { nodes: [] },
        merged: { nodes: [] },
        requested: { nodes: [fresh, direct] },
      } as T;
    });
    const before = world({
      reviewRequests: Array.from({ length: 50 }, (_, i) => ({
        url: graphPr(i + 1).url,
        author: "alex",
        title: "team",
      })),
    });
    const after = world({ at: before.at + 60_000, reviewRequests: current.reviewRequests });
    expect(after.reviewRequests).toHaveLength(2);
    expect(diffWorld(before, after, "me", new Set()).map((event) => event.id)).toEqual([
      `gh:request:${fresh.url}:${after.at}`,
    ]);
    expect(diffWorld(mergeSnapshots(before, after), after, "me", new Set())).toEqual([]);
  });

  it("paginates all open PRs past 50 sorted by updated-desc and filters bots", async () => {
    const page1 = Array.from({ length: 50 }, (_, index) => graphPr(index + 1));
    const page2 = Array.from({ length: 15 }, (_, index) =>
      graphPr(index + 51, {
        reviews: {
          nodes: [
            {
              id: `PRR_bot_${index}`,
              author: { login: "review-bot", __typename: "Bot" },
              state: "COMMENTED",
              submittedAt: "2026-12-10T08:00:00Z",
            },
            {
              id: `PRR_human_${index}`,
              author: { login: "alex", __typename: "User" },
              state: "COMMENTED",
              submittedAt: "2026-12-10T09:00:00Z",
            },
            {
              id: `PRR_pending_${index}`,
              author: { login: "me", __typename: "User" },
              state: "PENDING",
              submittedAt: null,
            },
          ],
        },
        comments: {
          nodes: [
            {
              id: `IC_bot_${index}`,
              author: { login: "ci-helper", __typename: "Bot" },
              createdAt: "2026-12-10T08:30:00Z",
            },
            {
              id: `IC_human_${index}`,
              author: { login: "sam", __typename: "User" },
              createdAt: "2026-12-10T09:30:00Z",
            },
          ],
        },
      }),
    );
    const queries: Array<string> = [];
    const result = await readGithubWith(async <T>(query: string) => {
      queries.push(query);
      if (queries.length === 1) {
        return {
          viewer: { login: "me" },
          open: {
            nodes: page1,
            pageInfo: { hasNextPage: true, endCursor: "cursor-page-1" },
          },
          merged: { nodes: [] },
          requested: { nodes: [] },
        } as T;
      }
      return {
        open: {
          nodes: page2,
          pageInfo: { hasNextPage: false, endCursor: "cursor-page-2" },
        },
      } as T;
    });

    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("sort:updated-desc");
    expect(queries[1]).toContain('after: "cursor-page-1"');
    expect(Object.keys(result.pullRequests)).toHaveLength(65);
    const pr65 = result.pullRequests["https://github.com/acme/app/pull/65"];
    expect(pr65?.reviewEvents).toEqual([
      {
        id: "PRR_human_14",
        author: "alex",
        state: "COMMENTED",
        submittedAt: "2026-12-10T09:00:00Z",
      },
    ]);
    expect(pr65?.comments).toEqual([
      { id: "IC_human_14", author: "sam", createdAt: "2026-12-10T09:30:00Z" },
    ]);
  });

  it("excludes [bot]-suffixed actors even without GraphQL __typename", () => {
    const state = toPullRequestState(
      graphPr(9, {
        comments: {
          nodes: [
            { id: "IC_1", author: { login: "dependabot[bot]" }, createdAt: "2026-12-10T09:00:00Z" },
            {
              id: "IC_2",
              author: { login: "alex", __typename: "User" },
              createdAt: "2026-12-10T09:05:00Z",
            },
          ],
        },
      }),
    );
    expect(state.comments).toEqual([
      { id: "IC_2", author: "alex", createdAt: "2026-12-10T09:05:00Z" },
    ]);
  });
});

describe("fast live events", () => {
  const minute = 60_000;
  const watch = (patch: Partial<DotWatch>): DotWatch => ({
    id: "w_1",
    kind: "pr",
    repo: "acme/app",
    number: 1,
    until: "review",
    note: "look",
    everyMinutes: DEFAULT_EVERY_MINUTES.pr,
    createdAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
    status: "active",
    lastCheckedAt: null,
    firedAt: null,
    result: null,
    error: null,
    ...patch,
  });

  it("checks PRs every minute and commands every two, moving watches off the old defaults", () => {
    expect(DEFAULT_EVERY_MINUTES).toEqual({ pr: 1, command: 2 });
    expect(withCurrentCadence(watch({ everyMinutes: 2 })).everyMinutes).toBe(1);
    expect(
      withCurrentCadence(watch({ kind: "command", command: "true", everyMinutes: 5 })).everyMinutes,
    ).toBe(2);
    expect(withCurrentCadence(watch({ everyMinutes: 10 })).everyMinutes).toBe(10);
    expect(withCurrentCadence(watch({ everyMinutes: 2, status: "fired" })).everyMinutes).toBe(2);
    // A tick that runs a moment early still finds a 1-minute watch due.
    expect(watchDue(watch({ lastCheckedAt: 0 }), minute - 1_000)).toBe(true);
    expect(watchDue(watch({ lastCheckedAt: 0 }), 30_000)).toBe(false);
  });

  it("reads every watched PR in one GraphQL query that also reports the budget", () => {
    const query = pullRequestsQuery([
      { repo: "acme/app", number: 1 },
      { repo: "pingdotgg/t3code", number: 2 },
    ]);
    expect(query.match(/repository\(/g)).toHaveLength(2);
    expect(query).toContain('pr1: repository(owner: "pingdotgg", name: "t3code")');
    expect(query).toContain("rateLimit { limit remaining resetAt cost }");
    expect(() => pullRequestsQuery([{ repo: 'a") { x } #/b', number: 1 }])).toThrow();
  });

  it("backs off GitHub as its budget runs low, and waits for the reset when it is nearly gone", () => {
    const rate = (remaining: number) => ({
      limit: 5000,
      remaining,
      resetAt: new Date(40 * minute).toISOString(),
      cost: 1,
    });
    expect(githubNotBefore(null, 10_000)).toBe(0);
    expect(githubNotBefore(rate(4000), 10_000)).toBe(0);
    expect(githubNotBefore(rate(900), 0)).toBe(5 * minute);
    expect(githubNotBefore(rate(100), 0)).toBe(40 * minute);
    // A healthy watch read finishing after `at` must not block the pump's GitHub read on the same tick.
    noteGithubRate(rate(900), 1_000);
    expect(githubReady(1_000)).toBe(false);
    noteGithubRate(rate(4000), 1_500);
    expect(githubReady(1_000)).toBe(true);
  });

  it("retries a failing source later after each failure, up to 15 minutes", () => {
    expect(sourceRetryAt(0, 0)).toBe(0);
    expect(sourceRetryAt(1, 0)).toBe(minute);
    expect(sourceRetryAt(3, 0)).toBe(4 * minute);
    expect(sourceRetryAt(10, 0)).toBe(15 * minute);
  });

  it("wakes the dot at most once a minute, moving a config off the old 5-minute default", () => {
    const old = {
      enabled: true,
      userDisabled: false,
      hookPath: null,
      origin: null,
      sources: { github: true, slack: true, calendar: true },
    };
    expect(sanitizeConfig({ ...old, minGapMinutes: 5 }).minGapMinutes).toBe(1);
    expect(sanitizeConfig({ ...old, minGapMinutes: 10 }).minGapMinutes).toBe(10);
    expect(sanitizeConfig({ ...old, minGapMinutes: 5, version: 2 }).minGapMinutes).toBe(5);
  });
});
