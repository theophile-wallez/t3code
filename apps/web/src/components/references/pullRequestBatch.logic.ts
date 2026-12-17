// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import {
  pullRequestPhase,
  pullRequestReview,
  type PullRequestChipData,
  type PullRequestPhase,
} from "./referenceHooks";

export interface PullRequestBatchRef {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly key: string;
}

export interface PullRequestBatchSummary {
  readonly total: number;
  readonly failing: number;
  readonly running: number;
  readonly passed: number;
  readonly merged: number;
  readonly closed: number;
  readonly loading: number;
  readonly unavailable: number;
  readonly conflicts: number;
  readonly changesRequested: number;
  readonly approved: number;
  readonly draft: number;
}

export interface PullRequestBatchRow {
  readonly pr: PullRequestBatchRef;
  readonly chip: PullRequestChipData | null;
  /** True once a fetch settled with no PR data (404 / error / timeout). */
  readonly unavailable: boolean;
  readonly phase: PullRequestPhase;
  readonly inStack: boolean;
  readonly railTop: boolean;
  readonly railBottom: boolean;
  readonly forkDepth: number;
  /** 1-based position inside its stack chain (null when standalone). */
  readonly stackIndex: number | null;
}

export interface PullRequestBatchSection {
  readonly id: string;
  readonly label: string | null;
  readonly baseBranch: string | null;
  readonly kind: "batch" | "stack" | "flat";
  readonly rows: ReadonlyArray<PullRequestBatchRow>;
  readonly summary: PullRequestBatchSummary;
  readonly defaultOpen: boolean;
}

export interface PullRequestBatchPlan {
  readonly pullRequests: ReadonlyArray<PullRequestBatchRef>;
  readonly summary: PullRequestBatchSummary;
  readonly multiRepo: boolean;
  readonly hasStack: boolean;
  readonly hasLabeledBatches: boolean;
  readonly singleStackBase: string | null;
  readonly sections: ReadonlyArray<PullRequestBatchSection>;
  readonly defaultOpen: boolean;
}

export const MIN_BATCH_PULL_REQUESTS = 3;
export const AUTO_EXPAND_MAX_PULL_REQUESTS = 5;

const LINK_OR_PR_URL =
  /!?\[[^\]\n]+\]\(((?:https?|t3-thread|t3-context):\/\/[^\s)]+)\)|(https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#][^\s<>().,!?:;'"]*)?)/g;
const PR_URL_EXACT = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#]\S*)?$/;
const BARE_PR_NUMBER = /(^|[\s(])#(\d{3,7})\b/g;
const MARKDOWN_LIST_LINE = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const INLINE_BATCH_START =
  /\b((?:Batch|Phase|Part|Stage|Wave|Stack|Group|Train)\s+[A-Za-z0-9]+)(?:\s*[—–:-]\s*([^()\n]{1,40}?))?\s*\(/gi;
const SECTION_HEADING_LINE = /^\s*#{1,6}\s+(.+?)\s*$/;
const BOLD_HEADING_LINE = /^\s*\*\*([^*\n]{1,60})\*\*:?\s*$/;
const LABELED_LINE =
  /^\s*(?:[-*+•]\s+)?(?:\*\*)?((?:Batch|Phase|Part|Stage|Wave|Stack|Group|Train)\s+[A-Za-z0-9]+(?:\s*[—–-]\s*[^:\n*]{1,40}?)?)(?:\*\*)?\s*:\s*(.*)$/i;

export function pullRequestKey(repo: string, number: number) {
  return `${repo.toLowerCase()}#${number}`;
}

function makeRef(repo: string, number: number): PullRequestBatchRef {
  return {
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    key: pullRequestKey(repo, number),
  };
}

/** Removes fenced code blocks so example URLs inside code fences never pollute PR batches. */
function stripFencedCodeBlocks(text: string): string {
  const lines = text.split("\n");
  const out: Array<string> = [];
  let fence: string | null = null;
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    if (fence === null) {
      if (marker) {
        fence = marker[0]!.repeat(marker.length);
        out.push("");
      } else {
        out.push(line);
      }
    } else if (
      marker !== null &&
      marker[0] === fence[0] &&
      marker.length >= fence.length &&
      /^\s*(`{3,}|~{3,})\s*$/.test(line)
    ) {
      fence = null;
      out.push("");
    } else {
      out.push("");
    }
  }
  return out.join("\n");
}

function scanPullRequests(
  text: string,
  defaultRepo: string | null,
  seen: Set<string>,
): Array<PullRequestBatchRef> {
  const results: Array<PullRequestBatchRef> = [];
  const push = (repo: string, number: number) => {
    const key = pullRequestKey(repo, number);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(makeRef(repo, number));
  };
  const scanBare = (plain: string) => {
    if (!defaultRepo) return;
    for (const match of plain.matchAll(BARE_PR_NUMBER)) {
      push(defaultRepo, Number(match[2]));
    }
  };
  let from = 0;
  for (const match of text.matchAll(LINK_OR_PR_URL)) {
    if (match.index > from) scanBare(text.slice(from, match.index));
    const markdownHref = match[1];
    if (markdownHref !== undefined) {
      const parsed = PR_URL_EXACT.exec(markdownHref);
      if (parsed) push(parsed[1] ?? "", Number(parsed[2]));
    } else if (match[3] && match[4]) {
      push(match[3], Number(match[4]));
    }
    from = match.index + match[0].length;
  }
  if (from < text.length) scanBare(text.slice(from));
  return results;
}

/** Distinct GitHub PRs a message references, in order of first appearance. */
export function extractPullRequests(
  text: string,
  defaultRepo: string | null = null,
): Array<PullRequestBatchRef> {
  return scanPullRequests(stripFencedCodeBlocks(text), defaultRepo, new Set());
}

/**
 * Whether a message should switch inline PR chips to compact micro-pills and show the PR batch
 * card underneath. Purely synchronous on the message text so layout never shifts after fetches.
 */
export function isPullRequestBatch(text: string, defaultRepo: string | null = null): boolean {
  const clean = stripFencedCodeBlocks(text);
  const prs = scanPullRequests(clean, defaultRepo, new Set());
  if (prs.length >= MIN_BATCH_PULL_REQUESTS) return true;
  if (prs.length < 2) return false;
  // Two PRs still earn a card when written as an explicit list or labeled batch.
  const listLinesWithPr = clean
    .split("\n")
    .filter(
      (line) =>
        MARKDOWN_LIST_LINE.test(line) && scanPullRequests(line, defaultRepo, new Set()).length > 0,
    ).length;
  if (listLinesWithPr >= 2) return true;
  return extractLabeledBatches(clean, defaultRepo) !== null;
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function cleanSectionLabel(raw: string): string {
  return raw
    .replace(/[*_`]/g, "")
    .replace(/\s*:\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface LabeledPullRequestBatch {
  readonly label: string | null;
  readonly pullRequests: ReadonlyArray<PullRequestBatchRef>;
}

/**
 * Detects explicitly labeled batches such as `Batch 1 (#1 to #2), Batch 2 (#3 to #4)` or
 * markdown headings (`### Batch 1` / `**Batch 1:**`). Returns null when fewer than two labeled
 * groups contain PRs so an ordinary single heading doesn't add noise.
 */
export function extractLabeledBatches(
  text: string,
  defaultRepo: string | null = null,
): ReadonlyArray<LabeledPullRequestBatch> | null {
  const clean = stripFencedCodeBlocks(text);

  // 1. Inline parenthetical batches: `Batch 1 ([#1](url) to [#2](url)), Batch 2 (...)`
  const inlineGroups: Array<LabeledPullRequestBatch> = [];
  const inlineSeen = new Set<string>();
  let cursor = 0;
  for (const match of clean.matchAll(INLINE_BATCH_START)) {
    if (match.index < cursor) continue;
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(clean, openIndex);
    if (closeIndex === -1) continue;
    const inner = clean.slice(openIndex + 1, closeIndex);
    const prs = scanPullRequests(inner, defaultRepo, inlineSeen);
    if (prs.length > 0) {
      const baseLabel = cleanSectionLabel(match[1] ?? "");
      const subtitle = match[2] ? cleanSectionLabel(match[2]) : "";
      inlineGroups.push({
        label: subtitle ? `${baseLabel}: ${subtitle}` : baseLabel,
        pullRequests: prs,
      });
    }
    cursor = closeIndex + 1;
  }
  if (inlineGroups.length >= 2) {
    const all = scanPullRequests(clean, defaultRepo, new Set());
    const remaining = all.filter((pr) => !inlineSeen.has(pr.key));
    if (remaining.length > 0) {
      inlineGroups.push({ label: "Other", pullRequests: remaining });
    }
    return inlineGroups;
  }

  // 2. Line-oriented sections: markdown headings, bold headings, or `Batch 1: ...` lines.
  const lineGroups: Array<{ label: string | null; pullRequests: Array<PullRequestBatchRef> }> = [];
  const lineSeen = new Set<string>();
  let current: { label: string | null; pullRequests: Array<PullRequestBatchRef> } = {
    label: null,
    pullRequests: [],
  };
  const commit = () => {
    if (current.pullRequests.length > 0) lineGroups.push(current);
  };
  for (const line of clean.split("\n")) {
    const heading = SECTION_HEADING_LINE.exec(line);
    if (heading) {
      commit();
      current = { label: cleanSectionLabel(heading[1] ?? ""), pullRequests: [] };
      continue;
    }
    const bold = BOLD_HEADING_LINE.exec(line);
    if (bold && scanPullRequests(line, defaultRepo, new Set()).length === 0) {
      commit();
      current = { label: cleanSectionLabel(bold[1] ?? ""), pullRequests: [] };
      continue;
    }
    const labeled = LABELED_LINE.exec(line);
    if (labeled) {
      commit();
      current = {
        label: cleanSectionLabel(labeled[1] ?? ""),
        pullRequests: scanPullRequests(labeled[2] ?? "", defaultRepo, lineSeen),
      };
      continue;
    }
    const found = scanPullRequests(line, defaultRepo, lineSeen);
    if (found.length > 0) current.pullRequests.push(...found);
  }
  commit();

  const labeledCount = lineGroups.filter((group) => group.label !== null).length;
  return labeledCount >= 2 ? lineGroups : null;
}

export function summarizePullRequests(
  pullRequests: ReadonlyArray<PullRequestBatchRef>,
  chipsByKey: ReadonlyMap<string, PullRequestChipData | null>,
  loadedByKey?: ReadonlyMap<string, boolean>,
): PullRequestBatchSummary {
  let failing = 0;
  let running = 0;
  let passed = 0;
  let merged = 0;
  let closed = 0;
  let loading = 0;
  let unavailable = 0;
  let conflicts = 0;
  let changesRequested = 0;
  let approved = 0;
  let draft = 0;

  for (const pr of pullRequests) {
    const chip = chipsByKey.get(pr.key) ?? null;
    const phase = pullRequestPhase(chip);
    if (phase === "failing") failing += 1;
    else if (phase === "running") running += 1;
    else if (phase === "passed") passed += 1;
    else if (phase === "merged") merged += 1;
    else if (phase === "closed") closed += 1;
    else if (loadedByKey?.get(pr.key) === true) unavailable += 1;
    else loading += 1;

    if (chip?.state === "OPEN") {
      if (chip.mergeable === "CONFLICTING") conflicts += 1;
      const review = pullRequestReview(chip)?.kind;
      if (review === "changes") changesRequested += 1;
      else if (review === "approved") approved += 1;
      if (chip.draft) draft += 1;
    }
  }

  return {
    total: pullRequests.length,
    failing,
    running,
    passed,
    merged,
    closed,
    loading,
    unavailable,
    conflicts,
    changesRequested,
    approved,
    draft,
  };
}

interface StackComponent {
  readonly baseBranch: string | null;
  readonly rows: ReadonlyArray<PullRequestBatchRow>;
  readonly isStack: boolean;
}

/**
 * Groups PRs into connected `base -> head` stack chains (base first, tip last) within each repo,
 * keeping original mention order for roots and siblings and staying safe against cycles.
 */
export function organizePullRequestStacks(
  pullRequests: ReadonlyArray<PullRequestBatchRef>,
  chipsByKey: ReadonlyMap<string, PullRequestChipData | null>,
  loadedByKey?: ReadonlyMap<string, boolean>,
): ReadonlyArray<StackComponent> {
  const byKey = new Map(pullRequests.map((pr) => [pr.key, pr]));
  const headByRepo = new Map<string, Map<string, string>>();
  for (const pr of pullRequests) {
    const head = chipsByKey.get(pr.key)?.head?.trim();
    if (!head) continue;
    const repoKey = pr.repo.toLowerCase();
    let heads = headByRepo.get(repoKey);
    if (!heads) {
      heads = new Map();
      headByRepo.set(repoKey, heads);
    }
    if (!heads.has(head)) heads.set(head, pr.key);
  }

  const parentByKey = new Map<string, string>();
  const childrenByKey = new Map<string, Array<string>>();
  for (const pr of pullRequests) {
    const chip = chipsByKey.get(pr.key);
    const base = chip?.base?.trim();
    const head = chip?.head?.trim();
    if (!base || base === head) continue;
    const parentKey = headByRepo.get(pr.repo.toLowerCase())?.get(base);
    if (!parentKey || parentKey === pr.key) continue;
    parentByKey.set(pr.key, parentKey);
    const siblings = childrenByKey.get(parentKey) ?? [];
    siblings.push(pr.key);
    childrenByKey.set(parentKey, siblings);
  }

  const visited = new Set<string>();
  const components: Array<StackComponent> = [];

  const collectComponent = (rootKey: string) => {
    const ordered: Array<{ key: string; forkDepth: number }> = [];
    const visit = (key: string, forkDepth: number) => {
      if (visited.has(key)) return;
      visited.add(key);
      ordered.push({ key, forkDepth });
      const children = (childrenByKey.get(key) ?? []).filter((child) => !visited.has(child));
      const forks = children.length > 1;
      for (const child of children) {
        visit(child, forks ? Math.min(forkDepth + 1, 3) : forkDepth);
      }
    };
    visit(rootKey, 0);

    const isStack = ordered.length >= 2;
    const rootChip = chipsByKey.get(rootKey) ?? null;
    const rows: Array<PullRequestBatchRow> = ordered.map(({ key, forkDepth }, index) => {
      const pr = byKey.get(key)!;
      const chip = chipsByKey.get(key) ?? null;
      return {
        pr,
        chip,
        unavailable: chip === null && loadedByKey?.get(key) === true,
        phase: pullRequestPhase(chip),
        inStack: isStack,
        railTop: isStack && index > 0,
        railBottom: isStack && index < ordered.length - 1,
        forkDepth: isStack ? forkDepth : 0,
        stackIndex: isStack ? index + 1 : null,
      };
    });
    components.push({
      baseBranch: isStack && !parentByKey.has(rootKey) ? rootChip?.base?.trim() || null : null,
      rows,
      isStack,
    });
  };

  // Start from true roots first, preserving original mention order.
  for (const pr of pullRequests) {
    if (!parentByKey.has(pr.key) && !visited.has(pr.key)) collectComponent(pr.key);
  }
  // Break any cycle deterministically in original mention order.
  for (const pr of pullRequests) {
    if (!visited.has(pr.key)) collectComponent(pr.key);
  }

  return components;
}

/** Builds the complete view-model for a PR batch / stack card. */
export function buildPullRequestBatchPlan(
  text: string,
  chipsByKey: ReadonlyMap<string, PullRequestChipData | null>,
  defaultRepo: string | null = null,
  loadedByKey?: ReadonlyMap<string, boolean>,
): PullRequestBatchPlan {
  const pullRequests = extractPullRequests(text, defaultRepo);
  const summary = summarizePullRequests(pullRequests, chipsByKey, loadedByKey);
  const multiRepo = new Set(pullRequests.map((pr) => pr.repo.toLowerCase())).size > 1;
  const labeledBatches = extractLabeledBatches(text, defaultRepo);

  if (labeledBatches !== null) {
    const sectionsCollapsedByDefault = pullRequests.length > AUTO_EXPAND_MAX_PULL_REQUESTS;
    let hasStack = false;
    const sections: Array<PullRequestBatchSection> = labeledBatches.map((batch, index) => {
      const components = organizePullRequestStacks(batch.pullRequests, chipsByKey, loadedByKey);
      const rows = components.flatMap((component) => component.rows);
      const batchHasStack = components.some((component) => component.isStack);
      if (batchHasStack) hasStack = true;
      const singleBase =
        components.length === 1 && components[0]?.isStack ? components[0].baseBranch : null;
      return {
        id: `batch:${index}:${batch.label ?? "unlabeled"}`,
        label: batch.label,
        baseBranch: singleBase,
        kind: "batch",
        rows,
        summary: summarizePullRequests(batch.pullRequests, chipsByKey, loadedByKey),
        defaultOpen: !sectionsCollapsedByDefault,
      };
    });
    return {
      pullRequests,
      summary,
      multiRepo,
      hasStack,
      hasLabeledBatches: true,
      singleStackBase: null,
      sections,
      defaultOpen: true,
    };
  }

  const components = organizePullRequestStacks(pullRequests, chipsByKey, loadedByKey);
  const stacks = components.filter((component) => component.isStack);
  const standaloneRows = components
    .filter((component) => !component.isStack)
    .flatMap((component) => component.rows);
  const defaultOpen = pullRequests.length <= AUTO_EXPAND_MAX_PULL_REQUESTS;

  if (stacks.length === 1 && standaloneRows.length === 0) {
    const only = stacks[0]!;
    return {
      pullRequests,
      summary,
      multiRepo,
      hasStack: true,
      hasLabeledBatches: false,
      singleStackBase: only.baseBranch,
      sections: [
        {
          id: "stack:0",
          label: null,
          baseBranch: only.baseBranch,
          kind: "stack",
          rows: only.rows,
          summary,
          defaultOpen: true,
        },
      ],
      defaultOpen,
    };
  }

  if (stacks.length > 0) {
    const sections: Array<PullRequestBatchSection> = stacks.map((stack, index) => {
      const prs = stack.rows.map((row) => row.pr);
      return {
        id: `stack:${index}`,
        label: stacks.length > 1 ? `Stack ${index + 1}` : "Stack",
        baseBranch: stack.baseBranch,
        kind: "stack",
        rows: stack.rows,
        summary: summarizePullRequests(prs, chipsByKey, loadedByKey),
        defaultOpen: true,
      };
    });
    if (standaloneRows.length > 0) {
      const prs = standaloneRows.map((row) => row.pr);
      sections.push({
        id: "standalone",
        label: "Other",
        baseBranch: null,
        kind: "flat",
        rows: standaloneRows,
        summary: summarizePullRequests(prs, chipsByKey, loadedByKey),
        defaultOpen: true,
      });
    }
    return {
      pullRequests,
      summary,
      multiRepo,
      hasStack: true,
      hasLabeledBatches: false,
      singleStackBase: null,
      sections,
      defaultOpen,
    };
  }

  return {
    pullRequests,
    summary,
    multiRepo,
    hasStack: false,
    hasLabeledBatches: false,
    singleStackBase: null,
    sections: [
      {
        id: "flat",
        label: null,
        baseBranch: null,
        kind: "flat",
        rows: standaloneRows,
        summary,
        defaultOpen: true,
      },
    ],
    defaultOpen,
  };
}
