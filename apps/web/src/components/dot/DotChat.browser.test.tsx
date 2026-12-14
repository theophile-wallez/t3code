import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import type { DotDraft } from "../../../vite/dotDraftsModel";
import type { DotReactionsMap } from "../../../vite/dotReactionsModel";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { useForkNetworkStore } from "../../forkFeatures/forkNetworkStore";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ChatItems } from "./DotChat";
import { DotDraftCard } from "./DotDraftCard";
import { DotMessageAvatarSetting } from "./DotSettings";
import type { DotIdentity } from "./dotStore";
import type { DotTimelineItem } from "./dotDrafts.logic";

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
    const shownMore = shown.getByRole("button", { name: "More" }).element() as HTMLElement;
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
    const hiddenMore = hidden.getByRole("button", { name: "More" }).element() as HTMLElement;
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

  it("transitions user bubbles from single check (Queued) to double check (Picked up / Handled)", async () => {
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
      expect(chip.dataset.chipTone).toBe("on-accent");
      expect(chip.className).toContain("bg-primary-foreground/15");
      expect(chip.className).not.toContain("bg-background/70");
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
    expect(dotChip!.dataset.chipTone).toBe("default");
    expect(dotChip!.className).toContain("bg-background/70");
    expect(dotChip!.className).not.toContain("bg-primary-foreground/15");
  });
});
