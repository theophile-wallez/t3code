import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EMPTY_THREAD_HISTORY_META,
  type ThreadHistoryMeta,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type AssistantCitation,
  type ServerProviderSkill,
} from "@t3tools/contracts";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import type { DotDraft } from "../../../vite/dotDraftsModel";
import {
  applyYourReaction,
  parseReactionsStore,
  type DotReactionsMap,
} from "../../../vite/dotReactionsModel";
import { captureAssistantTextSelection } from "../../lib/assistantTextSelection";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { useForkNetworkStore } from "../../forkFeatures/forkNetworkStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { ChatItems, testBodyContext } from "../../../test/dotChat";
import {
  TimelineRowCtx,
  type TimelineRowSharedState,
  type TimelineRow,
} from "../chat/timelineRowContext";
import { AssistantTimelineRow } from "../chat/TimelineAssistantRows";
import { UserMessageRow } from "../chat/TimelineUserMessageRow";
import { ThreadFindBar } from "../chat/ThreadFindBar";
import { closeThreadFind, openThreadFind } from "../chat/threadFindStore";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { DotConversationScroll, DotHistoryControl, useDotHistoryAutoLoad } from "./DotChat";
import { DotDraftCard } from "./DotDraftCard";
import { DotMessageAvatarSetting } from "./DotSettings";
import { DotSkillsContext } from "./DotText";
import { buildDotChat, buildDotFeed, withReply, type DotChatItem } from "./dot.logic";
import type { DotIdentity } from "./dotStore";
import type { DotTimelineItem } from "./dotDrafts.logic";
import { useDotFind } from "./useDotFind";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FIXED_EXPIRES_AT = 4_102_444_800_000;
const FIXED_IMAGE_DIMENSIONS = { width: 320, height: 180 } as const;

const mockedHtmlRenderUrls = new Map<string, string>();

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- stubs asset URL resolution in isolated browser component test, matching upstream markdown browser tests.
vi.mock(import("../../assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlRefresh: (_envId, resource) => async () =>
      resource !== null && resource._tag === "attachment"
        ? (mockedHtmlRenderUrls.get(resource.attachmentId) ?? null)
        : null,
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

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- stubs long-lived HTML render attachment URLs so HtmlRenderFrame renders real documents in browser tests.
vi.mock(import("../../assets/longLivedAssetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useLongLivedAssetUrl: (_envId, resource) => {
      if (resource._tag === "attachment") {
        const url = mockedHtmlRenderUrls.get(resource.attachmentId);
        if (url) {
          return {
            _tag: "Success" as const,
            url,
            expiresAt: FIXED_EXPIRES_AT,
          };
        }
      }
      return { _tag: "Loading" as const };
    },
  };
});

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

const NOW = 1_700_000_100_000;

const SAMPLE_ITEMS: ReadonlyArray<DotTimelineItem> = [
  {
    id: "dot-1",
    kind: "dot",
    at: NOW,
    level: "chat",
    source: "Morning briefing",
    session: null,
    bubbles: [
      "All checks are green.",
      "![Before: dark mode](/tmp/before.png)\n![After: dark mode](/tmp/after.png)",
    ],
    more: "Extra details in More.",
    response: null,
  },
  {
    id: "draft-1",
    kind: "draft",
    at: NOW + 1_000,
    draft: {
      id: "d_test01",
      createdAt: NOW + 1_000,
      updatedAt: NOW + 1_000,
      status: "draft",
      threadId: null,
      body: "Looks good to me!",
      draftedBody: "Looks good to me!",
      sentAt: null,
      sentUrl: null,
      error: null,
      destination: {
        kind: "github",
        repo: "acme/app",
        number: 42,
        type: "pull",
        replyToCommentId: null,
        title: "Polish layout",
      },
    },
  },
  {
    id: "typing-1",
    kind: "typing",
    at: NOW + 2_000,
    since: NOW - 10_000,
  },
];

function resetStores() {
  useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
  useForkNetworkStore.setState({
    status: null,
    homeOnly: false,
    loaded: false,
    busy: false,
    error: null,
  });
}

describe("Show more on Pip's details", () => {
  it("opens and closes the details behind a visible Show more toggle", async () => {
    await using screen = await render(
      <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
        <ChatItems
          items={[SAMPLE_ITEMS[0]!]}
          dot={DOT}
          showAvatars
          onDraftChange={vi.fn()}
          cwd="/workspace/app"
          openedAt={NOW}
          onRetry={vi.fn()}
          onReply={undefined}
          onImageExpand={vi.fn()}
        />
      </ReferenceThreadContext>,
    );
    const toggle = screen.getByRole("button", { name: "Show more · 4 words" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("Extra details in More.");
    expect((toggle.element() as HTMLElement).getBoundingClientRect().height).toBeGreaterThanOrEqual(
      24,
    );

    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const less = screen.getByRole("button", { name: "Show less" });
    await expect.element(less).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Extra details in More.")).toBeVisible();

    await less.click();
    await expect
      .element(screen.getByRole("button", { name: "Show more · 4 words" }))
      .toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("Extra details in More.");
  });
});

describe("Pip message avatars layout and settings", () => {
  it("renders avatars and gutter when shown, and aligns all Pip rows flush left when hidden", async () => {
    const renderLane = (showAvatars: boolean) =>
      render(
        <ReferenceThreadContext
          value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
        >
          <div className="w-[640px] px-4">
            <div data-testid="lane" className="mx-auto flex w-full flex-col gap-1">
              <ChatItems
                items={SAMPLE_ITEMS}
                dot={DOT}
                showAvatars={showAvatars}
                onDraftChange={vi.fn()}
                cwd="/workspace/app"
                openedAt={NOW}
                onRetry={vi.fn()}
                onReply={undefined}
                onImageExpand={vi.fn()}
              />
            </div>
          </div>
        </ReferenceThreadContext>,
      );

    await using shown = await renderLane(true);
    const shownLane = shown.container.querySelector('[data-testid="lane"]') as HTMLElement;
    const shownGutters = shown.container.querySelectorAll('[data-slot="dot-avatar-gutter"]');
    const shownContents = [
      ...shown.container.querySelectorAll('[data-slot="dot-row-content"]'),
    ] as Array<HTMLElement>;
    const shownMore = shown.getByRole("button", { name: /^Show more/ }).element() as HTMLElement;
    const shownDraft = shown.container.querySelector('[data-slot="dot-draft-card"]') as HTMLElement;

    expect(shownGutters.length).toBe(3);
    expect(shown.container.querySelectorAll('[data-slot="dot-avatar-gutter"] svg').length).toBe(2);
    for (const content of shownContents) {
      expect(
        content.getBoundingClientRect().left - shownLane.getBoundingClientRect().left,
      ).toBeGreaterThanOrEqual(36);
    }
    expect(
      shownMore.getBoundingClientRect().left - shownLane.getBoundingClientRect().left,
    ).toBeGreaterThanOrEqual(36);
    expect(
      shownDraft.getBoundingClientRect().left - shownLane.getBoundingClientRect().left,
    ).toBeGreaterThanOrEqual(36);

    await using hidden = await renderLane(false);
    const hiddenLane = hidden.container.querySelector('[data-testid="lane"]') as HTMLElement;
    const hiddenLaneLeft = hiddenLane.getBoundingClientRect().left;
    const hiddenContents = [
      ...hidden.container.querySelectorAll('[data-slot="dot-row-content"]'),
    ] as Array<HTMLElement>;
    const hiddenMore = hidden.getByRole("button", { name: /^Show more/ }).element() as HTMLElement;
    const hiddenDraft = hidden.container.querySelector(
      '[data-slot="dot-draft-card"]',
    ) as HTMLElement;
    const hiddenSource = [...hidden.container.querySelectorAll("p")].find((node) =>
      node.textContent?.includes("Morning briefing"),
    ) as HTMLElement;

    expect(hidden.container.querySelectorAll('[data-slot="dot-avatar-gutter"]').length).toBe(0);
    expect(hidden.container.querySelector('[role="slider"]')).not.toBeNull();
    expect(hiddenContents.length).toBe(3);
    for (const content of hiddenContents) {
      expect(Math.abs(content.getBoundingClientRect().left - hiddenLaneLeft)).toBeLessThanOrEqual(
        1,
      );
    }
    expect(Math.abs(hiddenMore.getBoundingClientRect().left - hiddenLaneLeft)).toBeLessThanOrEqual(
      1,
    );
    expect(Math.abs(hiddenDraft.getBoundingClientRect().left - hiddenLaneLeft)).toBeLessThanOrEqual(
      1,
    );
    expect(
      Math.abs(hiddenSource.getBoundingClientRect().left - hiddenLaneLeft),
    ).toBeLessThanOrEqual(1);
  });

  it("syncs DotMessageAvatarSetting with fork features and home network actions", async () => {
    resetStores();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.endsWith("/__fork/network.json") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            connected: true,
            isHome: false,
            currentLabel: "Router (55:66)",
            homeConfigured: true,
            homeLabel: "Home router (ee:01)",
            homeOnly: Boolean(body.homeOnly),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/__fork/network/home") && body.action === "set") {
        return new Response(
          JSON.stringify({
            connected: true,
            isHome: true,
            currentLabel: "Router (55:66)",
            homeConfigured: true,
            homeLabel: "Home router (55:66)",
            homeOnly: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/__fork/network/home") && body.action === "clear") {
        return new Response(
          JSON.stringify({
            connected: true,
            isHome: false,
            currentLabel: "Router (55:66)",
            homeConfigured: false,
            homeLabel: null,
            homeOnly: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    try {
      await using screen = await render(<DotMessageAvatarSetting dotName="Pip" />);

      const alwaysBtn = screen.getByRole("button", { name: "Always" });
      const homeBtn = screen.getByRole("button", { name: "Home Wi-Fi only" });
      const neverBtn = screen.getByRole("button", { name: "Never" });

      expect(alwaysBtn.element().getAttribute("aria-pressed")).toBe("true");

      // Pick Never -> syncs fork feature store off.
      await userEvent.click(neverBtn.element());
      expect(useForkFeatureStore.getState().values.pipMessageAvatars).toBe(false);
      expect(neverBtn.element().getAttribute("aria-pressed")).toBe("true");

      // Pick Home Wi-Fi only -> re-enables fork feature + sets homeOnly on server.
      await userEvent.click(homeBtn.element());
      expect(useForkFeatureStore.getState().values.pipMessageAvatars).toBeUndefined();
      await expect.poll(() => screen.container.textContent).toContain("Away (avatar hidden)");

      // 1-click Set current network as Home.
      await userEvent.click(
        screen.getByRole("button", { name: "Set current network as Home" }).element(),
      );
      await expect.poll(() => screen.container.textContent).toContain("Detected: Home");

      // Clear home network.
      await userEvent.click(screen.getByRole("button", { name: "Clear" }).element());
      await expect
        .poll(() => screen.container.textContent)
        .toContain("No home network set (avatar hidden)");

      // Turning pipMessageAvatars off from Settings -> Fork features flips Pip Settings to Never.
      useForkFeatureStore.getState().set("pipMessageAvatars", false);
      await expect.poll(() => neverBtn.element().getAttribute("aria-pressed")).toBe("true");

      expect(fetchMock).toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
      resetStores();
    }
  });
});

describe("Pip message acknowledgments and emoji reactions", () => {
  const renderAckLane = (items: ReadonlyArray<DotTimelineItem>, reactions?: DotReactionsMap) => (
    <SharedTooltipProvider>
      <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
        <div className="w-[640px] px-4">
          <div
            data-testid="ack-lane"
            className="mx-auto flex w-full min-w-0 flex-col gap-1 overflow-x-hidden"
          >
            <ChatItems
              items={items}
              dot={DOT}
              showAvatars={true}
              reactions={reactions}
              onDraftChange={vi.fn()}
              cwd="/workspace/app"
              openedAt={NOW}
              onRetry={vi.fn()}
              onReply={undefined}
              onImageExpand={vi.fn()}
            />
          </div>
        </div>
      </ReferenceThreadContext>
    </SharedTooltipProvider>
  );

  it("transitions user bubbles from visible Queued status to double check (Picked up / Handled)", async () => {
    resetStores();
    try {
      const queuedItems: ReadonlyArray<DotTimelineItem> = [
        {
          id: "r1:you",
          messageId: "m1",
          kind: "you",
          at: NOW,
          text: "Can you check my PRs?",
          attachments: [],
          queued: true,
          ack: "queued",
        },
      ];
      await using screen = await render(renderAckLane(queuedItems));
      const queuedAck = screen.container.querySelector(
        '[data-slot="dot-message-ack"]',
      ) as HTMLElement;
      expect(queuedAck).not.toBeNull();
      expect(queuedAck.dataset.ack).toBe("queued");
      expect(queuedAck.innerText).toBe("Queued");
      expect(queuedAck.querySelector('[aria-label="Queued"]')).not.toBeNull();

      // Upgrade to picked_up (running).
      const pickedUpItems: ReadonlyArray<DotTimelineItem> = [
        {
          id: "r1:you",
          messageId: "m1",
          kind: "you",
          at: NOW,
          text: "Can you check my PRs?",
          attachments: [],
          ack: "picked_up",
        },
        { id: "typing", kind: "typing", at: NOW + 1_000, since: NOW },
      ];
      await screen.rerender(renderAckLane(pickedUpItems));
      const pickedUpAck = screen.container.querySelector(
        '[data-slot="dot-message-ack"]',
      ) as HTMLElement;
      expect(pickedUpAck.dataset.ack).toBe("picked_up");
      expect(pickedUpAck.querySelector('[aria-label="Picked up"]')).not.toBeNull();

      // Upgrade to handled (completed) + consecutive same-state group shows one checkmark at bottom.
      const handledItems: ReadonlyArray<DotTimelineItem> = [
        {
          id: "r1:you",
          messageId: "m1",
          kind: "you",
          at: NOW,
          text: "Can you check my PRs?",
          attachments: [],
          ack: "handled",
        },
        {
          id: "r1:steered:0",
          messageId: "m2",
          kind: "you",
          at: NOW + 500,
          text: "Especially #42",
          attachments: [],
          ack: "handled",
        },
      ];
      await screen.rerender(renderAckLane(handledItems));
      const acks = screen.container.querySelectorAll('[data-slot="dot-message-ack"]');
      expect(acks).toHaveLength(1);
      expect((acks[0] as HTMLElement).dataset.ack).toBe("handled");
      expect(acks[0]?.querySelector('[aria-label="Handled"]')).not.toBeNull();
    } finally {
      resetStores();
    }
  });

  it("renders Pip's Tapback reaction pill with zero layout shift, preserved right alignment, no overflow, and tooltip", async () => {
    resetStores();
    try {
      const items: ReadonlyArray<DotTimelineItem> = [
        {
          id: "r1:you",
          messageId: "m1",
          kind: "you",
          at: NOW,
          text: "Please check https://example.com/very/long/unbreakable/path/segment/without/spaces/that/should/wrap/cleanly",
          attachments: [],
          ack: "picked_up",
        },
      ];
      await using screen = await render(renderAckLane(items, {}));
      const lane = screen.container.querySelector('[data-testid="ack-lane"]') as HTMLElement;
      const bubbleBefore = screen.container.querySelector(
        '[data-slot="dot-you-bubble"]',
      ) as HTMLElement;
      const laneRectBefore = lane.getBoundingClientRect();
      const rectBefore = bubbleBefore.getBoundingClientRect();

      expect(Math.abs(rectBefore.right - laneRectBefore.right)).toBeLessThanOrEqual(1);
      expect(screen.container.querySelector('[data-slot="dot-reaction-pill"]')).toBeNull();

      // Reaction arrives mid-turn via omitted-messageId (@latest:*) entry.
      const reactions: DotReactionsMap = {
        [`@latest:${NOW + 500}`]: {
          messageId: `@latest:${NOW + 500}`,
          emoji: "👀",
          updatedAt: NOW + 500,
          threadId: DOT.threadId,
          by: "dot",
        },
      };
      await screen.rerender(renderAckLane(items, reactions));

      const bubbleAfter = screen.container.querySelector(
        '[data-slot="dot-you-bubble"]',
      ) as HTMLElement;
      const rectAfter = bubbleAfter.getBoundingClientRect();
      const pill = screen.container.querySelector('[data-slot="dot-reaction-pill"]') as HTMLElement;
      expect(pill).not.toBeNull();
      expect(pill.textContent).toBe("👀");

      // Zero layout shift on bubble geometry and preserved flush-right composer alignment.
      expect(Math.abs(rectAfter.left - rectBefore.left)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rectAfter.right - rectBefore.right)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rectAfter.top - rectBefore.top)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rectAfter.bottom - rectBefore.bottom)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rectAfter.right - lane.getBoundingClientRect().right)).toBeLessThanOrEqual(1);

      // Pill is tucked onto the bottom-left edge of the bubble and causes zero horizontal overflow.
      const pillRect = pill.getBoundingClientRect();
      expect(pillRect.left).toBeLessThan(rectAfter.left + 8);
      expect(pillRect.left).toBeGreaterThanOrEqual(lane.getBoundingClientRect().left);
      expect(lane.scrollWidth).toBeLessThanOrEqual(lane.clientWidth);

      // Hovering the pill reveals the "Pip reacted" tooltip.
      await userEvent.hover(pill);
      await expect.poll(() => document.body.textContent).toContain("Pip reacted");

      // Turning off pipMessageAcks removes both checkmarks and reaction pills.
      useForkFeatureStore.getState().set("pipMessageAcks", false);
      await expect
        .poll(() => screen.container.querySelector('[data-slot="dot-reaction-pill"]'))
        .toBeNull();
      expect(screen.container.querySelector('[data-slot="dot-message-ack"]')).toBeNull();
    } finally {
      resetStores();
    }
  });
});

function makeDraft(overrides: Partial<DotDraft> = {}): DotDraft {
  return {
    id: "d_card01",
    createdAt: NOW,
    updatedAt: NOW,
    status: "draft",
    threadId: null,
    body: "Fixed in abc1234: threaded getRowId through the table.",
    draftedBody: "Fixed in abc1234: threaded getRowId through the table.",
    sentAt: null,
    sentUrl: null,
    error: null,
    destination: {
      kind: "github",
      repo: "acme/app",
      number: 101,
      type: "pull",
      replyToCommentId: 55,
      title: "Reply to Alex on #101 (getRowId)",
    },
    ...overrides,
  };
}

function InteractiveDraftHost(props: { readonly initialDraft: DotDraft }) {
  const [draft, setDraft] = useState(props.initialDraft);
  return (
    <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
      <div className="w-[640px] px-4">
        <div data-testid="draft-lane" className="mx-auto flex w-full min-w-0 flex-col gap-1">
          <DotDraftCard
            draft={draft}
            environmentId={DOT.environmentId}
            dotThreadId={DOT.threadId}
            onChange={setDraft}
          />
        </div>
      </div>
    </ReferenceThreadContext>
  );
}

describe("DotDraftCard collapsible states and transitions", () => {
  it("renders sent and discarded cards collapsed by default, keeps View accessible without toggling, and stacks cleanly", async () => {
    const openedUrls: Array<string> = [];
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => {
      const fakeAnchor = {
        href: "",
        rel: "",
        click() {
          openedUrls.push(this.href);
        },
      };
      return {
        opener: window,
        document: {
          createElement: () => fakeAnchor,
          body: { append: () => undefined },
        },
      } as unknown as Window;
    });
    try {
      const sentDraft = makeDraft({
        id: "d_sent01",
        status: "sent",
        sentAt: NOW + 1_000,
        sentUrl: "https://github.com/acme/app/pull/101#discussion_r99",
        body: "Done in abc1234.\n\nSecond paragraph only visible when expanded.",
      });
      const discardedDraft = makeDraft({
        id: "d_disc01",
        status: "discarded",
        body: "Old draft that should stay hidden until expanded.",
        destination: {
          kind: "github",
          repo: "acme/app",
          number: 101,
          type: "pull",
          replyToCommentId: 56,
          title:
            "Very long review thread title with https://example.com/unbreakable/segment/without/spaces/at/all",
        },
      });
      const items: ReadonlyArray<DotTimelineItem> = [
        { id: "draft:d_sent01", kind: "draft", at: NOW, draft: sentDraft },
        { id: "draft:d_disc01", kind: "draft", at: NOW + 1_000, draft: discardedDraft },
      ];

      await using screen = await render(
        <ReferenceThreadContext
          value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
        >
          <div className="w-[560px] px-4">
            <div
              data-testid="stacked-draft-lane"
              className="mx-auto flex w-full min-w-0 flex-col gap-1 overflow-x-hidden"
            >
              <ChatItems
                items={items}
                dot={DOT}
                showAvatars={true}
                onDraftChange={vi.fn()}
                cwd="/workspace/app"
                openedAt={NOW}
                onRetry={vi.fn()}
                onReply={undefined}
                onImageExpand={vi.fn()}
              />
            </div>
          </div>
        </ReferenceThreadContext>,
      );

      const lane = screen.container.querySelector(
        '[data-testid="stacked-draft-lane"]',
      ) as HTMLElement;
      const cards = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-draft-card"]'),
      ];
      expect(cards).toHaveLength(2);

      const sentCard = cards[0]!;
      const discardedCard = cards[1]!;

      // Both start collapsed and compact with zero horizontal overflow.
      expect(sentCard.dataset.collapsed).toBe("true");
      expect(discardedCard.dataset.collapsed).toBe("true");
      expect(sentCard.querySelector('[data-slot="dot-draft-body"]')).toBeNull();
      expect(discardedCard.querySelector('[data-slot="dot-draft-body"]')).toBeNull();
      expect(sentCard.getBoundingClientRect().height).toBeLessThan(48);
      expect(discardedCard.getBoundingClientRect().height).toBeLessThan(48);
      expect(
        discardedCard.getBoundingClientRect().top - sentCard.getBoundingClientRect().bottom,
      ).toBeLessThanOrEqual(8);
      expect(lane.scrollWidth).toBeLessThanOrEqual(lane.clientWidth);

      // Clicking View on the collapsed sent card opens sentUrl without expanding the card.
      const viewButton = sentCard.querySelector(
        'button[aria-label="View message"]',
      ) as HTMLButtonElement;
      expect(viewButton).not.toBeNull();
      await userEvent.click(viewButton);
      await expect
        .poll(() => openedUrls)
        .toEqual(["https://github.com/acme/app/pull/101#discussion_r99"]);
      expect(sentCard.dataset.collapsed).toBe("true");
      expect(sentCard.querySelector('[data-slot="dot-draft-body"]')).toBeNull();

      // Clicking the toggle expands and then re-collapses the sent card.
      const sentToggle = sentCard.querySelector(
        '[data-slot="collapsible-trigger"]',
      ) as HTMLButtonElement;
      await userEvent.click(sentToggle);
      await expect.poll(() => sentCard.dataset.collapsed).toBe("false");
      expect(sentCard.querySelector('[data-slot="dot-draft-body"]')?.textContent).toContain(
        "Second paragraph only visible when expanded.",
      );
      await userEvent.click(sentToggle);
      await expect.poll(() => sentCard.dataset.collapsed).toBe("true");

      // Clicking the chevron expands the discarded card to inspect its body and Restore action.
      const discardedChevron = discardedCard.querySelector(
        'button[aria-label="Expand draft"]',
      ) as HTMLButtonElement;
      await userEvent.click(discardedChevron);
      await expect.poll(() => discardedCard.dataset.collapsed).toBe("false");
      expect(discardedCard.querySelector('[data-slot="dot-draft-body"]')?.textContent).toContain(
        "Old draft that should stay hidden until expanded.",
      );
      expect(discardedCard.textContent).toContain("Restore");
    } finally {
      openSpy.mockRestore();
    }
  });

  it("auto-collapses an active draft immediately when Send or Discard succeeds", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body ? (JSON.parse(String(init.body)) as { body?: string }) : {};
      if (url.endsWith("/__fork/dot-drafts/send")) {
        return new Response(
          JSON.stringify({
            draft: makeDraft({
              status: "sent",
              body: body.body ?? "Sent text",
              sentAt: NOW + 2_000,
              sentUrl: "https://github.com/acme/app/pull/101#discussion_r100",
            }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/__fork/dot-drafts/discard")) {
        return new Response(
          JSON.stringify({ draft: makeDraft({ id: "d_card02", status: "discarded" }) }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/__fork/dot-drafts/restore")) {
        return new Response(
          JSON.stringify({ draft: makeDraft({ id: "d_card02", status: "draft" }) }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    try {
      // 1. Draft -> Send -> auto-collapses into Sent row with View button.
      await using sendScreen = await render(<InteractiveDraftHost initialDraft={makeDraft()} />);
      const sendCard = sendScreen.container.querySelector(
        '[data-slot="dot-draft-card"]',
      ) as HTMLElement;
      expect(sendCard.dataset.collapsed).toBe("false");
      expect(sendCard.querySelector("textarea")).not.toBeNull();

      await userEvent.click(sendScreen.getByRole("button", { name: "Send" }).element());
      await expect.poll(() => sendCard.dataset.status).toBe("sent");
      await expect.poll(() => sendCard.dataset.collapsed).toBe("true");
      expect(sendCard.querySelector('button[aria-label="View message"]')).not.toBeNull();

      // 2. Draft -> Discard -> auto-collapses; Restore expands back into editable draft.
      await using discardScreen = await render(
        <InteractiveDraftHost initialDraft={makeDraft({ id: "d_card02" })} />,
      );
      const discardCard = discardScreen.container.querySelector(
        '[data-slot="dot-draft-card"]',
      ) as HTMLElement;
      expect(discardCard.dataset.collapsed).toBe("false");

      await userEvent.click(discardScreen.getByRole("button", { name: "Discard" }).element());
      await expect.poll(() => discardCard.dataset.status).toBe("discarded");
      await expect.poll(() => discardCard.dataset.collapsed).toBe("true");

      await userEvent.click(
        discardCard.querySelector('button[aria-label="Expand draft"]') as HTMLButtonElement,
      );
      await expect.poll(() => discardCard.dataset.collapsed).toBe("false");
      await userEvent.click(discardScreen.getByRole("button", { name: "Restore" }).element());
      await expect.poll(() => discardCard.dataset.status).toBe("draft");
      expect(discardCard.dataset.collapsed).toBe("false");
      expect(discardCard.querySelector("textarea")).not.toBeNull();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("starts active draft and failed cards expanded and lets the user toggle them collapsed", async () => {
    const failedDraft = makeDraft({
      id: "d_fail01",
      status: "failed",
      error: "HTTP 422: Validation Failed",
    });

    await using screen = await render(<InteractiveDraftHost initialDraft={failedDraft} />);
    const card = screen.container.querySelector('[data-slot="dot-draft-card"]') as HTMLElement;
    expect(card.dataset.collapsed).toBe("false");
    expect(card.textContent).toContain("HTTP 422: Validation Failed");
    expect(card.querySelector("textarea")).not.toBeNull();

    // Collapse the active/failed card via the chevron button.
    await userEvent.click(
      card.querySelector('button[aria-label="Collapse draft"]') as HTMLButtonElement,
    );
    await expect.poll(() => card.dataset.collapsed).toBe("true");
    expect(card.textContent).toContain("Not sent");

    // Re-expand it and confirm textarea and error return.
    await userEvent.click(
      card.querySelector('button[aria-label="Expand draft"]') as HTMLButtonElement,
    );
    await expect.poll(() => card.dataset.collapsed).toBe("false");
    expect(card.querySelector("textarea")).not.toBeNull();
    expect(card.textContent).toContain("HTTP 422: Validation Failed");
  });
});

describe("Inline reference chips inside Pip user vs dot bubbles", () => {
  it("matches regular message bodies while streaming and after completion, including code copy", async () => {
    const user = "  **Check** <b>literal</b> [notes](/tmp/notes.md)";
    const start =
      "**Ready** [instructions](/Users/example/check/SKILL.md:123) [docs](https://example.org/docs) [related](t3-thread://v2/env-1/thread-2)";
    const code = "one\n\n---\n\ntwo";
    const full = `${start}\n\n\`\`\`text\n${code}\n\`\`\`\n\nThe [benchmark](/var/folders/ab/example/T/run_1/RESULTS.md) is ready.`;
    const attachment = {
      type: "file" as const,
      id: "report",
      name: "report.txt",
      mimeType: "text/plain",
      sizeBytes: 12,
    };
    const props = { dot: DOT, cwd: "/workspace/app", onImageExpand: vi.fn() };
    const ctx = {
      ...testBodyContext(props),
      listRef: { current: null },
      citationRequest: null,
      workflowOpening: null,
      routeThreadKey: scopedThreadKey(DOT),
    } as TimelineRowSharedState;
    const view = (text: string, streaming: boolean) => {
      const items = buildDotChat(
        buildDotFeed({
          runs: [
            {
              id: "init",
              userMessageId: "setup",
              status: "completed",
              requestedAt: NOW - 1,
              completedAt: NOW - 1,
            },
            {
              id: "run",
              userMessageId: "user",
              status: streaming ? "running" : "completed",
              requestedAt: NOW,
              completedAt: streaming ? null : NOW + 1,
            },
          ],
          messages: [
            {
              id: "user",
              role: "user",
              text: user,
              runId: "run",
              streaming: false,
              attachments: [attachment],
            },
            {
              id: "assistant",
              role: "assistant",
              text: `[fyi] ${text}`,
              runId: "run",
              streaming,
              itemId: TurnItemId.make("answer"),
            },
          ],
          taskTitles: new Map(),
        }),
        DOT.name,
      );
      const createdAt = new Date(NOW).toISOString();
      const row = (role: "assistant" | "user"): Extract<TimelineRow, { kind: "message" }> => ({
        id: role,
        kind: "message",
        createdAt,
        showAssistantMeta: false,
        showAssistantCopyButton: false,
        assistantCopyStreaming: streaming,
        message: {
          id: MessageId.make(role),
          role,
          text: role === "assistant" ? text : user,
          attachments: role === "user" ? [attachment] : undefined,
          createdAt,
          updatedAt: createdAt,
          streaming: role === "assistant" && streaming,
          runId: null,
        },
      });
      return (
        <>
          <section data-testid="ordinary">
            <TimelineRowCtx value={ctx}>
              <UserMessageRow row={row("user")} />
              <AssistantTimelineRow row={row("assistant")} />
            </TimelineRowCtx>
          </section>
          <section data-testid="pip">
            <ChatItems
              {...props}
              items={items}
              showAvatars={false}
              openedAt={NOW + 10}
              onRetry={vi.fn()}
              onDraftChange={vi.fn()}
              onReply={undefined}
            />
          </section>
        </>
      );
    };
    await using screen = await render(view(start, true));
    const ordinary = screen.getByTestId("ordinary").element();
    const pip = screen.getByTestId("pip").element();
    const content = (root: Element) =>
      [
        ...root.querySelectorAll(
          ".chat-markdown :is(strong, a, [data-slot=context-chip], pre, button[aria-label='Copy code'])",
        ),
      ].map((node) => [
        node.tagName,
        node.textContent,
        node.getAttribute("href"),
        node.getAttribute("data-markdown-copy"),
      ]);
    expect(pip.querySelector(".user-message-markdown")?.textContent).toBe(
      ordinary.querySelector(".user-message-markdown")?.textContent,
    );
    expect(pip.querySelector(".user-message-markdown b")).toBeNull();
    for (const root of [ordinary, pip]) {
      expect(root.querySelector('button[aria-label="Preview report.txt"]')).not.toBeNull();
      expect(root.querySelector('button[aria-label="Download report.txt"]')).not.toBeNull();
    }
    expect(pip.querySelector("[data-streaming]")?.textContent).toContain("Ready");
    expect(content(pip)).toEqual(content(ordinary));
    await screen.rerender(view(full, false));
    expect(pip.querySelector("[data-streaming]")).toBeNull();
    expect(pip.textContent).not.toContain("[fyi]");
    expect(content(pip)).toEqual(content(ordinary));
    const thread = scopeThreadRef(DOT.environmentId, DOT.threadId);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    for (const root of [ordinary, pip]) {
      try {
        await userEvent.click(root.querySelector('a[href$="SKILL.md:123"]')!);
        expect(
          selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread),
        ).toMatchObject({
          kind: "file",
          relativePath: "/Users/example/check/SKILL.md",
          revealLine: 123,
        });
      } finally {
        useRightPanelStore.getState().removeThread(thread);
      }
      await userEvent.click(root.querySelector('button[aria-label="Copy code"]')!);
      expect(write).toHaveBeenLastCalledWith(code);
      write.mockClear();
    }
  });

  it("keeps the gallery, media embeds and PR rollup alongside rich Pip messages", async () => {
    const onImageExpand = vi.fn();
    const items: DotTimelineItem[] = [
      {
        id: "media",
        kind: "dot",
        at: NOW,
        level: "chat",
        source: null,
        session: null,
        response: null,
        bubbles: [
          "![Dark](/tmp/dark.png)\n![Light](/tmp/light.png)",
          "![Demo](/tmp/demo.mp4)\n![Voice](/tmp/voice.mp3)",
          "Updated [#401](https://github.com/acme/app/pull/401), [#402](https://github.com/acme/app/pull/402), [#403](https://github.com/acme/app/pull/403).",
        ],
        more: "**Later** [notes](/tmp/notes.md)",
      },
    ];
    await using screen = await render(
      <ChatItems
        items={items}
        dot={DOT}
        showAvatars={false}
        cwd="/workspace/app"
        openedAt={NOW}
        onImageExpand={onImageExpand}
        onRetry={vi.fn()}
        onDraftChange={vi.fn()}
        onReply={undefined}
      />,
    );
    await expect.element(screen.getByRole("button", { name: "Preview Dark" })).toBeVisible();
    await screen.getByRole("button", { name: "Preview Dark" }).click();
    expect(onImageExpand.mock.calls[0]?.[0].images).toHaveLength(2);
    await expect.element(screen.getByRole("button", { name: "Retry video" })).toBeVisible();
    expect(screen.container.textContent).toContain("voice.mp3");
    expect(screen.container.querySelectorAll('[data-reference-chip="micro"]')).toHaveLength(3);
    await screen.getByRole("button", { name: /^Show more/ }).click();
    expect(screen.container.querySelector("strong")?.textContent).toBe("Later");
  });

  it("opens labeled files from Pip bubbles and More in the same thread, preserving line numbers", async () => {
    const instructions = "/Users/example/.config/skills/check/SKILL.md";
    const results = "/var/folders/ab/example/T/run_1/RESULTS.md";
    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "files",
        kind: "dot",
        at: NOW,
        level: "chat",
        source: null,
        session: null,
        bubbles: [
          `[Review instructions](${instructions}:123) now run in parallel.`,
          `The [benchmark](${results}) is ready.`,
        ],
        more: "See [source](/workspace/app/src/preview.ts:17).",
        response: null,
      },
    ];
    const thread = scopeThreadRef(DOT.environmentId, DOT.threadId);
    const activeFile = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread);
    await using screen = await render(<DotFindHarness items={items} />);
    try {
      expect(screen.container.textContent).toContain("Review instructions now run in parallel.");
      expect(screen.container.textContent).toContain("The benchmark is ready.");
      await screen.getByRole("link", { name: "Review instructions" }).click();
      expect(activeFile()).toMatchObject({
        kind: "file",
        relativePath: instructions,
        revealLine: 123,
      });
      await screen.getByRole("link", { name: "benchmark" }).click();
      expect(activeFile()).toMatchObject({ kind: "file", relativePath: results, revealLine: null });
      await screen.getByRole("button", { name: /^Show more/ }).click();
      await screen.getByRole("link", { name: "source" }).click();
      expect(activeFile()).toMatchObject({
        kind: "file",
        relativePath: "src/preview.ts",
        revealLine: 17,
      });
    } finally {
      useRightPanelStore.getState().removeThread(thread);
    }
  });

  it("renders translucent on-accent chips in blue user bubbles while leaving Pip dark-bubble chips untouched", async () => {
    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "you-chip-1",
        kind: "you",
        at: NOW,
        text: "why https://github.com/acme/app/pull/42 and https://linear.app/acme/issue/ENG-12 and https://acme.slack.com/archives/C0123ABCD/p1700000000000100 are still pending? see https://example.com/docs",
        attachments: [],
      },
      {
        id: "dot-chip-1",
        kind: "dot",
        at: NOW + 1_000,
        level: "chat",
        source: null,
        session: null,
        bubbles: ["Checking https://github.com/acme/app/pull/42 now."],
        more: null,
        response: null,
      },
    ];

    await using screen = await render(
      <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
        <div className="w-[640px] px-4">
          <div className="mx-auto flex w-full min-w-0 flex-col gap-1">
            <ChatItems
              items={items}
              dot={DOT}
              showAvatars={true}
              onDraftChange={vi.fn()}
              cwd="/workspace/app"
              openedAt={NOW}
              onRetry={vi.fn()}
              onReply={undefined}
              onImageExpand={vi.fn()}
            />
          </div>
        </div>
      </ReferenceThreadContext>,
    );

    const userBubble = screen.container.querySelector(
      '[data-slot="dot-you-bubble"]',
    ) as HTMLElement;
    const userChips = [...userBubble.querySelectorAll<HTMLElement>("[data-reference-chip]")];
    expect(userChips.length).toBe(3);
    for (const chip of userChips) {
      expect(getComputedStyle(chip).color).toBe(getComputedStyle(userBubble).color);
      expect(getComputedStyle(chip).backgroundColor).toContain("0.15");
    }

    // Slack chip anchor should not inherit the plain-link underline inside user bubbles.
    const slackChip = userBubble.querySelector<HTMLAnchorElement>("a[data-reference-chip]");
    expect(slackChip).not.toBeNull();
    expect(getComputedStyle(slackChip!).textDecorationLine).toBe("none");

    // Plain links inside user bubbles remain underlined.
    const plainLink = userBubble.querySelector<HTMLAnchorElement>("a:not([data-reference-chip])");
    expect(plainLink).not.toBeNull();
    expect(getComputedStyle(plainLink!).textDecorationLine).toContain("underline");

    // Pip's own bubble chip keeps the default dark-bubble surface untouched.
    const dotRow = screen.container.querySelector('[data-slot="dot-row-content"]') as HTMLElement;
    const dotChip = dotRow.querySelector<HTMLElement>("[data-reference-chip]");
    expect(dotChip).not.toBeNull();
    expect(getComputedStyle(dotChip!).backgroundColor).not.toBe(
      getComputedStyle(userChips[0]!).backgroundColor,
    );
    expect(dotChip!.className).toContain("bg-background/70");
    expect(dotChip!.className).not.toContain("bg-primary-foreground/15");
  });

  it("renders skill chips in user bubbles, Pip bubbles, and compact reply quotes without raw $ prefixes", async () => {
    const skills: ReadonlyArray<ServerProviderSkill> = [
      {
        name: "video",
        displayName: "video",
        description: "Analyse a screen recording of a UI problem.",
        path: "/Users/example/.claude/skills/video/SKILL.md",
        enabled: true,
        userInvocable: true,
      },
    ];
    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "you-skill-1",
        kind: "you",
        at: NOW,
        text: "$video sidebar layout shift on cmd r.mov — not $100 or $HOME",
        attachments: [],
      },
      {
        id: "dot-skill-1",
        kind: "dot",
        at: NOW + 1_000,
        level: "chat",
        source: null,
        session: null,
        bubbles: ["Running $video on that recording now."],
        more: null,
        response: null,
      },
      {
        id: "you-skill-reply",
        kind: "you",
        at: NOW + 2_000,
        text: withReply("$video sidebar layout shift on cmd r.mov", "Any findings?", {
          author: "you",
        }),
        attachments: [],
      },
    ];

    await using screen = await render(
      <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
        <DotSkillsContext value={skills}>
          <div className="w-[640px] px-4">
            <div className="mx-auto flex w-full min-w-0 flex-col gap-1">
              <ChatItems
                items={items}
                dot={DOT}
                showAvatars={true}
                onDraftChange={vi.fn()}
                cwd="/workspace/app"
                openedAt={NOW}
                onRetry={vi.fn()}
                onReply={undefined}
                onImageExpand={vi.fn()}
              />
            </div>
          </div>
        </DotSkillsContext>
      </ReferenceThreadContext>,
    );

    const userBubbles = [
      ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-you-bubble"]'),
    ];
    const firstUserBubble = userBubbles[0]!;
    const userSkillChip = firstUserBubble.querySelector<HTMLElement>(
      'button[data-markdown-copy="$video"]',
    );
    expect(userSkillChip?.textContent).toBe("video");
    expect(getComputedStyle(userSkillChip!).color).toBe(getComputedStyle(firstUserBubble).color);
    expect(userSkillChip!.querySelector("svg")).not.toBeNull();
    expect(firstUserBubble.textContent).toContain("not $100 or $HOME");
    expect(firstUserBubble.textContent).not.toContain("$video");

    const dotRow = screen.container.querySelector('[data-slot="dot-row-content"]') as HTMLElement;
    const dotSkillChip = dotRow.querySelector<HTMLElement>('button[data-markdown-copy="$video"]');
    expect(dotSkillChip?.textContent).toBe("video");
    expect(dotRow.textContent).not.toContain("$video");

    const replyQuote = screen.container.querySelector<HTMLElement>('[data-slot="dot-reply-quote"]');
    expect(replyQuote).not.toBeNull();
    const compactSkillChip = replyQuote!.querySelector<HTMLElement>(
      '[data-skill-chip][data-chip-tone="compact"]',
    );
    expect(compactSkillChip).not.toBeNull();
    expect(compactSkillChip!.textContent).toBe("video");
    expect(replyQuote!.querySelector("button")).toBeNull();
  });
});

describe("Reacting to and quoting Pip's messages", () => {
  const PIP_ITEM: DotChatItem = {
    id: "r1:dot",
    kind: "dot",
    at: NOW,
    level: "chat",
    source: null,
    session: null,
    bubbles: ["Shipped #42 to production today.", "Next up: the flaky checkout test."],
    more: null,
    response: {
      messageId: "a1",
      itemId: TurnItemId.make("item-a1"),
      text: "Shipped #42 to production today.\n\nNext up: the flaky checkout test.",
    },
  };

  function ReactingHost(props: {
    readonly items?: ReadonlyArray<DotChatItem>;
    readonly onSaved?: (raw: Record<string, unknown>) => void;
  }) {
    // Each pick goes through the same store update the dev server applies to reactions.json.
    const [raw, setRaw] = useState<Record<string, unknown>>({});
    return (
      <SharedTooltipProvider>
        <ReferenceThreadContext
          value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
        >
          <div className="w-[640px] px-4">
            <div data-testid="react-lane" className="mx-auto flex w-full min-w-0 flex-col gap-1">
              <ChatItems
                items={props.items ?? [PIP_ITEM]}
                dot={DOT}
                showAvatars={true}
                reactions={parseReactionsStore(raw)}
                onReact={(messageId, emoji, bubble) =>
                  setRaw((current) => {
                    const next = applyYourReaction(
                      current,
                      { messageId, emoji, threadId: DOT.threadId, bubble },
                      NOW,
                    );
                    props.onSaved?.(next);
                    return next;
                  })
                }
                onDraftChange={vi.fn()}
                cwd="/workspace/app"
                openedAt={NOW}
                onRetry={vi.fn()}
                onReply={undefined}
                onImageExpand={vi.fn()}
              />
            </div>
          </div>
        </ReferenceThreadContext>
      </SharedTooltipProvider>
    );
  }

  it("toggles my reaction on a Pip message from the picker and the pill without moving the bubble", async () => {
    resetStores();
    try {
      await using screen = await render(<ReactingHost />);
      const pill = () =>
        screen.container.querySelector<HTMLElement>('[data-slot="dot-your-reaction-pill"]');
      const bubbles = () =>
        screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-bubble"]');
      await expect.poll(() => bubbles()[1]?.textContent).toContain("flaky checkout test.");
      const lane = screen.container.querySelector<HTMLElement>('[data-testid="react-lane"]')!;
      // Relative to the lane: clicking into the popover may scroll the test page itself.
      const bubbleBox = () => {
        const bubble = bubbles()[1]!.getBoundingClientRect();
        const origin = lane.getBoundingClientRect();
        return { top: bubble.top - origin.top, right: bubble.right - origin.left };
      };
      const before = bubbleBox();
      expect(pill()).toBeNull();

      const pick = async (label: string) => {
        const triggers = screen.container.querySelectorAll<HTMLElement>(
          '[data-slot="dot-react-button"]',
        );
        expect(triggers).toHaveLength(2);
        await userEvent.click(triggers[1]!);
        const option = () => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
        await expect.poll(option).not.toBeNull();
        await userEvent.click(option()!);
      };

      await pick("React 👍");
      await expect.poll(() => pill()?.textContent).toBe("👍");
      // The pill hangs off the reacted bubble's outer edge; the bubble itself does not move.
      const after = bubbleBox();
      expect(bubbles()[1]!.contains(pill())).toBe(true);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after.right - before.right)).toBeLessThanOrEqual(0.5);
      expect(pill()!.getBoundingClientRect().right).toBeGreaterThan(
        bubbles()[1]!.getBoundingClientRect().right,
      );

      // Picking the same emoji again takes it back.
      await pick("Remove 👍");
      await expect.poll(() => pill()).toBeNull();

      // Another one, then the pill itself removes it.
      await pick("React ❤️");
      await expect.poll(() => pill()?.textContent).toBe("❤️");
      await userEvent.click(pill()!);
      await expect.poll(() => pill()).toBeNull();

      // Off removes the picker.
      useForkFeatureStore.getState().set("pipReactToMessages", false);
      await expect
        .poll(() => screen.container.querySelector('[data-slot="dot-react-button"]'))
        .toBeNull();
    } finally {
      resetStores();
    }
  });

  it("reacts to the bubble I picked, even in an older message, not to the newest one", async () => {
    resetStores();
    const OLDER: DotChatItem = {
      ...PIP_ITEM,
      id: "r0:dot",
      at: NOW - 60_000,
      bubbles: ["The issue now exists."],
      response: {
        messageId: "a0",
        itemId: TurnItemId.make("item-a0"),
        text: "The issue now exists.",
      },
    };
    let saved: Record<string, unknown> = {};
    try {
      await using screen = await render(
        <ReactingHost items={[OLDER, PIP_ITEM]} onSaved={(raw) => (saved = raw)} />,
      );
      const rowOf = (text: string) =>
        [...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-row"]')].find((row) =>
          row.textContent?.includes(text),
        );
      const pillOn = (text: string) =>
        rowOf(text)?.querySelector('[data-slot="dot-your-reaction-pill"]')?.textContent ?? null;
      const react = async (text: string, label: string) => {
        await expect.poll(() => rowOf(text)).toBeDefined();
        await userEvent.click(
          rowOf(text)!.querySelector<HTMLElement>('[data-slot="dot-react-button"]')!,
        );
        const option = () => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
        await expect.poll(option).not.toBeNull();
        await userEvent.click(option()!);
        // The closing picker still holds the same options; wait for it to go.
        await expect
          .poll(() => document.querySelector('[data-slot="dot-reaction-picker"]'))
          .toBeNull();
      };

      await react("The issue now exists.", "React 🎉");
      await expect.poll(() => pillOn("The issue now exists.")).toBe("🎉");
      await react("Shipped #42 to production today.", "React 👍");
      await expect.poll(() => pillOn("Shipped #42 to production today.")).toBe("👍");
      // The newest message's last bubble stays bare.
      expect(pillOn("Next up: the flaky checkout test.")).toBeNull();

      expect(saved).toEqual({
        "a0#0": expect.objectContaining({ messageId: "a0", bubble: 0, emoji: "🎉", by: "you" }),
        "a1#0": expect.objectContaining({ messageId: "a1", bubble: 0, emoji: "👍", by: "you" }),
      });
    } finally {
      resetStores();
    }
  });

  it("cites exactly a partial selection in one bubble, and refuses one that spans two bubbles", async () => {
    resetStores();
    const cited: Array<AssistantCitation> = [];
    function QuotingHost() {
      const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
      return (
        <SharedTooltipProvider>
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <div className="flex h-[480px] w-[640px] flex-col">
              <AssistantSelectionToolbar
                viewport={viewport}
                isWorking={false}
                threadRef={scopeThreadRef(DOT.environmentId, DOT.threadId)}
                onCite={(citation) => {
                  cited.push(citation);
                  return true;
                }}
              />
              <DotConversationScroll composerInset={0} containerRef={setViewport}>
                <ChatItems
                  items={[PIP_ITEM]}
                  dot={DOT}
                  showAvatars={true}
                  onDraftChange={vi.fn()}
                  cwd="/workspace/app"
                  openedAt={NOW}
                  onRetry={vi.fn()}
                  onReply={undefined}
                  onImageExpand={vi.fn()}
                />
              </DotConversationScroll>
            </div>
          </ReferenceThreadContext>
        </SharedTooltipProvider>
      );
    }
    try {
      await using screen = await render(<QuotingHost />);
      const textNode = (needle: string) => {
        const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent?.includes(needle)) return node as Text;
        }
        throw new Error(`No text node with ${needle}`);
      };
      const select = (start: Text, startOffset: number, end: Text, endOffset: number) => {
        const range = document.createRange();
        range.setStart(start, startOffset);
        range.setEnd(end, endOffset);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return selection;
      };
      const viewport = screen.container.querySelector<HTMLElement>(
        '[data-slot="dot-chat-scroll"]',
      )!;

      // Across two bubbles of the same message: nothing to cite.
      const first = textNode("Shipped #42");
      const second = textNode("flaky checkout");
      const across = select(first, 8, second, 12);
      expect(captureAssistantTextSelection(viewport, across)).toBeNull();

      // Part of one bubble: T3's own Cite action, carrying the exact text.
      const start = first.data.indexOf("#42");
      select(first, start, first, start + "#42 to production".length);
      const cite = () =>
        document.querySelector<HTMLElement>('[aria-label="Cite selection in composer"]');
      await expect.poll(cite).not.toBeNull();
      await userEvent.click(cite()!);
      expect(cited).toHaveLength(1);
      expect(cited[0]).toMatchObject({
        messageId: "a1",
        threadId: DOT.threadId,
        environmentId: DOT.environmentId,
        text: "#42 to production",
      });
    } finally {
      document.getSelection()?.removeAllRanges();
      resetStores();
    }
  });
});

describe("Replying to own user messages in Pip chat", () => {
  it("renders a reply action on user bubbles without shifting right alignment or colliding with reactions, and labels self-replies vs Pip replies", async () => {
    resetStores();
    const onReplyYou = vi.fn();
    const onJumpToItem = vi.fn();
    try {
      const items: ReadonlyArray<DotTimelineItem> = [
        {
          id: "r1:you",
          messageId: "u1",
          kind: "you",
          at: NOW,
          text: "Please check PR #42 before lunch",
          attachments: [],
          ack: "handled",
        },
        {
          id: "r1:dot",
          kind: "dot",
          at: NOW + 1_000,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["Checks are green on #42."],
          more: null,
          response: {
            messageId: "a1",
            itemId: TurnItemId.make("item-a1"),
            text: "[fyi] Checks are green on #42.",
          },
        },
        {
          id: "r2:you",
          messageId: "u2",
          kind: "you",
          at: NOW + 2_000,
          text: withReply("Please check PR #42 before lunch", "Actually check #43 too", {
            author: "you",
          }),
          attachments: [],
          ack: "handled",
        },
        {
          id: "r3:you",
          messageId: "u3",
          kind: "you",
          at: NOW + 3_000,
          text: "[Checks are green on #42.](t3-context://v1/response/response_a1) Awesome, thanks!",
          attachments: [],
          ack: "handled",
        },
        {
          id: "r4:you",
          messageId: "u4",
          kind: "you",
          at: NOW + 4_000,
          text: "https://github.com/acme/app/pull/42",
          attachments: [],
          ack: "handled",
        },
      ];
      const reactions: DotReactionsMap = {
        u1: {
          messageId: "u1",
          emoji: "👀",
          updatedAt: NOW + 500,
          threadId: DOT.threadId,
          by: "dot",
        },
      };

      await using screen = await render(
        <SharedTooltipProvider>
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <div className="w-[640px] px-4">
              <div
                data-testid="reply-lane"
                className="mx-auto flex w-full min-w-0 flex-col gap-1 overflow-x-hidden"
              >
                <ChatItems
                  items={items}
                  dot={DOT}
                  showAvatars={true}
                  reactions={reactions}
                  onDraftChange={vi.fn()}
                  cwd="/workspace/app"
                  openedAt={NOW}
                  onRetry={vi.fn()}
                  onReply={vi.fn()}
                  onReplyYou={onReplyYou}
                  onJumpToItem={onJumpToItem}
                  onImageExpand={vi.fn()}
                />
              </div>
            </div>
          </ReferenceThreadContext>
        </SharedTooltipProvider>,
      );

      const lane = screen.container.querySelector('[data-testid="reply-lane"]') as HTMLElement;
      const laneRect = lane.getBoundingClientRect();

      // Every user message row (plain text, self-reply, response-reply, standalone link) has a Reply button.
      const userRows = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-you-row"]'),
      ];
      expect(userRows).toHaveLength(4);

      const firstBubble = userRows[0]!.querySelector('[data-slot="dot-you-bubble"]') as HTMLElement;
      const firstReplyBtn = userRows[0]!.querySelector(
        '[data-slot="dot-reply-button"]',
      ) as HTMLButtonElement;
      const reactionPill = userRows[0]!.querySelector(
        '[data-slot="dot-reaction-pill"]',
      ) as HTMLElement;
      expect(firstReplyBtn).not.toBeNull();
      expect(reactionPill).not.toBeNull();

      // User bubble stays flush-right and the reply button sits to the left without overlapping the Tapback pill.
      expect(
        Math.abs(firstBubble.getBoundingClientRect().right - laneRect.right),
      ).toBeLessThanOrEqual(1);
      expect(firstReplyBtn.getBoundingClientRect().right).toBeLessThanOrEqual(
        reactionPill.getBoundingClientRect().left + 1,
      );
      expect(lane.scrollWidth).toBeLessThanOrEqual(lane.clientWidth);

      // Clicking Reply on a self-reply message quotes its clean body (never the nested quote).
      const secondReplyBtn = userRows[1]!.querySelector(
        '[data-slot="dot-reply-button"]',
      ) as HTMLButtonElement;
      await userEvent.click(secondReplyBtn);
      expect(onReplyYou).toHaveBeenCalledWith("Actually check #43 too", "r2:you");

      // Clicking Reply on a standalone-link user message quotes the link text.
      const linkReplyBtn = userRows[3]!.querySelector(
        '[data-slot="dot-reply-button"]',
      ) as HTMLButtonElement;
      await userEvent.click(linkReplyBtn);
      expect(onReplyYou).toHaveBeenCalledWith("https://github.com/acme/app/pull/42", "r4:you");

      // Rendered quote labels distinguish self-replies from assistant replies, and clicking jumps to original.
      expect(screen.container.textContent).toContain("You replied to yourself");
      expect(screen.container.textContent).toContain("You replied to Pip");

      const quoteButtons = [
        ...screen.container.querySelectorAll<HTMLButtonElement>('[data-slot="dot-reply-quote"]'),
      ];
      expect(quoteButtons).toHaveLength(2);
      expect(quoteButtons[0]!.dataset.replyAuthor).toBe("you");
      expect(quoteButtons[1]!.dataset.replyAuthor).toBe("dot");

      await userEvent.click(quoteButtons[0]!);
      expect(onJumpToItem).toHaveBeenCalledWith("r1:you");

      await userEvent.click(quoteButtons[1]!);
      expect(onJumpToItem).toHaveBeenCalledWith("r1:dot");
    } finally {
      resetStores();
    }
  });
});

function DotFindHarness(props: {
  readonly items: ReadonlyArray<DotTimelineItem>;
  readonly composerInset?: number;
}) {
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const threadRef = scopeThreadRef(DOT.environmentId, DOT.threadId);
  const composerInset = props.composerInset ?? 80;
  const find = useDotFind({
    thread: threadRef,
    container: scrollContainer,
    bottomInset: composerInset,
  });
  const findStepRef = useRef<((delta: 1 | -1) => void) | null>(null);
  return (
    <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
      <div className="relative flex h-[320px] w-[640px] flex-col overflow-hidden bg-background">
        <ThreadFindBar {...find.barProps} stepRef={findStepRef} />
        <DotConversationScroll
          composerInset={composerInset}
          containerRef={setScrollContainer}
          findHighlights={find.open && find.trimmedQuery.length > 0}
        >
          <ChatItems
            items={props.items}
            dot={DOT}
            showAvatars={true}
            onDraftChange={vi.fn()}
            cwd="/workspace/app"
            openedAt={NOW}
            onRetry={vi.fn()}
            onReply={undefined}
            findQuery={find.trimmedQuery}
            onImageExpand={vi.fn()}
          />
        </DotConversationScroll>
      </div>
    </ReferenceThreadContext>
  );
}

describe("Pip replying to and quoting my messages", () => {
  it("heads a bubble with the stacked message it answers, links my quoted words, and leaves unknown ones plain", async () => {
    resetStores();
    const onJumpToItem = vi.fn();
    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "r1:you",
        messageId: "pip-ask:aaa",
        kind: "you",
        at: NOW,
        text: "can you rebase the UM stack onto main?",
        attachments: [],
      },
      {
        id: "r1:steered:0",
        messageId: "pip-ask:bbb",
        kind: "you",
        at: NOW + 1_000,
        text: "also why is admin so slow this morning",
        attachments: [],
      },
      {
        id: "r1:dot",
        kind: "dot",
        at: NOW + 2_000,
        level: "fyi",
        source: null,
        session: null,
        bubbles: [
          "[also why is admin](t3-reply:) Cold compile after the restart.",
          "[rebase the UM stack](t3-reply:pip-ask:aaa) Started, I'll ping you.",
          "Your [why is admin so slow](t3-quote:) is fixed, and [nothing I said](t3-quote:) stays plain.",
        ],
        more: null,
        response: {
          messageId: "a1",
          itemId: TurnItemId.make("item-a1"),
          text: "[fyi] …",
        },
      },
    ];
    await using screen = await render(
      <ReferenceThreadContext value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}>
        <div className="w-[640px] px-4">
          <div data-testid="lane" className="flex flex-col gap-1">
            <ChatItems
              items={items}
              dot={DOT}
              showAvatars={true}
              onDraftChange={vi.fn()}
              cwd="/workspace/app"
              openedAt={NOW}
              onRetry={vi.fn()}
              onReply={undefined}
              onJumpToItem={onJumpToItem}
              onImageExpand={vi.fn()}
            />
          </div>
        </div>
      </ReferenceThreadContext>,
    );
    const lane = screen.getByTestId("lane").element();
    const headers = lane.querySelectorAll<HTMLElement>('[data-slot="dot-reply-header"]');
    expect([...headers].map((header) => header.textContent)).toEqual([
      "Pip replied to youalso why is admin so slow this morning",
      "Pip replied to youcan you rebase the UM stack onto main?",
    ]);
    // The reply link itself is gone from the bubble.
    expect(lane.textContent).toContain("Cold compile after the restart.");
    expect(lane.textContent).not.toContain("t3-reply");

    await userEvent.click(headers[1]!.querySelector("button")!);
    expect(onJumpToItem).toHaveBeenLastCalledWith("r1:you");

    const quote = lane.querySelector<HTMLButtonElement>('button[data-user-quote="quote"]')!;
    expect(quote.textContent).toBe("“why is admin so slow”");
    await userEvent.click(quote);
    expect(onJumpToItem).toHaveBeenLastCalledWith("r1:steered:0");
    expect(lane.querySelector('[data-user-quote="unresolved"]')?.textContent).toBe(
      "“nothing I said”",
    );
  });
});

describe("Pip in-chat search", () => {
  it("finds, highlights, auto-expands hidden More/draft details, and scrolls flex-col-reverse to every match", async () => {
    resetStores();
    closeThreadFind();
    const threadRef = scopeThreadRef(DOT.environmentId, DOT.threadId);
    const threadKey = scopedThreadKey(threadRef);

    const fillerItems: Array<DotTimelineItem> = Array.from({ length: 14 }, (_, index) => ({
      id: `filler-${index}`,
      kind: index % 2 === 0 ? "you" : "dot",
      at: NOW + (index + 1) * 1_000,
      ...(index % 2 === 0
        ? {
            text: `Routine check-in message number ${index} with padding text to create real vertical scroll height.`,
            attachments: [],
          }
        : {
            level: "fyi" as const,
            source: null,
            session: null,
            bubbles: [
              `Everything looks calm for round ${index}, continuing to watch your open pull requests.`,
            ],
            more: null,
            response: null,
          }),
    })) as Array<DotTimelineItem>;

    const items: ReadonlyArray<DotTimelineItem> = [
      {
        id: "old:you",
        kind: "you",
        at: NOW,
        text: "Can you inspect the kaleidoscope token rotation?",
        attachments: [],
      },
      {
        id: "old:dot-more",
        kind: "dot",
        at: NOW + 500,
        level: "fyi",
        source: null,
        session: null,
        bubbles: ["Checked the cluster logs."],
        more: "Detailed trace: kaleidoscope pod-3 returned 503.",
        response: null,
      },
      ...fillerItems,
      {
        id: "draft:sent-kaleidoscope",
        kind: "draft",
        at: NOW + 20_000,
        draft: makeDraft({
          id: "d_find01",
          status: "sent",
          sentAt: NOW + 20_500,
          body: "First line of the message.\n\nSecond paragraph mentions kaleidoscope in the hidden draft body.",
        }),
      },
      {
        id: "recent:dot",
        kind: "dot",
        at: NOW + 21_000,
        level: "chat",
        source: null,
        session: null,
        bubbles: ["All clear on kaleidoscope now."],
        more: null,
        response: null,
      },
    ];

    try {
      await using screen = await render(<DotFindHarness items={items} composerInset={80} />);
      const scrollEl = screen.container.querySelector(
        '[data-slot="dot-chat-scroll"]',
      ) as HTMLElement;
      expect(scrollEl.scrollHeight).toBeGreaterThan(scrollEl.clientHeight);

      // Open find via the shared threadFindStore (same path as Cmd+F and header Search button).
      openThreadFind(threadKey);
      const searchBox = screen.getByRole("searchbox", { name: "Find in thread" });
      await expect.element(searchBox).toBeVisible();
      await userEvent.fill(searchBox, "kaleidoscope");

      // Should find all 4 occurrences (old user bubble, hidden More, collapsed sent draft, recent dot bubble)
      // and pick the first match in the visible viewport (the collapsed sent draft, 3/4), auto-expanding it.
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("3/4");
      expect(scrollEl.hasAttribute("data-thread-find-highlights")).toBe(true);
      const draftCard = screen.container.querySelector(
        '[data-slot="dot-draft-card"]',
      ) as HTMLElement;
      await expect.poll(() => draftCard.dataset.collapsed).toBe("false");
      await expect.poll(() => CSS.highlights.get("t3-thread-find-active")?.size ?? 0).toBe(1);

      const nextBtn = screen.getByRole("button", { name: "Next match" }).element();
      const prevBtn = screen.getByRole("button", { name: "Previous match" }).element();

      // Stepping Next lands on the newest dot bubble (4/4).
      await userEvent.click(nextBtn);
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("4/4");

      // Stepping Previous twice lands on the hidden --- More detail (2/4), auto-expands More, and scrolls up!
      await userEvent.click(prevBtn);
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("3/4");
      await userEvent.click(prevBtn);
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("2/4");
      await expect
        .poll(() => {
          const active = [...(CSS.highlights.get("t3-thread-find-active") ?? [])][0] as
            | Range
            | undefined;
          if (!active) return false;
          const rect = active.getBoundingClientRect();
          const viewport = scrollEl.getBoundingClientRect();
          return (
            rect.height > 0 && rect.top >= viewport.top - 2 && rect.bottom <= viewport.bottom - 70
          );
        })
        .toBe(true);
      expect(screen.container.textContent).toContain(
        "Detailed trace: kaleidoscope pod-3 returned 503.",
      );

      // Stepping Previous again lands on the oldest user bubble (1/4) and scrolls it into view.
      await userEvent.click(prevBtn);
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("1/4");
      await expect
        .poll(() => {
          const active = [...(CSS.highlights.get("t3-thread-find-active") ?? [])][0] as
            | Range
            | undefined;
          if (!active) return false;
          const rect = active.getBoundingClientRect();
          const viewport = scrollEl.getBoundingClientRect();
          return (
            rect.height > 0 && rect.top >= viewport.top - 2 && rect.bottom <= viewport.bottom - 70
          );
        })
        .toBe(true);

      // Stepping Next moves forward to 2/4 cleanly.
      await userEvent.click(nextBtn);
      await expect
        .poll(() => screen.container.querySelector("[data-thread-find-bar]")?.textContent)
        .toContain("2/4");

      // Closing find clears highlights and hides the bar.
      await userEvent.click(screen.getByRole("button", { name: "Close find" }).element());
      await expect.poll(() => screen.container.querySelector("[data-thread-find-bar]")).toBeNull();
      expect(CSS.highlights.get("t3-thread-find")?.size ?? 0).toBe(0);
      expect(CSS.highlights.get("t3-thread-find-active")?.size ?? 0).toBe(0);
    } finally {
      closeThreadFind();
      resetStores();
    }
  });
});

describe("Cohesive grouped bubble corner rounding", () => {
  const radiiOf = (el: HTMLElement) => {
    const s = getComputedStyle(el);
    return {
      tl: Number.parseFloat(s.borderTopLeftRadius),
      tr: Number.parseFloat(s.borderTopRightRadius),
      br: Number.parseFloat(s.borderBottomRightRadius),
      bl: Number.parseFloat(s.borderBottomLeftRadius),
    };
  };

  it("locks adjacent incoming and outgoing bubble corners, tightens cluster gaps, defers avatars across grouped assistant turns, and connects expanded More bubbles", async () => {
    resetStores();
    try {
      const items: ReadonlyArray<DotTimelineItem> = [
        // 3-bubble outgoing user cluster (same ack, within 5 min)
        {
          id: "u-1",
          messageId: "m-u1",
          kind: "you",
          at: NOW,
          text: "First outgoing bubble",
          attachments: [],
          ack: "handled",
        },
        {
          id: "u-2",
          messageId: "m-u2",
          kind: "you",
          at: NOW + 1_000,
          text: "Middle outgoing bubble",
          attachments: [],
          ack: "handled",
        },
        {
          id: "u-3",
          messageId: "m-u3",
          kind: "you",
          at: NOW + 2_000,
          text: "Last outgoing bubble",
          attachments: [],
          ack: "handled",
        },
        // 2-bubble single assistant reply + consecutive assistant turn -> 3-bubble seamless cluster
        {
          id: "d-1",
          kind: "dot",
          at: NOW + 5_000,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["Good, certainly looks clean.", "I started checking Calendar too."],
          more: null,
          response: null,
        },
        {
          id: "d-2",
          kind: "dot",
          at: NOW + 8_000,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["Everything is sorted for tomorrow."],
          more: "Extra trace details behind More.",
          response: null,
        },
        // Separate assistant turn after More -> breaks cluster, starts fresh standalone bubble
        {
          id: "d-3",
          kind: "dot",
          at: NOW + 10_000,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["Standalone after More."],
          more: null,
          response: null,
        },
      ];

      await using screen = await render(
        <SharedTooltipProvider>
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <div className="w-[640px] px-4">
              <div data-testid="group-lane" className="mx-auto flex w-full min-w-0 flex-col gap-1">
                <ChatItems
                  items={items}
                  dot={DOT}
                  showAvatars={true}
                  onDraftChange={vi.fn()}
                  cwd="/workspace/app"
                  openedAt={NOW + 60_000}
                  onRetry={vi.fn()}
                  onReply={undefined}
                  onImageExpand={vi.fn()}
                />
              </div>
            </div>
          </ReferenceThreadContext>
        </SharedTooltipProvider>,
      );

      // Outgoing user 3-bubble cluster: right edge locks together (20px outer, 6px inner seams).
      const userBubbles = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-you-bubble"]'),
      ];
      expect(userBubbles.map((el) => el.dataset.bubblePosition)).toEqual([
        "first",
        "middle",
        "last",
      ]);
      const u1 = radiiOf(userBubbles[0]!);
      const u2 = radiiOf(userBubbles[1]!);
      const u3 = radiiOf(userBubbles[2]!);
      expect(u1.tr).toBeGreaterThan(u1.br);
      expect(u1.br).toBe(u2.tr);
      expect(u2.br).toBe(u3.tr);
      expect(u3.br).toBe(u1.tr);
      // Outer left corners stay large on every outgoing bubble.
      expect(u1.tl).toBe(u1.tr);
      expect(u2.tl).toBe(u1.tr);
      expect(u3.bl).toBe(u1.tr);

      // Grouped user bubbles have tight ~2px vertical spacing (same as intra-item assistant bubbles).
      const uGap12 =
        userBubbles[1]!.getBoundingClientRect().top -
        userBubbles[0]!.getBoundingClientRect().bottom;
      const uGap23 =
        userBubbles[2]!.getBoundingClientRect().top -
        userBubbles[1]!.getBoundingClientRect().bottom;
      expect(uGap12).toBeGreaterThanOrEqual(1);
      expect(uGap12).toBeLessThanOrEqual(3);
      expect(uGap23).toBeGreaterThanOrEqual(1);
      expect(uGap23).toBeLessThanOrEqual(3);

      // Incoming assistant bubbles: d-1 (2) + d-2 (1) form one 3-bubble cluster; d-3 is standalone after More.
      const dotBubbles = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-bubble"]'),
      ];
      expect(dotBubbles.map((el) => el.dataset.bubblePosition)).toEqual([
        "first",
        "middle",
        "last",
        "single",
      ]);
      const d1 = radiiOf(dotBubbles[0]!);
      const d2 = radiiOf(dotBubbles[1]!);
      const d3 = radiiOf(dotBubbles[2]!);
      const d4 = radiiOf(dotBubbles[3]!);
      // Top-left of bubble 2 matches bottom-left of bubble 1 (the exact seam bug from the screenshot).
      expect(d1.tl).toBeGreaterThan(d1.bl);
      expect(d1.bl).toBe(d2.tl);
      expect(d2.bl).toBe(d3.tl);
      expect(d3.bl).toBe(d1.tl);
      // Standalone bubble has consistent large outer corners.
      expect(d4).toEqual({ tl: d1.tl, tr: d1.tl, br: d1.tl, bl: d1.tl });

      // Intra-item and cross-item grouped assistant gaps match (~2px), while ungrouped gap after More is larger.
      const intraGap =
        dotBubbles[1]!.getBoundingClientRect().top - dotBubbles[0]!.getBoundingClientRect().bottom;
      const crossTurnGap =
        dotBubbles[2]!.getBoundingClientRect().top - dotBubbles[1]!.getBoundingClientRect().bottom;
      expect(Math.abs(crossTurnGap - intraGap)).toBeLessThanOrEqual(1);
      expect(crossTurnGap).toBeLessThanOrEqual(3);

      // Avatar is deferred from d-1 to d-2 (only 2 avatars total: one on d-2, one on d-3).
      expect(screen.container.querySelectorAll('[data-slot="dot-avatar-gutter"] svg')).toHaveLength(
        2,
      );

      // Expanding More on d-2 connects the More bubble cleanly to d-2's bubble.
      await userEvent.click(screen.getByRole("button", { name: /^Show more/ }).element());
      const expandedBubbles = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-bubble"]'),
      ];
      expect(expandedBubbles.map((el) => el.dataset.bubblePosition)).toEqual([
        "first",
        "middle",
        "middle",
        "last",
        "single",
      ]);
      expect(radiiOf(expandedBubbles[2]!).bl).toBe(radiiOf(expandedBubbles[3]!).tl);
    } finally {
      resetStores();
    }
  });
});

describe("Inline HTML embeds in Dot chat", () => {
  it("renders HtmlRenderFrame inline with live auto-sizing, fullscreen pop-out, and clean bubble-grouping breaks", async () => {
    resetStores();
    const html = injectHtmlRenderBootstrap(
      '<!doctype html><html><body><div style="height:310px">Sidebar logic diagram</div></body></html>',
    );
    const blobUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    mockedHtmlRenderUrls.set("render-sidebar-logic", blobUrl);
    try {
      const items: ReadonlyArray<DotTimelineItem> = [
        {
          id: "d-before",
          kind: "dot",
          at: NOW,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["Before the diagram."],
          more: null,
          response: null,
        },
        {
          id: "r1:html-render:ti-1",
          kind: "html-render",
          at: NOW + 1_000,
          htmlRender: {
            attachmentId: "render-sidebar-logic",
            title: "Sidebar Logic",
            height: 220,
          },
          source: "Morning briefing",
          session: null,
        },
        {
          id: "d-after",
          kind: "dot",
          at: NOW + 2_000,
          level: "fyi",
          source: null,
          session: null,
          bubbles: ["After the diagram."],
          more: null,
          response: null,
        },
      ];

      await using screen = await render(
        <SharedTooltipProvider>
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <div className="w-[720px] px-4">
              <div className="mx-auto flex w-full min-w-0 flex-col gap-1">
                <ChatItems
                  items={items}
                  dot={DOT}
                  showAvatars={true}
                  onDraftChange={vi.fn()}
                  cwd="/workspace/app"
                  openedAt={NOW + 60_000}
                  onRetry={vi.fn()}
                  onReply={undefined}
                  onImageExpand={vi.fn()}
                />
              </div>
            </div>
          </ReferenceThreadContext>
        </SharedTooltipProvider>,
      );

      // The embed card breaks bubble grouping so neither adjacent Pip bubble flattens into it.
      const bubbles = [
        ...screen.container.querySelectorAll<HTMLElement>('[data-slot="dot-bubble"]'),
      ];
      expect(bubbles.map((el) => el.dataset.bubblePosition)).toEqual(["single", "single"]);

      // Source header renders above the embed when attributed to it.
      expect(screen.container.textContent).toContain("Morning briefing");

      // The iframe loads the bootstrapped document and auto-sizes to its live height (> 310px).
      const card = screen.container.querySelector<HTMLElement>('[data-slot="dot-html-render"]')!;
      expect(card).not.toBeNull();
      const iframe = card.querySelector<HTMLIFrameElement>('iframe[title="Sidebar Logic"]');
      expect(iframe).not.toBeNull();
      await expect
        .poll(() =>
          Number.parseFloat(getComputedStyle(card.firstElementChild as HTMLElement).height),
        )
        .toBeGreaterThanOrEqual(310);

      // Fullscreen button opens HtmlRenderDialog with zoom controls and closes cleanly.
      await userEvent.click(screen.getByRole("button", { name: "Open full screen" }).element());
      await expect
        .poll(() => document.querySelector('[role="dialog"]')?.textContent ?? "")
        .toContain("Sidebar Logic");
      const closeButton = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] button[aria-label="Close"]',
      );
      expect(closeButton).not.toBeNull();
      await userEvent.click(closeButton!);
      await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      mockedHtmlRenderUrls.delete("render-sidebar-logic");
      URL.revokeObjectURL(blobUrl);
      resetStores();
    }
  });

  it("auto-backfills sparse initial Dot history and prefetches older pages on scroll-to-top", async () => {
    resetStores();
    const makeDotItem = (index: number): DotTimelineItem => ({
      id: `hist-${index}`,
      kind: "dot",
      at: NOW - (100 - index) * 60_000,
      level: "fyi",
      source: null,
      session: null,
      bubbles: [`Historical message #${index}`],
      more: null,
      response: null,
    });

    const pages: ReadonlyArray<ReadonlyArray<DotTimelineItem>> = [
      // Initial bounded 10-turn snapshot: 9 [quiet] Live events + 1 visible message
      [makeDotItem(30)],
      // First older page: 25 earlier messages (triggers initial backfill to settle)
      Array.from({ length: 25 }, (_, i) => makeDotItem(5 + i)),
      // Second older page: 5 even older messages (loaded only when user scrolls up)
      Array.from({ length: 5 }, (_, i) => makeDotItem(i)),
    ];

    const loadCalls: Array<number> = [];

    function Harness() {
      const [pageIndex, setPageIndex] = useState(0);
      const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
      const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);

      const loadedItems: Array<DotTimelineItem> = [];
      for (let idx = pageIndex; idx >= 0; idx--) {
        loadedItems.push(...pages[idx]!);
      }

      const hasMoreHistory = pageIndex < pages.length - 1;
      const history: ThreadHistoryMeta = {
        ...EMPTY_THREAD_HISTORY_META,
        hasMoreHistory,
        historyCursor: hasMoreHistory ? `cursor-${pageIndex + 1}` : null,
      };

      const loadNext = () => {
        loadCalls.push(pageIndex + 1);
        setPageIndex((current) => Math.min(current + 1, pages.length - 1));
      };

      const onManualLoad = useDotHistoryAutoLoad({
        threadKey: scopedThreadKey(scopeThreadRef(DOT.environmentId, DOT.threadId)),
        ready: true,
        feedLoaded: true,
        visibleCount: loadedItems.length,
        history,
        scrollContainer,
        sentinel,
        onLoadEarlier: loadNext,
      });

      return (
        <SharedTooltipProvider>
          <ReferenceThreadContext
            value={{ environmentId: DOT.environmentId, threadId: DOT.threadId }}
          >
            <div className="flex h-[320px] w-[640px] flex-col">
              <DotConversationScroll composerInset={16} containerRef={setScrollContainer}>
                <DotHistoryControl
                  history={history}
                  sentinelRef={setSentinel}
                  onLoadEarlier={onManualLoad}
                />
                <ChatItems
                  items={loadedItems}
                  dot={DOT}
                  showAvatars={false}
                  onDraftChange={vi.fn()}
                  cwd="/workspace/app"
                  openedAt={NOW + 60_000}
                  onRetry={vi.fn()}
                  onReply={undefined}
                  onImageExpand={vi.fn()}
                />
              </DotConversationScroll>
            </div>
          </ReferenceThreadContext>
        </SharedTooltipProvider>
      );
    }

    try {
      await using screen = await render(<Harness />);

      // Initial auto-backfill fetches page 1 immediately so older messages appear without scrolling,
      // then stops once the minimum visible item threshold (25) is reached.
      await expect
        .poll(() => screen.container.textContent ?? "")
        .toContain("Historical message #5");
      expect(screen.container.textContent).toContain("Historical message #30");
      expect(screen.container.textContent).not.toContain("Historical message #0");
      expect(loadCalls).toEqual([1]);

      const scrollEl = screen.container.querySelector<HTMLElement>(
        '[data-slot="dot-chat-scroll"]',
      )!;
      expect(scrollEl.scrollTop).toBe(0);
      expect(scrollEl.scrollHeight).toBeGreaterThan(scrollEl.clientHeight);

      // Scrolling up toward the top prefetches page 2 and reveals the earliest messages.
      scrollEl.scrollTop = -(scrollEl.scrollHeight - scrollEl.clientHeight);
      scrollEl.dispatchEvent(new Event("scroll"));

      await expect
        .poll(() => screen.container.textContent ?? "")
        .toContain("Historical message #0");
      expect(loadCalls).toEqual([1, 2]);
      // Once all history is loaded, the Load earlier control disappears.
      expect(screen.container.querySelector('[data-slot="dot-history-control"]')).toBeNull();
    } finally {
      resetStores();
    }
  });

  it("renders manual Load earlier messages control and surfaces load errors", async () => {
    resetStores();
    const onLoadEarlier = vi.fn();
    const history: ThreadHistoryMeta = {
      ...EMPTY_THREAD_HISTORY_META,
      hasMoreHistory: true,
      historyCursor: "cursor-err",
      error: "Could not load earlier history.",
    };

    try {
      await using screen = await render(
        <DotHistoryControl history={history} onLoadEarlier={onLoadEarlier} />,
      );

      const button = screen.getByRole("button", { name: "Load earlier messages" }).element();
      expect(screen.container.textContent).toContain("Could not load earlier history.");
      await userEvent.click(button);
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    } finally {
      resetStores();
    }
  });
});
