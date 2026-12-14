import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import type { DotReactionsMap } from "../../../vite/dotReactionsModel";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { useForkNetworkStore } from "../../forkFeatures/forkNetworkStore";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ChatItems } from "./DotChat";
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
