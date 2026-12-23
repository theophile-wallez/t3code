import { describe, expect, it } from "vite-plus/test";

import {
  pullRequestTracker,
  trackerAttention,
  trackerStage,
  trackerSummary,
} from "./pullRequestTracker.logic";
import type { PullRequestChipData } from "./referenceHooks";

const chip = (patch: Partial<PullRequestChipData> = {}): PullRequestChipData => ({
  title: "feat: things",
  state: "OPEN",
  draft: false,
  headSha: "a1",
  reviewDecision: "REVIEW_REQUIRED",
  approvals: { met: 0, total: 2, missing: ["@acme/iam", "@acme/billing"] },
  ci: {
    state: "SUCCESS",
    total: 1,
    done: 1,
    failed: 0,
    failing: [],
    failingUrl: null,
    build: null,
  },
  checks: { total: 3, done: 3, failed: 0 },
  ...patch,
});

const red = {
  state: "FAILURE" as const,
  total: 1,
  done: 1,
  failed: 1,
  failing: ["test"],
  failingUrl: "https://buildkite.com/acme/app/builds/1",
  build: null,
};

describe("pullRequestTracker", () => {
  it("advances a PR from draft to merged, naming what it waits on", () => {
    const draft = pullRequestTracker(chip({ draft: true }));
    expect(draft.headline).toBe("Draft · CI green");
    expect(draft.steps.map((step) => step.status)).toEqual([
      "active",
      "done",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(pullRequestTracker(chip()).headline).toBe("Reviewable · 0/2 approved");
    const failing = pullRequestTracker(chip({ draft: true, ci: red }));
    expect(failing.tone).toBe("failed");
    expect(failing.steps[1]).toMatchObject({ status: "failed", href: red.failingUrl });
    const merged = pullRequestTracker(
      chip({ state: "MERGED", mergeCommit: "8f3c2a1d9e", mergedAt: "2026-12-23T10:00:00Z" }),
    );
    expect(merged.headline).toBe("Merged 8f3c2a1");
    expect(merged.steps.every((step) => step.status === "done")).toBe(true);
  });
});

describe("collapsed strip summary", () => {
  const stageOf = (patch: Partial<PullRequestChipData>) =>
    trackerStage(pullRequestTracker(chip(patch)));
  const approved = {
    reviewDecision: "APPROVED" as const,
    approvals: { met: 2, total: 2, missing: [] },
  };

  it("sums up where the PRs stand, most pressing first", () => {
    const stages = [
      stageOf({ draft: true }),
      stageOf({ draft: true }),
      stageOf(approved),
      stageOf({ draft: true, ci: red }),
      stageOf({}),
    ];
    expect(trackerSummary(stages, 5)).toBe(
      "5 PRs · 1 failing · 1 ready to merge · 1 reviewable · 2 drafts",
    );
    expect(trackerSummary([stageOf({ draft: true })], 1)).toBe("1 PR · 1 draft");
  });

  it("asks for the author on red CI, reviewable or approved, once per head", () => {
    expect(trackerAttention(stageOf({ draft: true }), "a1")).toBeNull();
    expect(trackerAttention(stageOf({ draft: true, ci: red }), "a1")).toBe("failed:a1");
    expect(trackerAttention(stageOf({}), "a1")).toBe("reviewable:a1");
    expect(trackerAttention(stageOf(approved), "a1")).toBe("approved:a1");
    // A new push failing again is new; the same head failing on a retry is not.
    expect(trackerAttention(stageOf({ ci: red }), "b2")).not.toBe(
      trackerAttention(stageOf({ ci: red }), "a1"),
    );
  });
});
