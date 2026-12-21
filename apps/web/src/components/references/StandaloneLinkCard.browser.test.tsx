import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import type { ChatMessage } from "../../types";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { UserMessageRow } from "../chat/TimelineUserMessageRow";
import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineRow,
  type TimelineRowActivityState,
  type TimelineRowSharedState,
} from "../chat/timelineRowContext";
import {
  linearIssueUrl,
  pullRequestUrl,
  slackMessageUrl,
  type LinearIssueData,
  type PullRequestChipData,
  type SlackMessageData,
} from "./referenceHooks";
import { seedReferenceSnapshot } from "./referenceStore";
import { StandaloneLinkCards } from "./StandaloneLinkCard";
import { parseStandaloneLinks } from "./standaloneLink.logic";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");

function makeTimelineCtx(overrides: Partial<TimelineRowSharedState> = {}): TimelineRowSharedState {
  return {
    pendingApprovals: new Map(),
    respondingRequestIds: [],
    canOperateThread: true,
    onRespondToApproval: undefined,
    citationRequest: null,
    onReplyToResponse: undefined,
    listRef: createRef(),
    timestampFormat: "24-hour",
    routeThreadKey: "env-1:thread-1",
    threadRef: { environmentId: ENV_ID, threadId: THREAD_ID },
    markdownCwd: undefined,
    resolvedTheme: "dark",
    workspaceRoot: undefined,
    skills: [],
    runs: [],
    activeThreadEnvironmentId: ENV_ID,
    onRevertToTurnCount: vi.fn(),
    onUseArtifactTemplate: vi.fn(),
    onSendAppMessage: undefined,
    onAppFullscreenChange: vi.fn(),
    onRunShellCommand: undefined,
    findActive: false,
    readAloudEnabled: false,
    onImageExpand: vi.fn(),
    onOpenToolDiff: undefined,
    renderHtmlRender: undefined,
    turnItemSource: undefined,
    onOpenThread: vi.fn(),
    workflowOpening: null,
    onForkFromRun: undefined,
    onToggleTurnFold: vi.fn(),
    onToggleAttemptFold: vi.fn(),
    onFileOpen: vi.fn(),
    onFileDownload: vi.fn(),
    openPullRequest: vi.fn(),
    onToggleWorkGroup: vi.fn(),
    onToggleWorkEntry: vi.fn(),
    onCancelWorktreeSetup: null,
    retryableWorkspacePreparationRunIds: new Set(),
    onRetryWorkspacePreparation: null,
    onWorktreeSetupWorkLocally: null,
    onOpenWorktreeSetupTerminal: null,
    workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
    ...overrides,
  };
}

const IDLE_ACTIVITY: TimelineRowActivityState = {
  isWorking: false,
  isCompacting: false,
  isRevertingCheckpoint: false,
  awaitingUser: false,
  isPreparingWorktree: false,
  providerStartingLabel: null,
  providerStarting: null,
  latestRunId: null,
  backgroundWorktreeSetup: null,
  liveAnswerPreview: null,
};

function makeUserRow(text: string, id = "msg-1"): Extract<TimelineRow, { kind: "message" }> {
  const message: ChatMessage = {
    id: MessageId.make(id),
    role: "user",
    text,
    runId: null,
    createdAt: "2026-12-14T14:22:00.000Z",
    updatedAt: "2026-12-14T14:22:00.000Z",
    streaming: false,
  };
  return {
    kind: "message",
    id,
    createdAt: message.createdAt,
    message,
    revertTurnCount: 1,
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  };
}

describe("StandaloneLinkCards", () => {
  it("renders a rich Slack standalone card with full preview text, header metadata, and no width jump on load", async () => {
    const channel = "C01SLACK1";
    const url = `https://acme.slack.com/archives/${channel}/p1700000000000101`;
    const items = parseStandaloneLinks(url)!;

    // Stall the fetch briefly to verify the loading skeleton state and width stability.
    let resolveFetch: ((response: Response) => void) | null = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    try {
      const onOpen = vi.fn((_url: string, event: React.MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
      });
      await using screen = await render(
        <div className="w-[720px] p-4">
          <StandaloneLinkCards items={items} onOpen={onOpen} />
        </div>,
      );

      const loadingCard = screen.container.querySelector<HTMLAnchorElement>(
        '[data-standalone-link-card][data-link-kind="slack"]',
      )!;
      expect(loadingCard).not.toBeNull();
      expect(loadingCard.dataset.loading).toBe("true");
      expect(loadingCard.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      const widthBefore = loadingCard.getBoundingClientRect().width;
      expect(widthBefore).toBeGreaterThan(300);
      expect(widthBefore).toBeLessThanOrEqual(410);

      // Resolve Slack message metadata with a full multi-sentence message.
      const payload: { message: SlackMessageData } = {
        message: {
          channel: "#eng-prs",
          author: "Alex Rivera",
          time: "2026-12-14 14:22:00 CET",
          text: "Cancel all stale preview deployments before merging the new auth migration so staging stays clean for QA.",
          replies: 4,
        },
      };
      resolveFetch!(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      await expect.poll(() => loadingCard.dataset.loading).toBeUndefined();

      expect(loadingCard.textContent).toContain("#eng-prs");
      expect(loadingCard.textContent).toContain("Alex Rivera");
      expect(loadingCard.textContent).toContain("Dec 14, 14:22");
      expect(loadingCard.textContent).toContain("4");
      expect(loadingCard.textContent).toContain(
        "Cancel all stale preview deployments before merging the new auth migration",
      );

      // Zero horizontal width jump between loading skeleton and loaded card.
      const widthAfter = loadingCard.getBoundingClientRect().width;
      expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1);

      await userEvent.click(loadingCard);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen.mock.calls[0]?.[0]).toBe(url);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("renders a graceful fallback when Slack metadata is unavailable", async () => {
    const channel = "C01UNAVAIL";
    const ts = "1700000000.000102";
    const url = `https://acme.slack.com/archives/${channel}/p1700000000000102?thread_ts=1700000000.000050`;
    seedReferenceSnapshot(slackMessageUrl(channel, ts, "1700000000.000050"), { message: null });

    await using screen = await render(
      <div className="w-[720px] p-4">
        <StandaloneLinkCards items={parseStandaloneLinks(url)!} />
      </div>,
    );

    const card = screen.container.querySelector<HTMLAnchorElement>("[data-standalone-link-card]")!;
    expect(card.textContent).toContain("Slack");
    expect(card.textContent).toContain("Thread");
    expect(card.textContent).toContain(`slack.com/archives/${channel}`);
  });

  it("renders rich GitHub PR and Linear issue standalone cards with status and CI badges", async () => {
    const prData: PullRequestChipData = {
      title: "feat(auth): support scoped service tokens with expiry",
      state: "OPEN",
      draft: false,
      author: "sam-chen",
      additions: 142,
      deletions: 38,
      head: "sam/scoped-tokens",
      base: "main",
      reviewDecision: "APPROVED",
      mergeable: "MERGEABLE",
      checks: { total: 8, done: 8, failed: 0 },
    };
    seedReferenceSnapshot(pullRequestUrl("acme/app", 701), prData);

    const linearData: LinearIssueData = {
      id: "ENG-4215",
      title: "Rotate signing keys without dropping active sessions",
      url: "https://linear.app/acme/issue/ENG-4215",
      status: "In Progress",
      statusType: "started",
      project: "Auth v2",
      milestone: null,
      assignee: "Alex Rivera",
      priority: "High",
    };
    seedReferenceSnapshot(linearIssueUrl("ENG-4215"), { issues: { "ENG-4215": linearData } });

    const items = parseStandaloneLinks(
      "https://github.com/acme/app/pull/701\nhttps://linear.app/acme/issue/ENG-4215",
    )!;
    await using screen = await render(
      <div className="w-[720px] p-4">
        <StandaloneLinkCards items={items} />
      </div>,
    );

    const prCard = screen.container.querySelector('[data-link-kind="pr"]')!;
    expect(prCard.textContent).toContain("acme/app");
    expect(prCard.textContent).toContain("#701");
    expect(prCard.textContent).toContain("Approved");
    expect(prCard.textContent).toContain("8/8");
    expect(prCard.textContent).toContain("feat(auth): support scoped service tokens with expiry");
    expect(prCard.textContent).toContain("+142");

    const linearCard = screen.container.querySelector('[data-link-kind="linear"]')!;
    expect(linearCard.textContent).toContain("ENG-4215");
    expect(linearCard.textContent).toContain("In Progress");
    expect(linearCard.textContent).toContain("High");
    expect(linearCard.textContent).toContain(
      "Rotate signing keys without dropping active sessions",
    );
    expect(linearCard.textContent).toContain("Alex Rivera · Auth v2");
  });

  it("renders compact Buildkite, Figma, GitHub issue, and generic URL cards without excess empty width", async () => {
    const items = parseStandaloneLinks(
      [
        "https://github.com/acme/app/issues/88",
        "https://buildkite.com/acme/web-ci/builds/512",
        "https://www.figma.com/design/abc123/Checkout-Redesign?node-id=1-2",
        "https://example.com/docs/api",
      ].join("\n"),
    )!;

    await using screen = await render(
      <div className="w-[800px] p-4">
        <StandaloneLinkCards items={items} />
      </div>,
    );

    const cards = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-standalone-link-card]"),
    ];
    expect(cards).toHaveLength(4);
    expect(cards[0]?.textContent).toContain("acme/app");
    expect(cards[0]?.textContent).toContain("#88");
    expect(cards[1]?.textContent).toContain("Buildkite");
    expect(cards[1]?.textContent).toContain("#512");
    expect(cards[2]?.textContent).toContain("Figma");
    expect(cards[2]?.textContent).toContain("Checkout Redesign");
    expect(cards[3]?.textContent).toContain("example.com");
    expect(cards[3]?.textContent).toContain("/docs/api");
    // Stacked multi-link cards align flush to a uniform width.
    expect(
      Math.abs(cards[0]!.getBoundingClientRect().width - cards[3]!.getBoundingClientRect().width),
    ).toBeLessThanOrEqual(1);

    // A single generic URL card shrinks tightly to its content without excess empty space.
    await using singleScreen = await render(
      <div className="w-[800px] p-4">
        <StandaloneLinkCards items={parseStandaloneLinks("https://example.com/docs/api")!} />
      </div>,
    );
    const singleCard = singleScreen.container.querySelector<HTMLElement>(
      "[data-standalone-link-card]",
    )!;
    expect(singleCard.getBoundingClientRect().width).toBeLessThan(320);
  });
});

describe("UserMessageRow standalone link-only integration", () => {
  it("replaces outer bubble chrome for link-only messages while preserving copy/edit actions and normal prose bubbles", async () => {
    useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    const channel = "C01ROW001";
    const ts = "1700000000.000201";
    const slackUrl = `https://acme.slack.com/archives/${channel}/p1700000000000201`;
    seedReferenceSnapshot(slackMessageUrl(channel, ts, null), {
      message: {
        channel: "#eng-prs",
        author: "Alex Rivera",
        time: "2026-12-14 14:22:00 CET",
        text: "Please take a look at the new migration PR when you have a moment.",
        replies: 2,
      } satisfies SlackMessageData,
    });

    const onRevertToTurnCount = vi.fn();
    const ctx = makeTimelineCtx({ onRevertToTurnCount });

    const renderRows = () => (
      <SharedTooltipProvider>
        <TimelineRowCtx value={ctx}>
          <TimelineRowActivityCtx value={IDLE_ACTIVITY}>
            <div className="w-[800px] space-y-4 p-4">
              <div data-testid="link-only-row">
                <UserMessageRow row={makeUserRow(slackUrl, "msg-link-only")} />
              </div>
              <div data-testid="prose-row">
                <UserMessageRow
                  row={makeUserRow(`Please check ${slackUrl}`, "msg-prose-with-link")}
                />
              </div>
            </div>
          </TimelineRowActivityCtx>
        </TimelineRowCtx>
      </SharedTooltipProvider>
    );

    try {
      await using screen = await render(renderRows());

      // 1. Link-only message: no outer bg-message / p-3 double border, renders standalone card.
      const linkOnlyRow = screen.container.querySelector('[data-testid="link-only-row"]')!;
      const linkOnlyBubble = linkOnlyRow.querySelector<HTMLElement>("[data-user-message-bubble]")!;
      expect(linkOnlyBubble.className).not.toContain("bg-message");
      expect(linkOnlyBubble.className).not.toContain("p-3");
      const standaloneCard = linkOnlyBubble.querySelector<HTMLElement>(
        "[data-standalone-link-card]",
      )!;
      expect(standaloneCard).not.toBeNull();
      expect(standaloneCard.textContent).toContain("#eng-prs");
      expect(standaloneCard.textContent).toContain(
        "Please take a look at the new migration PR when you have a moment.",
      );
      // Width fits card (~400px), NOT stretched to 80% of 800px (640px).
      expect(linkOnlyBubble.getBoundingClientRect().width).toBeLessThanOrEqual(410);

      // Copy and Edit-from-here hover actions remain mounted and functional.
      const editBtn = linkOnlyRow.querySelector<HTMLButtonElement>(
        'button[aria-label="Edit from here"]',
      )!;
      expect(editBtn).not.toBeNull();
      await userEvent.click(editBtn);
      expect(onRevertToTurnCount).toHaveBeenCalledWith(1, MessageId.make("msg-link-only"));
      expect(linkOnlyRow.querySelector('button[aria-label="Copy message"]')).not.toBeNull();

      // 2. Prose + link message: stays normal user bubble with inline chip.
      const proseRow = screen.container.querySelector('[data-testid="prose-row"]')!;
      const proseBubble = proseRow.querySelector<HTMLElement>("[data-user-message-bubble]")!;
      expect(proseBubble.className).toContain("bg-message");
      expect(proseBubble.className).toContain("p-3");
      expect(proseBubble.querySelector("[data-standalone-link-card]")).toBeNull();
      expect(proseBubble.querySelector("[data-reference-chip]")).not.toBeNull();

      // 3. Turning off chatReferenceChips restores the standard T3 bubble.
      useForkFeatureStore.getState().set("chatReferenceChips", false);
      await expect.poll(() => linkOnlyRow.querySelector("[data-standalone-link-card]")).toBeNull();
      expect(linkOnlyBubble.className).toContain("bg-message");
    } finally {
      useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] });
    }
  });
});
