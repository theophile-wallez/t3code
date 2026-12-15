import {
  EnvironmentId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
  type ServerProviderSkill,
} from "@t3tools/contracts";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { ChatCanvas } from "../chat/ChatCanvas";
import { createChatCanvasStore } from "../chat/canvasStore";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { DotConversationScroll } from "./DotChat";
import { DotLookingAfter } from "./DotLookingAfter";
import { DotBubbleContent, DotSkillsContext, DotText } from "./DotText";
import { dotBubbleBlocks, dotSegments } from "./dot.logic";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FIXED_EXPIRES_AT = 4_102_444_800_000;
const FIXED_IMAGE_DIMENSIONS = { width: 320, height: 180 } as const;

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- stubs asset URL resolution in isolated browser component test, matching upstream markdown browser tests.
vi.mock(import("../../assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlRefresh: () => async () => null,
    useAssetUrlState: (_envId, resource) =>
      resource && resource._tag === "media-file"
        ? {
            _tag: "Success" as const,
            url: `${TINY_PNG}#${encodeURIComponent(resource.path)}`,
            expiresAt: FIXED_EXPIRES_AT,
            imageDimensions: FIXED_IMAGE_DIMENSIONS,
          }
        : { _tag: "Loading" as const },
  };
});

const THREAD = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

describe("DotText and DotBubbleContent images", () => {
  it("renders short labels for images in inline DotText (toasts and reply quotes)", async () => {
    await using screen = await render(
      <DotText text="See ![Dark mode](/tmp/screens/dark.png) and ![](/tmp/screens/light.png)" />,
    );
    expect(screen.container.textContent).toBe("See [Dark mode] and [image]");
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("renders local images inline without empty paragraphs and expands into a gallery on click", async () => {
    const onImageExpand = vi.fn();
    const blocks = dotBubbleBlocks(
      dotSegments(
        "![Dark mode](/tmp/screens/dark.png)\n![](/tmp/screens/light.png)",
        null,
        "/workspace/app",
      ),
    );
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <div data-image-gallery>
          <DotBubbleContent blocks={blocks} cwd="/workspace/app" onImageExpand={onImageExpand} />
        </div>
      </ReferenceThreadContext>,
    );

    expect(screen.container.querySelector("p")).toBeNull();
    await expect.poll(() => screen.container.querySelectorAll('img[role="button"]').length).toBe(2);
    const captions = [...screen.container.querySelectorAll("figcaption")].map(
      (node) => node.textContent,
    );
    expect(captions).toEqual(["Dark mode"]);

    const firstImage = screen.container.querySelectorAll('img[role="button"]')[0]!;
    await userEvent.click(firstImage);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
    const preview = onImageExpand.mock.calls[0]?.[0];
    expect(preview.index).toBe(0);
    expect(preview.images).toHaveLength(2);
    expect(preview.images.map((item: { name: string }) => item.name)).toEqual([
      "Dark mode",
      "image",
    ]);
  });

  it("renders mixed text and image bubbles with clean ordering", async () => {
    const blocks = dotBubbleBlocks(
      dotSegments("Contrast looks solid:\n![Dark mode](/tmp/screens/dark.png)"),
    );
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotBubbleContent blocks={blocks} />
      </ReferenceThreadContext>,
    );

    expect(screen.container.querySelector("p")?.textContent).toBe("Contrast looks solid:");
    await expect
      .poll(() => screen.container.querySelector("img")?.getAttribute("alt"))
      .toBe("Dark mode");
  });

  it("pairs consecutive Before / After images into a compare slider and respects the fork toggle", async () => {
    const blocks = dotBubbleBlocks(
      dotSegments(
        "![Before: dark mode](/tmp/screens/before.png)\n![After: dark mode](/tmp/screens/after.png)",
      ),
    );
    useForkFeatureStore.setState({ values: {} });
    await using onScreen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotBubbleContent blocks={blocks} />
      </ReferenceThreadContext>,
    );
    expect(onScreen.container.querySelector('[role="slider"]')).not.toBeNull();
    expect(onScreen.container.querySelector("figcaption")?.textContent).toBe("dark mode");

    useForkFeatureStore.setState({ values: { imageCompareSlider: false } });
    try {
      await using offScreen = await render(
        <ReferenceThreadContext value={THREAD}>
          <DotBubbleContent blocks={blocks} />
        </ReferenceThreadContext>,
      );
      expect(offScreen.container.querySelector('[role="slider"]')).toBeNull();
      await expect.poll(() => offScreen.container.querySelectorAll("img").length).toBe(2);
    } finally {
      useForkFeatureStore.setState({ values: {} });
    }
  });

  it("renders inline video and audio markdown embeds in DotBubbleContent and compact labels in DotText", async () => {
    await using inlineScreen = await render(
      <DotText text="See ![Demo](/tmp/demo.mp4), ![](/tmp/raw.webm), and ![](/tmp/voice.mp3)" />,
    );
    expect(inlineScreen.container.textContent).toBe("See [Demo], [video], and [audio]");

    const blocks = dotBubbleBlocks(
      dotSegments("Preview:\n![Demo](/tmp/demo.mp4)\n![Voice](/tmp/voice.mp3)"),
    );
    await using mediaScreen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotBubbleContent blocks={blocks} cwd="/workspace/app" />
      </ReferenceThreadContext>,
    );

    expect(mediaScreen.container.querySelector("p")?.textContent).toBe("Preview:");
    await expect.poll(() => mediaScreen.container.querySelector("video")).not.toBeNull();
    expect(mediaScreen.container.querySelector("figcaption")?.textContent).toBe("Demo");
    expect(mediaScreen.container.textContent).toContain("voice.mp3");
  });

  it("keeps Pip chat bubbles, wide images, and Live Workers pills free of horizontal overflow", async () => {
    const longToken = `https://example.com/${"verylongsegment".repeat(25)}`;
    const longProse =
      "Standalone Before/After compare cards and images now render frameless in Pip chat with no outer bubble around them — live on your fork and pushed to origin/custom cleanly.";
    const wideSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="400"><rect width="2560" height="400" fill="#444"/></svg>')}`;
    const blocks = dotBubbleBlocks(dotSegments(`Check ${longToken}`));
    const proseBlocks = dotBubbleBlocks(dotSegments(longProse));

    await using screen = await render(
      <div
        className="flex h-96 w-[760px] min-w-0 flex-col overflow-hidden"
        style={{ "--chat-content-max-width": "58rem" } as React.CSSProperties}
      >
        <div
          data-testid="workers-strip"
          className="grid w-full min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] grid-rows-[1fr]"
        >
          <div className="min-h-0 min-w-0 overflow-hidden">
            <div className="min-w-0 overflow-x-hidden border-b">
              <div className="chat-composer-lane w-full min-w-0">
                <div className="mx-auto flex min-h-10 w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-2 py-1.5">
                  <span className="shrink-0 text-xs">6 active</span>
                  <div
                    data-testid="workers-track"
                    className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
                  >
                    {Array.from({ length: 6 }, (_, index) => (
                      <span
                        key={index}
                        className="inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-xs"
                      >
                        <span className="max-w-56 truncate">
                          Worker session number {index + 1} with a fairly long title
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div
          data-testid="dot-scroll"
          className="flex min-h-0 min-w-0 flex-1 scrollbar-gutter-both flex-col-reverse overflow-x-hidden overflow-y-auto"
        >
          <div className="chat-composer-lane w-full min-w-0">
            <div
              data-testid="dot-lane"
              className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-col gap-2 pt-6 pb-4"
            >
              <div className="flex min-w-0 flex-col">
                <div className="flex min-w-0 flex-col items-end gap-0.5 pl-10">
                  <div className="flex min-w-0 max-w-[80%] flex-wrap justify-end gap-1">
                    <a href={wideSvg} className="min-w-0 max-w-full">
                      <img
                        src={wideSvg}
                        alt=""
                        className="max-h-48 max-w-full rounded-2xl border"
                      />
                    </a>
                  </div>
                  <p
                    data-testid="user-bubble"
                    className="min-w-0 max-w-[75%] rounded-3xl bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-primary-foreground"
                  >
                    My messages should align with the composer right edge.
                  </p>
                </div>
              </div>
              <div className="flex min-w-0 flex-col">
                <div className="group/row flex min-w-0 items-end gap-2">
                  <span className="flex w-8 shrink-0" />
                  <div className="min-w-0 max-w-[82%]">
                    <div
                      data-testid="prose-bubble"
                      className="min-w-0 w-fit max-w-full rounded-3xl bg-foreground/8 px-3.5 py-2 text-sm"
                    >
                      <ReferenceThreadContext value={THREAD}>
                        <DotBubbleContent blocks={proseBlocks} />
                      </ReferenceThreadContext>
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex min-w-0 flex-col">
                <div className="group/row flex min-w-0 items-end gap-2">
                  <span className="flex w-8 shrink-0" />
                  <div className="min-w-0 max-w-[82%]">
                    <div className="min-w-0 w-fit max-w-full rounded-3xl bg-foreground/8 px-3.5 py-2 text-sm">
                      <ReferenceThreadContext value={THREAD}>
                        <DotBubbleContent blocks={blocks} />
                      </ReferenceThreadContext>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>,
    );

    const scroller = screen.container.querySelector('[data-testid="dot-scroll"]') as HTMLElement;
    const lane = screen.container.querySelector('[data-testid="dot-lane"]') as HTMLElement;
    const proseBubble = screen.container.querySelector(
      '[data-testid="prose-bubble"]',
    ) as HTMLElement;
    const userBubble = screen.container.querySelector('[data-testid="user-bubble"]') as HTMLElement;
    const workersStrip = screen.container.querySelector(
      '[data-testid="workers-strip"]',
    ) as HTMLElement;
    const workersTrack = screen.container.querySelector(
      '[data-testid="workers-track"]',
    ) as HTMLElement;

    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
    expect(workersStrip.scrollWidth).toBeLessThanOrEqual(workersStrip.clientWidth);
    expect(workersTrack.scrollWidth).toBeGreaterThan(workersTrack.clientWidth);
    expect(proseBubble.getBoundingClientRect().right).toBeLessThanOrEqual(
      lane.getBoundingClientRect().right + 1,
    );
    expect(proseBubble.getBoundingClientRect().height).toBeGreaterThan(40);
    expect(userBubble.getBoundingClientRect().right).toBeLessThanOrEqual(
      lane.getBoundingClientRect().right + 1,
    );
  });
});

describe("DotLookingAfter text wrapping", () => {
  it("wraps long agenda markdown, code pills, watch notes, and routine titles inside the card without horizontal clipping", async () => {
    const agendaMarkdown = [
      "## Agenda",
      "",
      "*Updated 2026-12-13 21:14 CET (Sunday evening heartbeat: all quiet across mail, chat, calendar, and review queues; next check tomorrow morning)*",
      "",
      "- #1234 share a skill: approved, green, auto-merge on, waiting on a long-path-token `packages/very/long/unbreakable/segment/feature-share-skill-implementation.md`",
      "- Release batch (#1235 #1236 #1237 #1238): rebased on main with inline commit `79f1a59d3e` and follow-up `d49a7d57d9`, all checks passing across every environment",
    ].join("\n");

    const watchesPayload = {
      watches: [
        {
          id: "watch-1",
          kind: "command",
          note: "New model just appeared on the gateway key! Verify the exact model identifier and run the smoke check script against https://example.com/very/long/unbreakable/endpoint/path/for/verification",
          status: "active",
          firedAt: null,
          result: null,
        },
        {
          id: "watch-2",
          kind: "pr",
          repo: "acme/app",
          number: 1234,
          until: "review",
          note: "Batch 1 (#1234 #1235 #1236): a human review landed on #1234. Read every inline comment and prepare a clean follow-up commit.",
          status: "active",
          firedAt: null,
          result: null,
        },
      ],
    };

    const routine = {
      id: ScheduledTaskId.make("routine-1"),
      title:
        "Morning engineering briefing with pull requests, calendar conflicts, and open blockers summary",
      prompt: "Summarize what needs attention.",
      enabled: true,
      schedule: { type: "interval", everySeconds: 3600 },
      lastRunStatus: "never",
      lastRunError: null,
      nextRunAt: null,
    } as unknown as ScheduledTask;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/__fork/dot-memory.json")) {
        return new Response(JSON.stringify({ text: agendaMarkdown, updatedAt: Date.now() }), {
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/__fork/dot-watches.json")) {
        return new Response(JSON.stringify(watchesPayload), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    });

    try {
      await using screen = await render(
        <div className="w-[560px]">
          <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-10 px-6 pt-8 pb-16">
            <DotLookingAfter
              name="Pip"
              memory="/tmp/pip-memory.md"
              autonomous
              routines={[routine]}
              onAdd={() => undefined}
              onEdit={() => undefined}
              onToggle={() => undefined}
              onRun={() => undefined}
              onRemove={() => undefined}
            />
          </div>
        </div>,
      );

      await expect
        .poll(() => screen.container.textContent?.includes("Updated 2026-12-13"))
        .toBe(true);
      await expect
        .poll(() => screen.container.textContent?.includes("Waiting for a review on #1234"))
        .toBe(true);

      const card = screen.container.querySelector<HTMLElement>(".rounded-2xl.border.bg-card");
      expect(card).not.toBeNull();
      const cardRect = card!.getBoundingClientRect();
      expect(card!.scrollWidth).toBeLessThanOrEqual(card!.clientWidth + 1);

      const markdown = card!.querySelector<HTMLElement>(".chat-markdown");
      expect(markdown).not.toBeNull();
      expect(markdown!.getBoundingClientRect().right).toBeLessThanOrEqual(cardRect.right + 1);
      expect(markdown!.scrollWidth).toBeLessThanOrEqual(markdown!.clientWidth + 1);

      const watchNotes = [...card!.querySelectorAll<HTMLElement>("span")].filter((el) =>
        el.textContent?.startsWith("Then: "),
      );
      expect(watchNotes).toHaveLength(2);
      for (const note of watchNotes) {
        expect(getComputedStyle(note).whiteSpace).not.toBe("nowrap");
        expect(note.getBoundingClientRect().right).toBeLessThanOrEqual(cardRect.right + 1);
        expect(note.scrollWidth).toBeLessThanOrEqual(note.clientWidth + 1);
        expect(note.getBoundingClientRect().height).toBeGreaterThan(24);
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("DotChat lane alignment with composer", () => {
  it("keeps right-aligned user bubbles flush with the composer even when an earlier message has wide unbreakable content", async () => {
    const store = createChatCanvasStore();
    await using screen = await render(
      <div
        className="flex h-[480px] w-[960px] flex-col"
        style={{ "--chat-content-max-width": "58rem" } as CSSProperties}
      >
        <ChatCanvas
          store={store}
          rightPanelOpen={false}
          threadRef={THREAD}
          preview={null}
          composerOverlayElement={null}
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            <DotConversationScroll composerInset={80}>
              <div className="grid min-w-0 grid-cols-1">
                <div className="group/row flex min-w-0 items-end gap-2">
                  <span className="flex w-8 shrink-0 justify-center" />
                  <div className="min-w-0 max-w-[82%]">
                    <div className="min-w-0 max-w-full w-fit rounded-3xl rounded-bl-lg bg-foreground/8 px-3.5 py-2 text-sm">
                      <DotBubbleContent
                        blocks={dotBubbleBlocks(
                          dotSegments(
                            `https://example.com/${"very-long-unbreakable-path-segment/".repeat(25)}`,
                          ),
                        )}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="grid min-w-0 grid-cols-1">
                <div className="flex min-w-0 flex-col items-end gap-0.5 pl-10">
                  <p
                    data-testid="user-bubble"
                    className="max-w-[75%] min-w-0 wrap-anywhere rounded-3xl rounded-br-lg bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap text-primary-foreground"
                  >
                    <DotText text="My messages should align with the composer" />
                  </p>
                </div>
              </div>
            </DotConversationScroll>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-2">
            <div className="chat-composer-lane w-full">
              <div
                data-testid="composer-box"
                className="mx-auto h-16 w-full max-w-(--chat-content-max-width) rounded-2xl border"
              />
            </div>
          </div>
        </ChatCanvas>
      </div>,
    );

    const scrollEl = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const columnEl = scrollEl.firstElementChild as HTMLElement;
    const userBubbleEl = screen.container.querySelector<HTMLElement>(
      '[data-testid="user-bubble"]',
    )!;
    const composerEl = screen.container.querySelector<HTMLElement>('[data-testid="composer-box"]')!;

    await expect
      .poll(() =>
        Math.abs(columnEl.getBoundingClientRect().left - composerEl.getBoundingClientRect().left),
      )
      .toBeLessThanOrEqual(1);

    const columnRect = columnEl.getBoundingClientRect();
    const bubbleRect = userBubbleEl.getBoundingClientRect();
    const composerRect = composerEl.getBoundingClientRect();

    expect(scrollEl.scrollWidth).toBeLessThanOrEqual(scrollEl.clientWidth + 1);
    expect(Math.abs(columnRect.left - composerRect.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(columnRect.right - composerRect.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(bubbleRect.right - composerRect.right)).toBeLessThanOrEqual(1);
  });
});

const TEST_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  {
    name: "video",
    displayName: "video",
    description: "Analyse a screen recording of a UI problem.",
    path: "/Users/example/.claude/skills/video/SKILL.md",
    enabled: true,
    userInvocable: true,
  },
  {
    name: "plugin:review",
    displayName: "Plugin Review",
    shortDescription: "Review code changes carefully.",
    path: "/Users/example/.claude/skills/review/SKILL.md",
    enabled: true,
    userInvocable: true,
  },
];

describe("DotText and DotBubbleContent inline skill chips", () => {
  it("renders known $skill mentions as interactive chips with on-accent pill styling in user bubbles and ignores money/env/unknown tokens", async () => {
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotSkillsContext value={TEST_SKILLS}>
          <p className="bg-primary px-3.5 py-2 text-sm text-primary-foreground">
            <DotText
              tone="user"
              text="$video sidebar layout shift on cmd r.mov — costs $100 or $50-100k, check $HOME, $unknown, [docs](https://example.com/$video)$video, and $plugin:review."
            />
          </p>
        </DotSkillsContext>
      </ReferenceThreadContext>,
    );

    const chips = [...screen.container.querySelectorAll<HTMLElement>("[data-skill-chip]")];
    expect(chips).toHaveLength(2);
    expect(chips[0]!.dataset.chipTone).toBe("on-accent");
    expect(chips[0]!.className).toContain("bg-primary-foreground/15");
    expect(chips[0]!.className).toContain("ml-0");
    expect(chips[1]!.dataset.chipTone).toBe("on-accent");
    expect(chips[1]!.className).not.toContain("ml-0");

    const buttons = [
      ...screen.container.querySelectorAll<HTMLButtonElement>("[data-skill-chip] button"),
    ];
    expect(buttons).toHaveLength(2);
    const bubble = screen.container.querySelector<HTMLElement>("p")!;
    expect(getComputedStyle(buttons[0]!).color).toBe(getComputedStyle(bubble).color);
    expect(buttons[0]!.textContent).toBe("video");
    expect(buttons[0]!.getAttribute("data-markdown-copy")).toBe("$video");
    expect(buttons[0]!.querySelector("svg")).not.toBeNull();
    expect(buttons[1]!.textContent).toBe("Plugin Review");
    expect(buttons[1]!.getAttribute("data-markdown-copy")).toBe("$plugin:review");

    // Non-skill dollar tokens and glued/URL tokens remain plain text.
    const fullText = screen.container.textContent ?? "";
    expect(fullText).toContain("$100");
    expect(fullText).toContain("$50-100k");
    expect(fullText).toContain("$HOME");
    expect(fullText).toContain("$unknown");
    expect(fullText).toContain("docs$video");
    expect(fullText).not.toContain("$video sidebar");

    // Clicking the skill chip opens its details popover with description and instructions action.
    await userEvent.click(buttons[0]!);
    await expect
      .element(page.getByText("Analyse a screen recording of a UI problem."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "View instructions" })).toBeVisible();
  });

  it("renders non-interactive skill chips in compact quotes and supports t3-context skill links", async () => {
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotSkillsContext value={TEST_SKILLS}>
          <div data-testid="compact">
            <DotText compact text="$video sidebar layout shift" />
          </div>
          <div data-testid="context-ref">
            <DotText tone="user" text="Run [$video](t3-context://v1/skill/skill_video) now" />
          </div>
        </DotSkillsContext>
      </ReferenceThreadContext>,
    );

    const compact = screen.container.querySelector<HTMLElement>('[data-testid="compact"]')!;
    expect(compact.querySelector("button")).toBeNull();
    const compactChip = compact.querySelector<HTMLElement>(
      '[data-skill-chip][data-chip-tone="compact"]',
    );
    expect(compactChip).not.toBeNull();
    expect(compactChip!.textContent).toBe("video");
    expect(compactChip!.querySelector("svg")).not.toBeNull();

    const contextRef = screen.container.querySelector<HTMLElement>('[data-testid="context-ref"]')!;
    const contextChip = contextRef.querySelector<HTMLElement>(
      '[data-skill-chip][data-chip-tone="on-accent"]',
    );
    expect(contextChip).not.toBeNull();
    expect(contextChip!.querySelector<HTMLButtonElement>("button")?.textContent).toBe("video");
  });
});
