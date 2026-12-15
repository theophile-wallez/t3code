import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "../../index.css";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { ChatItems } from "../dot/DotChat";
import { DotRepoContext } from "../dot/DotText";
import type { DotIdentity } from "../dot/dotStore";
import type { DotTimelineItem } from "../dot/dotDrafts.logic";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { PullRequestVisualCard } from "./PullRequestVisualCard";
import { ReferenceImageExpandContext, ReferenceThreadContext } from "./ReferenceCards";
import { PullRequestBatchCard } from "./ReferenceSummary";
import { StandaloneLinkCards } from "./StandaloneLinkCard";
import { parseStandaloneLinks } from "./standaloneLink.logic";
import {
  pullRequestMediaUrl,
  pullRequestUrl,
  type PullRequestChipData,
  type PullRequestMediaData,
} from "./referenceHooks";
import { seedReferenceSnapshot } from "./referenceStore";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const DOT: DotIdentity = {
  environmentId: EnvironmentId.make("env-1"),
  projectId: ProjectId.make("proj-1"),
  threadId: ThreadId.make("thread-1"),
  name: "Pip",
  hue: "violet",
  instructions: "",
  memory: "/tmp/pip.md",
  hatchedAt: 1_700_000_000_000,
};

const NOW = 1_700_000_500_000;

function seedPr(repo: string, number: number, data: Partial<PullRequestChipData> = {}) {
  const full: PullRequestChipData = {
    title: `feat(ui): visual preview #${number}`,
    state: "OPEN",
    draft: false,
    head: `feat/pr-${number}`,
    base: "main",
    additions: 120,
    deletions: 35,
    reviewDecision: "APPROVED",
    mergeable: "MERGEABLE",
    queuePosition: null,
    checks: { total: 4, done: 4, failed: 0 },
    ...data,
  };
  seedReferenceSnapshot(pullRequestUrl(repo, number), full);
}

function seedMedia(
  repo: string,
  number: number,
  images: PullRequestMediaData["images"],
  totalImages = images.length,
) {
  seedReferenceSnapshot(pullRequestMediaUrl(repo, number), {
    repo: repo.toLowerCase(),
    number,
    images,
    totalImages,
  } satisfies PullRequestMediaData);
}

describe("Pull request visuals & Dot chat polish", () => {
  it("renders a Before/After interactive compare slider on PullRequestVisualCard when paired screenshots exist", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    seedPr("acme/app", 801);
    seedMedia("acme/app", 801, [
      {
        id: "aaaaaaaaaaaaaaaa",
        alt: "Delete group before",
        proxyUrl: `${TINY_PNG}#before`,
        width: 800,
        height: 450,
        role: "before",
      },
      {
        id: "bbbbbbbbbbbbbbbb",
        alt: "Delete group after",
        proxyUrl: `${TINY_PNG}#after`,
        width: 800,
        height: 450,
        role: "after",
      },
    ]);

    const onImageExpand = vi.fn();
    await using screen = await render(
      <SharedTooltipProvider>
        <ReferenceThreadContext
          value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
        >
          <PullRequestVisualCard
            pr={{
              repo: "acme/app",
              number: 801,
              url: "https://github.com/acme/app/pull/801",
              key: "acme/app#801",
            }}
            onImageExpand={onImageExpand}
          />
        </ReferenceThreadContext>
      </SharedTooltipProvider>,
    );

    const card = screen.container.querySelector('[data-pr-visual-card="acme/app#801"]');
    expect(card).not.toBeNull();
    // Paired Before/After renders the interactive slider (role="slider").
    expect(card?.querySelector('[role="slider"]')).not.toBeNull();
  });

  it("renders multi-image filmstrip and expands lightbox on hero click, and hides when toggle is off", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    seedPr("acme/app", 802);
    seedMedia(
      "acme/app",
      802,
      [
        {
          id: "cccccccccccccccc",
          alt: "Architecture diagram",
          proxyUrl: `${TINY_PNG}#1`,
          width: 900,
          height: 500,
        },
        {
          id: "dddddddddddddddd",
          alt: "Workspaces table",
          proxyUrl: `${TINY_PNG}#2`,
          width: 900,
          height: 500,
        },
      ],
      4,
    );

    const onImageExpand = vi.fn();
    await using screen = await render(
      <SharedTooltipProvider>
        <ReferenceThreadContext
          value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
        >
          <PullRequestVisualCard
            pr={{
              repo: "acme/app",
              number: 802,
              url: "https://github.com/acme/app/pull/802",
              key: "acme/app#802",
            }}
            onImageExpand={onImageExpand}
          />
        </ReferenceThreadContext>
      </SharedTooltipProvider>,
    );

    const tabs = screen.container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(2);
    await userEvent.click(tabs[1]!);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");

    const hero = screen.container.querySelector("[data-pr-visual-hero]");
    expect(hero).not.toBeNull();
    await userEvent.click(hero!);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
    expect(onImageExpand.mock.calls[0]?.[0]).toMatchObject({ index: 1 });

    // Toggle off hides the card completely.
    await act(async () => {
      useForkFeatureStore.setState({
        values: { chatPullRequestVisuals: false },
        pausedPipJobs: [],
      });
    });
    expect(screen.container.querySelector("[data-pr-visual-card]")).toBeNull();
  });

  it("renders a top media banner on StandaloneLinkCard and opens lightbox when clicked", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    seedPr("acme/app", 803);
    seedMedia("acme/app", 803, [
      {
        id: "eeeeeeeeeeeeeeee",
        alt: "New settings page",
        proxyUrl: `${TINY_PNG}#banner`,
        width: 1000,
        height: 600,
      },
      {
        id: "ffffffffffffffff",
        alt: "Second view",
        proxyUrl: `${TINY_PNG}#banner2`,
        width: 1000,
        height: 600,
      },
    ]);

    const items = parseStandaloneLinks("https://github.com/acme/app/pull/803")!;
    const onImageExpand = vi.fn();
    await using screen = await render(
      <SharedTooltipProvider>
        <StandaloneLinkCards items={items} onImageExpand={onImageExpand} />
      </SharedTooltipProvider>,
    );

    const banner = screen.container.querySelector("[data-pr-standalone-banner]");
    expect(banner).not.toBeNull();
    const img = banner!.querySelector("img")!;
    await userEvent.click(img);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
  });

  it("renders gallery media pill on PR batch rows and opens lightbox without opening link", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    seedPr("acme/app", 810);
    seedPr("acme/app", 811);
    seedPr("acme/app", 812);
    seedMedia("acme/app", 810, [
      {
        id: "1111111111111111",
        alt: "Row shot",
        proxyUrl: `${TINY_PNG}#row`,
        width: 800,
        height: 500,
      },
    ]);
    seedMedia("acme/app", 811, []);
    seedMedia("acme/app", 812, []);

    const onImageExpand = vi.fn();
    const text =
      "Updated [#810](https://github.com/acme/app/pull/810), [#811](https://github.com/acme/app/pull/811), and [#812](https://github.com/acme/app/pull/812).";

    await using screen = await render(
      <SharedTooltipProvider>
        <ReferenceImageExpandContext value={onImageExpand}>
          <PullRequestBatchCard text={text} repo="acme/app" />
        </ReferenceImageExpandContext>
      </SharedTooltipProvider>,
    );

    const pills = screen.container.querySelectorAll("[data-pr-row-media-pill]");
    expect(pills).toHaveLength(1);
    expect(pills[0]?.textContent).toContain("1");
    await userEvent.click(pills[0]!);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
  });

  it("dedupes visual PR cards across recent Pip bubbles and animates only newly arrived items", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    seedPr("acme/app", 820);
    seedMedia("acme/app", 820, [
      {
        id: "2222222222222222",
        alt: "Visual PR",
        proxyUrl: `${TINY_PNG}#dedupe`,
        width: 800,
        height: 450,
      },
    ]);

    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "dot-old",
        kind: "dot",
        at: NOW - 10_000,
        level: "chat",
        source: null,
        session: null,
        bubbles: ["Check out [#820](https://github.com/acme/app/pull/820)."],
        more: null,
        response: null,
      },
      {
        id: "dot-new",
        kind: "dot",
        at: NOW + 5_000,
        level: "chat",
        source: null,
        session: null,
        bubbles: ["Still watching [#820](https://github.com/acme/app/pull/820)."],
        more: null,
        response: null,
      },
    ];

    await using screen = await render(
      <SharedTooltipProvider>
        <DotRepoContext value="acme/app">
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <ChatItems
              items={items}
              dot={DOT}
              showAvatars
              onDraftChange={vi.fn()}
              cwd="/workspace/app"
              openedAt={NOW}
              onRetry={vi.fn()}
              onReply={undefined}
              onImageExpand={vi.fn()}
            />
          </ReferenceThreadContext>
        </DotRepoContext>
      </SharedTooltipProvider>,
    );

    // Mentioned in two adjacent messages, but preview card renders once (deduped).
    expect(screen.container.querySelectorAll('[data-pr-visual-card="acme/app#820"]')).toHaveLength(
      1,
    );

    const oldRow = screen.container.querySelector('[data-dot-item-id="dot-old"]');
    const newRow = screen.container.querySelector('[data-dot-item-id="dot-new"]');
    expect(oldRow?.className).not.toContain("animate-dot-msg-in");
    expect(newRow?.className).toContain("animate-dot-msg-in");
  });
});
