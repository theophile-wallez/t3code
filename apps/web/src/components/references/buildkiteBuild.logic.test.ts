import { describe, expect, it } from "vite-plus/test";

import { summarizeBuildkiteBuild } from "../../../vite/forkBuildkite";
import {
  buildkitePollDelay,
  describeBuildkiteBuild,
  parseBuildkiteBuildUrl,
  type BuildkiteBuildData,
} from "./buildkiteBuild.logic";

const build = (overrides: Partial<BuildkiteBuildData>): BuildkiteBuildData => ({
  state: "running",
  url: "https://buildkite.com/acme/web-ci/builds/42",
  createdAt: "2026-12-16T10:00:00Z",
  startedAt: "2026-12-16T10:01:00Z",
  finishedAt: null,
  jobs: { total: 10, done: 4, failed: 0 },
  firstFailed: null,
  ...overrides,
});

describe("summarizeBuildkiteBuild", () => {
  it("counts the jobs that run and names the first hard failure", () => {
    const summary = summarizeBuildkiteBuild({
      state: "failing",
      web_url: "https://buildkite.com/acme/web-ci/builds/42",
      started_at: "2026-12-16T10:01:00Z",
      jobs: [
        { type: "waiter", state: "passed" },
        { type: "script", name: ":jest: Unit tests", state: "passed" },
        { type: "script", name: "Lint", state: "failed", soft_failed: true },
        {
          type: "script",
          name: ":playwright: Browser  tests",
          state: "timed_out",
          web_url: "https://buildkite.com/acme/web-ci/builds/42#job-1",
        },
        { type: "script", name: "Deploy", state: "failed" },
        { type: "script", name: "Skipped", state: "broken" },
        { type: "trigger", name: "Downstream", state: "running" },
        { type: "manual", state: "blocked" },
      ],
    });
    expect(summary).toMatchObject({
      state: "failing",
      jobs: { total: 5, done: 4, failed: 2 },
      firstFailed: {
        name: "Browser tests",
        url: "https://buildkite.com/acme/web-ci/builds/42#job-1",
      },
    });
  });
});

describe("describeBuildkiteBuild", () => {
  const now = Date.parse("2026-12-16T10:07:30Z");

  it("shows progress and elapsed time while running, and the duration once passed", () => {
    expect(describeBuildkiteBuild(build({}), now)).toMatchObject({
      tone: "running",
      label: "Running",
      detail: "4/10 · 6m",
    });
    expect(
      describeBuildkiteBuild(
        build({
          state: "passed",
          finishedAt: "2026-12-16T11:13:00Z",
          jobs: { total: 10, done: 10, failed: 0 },
        }),
        now,
      ),
    ).toMatchObject({ tone: "passed", label: "Passed", detail: "1h 12m" });
  });

  it("names the failed count and first failed job, while failing and once failed", () => {
    const firstFailed = { name: "Browser tests", url: null };
    const failing = build({
      state: "failing",
      jobs: { total: 10, done: 6, failed: 2 },
      firstFailed,
    });
    expect(describeBuildkiteBuild(failing, now)).toMatchObject({
      tone: "failed",
      label: "Failing",
      detail: "2 failed · 6/10 · 6m",
      job: firstFailed,
    });
    expect(describeBuildkiteBuild({ ...failing, state: "failed" }, now)).toMatchObject({
      label: "Failed",
      detail: "2 failed",
      job: firstFailed,
    });
    expect(describeBuildkiteBuild(build({ state: "blocked" }), now).label).toBe("Blocked");
    expect(describeBuildkiteBuild(build({ state: "canceled" }), now).label).toBe("Canceled");
  });
});

describe("buildkitePollDelay", () => {
  it("polls a moving build, slows down while blocked or without a token, and stops once finished", () => {
    const running = buildkitePollDelay(build({}));
    const blocked = buildkitePollDelay(build({ state: "blocked" }));
    const finished = buildkitePollDelay(build({ state: "passed" }));
    expect(running).toBeLessThan(blocked);
    expect(buildkitePollDelay({ auth: "missing" })).toBe(blocked);
    expect(finished).toBeGreaterThanOrEqual(60 * 60_000);
    expect(buildkitePollDelay({ missing: true })).toBe(finished);
  });
});

describe("parseBuildkiteBuildUrl", () => {
  it("reads build links, including job anchors, and ignores pipeline links", () => {
    expect(parseBuildkiteBuildUrl("https://buildkite.com/acme/web-ci/builds/42#job-1")).toEqual({
      org: "acme",
      pipeline: "web-ci",
      number: "42",
    });
    expect(parseBuildkiteBuildUrl("https://buildkite.com/acme/web-ci")).toBeNull();
    expect(parseBuildkiteBuildUrl("https://example.com/acme/web-ci/builds/42")).toBeNull();
  });
});
