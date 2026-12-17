import { describe, expect, it } from "vite-plus/test";

import {
  buildPullRequestBatchPlan,
  extractLabeledBatches,
  extractPullRequests,
  isPullRequestBatch,
  organizePullRequestStacks,
  pullRequestKey,
  summarizePullRequests,
} from "./pullRequestBatch.logic";
import type { PullRequestChipData } from "./referenceHooks";

function makeChip(overrides: Partial<PullRequestChipData> = {}): PullRequestChipData {
  return {
    title: "feat(ui): example change",
    state: "OPEN",
    draft: false,
    head: null,
    base: "main",
    reviewDecision: null,
    mergeable: "MERGEABLE",
    queuePosition: null,
    checks: { total: 4, done: 4, failed: 0 },
    ...overrides,
  };
}

const prUrl = (number: number, repo = "acme/app") => `https://github.com/${repo}/pull/${number}`;

describe("extractPullRequests", () => {
  it("extracts deduplicated PR URLs and bare numbers in order of appearance", () => {
    const text = `Check [#101](${prUrl(101)}), ${prUrl(102)}, #103, and again #101 plus ${prUrl(104, "acme/docs")}.`;
    expect(extractPullRequests(text, "acme/app")).toEqual([
      { repo: "acme/app", number: 101, url: prUrl(101), key: "acme/app#101" },
      { repo: "acme/app", number: 102, url: prUrl(102), key: "acme/app#102" },
      { repo: "acme/app", number: 103, url: prUrl(103), key: "acme/app#103" },
      { repo: "acme/docs", number: 104, url: prUrl(104, "acme/docs"), key: "acme/docs#104" },
    ]);
  });

  it("does not mis-attribute markdown PR link labels to defaultRepo", () => {
    const text = `See [#500](${prUrl(500, "acme/other")}) and #501.`;
    expect(extractPullRequests(text, "acme/app").map((pr) => pr.key)).toEqual([
      "acme/other#500",
      "acme/app#501",
    ]);
  });

  it("ignores PR URLs inside fenced code blocks", () => {
    const text = [
      `Real PR: ${prUrl(101)}`,
      "```",
      `Example: ${prUrl(201)} ${prUrl(202)} ${prUrl(203)}`,
      "```",
    ].join("\n");
    expect(extractPullRequests(text).map((pr) => pr.number)).toEqual([101]);
  });
});

describe("isPullRequestBatch", () => {
  it("triggers for 3 or more distinct PRs", () => {
    expect(isPullRequestBatch(`${prUrl(1)} ${prUrl(2)} ${prUrl(3)}`)).toBe(true);
    expect(isPullRequestBatch("Rebased #101, #102, and #103.", "acme/app")).toBe(true);
  });

  it("does not trigger for 1 PR or 2 casual prose PRs", () => {
    expect(isPullRequestBatch(`CI failed on ${prUrl(1)}`)).toBe(false);
    expect(isPullRequestBatch(`Once ${prUrl(1)} merges I will rebase ${prUrl(2)}.`)).toBe(false);
    expect(isPullRequestBatch(`${prUrl(1)} and ${prUrl(1)} again`)).toBe(false);
  });

  it("triggers for 2 PRs in an explicit markdown list or labeled batches", () => {
    expect(isPullRequestBatch(`- ${prUrl(1)}\n- ${prUrl(2)}`)).toBe(true);
    expect(isPullRequestBatch(`Batch 1 (${prUrl(1)}), Batch 2 (${prUrl(2)})`)).toBe(true);
  });
});

describe("extractLabeledBatches", () => {
  it("parses inline parenthetical batches containing markdown links with nested parens", () => {
    const text = [
      `Every PR across Batch 1 ([#101](${prUrl(101)}) to [#102](${prUrl(102)})),`,
      `Batch 2 ([#103](${prUrl(103)}) to [#104](${prUrl(104)})),`,
      `Batch 3 ([#105](${prUrl(105)}) to [#106](${prUrl(106)})),`,
      `and [#107](${prUrl(107)}) is mergeable — conflicts on #108 and #109 are gone.`,
    ].join(" ");

    const batches = extractLabeledBatches(text, "acme/app");
    expect(
      batches?.map((b) => ({ label: b.label, numbers: b.pullRequests.map((p) => p.number) })),
    ).toEqual([
      { label: "Batch 1", numbers: [101, 102] },
      { label: "Batch 2", numbers: [103, 104] },
      { label: "Batch 3", numbers: [105, 106] },
      { label: "Other", numbers: [107, 108, 109] },
    ]);
  });

  it("parses markdown headings and bold section headers", () => {
    const text = [
      "### Batch 1 — Header",
      `- ${prUrl(101)}`,
      `- ${prUrl(102)}`,
      "",
      "### Batch 2 — Empty states",
      `- ${prUrl(103)}`,
      `- ${prUrl(104)}`,
    ].join("\n");
    const batches = extractLabeledBatches(text);
    expect(
      batches?.map((b) => ({ label: b.label, numbers: b.pullRequests.map((p) => p.number) })),
    ).toEqual([
      { label: "Batch 1 — Header", numbers: [101, 102] },
      { label: "Batch 2 — Empty states", numbers: [103, 104] },
    ]);
  });

  it("returns null when only one heading wraps the PRs", () => {
    const text = `## Summary\n- ${prUrl(101)}\n- ${prUrl(102)}\n- ${prUrl(103)}`;
    expect(extractLabeledBatches(text)).toBeNull();
  });
});

describe("organizePullRequestStacks", () => {
  it("orders a stacked chain from base to tip regardless of mention order", () => {
    const prs = extractPullRequests(`${prUrl(103)} ${prUrl(101)} ${prUrl(102)}`);
    const chips = new Map<string, PullRequestChipData | null>([
      [pullRequestKey("acme/app", 101), makeChip({ head: "feat/step-1", base: "main" })],
      [pullRequestKey("acme/app", 102), makeChip({ head: "feat/step-2", base: "feat/step-1" })],
      [pullRequestKey("acme/app", 103), makeChip({ head: "feat/step-3", base: "feat/step-2" })],
    ]);

    const components = organizePullRequestStacks(prs, chips);
    expect(components).toHaveLength(1);
    expect(components[0]?.isStack).toBe(true);
    expect(components[0]?.baseBranch).toBe("main");
    expect(
      components[0]?.rows.map((r) => ({
        number: r.pr.number,
        railTop: r.railTop,
        railBottom: r.railBottom,
        forkDepth: r.forkDepth,
        stackIndex: r.stackIndex,
      })),
    ).toEqual([
      { number: 101, railTop: false, railBottom: true, forkDepth: 0, stackIndex: 1 },
      { number: 102, railTop: true, railBottom: true, forkDepth: 0, stackIndex: 2 },
      { number: 103, railTop: true, railBottom: false, forkDepth: 0, stackIndex: 3 },
    ]);
  });

  it("indents branching forks while keeping linear stacks flat on one rail", () => {
    const prs = extractPullRequests(`${prUrl(10)} ${prUrl(11)} ${prUrl(12)}`);
    const chips = new Map<string, PullRequestChipData | null>([
      [pullRequestKey("acme/app", 10), makeChip({ head: "feat/base", base: "main" })],
      [pullRequestKey("acme/app", 11), makeChip({ head: "feat/a", base: "feat/base" })],
      [pullRequestKey("acme/app", 12), makeChip({ head: "feat/b", base: "feat/base" })],
    ]);
    const components = organizePullRequestStacks(prs, chips);
    expect(components[0]?.rows.map((r) => ({ n: r.pr.number, forkDepth: r.forkDepth }))).toEqual([
      { n: 10, forkDepth: 0 },
      { n: 11, forkDepth: 1 },
      { n: 12, forkDepth: 1 },
    ]);
  });

  it("does not stack PRs across different repositories and survives cycles", () => {
    const prs = extractPullRequests(
      `${prUrl(1, "acme/a")} ${prUrl(2, "acme/b")} ${prUrl(3, "acme/a")} ${prUrl(4, "acme/a")}`,
    );
    const chips = new Map<string, PullRequestChipData | null>([
      [pullRequestKey("acme/a", 1), makeChip({ head: "branch-1", base: "main" })],
      [pullRequestKey("acme/b", 2), makeChip({ head: "branch-2", base: "branch-1" })],
      [pullRequestKey("acme/a", 3), makeChip({ head: "cyc-a", base: "cyc-b" })],
      [pullRequestKey("acme/a", 4), makeChip({ head: "cyc-b", base: "cyc-a" })],
    ]);
    const components = organizePullRequestStacks(prs, chips);
    expect(
      components.map((c) => ({
        isStack: c.isStack,
        baseBranch: c.baseBranch,
        nums: c.rows.map((r) => r.pr.number),
      })),
    ).toEqual([
      { isStack: false, baseBranch: null, nums: [1] },
      { isStack: false, baseBranch: null, nums: [2] },
      { isStack: true, baseBranch: null, nums: [3, 4] },
    ]);
  });
});

describe("summarizePullRequests & buildPullRequestBatchPlan", () => {
  it("computes aggregate CI, lifecycle, conflict, and review counts", () => {
    const prs = extractPullRequests(`${prUrl(1)} ${prUrl(2)} ${prUrl(3)} ${prUrl(4)}`);
    const chips = new Map<string, PullRequestChipData | null>([
      [
        pullRequestKey("acme/app", 1),
        makeChip({ checks: { total: 5, done: 5, failed: 0 }, reviewDecision: "APPROVED" }),
      ],
      [
        pullRequestKey("acme/app", 2),
        // GitHub says approved, but lgtm still waits on a second owner team.
        makeChip({
          checks: { total: 5, done: 3, failed: 0 },
          draft: true,
          reviewDecision: "APPROVED",
          approvals: { met: 1, total: 2, missing: ["@acme/design"] },
        }),
      ],
      [
        pullRequestKey("acme/app", 3),
        makeChip({
          checks: { total: 5, done: 5, failed: 2 },
          mergeable: "CONFLICTING",
          reviewDecision: "CHANGES_REQUESTED",
        }),
      ],
      [pullRequestKey("acme/app", 4), makeChip({ state: "MERGED" })],
    ]);

    expect(summarizePullRequests(prs, chips)).toEqual({
      total: 4,
      failing: 1,
      running: 1,
      passed: 1,
      merged: 1,
      closed: 0,
      loading: 0,
      unavailable: 0,
      conflicts: 1,
      changesRequested: 1,
      approved: 1,
      draft: 1,
    });
  });

  it("distinguishes loading PRs from failed/unavailable lookups", () => {
    const chips = new Map<string, PullRequestChipData | null>([
      [pullRequestKey("acme/app", 1), makeChip()],
      [pullRequestKey("acme/app", 2), null],
      [pullRequestKey("acme/app", 3), null],
    ]);
    const loaded = new Map<string, boolean>([
      [pullRequestKey("acme/app", 1), true],
      [pullRequestKey("acme/app", 2), true],
      [pullRequestKey("acme/app", 3), false],
    ]);
    const plan = buildPullRequestBatchPlan(
      `${prUrl(1)} ${prUrl(2)} ${prUrl(3)}`,
      chips,
      null,
      loaded,
    );
    expect(plan.summary.passed).toBe(1);
    expect(plan.summary.unavailable).toBe(1);
    expect(plan.summary.loading).toBe(1);
    expect(plan.sections[0]?.rows.map((row) => row.unavailable)).toEqual([false, true, false]);
  });

  it("expands small batches by default and collapses large ungrouped trains by default", () => {
    const small = `${prUrl(1)} ${prUrl(2)} ${prUrl(3)} ${prUrl(4)}`;
    const large = Array.from({ length: 8 }, (_, i) => prUrl(10 + i)).join(" ");
    const empty = new Map<string, PullRequestChipData | null>();

    expect(buildPullRequestBatchPlan(small, empty).defaultOpen).toBe(true);
    expect(buildPullRequestBatchPlan(large, empty).defaultOpen).toBe(false);
  });

  it("keeps large labeled batch cards open with compact collapsible batch sections", () => {
    const text = [
      `Batch 1 (${prUrl(1)}, ${prUrl(2)}),`,
      `Batch 2 (${prUrl(3)}, ${prUrl(4)}),`,
      `Batch 3 (${prUrl(5)}, ${prUrl(6)})`,
    ].join(" ");
    const plan = buildPullRequestBatchPlan(text, new Map());
    expect(plan.defaultOpen).toBe(true);
    expect(plan.hasLabeledBatches).toBe(true);
    expect(plan.sections.map((s) => ({ label: s.label, defaultOpen: s.defaultOpen }))).toEqual([
      { label: "Batch 1", defaultOpen: false },
      { label: "Batch 2", defaultOpen: false },
      { label: "Batch 3", defaultOpen: false },
    ]);
  });
});
