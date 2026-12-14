import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "../../index.css";
import ChatMarkdown from "../ChatMarkdown";
import { DotRepoContext, DotText } from "../dot/DotText";
import { pullRequestUrl, type PullRequestChipData } from "./referenceHooks";
import { seedReferenceSnapshot } from "./referenceStore";
import { PullRequestBatchCard } from "./ReferenceSummary";

function seedPr(number: number, data: Partial<PullRequestChipData>, repo = "acme/app") {
  const full: PullRequestChipData = {
    title: `feat(ui): change ${number}`,
    state: "OPEN",
    draft: false,
    head: null,
    base: "main",
    reviewDecision: null,
    mergeable: "MERGEABLE",
    queuePosition: null,
    checks: { total: 6, done: 6, failed: 0 },
    ...data,
  };
  seedReferenceSnapshot(pullRequestUrl(repo, number), full);
}

describe("PullRequestBatchCard & compact inline chips", () => {
  it("renders compact #number micro-pills in DotText when compactPullRequests is enabled", async () => {
    seedPr(401, { title: "feat(groups): add new group page header" });
    seedPr(402, { title: "feat(groups): add breadcrumb switcher" });
    const text =
      "Rebased [#401](https://github.com/acme/app/pull/401) and [#402](https://github.com/acme/app/pull/402).";

    await using compactScreen = await render(
      <DotRepoContext value="acme/app">
        <DotText text={text} compactPullRequests />
      </DotRepoContext>,
    );
    const microChips = compactScreen.container.querySelectorAll('[data-reference-chip="micro"]');
    expect(microChips).toHaveLength(2);
    expect(microChips[0]?.textContent).toBe("#401");
    expect(microChips[1]?.textContent).toBe("#402");

    await using fullScreen = await render(
      <DotRepoContext value="acme/app">
        <DotText text={text} />
      </DotRepoContext>,
    );
    expect(fullScreen.container.textContent).toContain("Add new group page header");
  });

  it("renders compact #number micro-pills in ChatMarkdown when compactPullRequestChips is enabled", async () => {
    seedPr(410, { title: "feat(auth): rotate signing keys" });
    seedPr(411, { title: "feat(auth): verify backup keys" });
    seedPr(412, { title: "feat(auth): retire legacy keys" });
    const text =
      "Updated [#410](https://github.com/acme/app/pull/410), [#411](https://github.com/acme/app/pull/411), and [#412](https://github.com/acme/app/pull/412).";

    await using screen = await render(
      <ChatMarkdown text={text} cwd={undefined} compactPullRequestChips />,
    );
    const microChips = screen.container.querySelectorAll('[data-reference-chip="micro"]');
    expect(microChips).toHaveLength(3);
    expect(Array.from(microChips, (node) => node.textContent)).toEqual(["#410", "#411", "#412"]);
  });

  it("renders an expanded stacked PR batch card with live summary pills and collapse toggle", async () => {
    seedPr(501, {
      title: "feat(groups): new group page header",
      head: "stack/1-header",
      base: "main",
      reviewDecision: "APPROVED",
      checks: { total: 8, done: 8, failed: 0 },
    });
    seedPr(502, {
      title: "feat(groups): breadcrumb switcher",
      head: "stack/2-switcher",
      base: "stack/1-header",
      checks: { total: 8, done: 5, failed: 0 },
      draft: true,
    });
    seedPr(503, {
      title: "fix(groups): empty states on members tab",
      head: "stack/3-empty",
      base: "stack/2-switcher",
      mergeable: "CONFLICTING",
      checks: { total: 8, done: 8, failed: 1, failing: ["web-tests"] },
    });

    const text =
      "Train rebased: https://github.com/acme/app/pull/503 https://github.com/acme/app/pull/501 https://github.com/acme/app/pull/502";

    await using screen = await render(<PullRequestBatchCard text={text} />);
    const card = screen.container.querySelector("[data-pr-batch-card]");
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("3 PRs");
    expect(card?.textContent).toContain("1 failing");
    expect(card?.textContent).toContain("1 running");
    expect(card?.textContent).toContain("1 green");
    expect(card?.textContent).toContain("1 approved");
    expect(card?.textContent).toContain("1 conflict");

    // Stacked base -> tip order regardless of mention order.
    const rows = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-pr-batch-row]"),
      (el) => el.dataset.prBatchRow,
    );
    expect(rows).toEqual(["acme/app#501", "acme/app#502", "acme/app#503"]);

    // Base branch renders as the top stack row, omitted from the expanded header,
    // with one upward arrow connector per stacked PR pointing to its parent row above.
    const baseRow = screen.container.querySelector<HTMLElement>('[data-pr-stack-base="main"]');
    expect(baseRow).not.toBeNull();
    expect(baseRow?.textContent).toBe("main");
    expect(screen.container.querySelector("[data-pr-batch-header-base]")).toBeNull();

    const arrows = Array.from(
      screen.container.querySelectorAll<SVGSVGElement>("[data-pr-stack-arrow]"),
    );
    expect(arrows).toHaveLength(3);

    // Every arrow sits on the exact same vertical rail as the base branch icon and PR rings
    // and stays strictly between adjacent rows without clipping.
    const baseIcon = baseRow!.querySelector<SVGSVGElement>("svg")!;
    const baseIconRect = baseIcon.getBoundingClientRect();
    const baseCenterX = baseIconRect.left + baseIconRect.width / 2;
    const firstArrowRect = arrows[0]!.getBoundingClientRect();
    expect(Math.round(firstArrowRect.width)).toBe(9);
    expect(Math.round(firstArrowRect.height)).toBe(16);
    expect(Math.abs(firstArrowRect.left + firstArrowRect.width / 2 - baseCenterX)).toBeLessThan(1);
    expect(firstArrowRect.top).toBeGreaterThanOrEqual(baseIconRect.bottom);

    const rowEls = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-pr-batch-row]"),
    );
    for (const [index, arrow] of arrows.entries()) {
      const arrowRect = arrow.getBoundingClientRect();
      const rowRect = rowEls[index]!.getBoundingClientRect();
      const ringRect =
        rowEls[index]!.querySelectorAll<SVGSVGElement>("svg")[1]!.getBoundingClientRect();
      expect(Math.abs(arrowRect.left + arrowRect.width / 2 - baseCenterX)).toBeLessThan(1);
      expect(arrowRect.top).toBeLessThan(rowRect.top);
      expect(arrowRect.bottom).toBeGreaterThan(rowRect.top);
      expect(arrowRect.bottom).toBeLessThanOrEqual(ringRect.top);
    }

    // Header button collapses the card and surfaces `↳ main` in the header.
    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(trigger!);
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    const headerBase = screen.container.querySelector<HTMLElement>(
      '[data-pr-batch-header-base="main"]',
    );
    expect(headerBase?.textContent).toContain("↳ main");

    // Re-expanding hides the redundant header label again.
    await userEvent.click(trigger!);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector("[data-pr-batch-header-base]")).toBeNull();
  });

  it("omits the base-branch row and top arrow when a stack has no base branch", async () => {
    seedPr(511, {
      title: "feat(core): step one",
      head: "stack/no-base-1",
      base: null,
    });
    seedPr(512, {
      title: "feat(core): step two",
      head: "stack/no-base-2",
      base: "stack/no-base-1",
    });
    seedPr(513, {
      title: "feat(core): step three",
      head: "stack/no-base-3",
      base: "stack/no-base-2",
    });

    const text =
      "Stack: https://github.com/acme/app/pull/511 https://github.com/acme/app/pull/512 https://github.com/acme/app/pull/513";

    await using screen = await render(<PullRequestBatchCard text={text} />);
    expect(screen.container.querySelector("[data-pr-stack-base]")).toBeNull();
    expect(screen.container.querySelector("[data-pr-batch-header-base]")).toBeNull();

    const rowEls = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-pr-batch-row]"),
    );
    expect(rowEls[0]?.querySelector("[data-pr-stack-arrow]")).toBeNull();
    expect(rowEls[1]?.querySelector("[data-pr-stack-arrow]")).not.toBeNull();
    expect(rowEls[2]?.querySelector("[data-pr-stack-arrow]")).not.toBeNull();

    // Collapsing still does not fabricate a header base label.
    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    );
    await userEvent.click(trigger!);
    expect(screen.container.querySelector("[data-pr-batch-header-base]")).toBeNull();
  });

  it("shows section base branch as a row when expanded and in the section header when collapsed", async () => {
    seedPr(521, {
      title: "feat(release): base patch",
      head: "rel/1",
      base: "release/v2",
    });
    seedPr(522, {
      title: "feat(release): follow-up patch",
      head: "rel/2",
      base: "rel/1",
    });
    seedPr(523, {
      title: "chore(docs): unrelated readme tweak",
      head: "docs/readme",
      base: "main",
    });

    const text =
      "Updates: https://github.com/acme/app/pull/521 https://github.com/acme/app/pull/522 https://github.com/acme/app/pull/523";

    await using screen = await render(<PullRequestBatchCard text={text} />);
    // Stack section is open by default: base row rendered, section header omits redundant `↳`.
    expect(screen.container.querySelector('[data-pr-stack-base="release/v2"]')).not.toBeNull();
    expect(screen.container.querySelector("[data-pr-section-header-base]")).toBeNull();
    expect(screen.container.querySelectorAll("[data-pr-stack-arrow]")).toHaveLength(2);

    // Collapsing the Stack section reveals `↳ release/v2` in its section header.
    const triggers = screen.container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    );
    const stackSectionTrigger = triggers[1]!;
    await userEvent.click(stackSectionTrigger);
    expect(stackSectionTrigger.getAttribute("aria-expanded")).toBe("false");
    const sectionHeaderBase = screen.container.querySelector<HTMLElement>(
      '[data-pr-section-header-base="release/v2"]',
    );
    expect(sectionHeaderBase?.textContent).toContain("↳ release/v2");
  });

  it("renders no base-branch row or stack arrows for a flat non-stacked batch", async () => {
    seedPr(531, { title: "fix(ui): button spacing", head: "fix/a", base: "main" });
    seedPr(532, { title: "fix(ui): input border", head: "fix/b", base: "main" });
    seedPr(533, { title: "fix(ui): modal padding", head: "fix/c", base: "main" });

    const text =
      "Fixes: https://github.com/acme/app/pull/531 https://github.com/acme/app/pull/532 https://github.com/acme/app/pull/533";

    await using screen = await render(<PullRequestBatchCard text={text} />);
    expect(screen.container.querySelector("[data-pr-stack-base]")).toBeNull();
    expect(screen.container.querySelector("[data-pr-stack-arrow]")).toBeNull();
  });

  it("updates rows and summary when PR snapshots resolve asynchronously after mount", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => new Promise<Response>(() => undefined));
    try {
      // Only the third entry is cached before mount; the other two arrive afterwards.
      seedPr(603, {
        title: "feat(groups): show workspace admins the groups section",
        draft: true,
        checks: { total: 4, done: 4, failed: 1, failing: ["tests"] },
      });

      const text =
        "Status: https://github.com/Acme/App/pull/601 https://github.com/acme/app/pull/602 https://github.com/acme/app/pull/603";

      await using screen = await render(<PullRequestBatchCard text={text} />);
      const card = screen.container.querySelector("[data-pr-batch-card]");
      expect(card?.textContent).toContain("Loading…");
      expect(card?.textContent).toContain("Show workspace admins the groups section");

      // Resolve the remaining two entries after mount and verify the card leaves Loading.
      await act(() => {
        seedPr(
          601,
          {
            title: "feat(groups): add members modal",
            checks: { total: 6, done: 3, failed: 0 },
          },
          "acme/app",
        );
        seedPr(
          602,
          {
            title: "feat(groups): update group header",
            reviewDecision: "APPROVED",
            checks: { total: 6, done: 6, failed: 0 },
          },
          "acme/app",
        );
      });

      expect(card?.textContent).not.toContain("Loading…");
      expect(card?.textContent).toContain("Add members modal");
      expect(card?.textContent).toContain("Update group header");
      expect(card?.textContent).toContain("1 failing");
      expect(card?.textContent).toContain("1 running");
      expect(card?.textContent).toContain("1 green");
      expect(card?.textContent).toContain("1 approved");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("shows a retryable unavailable state instead of permanent Loading when a PR lookup fails", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => new Promise<Response>(() => undefined));
    try {
      seedPr(611, { title: "feat(api): add batch endpoint" });
      seedReferenceSnapshot(pullRequestUrl("acme/app", 612), null);
      seedPr(613, { title: "feat(api): wire batch client" });

      const text =
        "Batch: https://github.com/acme/app/pull/611 https://github.com/acme/app/pull/612 https://github.com/acme/app/pull/613";

      await using screen = await render(<PullRequestBatchCard text={text} />);
      const card = screen.container.querySelector("[data-pr-batch-card]");
      expect(card?.textContent).not.toContain("Loading…");
      expect(card?.textContent).toContain("Could not load PR details");
      expect(card?.textContent).toContain("1 unavailable");

      const retryButton = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Retry loading #612"]',
      );
      expect(retryButton).not.toBeNull();
      await userEvent.click(retryButton!);
      expect(card?.textContent).toContain("Loading…");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
