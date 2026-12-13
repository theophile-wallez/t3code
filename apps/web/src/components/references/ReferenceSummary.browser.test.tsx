import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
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

    // Header button collapses the card.
    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(trigger!);
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
  });
});
