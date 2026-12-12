import { describe, expect, it } from "vite-plus/test";

import { diffWorld, mergeSnapshots, type WorldSnapshot } from "../../../vite/forkDotEvents";
import {
  DEFAULT_EVERY_MINUTES,
  evaluatePullRequest,
  githubNotBefore,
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
  sanitizeConfig,
  sourceRetryAt,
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

  it("still reports Slack review reactions when GitHub failed to read", () => {
    const before = world({ reactions: { [pr().url]: { eyes: [] } } });
    const after = world({ pullRequests: null, reactions: { [pr().url]: { eyes: ["Alex"] } } });
    expect(diffWorld(before, after, "me", new Set()).map((event) => event.text)).toEqual([
      expect.stringContaining("Alex started reviewing"),
    ]);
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
    expect(githubNotBefore(null, 0)).toBe(0);
    expect(githubNotBefore(rate(4000), 0)).toBe(0);
    expect(githubNotBefore(rate(900), 0)).toBe(5 * minute);
    expect(githubNotBefore(rate(100), 0)).toBe(40 * minute);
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
