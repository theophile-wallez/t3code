// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  shouldShowLoadEarlierControl,
  threadErrorText,
  type ThreadHistoryMeta,
} from "@t3tools/client-runtime/state/threads";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import type { RootContent } from "hast";
import { markdownTree } from "../../markdown/wordsHast";
import { hasPullRequestPreviewHash, parseReferenceLink } from "../references/references.logic";
import { useNavigate } from "@tanstack/react-router";
import { MessageId, type AssistantCitation } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import {
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  HeartPulseIcon,
  MessageSquareTextIcon,
  ReplyIcon,
  SearchIcon,
  SettingsIcon,
  SmilePlusIcon,
} from "lucide-react";
import { type CSSProperties, type Ref, use, useContext, useEffect, useRef, useState } from "react";

import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import {
  captureAssistantMessageOpening,
  createAssistantTextSelector,
  type AssistantCitationSourceAnchor,
} from "../../lib/assistantTextSelection";
import { formatAssistantCitationForComposer } from "../../composer-logic";
import { responseContextRecord } from "../../lib/composerContextRecords";
import { cn } from "../../lib/utils";
import { selectMessageImageResources } from "../../session-logic";
import {
  useTimelineVisibleTurnItems,
  useThreadHistory,
  useThreadStatus,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AssistantMessageBody } from "../chat/TimelineAssistantRows";
import { UserTimelineRow } from "../chat/TimelineUserMessageRow";
import { MessageBodyContext, type MessageBodyState } from "../chat/timelineRowContext";
import type { TimelineEntry } from "../../session-logic";
import ChatView from "../ChatView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ChatCanvasTimelineContext } from "../chat/ChatCanvasContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { BuildkiteSummary } from "../chat/BuildkiteSummary";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import {
  ComposerDictationOff,
  FollowUpBehaviorOverride,
  ForkComposerAttachedContextContext,
  ForkComposerReplyContext,
  type ForkComposerReply,
} from "../chat/followUpBehaviorOverride";
import { ThreadFindBar } from "../chat/ThreadFindBar";
import { openThreadFind } from "../chat/threadFindStore";
import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { usePipMessageAvatars } from "../../forkFeatures/forkNetworkStore";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { SidebarInset } from "../ui/sidebar";
import { DotAvatar } from "./DotAvatar";
import { DOT_SETTINGS_PATH } from "./DotCoordinator";
import { DotChatViewToggle, DotOverviewPage, useDotView } from "./DotOverview";
import { useDotWatches } from "./DotAutonomy";
import { DotDraftCard, useDotDrafts } from "./DotDraftCard";
import { DotHatch } from "./DotHatch";
import { DotLiveWorkers } from "./DotLiveWorkers";
import { DotPullRequestTracker } from "./DotPullRequestTracker";
import {
  DotIdeaCard,
  DotIdeas,
  DotIdeasContext,
  useDotIdeas,
  type DotIdeasController,
} from "./DotIdeas";
import { ReferenceImageExpandContext, ReferenceThreadContext } from "../references/ReferenceCards";
import { ReferenceChipContext } from "../references/ReferenceChips";
import {
  PullRequestChipMediaTrigger,
  PullRequestVisualCard,
} from "../references/PullRequestVisualCard";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import {
  isPullRequestBatch,
  pullRequestKey,
  type PullRequestBatchRef,
} from "../references/pullRequestBatch.logic";
import { PullRequestRollup } from "../references/ReferenceSummary";
import { pairBeforeAfterImages } from "../media/imageCompare.logic";
import { DotRepoContext, DotSkillsContext, DotText } from "./DotText";
import {
  buildDotChat,
  CHARTER_VERSION,
  computeDotBubbleGrouping,
  DOT_STAMP_GAP_MS,
  dotBubbleCornerClassName,
  dotBubblePosition,
  dotHue,
  dotMoreHint,
  dotQuoteCandidates,
  findReplyTargetItemId,
  replyBannerPreview,
  routineEmoji,
  splitReply,
  typingDelayMs,
  usualRepo,
  withReply,
  type DotBubbleGroupItem,
  type DotBubblePosition,
  type DotChatItem,
  type DotItemBubbleGrouping,
  type DotMessageAck,
  type DotResponse,
  type DotMood,
} from "./dot.logic";
import { withDrafts, withIdeas, type DotTimelineItem } from "./dotDrafts.logic";
import { dotTextMatchesQuery } from "./dotFind.logic";
import {
  countVisibleDotChatItems,
  createDotHistoryAutoLoadState,
  DOT_HISTORY_PREFETCH_MARGIN_PX,
  dotOldestLoadedAt,
  isDotHistorySentinelNearTop,
  transitionDotHistoryAutoLoad,
  type DotHistoryAutoLoadSnapshot,
  type DotHistoryAutoLoadState,
} from "./dotHistory.logic";
import { useDotStore, type DotIdentity } from "./dotStore";
import { useDot, useDotFeed, useDotMood, type DotState } from "./useDot";
import { useDotActions } from "./useDotActions";
import { useDotFind } from "./useDotFind";
import { useDotReactions } from "./useDotReactions";
import { pipReactionsContext } from "./dotReactionContext";
import { isDotMessage, pipCitationsContext } from "./dotCitationContext";
import { UserQuoteContext, type UserQuoteSource } from "../chat/UserQuoteEmbed";
import { findUserQuote, leadingUserReply } from "@t3tools/shared/userQuotes";
import type { DotDraft } from "../../../vite/dotDraftsModel";
import {
  resolveDotReactions,
  resolveYourReactions,
  WHOLE_MESSAGE_BUBBLE,
  type DotMessageReaction,
  type DotReactionsMap,
} from "../../../vite/dotReactionsModel";

const QUICK_ASKS = ["Catch me up", "What should I focus on today?", "Anything I'm forgetting?"];

export function DotPage() {
  const state = useDot();
  const [view] = useDotView();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {state.dot && view === "overview" && state.shell !== null ? (
          <DotOverviewPage state={state} dot={state.dot} />
        ) : state.dot ? (
          <DotChat state={state} dot={state.dot} />
        ) : (
          <>
            <WorkspacePageHeader electron={isElectron} className="border-b">
              <span className="text-sm font-medium">Dot</span>
            </WorkspacePageHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <DotHatch />
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function DotChat(props: { readonly state: DotState; readonly dot: DotIdentity }) {
  const { state, dot } = props;
  const actions = useDotActions();
  const navigate = useNavigate();
  const threadRef = scopeThreadRef(dot.environmentId, dot.threadId);
  const threadKey = scopedThreadKey(threadRef);
  const threadHistory = useThreadHistory(threadRef);
  const threadStatus = useThreadStatus(threadRef);
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const feed = useDotFeed(dot, state.jobs);
  const { mood, unread } = useDotMood(state);
  const openPullRequest = useOpenPrLink(threadRef);
  // T3's own composer, through ChatView; replying to a bubble goes through its handle.
  const composer = useRef<ChatComposerHandle | null>(null);
  const replyEnabled = useForkFeature("pipReplyToBubble");
  const quoteEnabled = useForkFeature("pipQuoteSelection");
  const reactEnabled = useForkFeature("pipReactToMessages");
  const dictation = useForkFeature("pipDictation");
  const liveWorkersEnabled = useForkFeature("pipLiveWorkers");
  const ideasEnabled = useForkFeature("pipIdeas");
  const showMessageAvatars = usePipMessageAvatars();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const columnWidthStyle =
    chatWidth === "comfortable"
      ? ({ "--chat-content-max-width": "58rem" } as CSSProperties)
      : undefined;
  const [openedAt] = useState(() => toServerClock(dot.environmentId, Date.now()));
  const [waking, setWaking] = useState(false);
  const [userReply, setUserReply] = useState<{
    readonly itemId: string;
    readonly quote: string;
  } | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const items = feed ? buildDotChat(feed, dot.name) : null;
  const draftsEnabled = useForkFeature("pipDrafts");
  const acksEnabled = useForkFeature("pipMessageAcks");
  const drafts = useDotDrafts(draftsEnabled);
  const oldestLoadedAt = dotOldestLoadedAt(feed, threadHistory.hasMoreHistory);
  const ideas = useDotIdeas(dot, ideasEnabled);
  const draftTimeline =
    items && draftsEnabled ? withDrafts(items, drafts.drafts ?? [], { oldestLoadedAt }) : items;
  const timeline =
    draftTimeline && ideasEnabled
      ? withIdeas(draftTimeline, ideas.ideas, { oldestLoadedAt })
      : draftTimeline;
  const typing = items?.at(-1)?.kind === "typing";
  const { reactions, react } = useDotReactions(
    acksEnabled || reactEnabled,
    state.running || typing,
    dot.threadId,
  );
  const repo = usualRepo(
    (items ?? []).flatMap((item) =>
      item.kind === "dot"
        ? [...item.bubbles, item.more ?? ""]
        : item.kind === "you"
          ? [item.text]
          : [],
    ),
  );
  const newest = feed?.reduce((max, entry) => Math.max(max, entry.completedAt ?? 0), 0) ?? 0;
  const autonomous = Boolean(dot.heartbeatJobId || dot.eventsJobId);
  const watching = useDotWatches().filter((watch) => watch.status === "active").length;
  const outdated = (dot.charterVersion ?? 1) < CHARTER_VERSION;
  const ready = state.shell !== null && state.jobsLoaded;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Messages shown here count as read in the persisted store the sidebar badge reads.
  useEffect(() => {
    const markSeen = () => {
      if (document.visibilityState !== "visible") return;
      const store = useDotStore.getState();
      if (unread.length > 0 || newest > store.seenAt) store.markSeen(Math.max(Date.now(), newest));
    };
    markSeen();
    document.addEventListener("visibilitychange", markSeen);
    return () => document.removeEventListener("visibilitychange", markSeen);
  }, [newest, unread.length]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tells a dot hatched under an older charter how it works now; the store flag makes it run once.
  useEffect(() => {
    if (outdated && ready)
      void actions.upgrade(dot, state.jobs, state.shell?.modelSelection ?? null);
  }, [outdated, ready, actions, dot, state.jobs, state.shell?.modelSelection]);

  const expandImage = (preview: ExpandedImagePreview) =>
    openExpandedImagePreview(threadKey, preview, true);

  const openThread = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });

  /** Cites the bubble itself, so the dot knows which of its messages I answer. */
  const reply = (bubble: string, response: DotResponse | null) => {
    if (!response) return;
    setUserReply(null);
    const start = response.text.indexOf(bubble);
    const selector =
      start === -1
        ? captureAssistantMessageOpening(null, response.text)
        : createAssistantTextSelector(response.text, start, start + bubble.length);
    if (!selector) return;
    const accepted = composer.current?.replyToResponse(
      responseContextRecord({
        citation: {
          version: 1,
          environmentId: dot.environmentId,
          threadId: dot.threadId,
          messageId: MessageId.make(response.messageId),
          ...selector,
        },
        itemId: response.itemId,
        subagents: [],
      }),
    );
    if (accepted) composer.current?.focusAtEnd();
  };

  /** Cites the text I selected in one of the dot's messages inline, as Cite does in a thread. */
  const citeSelection = (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) =>
    items !== null &&
    isDotMessage(items, citation.messageId) &&
    (composer.current?.citeAssistantText(citation, sourceAnchor) ?? false);

  /** Cites the selection inline and starts my answer after it, leaving the send to me. */
  const answerSelection = (citation: AssistantCitation, answer: string) => {
    const handle = composer.current;
    if (!handle || items === null || !isDotMessage(items, citation.messageId)) return false;
    const cite = formatAssistantCitationForComposer(citation);
    // Never overwrite a draft I already started; the citation still lands on it.
    const empty = handle.readSnapshot().value.trim() === "";
    const inserted = handle.insertTextAtEnd(empty ? `${cite}${answer}` : cite, {
      ensureLeadingBoundary: true,
    });
    if (inserted) handle.focusAtEnd();
    return inserted;
  };

  const reactToDot = (messageId: string, emoji: string, bubble: number | undefined) => {
    void react(messageId, emoji, bubble).then((saved) => {
      if (!saved) toastManager.add({ type: "error", title: "The reaction could not be saved" });
    });
  };

  /** Read when I send: my reactions since my last message, and the items my citations quote. */
  const readAttachedContext = (prompt: string) => {
    if (!items) return [];
    const attached = [
      reactEnabled ? pipReactionsContext({ items, reactions, threadId: dot.threadId }) : null,
      pipCitationsContext({ items, prompt, threadId: dot.threadId }),
    ];
    return attached.filter((context) => context !== null);
  };

  /** Quotes one of my own earlier messages in the composer so I can repeat or reference it. */
  const replyToYou = (quote: string, itemId: string) => {
    const clean = quote.trim();
    if (!clean) return;
    useComposerDraftStore.getState().setReplyTo(threadRef, null);
    setUserReply({ itemId, quote: clean });
    composer.current?.focusAtEnd();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary jump-to-message ring timer on unmount
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const jumpToItem = (itemId: string) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const rows = container.querySelectorAll<HTMLElement>("[data-dot-item-id]");
    let target: HTMLElement | null = null;
    for (const row of rows) {
      if (row.dataset.dotItemId === itemId) {
        target = row;
        break;
      }
    }
    if (!target) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    setHighlightedItemId(itemId);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedItemId((current) => (current === itemId ? null : current));
    }, JUMP_HIGHLIGHT_MS);
  };

  const forkComposerReply: ForkComposerReply | null = userReply
    ? {
        bannerItem: {
          id: "dot-reply-to-you",
          variant: "default",
          icon: <ReplyIcon />,
          title: "Replying to yourself",
          description: (
            <button
              type="button"
              className="cursor-pointer hover:text-foreground"
              onClick={() => jumpToItem(userReply.itemId)}
            >
              {replyBannerPreview(userReply.quote)}
            </button>
          ),
          dismissLabel: "Cancel reply",
          onDismiss: () => setUserReply(null),
        },
        formatPrompt: (prompt) => withReply(userReply.quote, prompt, { author: "you" }),
        consume: () => setUserReply(null),
      }
    : null;

  const wake = async () => {
    setWaking(true);
    await actions.enableAutonomy(dot, state.shell?.modelSelection ?? null, state.jobs, {
      introduce: true,
    });
    setWaking(false);
  };

  const askedSomething =
    (items?.some((item) => item.kind === "you") ?? false) ||
    threadHistory.hasMoreHistory ||
    threadHistory.loading;

  const loadEarlierHistory = () => {
    void loadEarlierThreadHistory({
      environmentId: dot.environmentId,
      input: { threadId: dot.threadId },
    });
  };

  const hue = dotHue(dot.hue);
  const ambientStyle: CSSProperties = {
    backgroundImage: `radial-gradient(ellipse 70% 180px at 50% 0%, color-mix(in srgb, ${hue.from} 7%, transparent), transparent 72%)`,
  };

  const header = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <DotAvatar hue={dot.hue} mood={mood} size={28} title={dot.name} interactive />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-sm font-semibold">{dot.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {typing ? "typing…" : presence(mood, autonomous, watching)}
        </div>
      </div>
    </div>
  );

  const searchButton = (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label="Search chat"
      side="bottom"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Search chat"
        className="shrink-0 [-webkit-app-region:no-drag]"
        onClick={() => openThreadFind(threadKey)}
      >
        <SearchIcon className="size-4" />
      </Button>
    </SharedTooltipTrigger>
  );

  const settingsButton = (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={`${dot.name} settings`}
      side="bottom"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`${dot.name} settings`}
        className="shrink-0 [-webkit-app-region:no-drag]"
        onClick={() => void navigate({ to: DOT_SETTINGS_PATH })}
      >
        <SettingsIcon className="size-4" />
      </Button>
    </SharedTooltipTrigger>
  );

  const headerActions = (
    <div className="flex shrink-0 items-center gap-0.5">
      <DotChatViewToggle dot={dot} feed={feed} />
      {searchButton}
      {settingsButton}
    </div>
  );

  // The composer floats over the conversation's bottom edge, so the conversation pads for it.
  const conversation = (
    composerInset: number,
    context: Omit<MessageBodyState, "openPullRequest">,
    findStepRef: Ref<(delta: 1 | -1) => void>,
  ) => (
    <MessageBodyContext value={{ ...context, openPullRequest }}>
      <DotSkillsContext value={context.skills}>
        <DotIdeasContext value={ideasEnabled ? ideas : null}>
          <DotConversationArea
            composerInset={composerInset}
            findStepRef={findStepRef}
            dot={dot}
            threadRef={threadRef}
            liveWorkersEnabled={liveWorkersEnabled}
            ideas={ideasEnabled ? ideas : null}
            items={items}
            timeline={timeline}
            threadHistory={threadHistory}
            threadReady={threadStatus === "live"}
            onLoadEarlierHistory={loadEarlierHistory}
            showMessageAvatars={showMessageAvatars}
            acksEnabled={acksEnabled}
            reactions={reactions}
            onDraftChange={drafts.replace}
            cwd={context.markdownCwd}
            openedAt={openedAt}
            onRetry={(text) => void actions.ask(dot, text)}
            onReply={replyEnabled ? reply : undefined}
            onReplyYou={replyEnabled ? replyToYou : undefined}
            onReact={reactEnabled ? reactToDot : undefined}
            onCite={quoteEnabled ? citeSelection : undefined}
            onAnswerSelection={quoteEnabled ? answerSelection : undefined}
            working={typing}
            onImageExpand={expandImage}
            onFocusComposer={() => composer.current?.focusAtEnd()}
            onJumpToItem={jumpToItem}
            highlightedItemId={highlightedItemId}
            onScrollContainer={(node) => {
              scrollContainerRef.current = node;
            }}
            needsInput={state.needsInput}
            onOpenThread={openThread}
            autonomous={autonomous}
            waking={waking}
            onWake={() => void wake()}
            askedSomething={askedSomething}
            onQuickAsk={(ask) => void actions.ask(dot, ask)}
          />
        </DotIdeasContext>
      </DotSkillsContext>
    </MessageBodyContext>
  );

  return (
    <DotRepoContext value={repo}>
      <ReferenceThreadContext value={{ environmentId: dot.environmentId, threadId: dot.threadId }}>
        <ReferenceImageExpandContext value={expandImage}>
          <div
            data-slot="dot-ambient-surface"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            style={{ ...columnWidthStyle, ...ambientStyle }}
          >
            {state.shell === null ? (
              <>
                <WorkspacePageHeader electron={isElectron} className="border-b">
                  {header}
                  {settingsButton}
                </WorkspacePageHeader>
                {state.homeless ? (
                  <div className="chat-composer-lane w-full min-w-0">
                    <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)">
                      <SystemCard>
                        <span className="flex-1">{dot.name} lost its conversation.</span>
                        <Button
                          size="sm"
                          onClick={() => void actions.rehome(dot, state.jobs, null)}
                        >
                          Start a new one
                        </Button>
                      </SystemCard>
                    </div>
                  </div>
                ) : (
                  <div className="mx-auto mt-10 h-10 w-40 animate-pulse rounded-full bg-muted/60" />
                )}
              </>
            ) : (
              <ComposerHandleContext value={composer}>
                {/* What I add while it works joins the turn it's on, so it answers both at once. */}
                <FollowUpBehaviorOverride value="steer">
                  <ComposerDictationOff value={!dictation}>
                    <ForkComposerReplyContext value={forkComposerReply}>
                      <ForkComposerAttachedContextContext value={readAttachedContext}>
                        <ChatView
                          environmentId={dot.environmentId}
                          threadId={dot.threadId}
                          routeKind="server"
                          forkHeader={header}
                          forkHeaderActions={headerActions}
                          forkTimeline={conversation}
                        />
                      </ForkComposerAttachedContextContext>
                    </ForkComposerReplyContext>
                  </ComposerDictationOff>
                </FollowUpBehaviorOverride>
              </ComposerHandleContext>
            )}
          </div>
        </ReferenceImageExpandContext>
      </ReferenceThreadContext>
    </DotRepoContext>
  );
}

const JUMP_HIGHLIGHT_MS = 1_400;

export function useDotHistoryAutoLoad(input: {
  readonly threadKey: string;
  readonly ready: boolean;
  readonly feedLoaded: boolean;
  readonly visibleCount: number;
  readonly history: ThreadHistoryMeta;
  readonly scrollContainer: HTMLDivElement | null;
  readonly sentinel: HTMLDivElement | null;
  readonly onLoadEarlier: () => void;
}) {
  const {
    threadKey,
    ready,
    feedLoaded,
    visibleCount,
    history,
    scrollContainer,
    sentinel,
    onLoadEarlier,
  } = input;
  const { hasMoreHistory, historyCursor, loading, error } = history;
  const stateRef = useRef<DotHistoryAutoLoadState>(createDotHistoryAutoLoadState(threadKey));
  const latestRef = useRef<{
    snapshot: DotHistoryAutoLoadSnapshot;
    onLoadEarlier: () => void;
  }>({
    snapshot: {
      threadKey,
      ready,
      feedLoaded,
      visibleCount,
      hasMoreHistory,
      historyCursor,
      loading,
      error,
    },
    onLoadEarlier,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes bounded thread history pagination with T3's external ThreadHistoryController.
  useEffect(() => {
    const snapshot: DotHistoryAutoLoadSnapshot = {
      threadKey,
      ready,
      feedLoaded,
      visibleCount,
      hasMoreHistory,
      historyCursor,
      loading,
      error,
    };
    latestRef.current = { snapshot, onLoadEarlier };
    const next = transitionDotHistoryAutoLoad(stateRef.current, { type: "sync", snapshot });
    stateRef.current = next.state;
    if (next.shouldLoad) {
      onLoadEarlier();
    }
  }, [
    threadKey,
    ready,
    feedLoaded,
    visibleCount,
    hasMoreHistory,
    historyCursor,
    loading,
    error,
    onLoadEarlier,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to DOM scroll and IntersectionObserver events on the chat container to prefetch older history near the top.
  useEffect(() => {
    if (!scrollContainer || !sentinel || !hasMoreHistory) return;
    const maybeLoadNearTop = () => {
      if (!isDotHistorySentinelNearTop(scrollContainer, sentinel, DOT_HISTORY_PREFETCH_MARGIN_PX)) {
        return;
      }
      const latest = latestRef.current;
      const next = transitionDotHistoryAutoLoad(stateRef.current, {
        type: "scroll-near-top",
        snapshot: latest.snapshot,
      });
      stateRef.current = next.state;
      if (next.shouldLoad) {
        latest.onLoadEarlier();
      }
    };
    scrollContainer.addEventListener("scroll", maybeLoadNearTop, { passive: true });
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            maybeLoadNearTop();
          }
        },
        {
          root: scrollContainer,
          rootMargin: `${DOT_HISTORY_PREFETCH_MARGIN_PX}px 0px 0px 0px`,
          threshold: 0,
        },
      );
      observer.observe(sentinel);
    }
    return () => {
      scrollContainer.removeEventListener("scroll", maybeLoadNearTop);
      observer?.disconnect();
    };
  }, [scrollContainer, sentinel, hasMoreHistory]);

  return () => {
    const snapshot: DotHistoryAutoLoadSnapshot = {
      threadKey,
      ready,
      feedLoaded,
      visibleCount,
      hasMoreHistory,
      historyCursor,
      loading,
      error,
    };
    const next = transitionDotHistoryAutoLoad(stateRef.current, { type: "manual-load", snapshot });
    stateRef.current = next.state;
    if (next.shouldLoad) {
      onLoadEarlier();
    }
  };
}

export function DotHistoryControl({
  history,
  sentinelRef,
  onLoadEarlier,
}: {
  readonly history: ThreadHistoryMeta;
  readonly sentinelRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly onLoadEarlier: () => void;
}) {
  const messages = useMessages();
  if (!shouldShowLoadEarlierControl(history)) return null;
  return (
    <div data-slot="dot-history-control" className="flex flex-col gap-1.5 pb-2">
      <div
        ref={sentinelRef}
        aria-hidden="true"
        data-slot="dot-history-sentinel"
        className="h-px w-full shrink-0"
      />
      {history.hasMoreHistory ? (
        <button
          type="button"
          disabled={history.loading}
          aria-label="Load earlier messages"
          onClick={onLoadEarlier}
          className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
        >
          <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
          <span className="shrink-0">
            {history.loading ? "Loading earlier messages…" : "Load earlier messages"}
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
        </button>
      ) : null}
      {history.error !== null ? (
        <p role="status" className="wrap-anywhere text-center text-xs text-muted-foreground">
          {threadErrorText(history.error, messages)}
        </p>
      ) : null}
    </div>
  );
}

const SELECTION_ANSWERS = [
  { emoji: "👍", label: "Yes" },
  { emoji: "👎", label: "No" },
] as const;

/** Yes and No beside Cite: each cites the selection and starts my reply with the plain word. */
function answerSelectionActions(
  onAnswer: ((citation: AssistantCitation, answer: string) => boolean) | undefined,
) {
  if (!onAnswer) return undefined;
  return SELECTION_ANSWERS.map(({ emoji, label }) => ({
    label,
    icon: <span aria-hidden="true">{emoji}</span>,
    ariaLabel: label,
    onSelect: (citation: AssistantCitation) => onAnswer(citation, label),
  }));
}

function DotConversationArea(props: {
  readonly composerInset: number;
  readonly findStepRef: Ref<(delta: 1 | -1) => void>;
  readonly dot: DotIdentity;
  readonly threadRef: ReturnType<typeof scopeThreadRef>;
  readonly liveWorkersEnabled: boolean;
  readonly ideas: DotIdeasController | null;
  readonly items: ReadonlyArray<DotChatItem> | null;
  readonly timeline: ReadonlyArray<DotTimelineItem> | null;
  readonly threadHistory: ThreadHistoryMeta;
  readonly threadReady: boolean;
  readonly onLoadEarlierHistory: () => void;
  readonly showMessageAvatars: boolean;
  readonly acksEnabled: boolean;
  readonly reactions: DotReactionsMap;
  readonly onDraftChange: (draft: DotDraft) => void;
  readonly cwd: string | undefined;
  readonly openedAt: number;
  readonly onRetry: (text: string) => void;
  readonly onReply: ((bubble: string, response: DotResponse) => void) | undefined;
  readonly onReplyYou: ((quote: string, itemId: string) => void) | undefined;
  readonly onReact:
    | ((messageId: string, emoji: string, bubble: number | undefined) => void)
    | undefined;
  readonly onCite:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly onAnswerSelection:
    | ((citation: AssistantCitation, answer: string) => boolean)
    | undefined;
  readonly working: boolean;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly onFocusComposer: () => void;
  readonly onJumpToItem: (itemId: string) => void;
  readonly highlightedItemId: string | null;
  readonly onScrollContainer: (node: HTMLDivElement | null) => void;
  readonly needsInput: boolean;
  readonly onOpenThread: () => void;
  readonly autonomous: boolean;
  readonly waking: boolean;
  readonly onWake: () => void;
  readonly askedSomething: boolean;
  readonly onQuickAsk: (ask: string) => void;
}) {
  const { dot, items, timeline, threadHistory } = props;
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const [historySentinel, setHistorySentinel] = useState<HTMLDivElement | null>(null);
  const threadKey = scopedThreadKey(props.threadRef);
  const visibleCount = countVisibleDotChatItems(items);
  const renderedItems = timeline ?? items;

  const triggerManualHistoryLoad = useDotHistoryAutoLoad({
    threadKey,
    ready: props.threadReady,
    feedLoaded: items !== null,
    visibleCount,
    history: threadHistory,
    scrollContainer,
    sentinel: historySentinel,
    onLoadEarlier: props.onLoadEarlierHistory,
  });

  const find = useDotFind({
    thread: props.threadRef,
    container: scrollContainer,
    bottomInset: props.composerInset,
  });

  const registerScrollContainer = (node: HTMLDivElement | null) => {
    setScrollContainer(node);
    props.onScrollContainer(node);
  };

  return (
    <>
      <ThreadFindBar
        {...find.barProps}
        stepRef={props.findStepRef}
        onClose={() => {
          find.barProps.onClose();
          props.onFocusComposer();
        }}
      />
      {props.liveWorkersEnabled ? <DotLiveWorkers dot={dot} /> : null}
      <DotPullRequestTracker />
      {props.ideas ? (
        <DotIdeas dot={dot} ideas={props.ideas} composerInset={props.composerInset} />
      ) : null}
      {props.onCite ? (
        <AssistantSelectionToolbar
          viewport={scrollContainer}
          isWorking={props.working}
          threadRef={props.threadRef}
          onCite={props.onCite}
          quickReplies={answerSelectionActions(props.onAnswerSelection)}
        />
      ) : null}
      <DotConversationScroll
        composerInset={props.composerInset}
        containerRef={registerScrollContainer}
        findHighlights={find.open && find.trimmedQuery.length > 0}
      >
        <DotHistoryControl
          history={threadHistory}
          sentinelRef={setHistorySentinel}
          onLoadEarlier={triggerManualHistoryLoad}
        />
        {renderedItems === null ? (
          <div className="mx-auto h-10 w-40 animate-pulse rounded-full bg-muted/60" />
        ) : renderedItems.length === 0 ? (
          threadHistory.loading ? (
            <p className="py-10 text-center text-xs text-muted-foreground">
              Loading earlier messages…
            </p>
          ) : threadHistory.hasMoreHistory ? (
            <p className="py-10 text-center text-xs text-muted-foreground">
              Recent background checks were quiet.
            </p>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">
              Say hi to {dot.name}. Ask anything, or hand over something to look after.
            </p>
          )
        ) : (
          <ChatItems
            items={renderedItems}
            dot={dot}
            showAvatars={props.showMessageAvatars}
            acksEnabled={props.acksEnabled}
            reactions={props.reactions}
            onDraftChange={props.onDraftChange}
            cwd={props.cwd}
            openedAt={props.openedAt}
            onRetry={props.onRetry}
            onReply={props.onReply}
            onReplyYou={props.onReplyYou}
            onReact={props.onReact}
            onJumpToItem={props.onJumpToItem}
            highlightedItemId={props.highlightedItemId}
            findQuery={find.trimmedQuery}
            onImageExpand={props.onImageExpand}
          />
        )}

        {props.needsInput ? (
          <SystemCard>
            <span className="flex-1">{dot.name} needs your OK on something.</span>
            <Button size="sm" onClick={props.onOpenThread}>
              <MessageSquareTextIcon />
              Take a look
            </Button>
          </SystemCard>
        ) : null}
        {props.autonomous || items === null ? null : (
          <SystemCard>
            <HeartPulseIcon className="size-4 shrink-0 text-destructive-foreground" />
            <span className="flex-1">
              {dot.name} only works when you text it. Let it look after things in the background?
            </span>
            <Button size="sm" disabled={props.waking} onClick={props.onWake}>
              {props.waking ? "Waking up…" : "Yes, wake up"}
            </Button>
          </SystemCard>
        )}
        {props.askedSomething ? null : (
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {QUICK_ASKS.map((ask) => (
              <button
                key={ask}
                type="button"
                onClick={() => props.onQuickAsk(ask)}
                className="cursor-pointer rounded-full border px-3 py-1 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {ask}
              </button>
            ))}
          </div>
        )}
      </DotConversationScroll>
    </>
  );
}

export function DotConversationScroll(props: {
  readonly composerInset: number;
  readonly containerRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly findHighlights?: boolean | undefined;
  readonly children: React.ReactNode;
}) {
  const canvas = useContext(ChatCanvasTimelineContext);
  const paddingBottom =
    canvas?.previewEndInset == null
      ? props.composerInset
      : Math.max(props.composerInset, canvas.previewEndInset);
  const setRef = (node: HTMLDivElement | null) => {
    canvas?.registerTimeline(node);
    props.containerRef?.(node);
  };
  return (
    /* Reversed so the view opens, and stays, scrolled to the newest message. */
    <div
      ref={setRef}
      data-slot="dot-chat-scroll"
      data-thread-find-highlights={props.findHighlights ? "" : undefined}
      className="messages-timeline-scroll scrollbar-gutter-both flex min-h-0 min-w-0 flex-1 flex-col-reverse overflow-x-hidden overflow-y-auto"
      style={{ paddingBottom }}
    >
      <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-col gap-1 pt-6 pb-4">
        {props.children}
      </div>
    </div>
  );
}

function presence(mood: DotMood, autonomous: boolean, watching: number) {
  switch (mood) {
    case "working":
      return "busy in the background";
    case "needsYou":
      return "waiting for you";
    case "paused":
      return "napping";
    case "unwell":
      return "having a rough day";
    default:
      if (watching > 0) return watching === 1 ? "watching 1 thing" : `watching ${watching} things`;
      return autonomous ? "keeping an eye on things" : "here when you need it";
  }
}

function SystemCard(props: { readonly children: React.ReactNode }) {
  return (
    <div className="mt-3 flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-sm">
      {props.children}
    </div>
  );
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const DATE = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

function dayLabel(at: number, now: number) {
  const day = (value: number) => new Date(value).toDateString();
  if (day(at) === day(now)) return "Today";
  if (day(at) === day(now - 86_400_000)) return "Yesterday";
  if (now - at < 6 * 86_400_000) return WEEKDAY.format(at);
  return DATE.format(at);
}

const PR_VISUAL_DEDUPE_WINDOW = 5;

/** Inspect only the envelope decorations. The body always gets the unmodified Markdown. */
function bubbleMedia(text: string, cwd: string | undefined) {
  const images: string[] = [];
  let video = false;
  let media = false;
  let prose = false;
  function visit(node: RootContent): void {
    if (node.type === "text" && !node.value.trim()) return;
    if (node.type === "element") {
      if (node.tagName === "br") return;
      if (node.tagName === "p") {
        node.children.forEach(visit);
        return;
      }
      if (node.tagName === "img" && typeof node.properties.src === "string") {
        const source = classifyMarkdownImageSource(node.properties.src, cwd ?? null);
        if (source._tag !== "Blocked") {
          const kind =
            source._tag === "Direct"
              ? (mediaKindFromPath(source.uri) ?? "image")
              : mediaKindFromPath(source.path);
          if (kind) {
            media = true;
            if (kind === "video") video = true;
            if (kind === "image") images.push(String(node.properties.alt ?? ""));
            return;
          }
        }
      }
    }
    prose = true;
  }
  if (text.includes("![")) markdownTree(text, { escapeHtml: true }).children.forEach(visit);
  return {
    mediaOnly: media && !prose,
    video,
    compare: pairBeforeAfterImages(images, (alt) => alt).some((entry) => entry.kind === "compare"),
  };
}

function extractOptInVisualPullRequests(text: string): Array<PullRequestBatchRef> {
  if (!/#(?:dot-preview|preview)/i.test(text)) return [];
  const result = new Map<string, PullRequestBatchRef>();
  function visit(node: RootContent): void {
    if (node.type !== "element") return;
    const href = node.properties.href;
    if (node.tagName === "a" && typeof href === "string" && hasPullRequestPreviewHash(href)) {
      const ref = parseReferenceLink(href);
      if (ref?.kind === "pr") {
        const key = pullRequestKey(ref.repo, ref.number);
        result.set(key, { repo: ref.repo, number: ref.number, url: ref.url, key });
      }
    }
    node.children.forEach(visit);
  }
  markdownTree(text, { escapeHtml: true }).children.forEach(visit);
  return [...result.values()];
}

/**
 * Picks which explicitly opted-in PRs (`#dot-preview` / `#preview`) should render an inline
 * `PullRequestVisualCard` beneath a Pip bubble. Casual inline PR mentions are never auto-expanded.
 * Still dedupes identical PRs across recent messages unless re-requested after the window passes.
 */
function selectVisualPullRequestsByItem(
  items: ReadonlyArray<DotTimelineItem>,
  repo: string | null,
  enabled: boolean,
): ReadonlyMap<string, ReadonlyArray<ReadonlyArray<PullRequestBatchRef>>> {
  const byItem = new Map<string, ReadonlyArray<ReadonlyArray<PullRequestBatchRef>>>();
  if (!enabled) return byItem;
  const lastPreviewedAt = new Map<string, number>();

  items.forEach((item, index) => {
    if (item.kind !== "dot") return;
    const perBubble = item.bubbles.map((bubble) => {
      if (isPullRequestBatch(bubble, repo)) return [];
      const optedIn = extractOptInVisualPullRequests(bubble);
      if (optedIn.length === 0 || optedIn.length > 2) return [];
      const fresh: Array<PullRequestBatchRef> = [];
      for (const pr of optedIn) {
        const prev = lastPreviewedAt.get(pr.key);
        if (prev !== undefined && index - prev <= PR_VISUAL_DEDUPE_WINDOW) continue;
        lastPreviewedAt.set(pr.key, index);
        fresh.push(pr);
      }
      return fresh;
    });
    byItem.set(item.id, perBubble);
  });

  return byItem;
}

interface AnalyzedDotBubble {
  /** Without the "replying to" link it may open with. */
  readonly text: string;
  /** Which of my messages it answers, when it says. */
  readonly reply: { readonly excerpt: string; readonly messageId: string | null } | null;
  readonly hasPrBatch: boolean;
  readonly compare: boolean;
  readonly video: boolean;
  readonly mediaOnly: boolean;
  readonly visualPrs: ReadonlyArray<PullRequestBatchRef>;
}

const EMPTY_GROUPING: DotItemBubbleGrouping = {
  groupedWithPrevious: false,
  groupedWithNext: false,
  afterReaction: false,
  bubbles: [],
};

type MessageEntry = Extract<TimelineEntry, { kind: "message" }>;

export function ChatItems(props: {
  readonly items: ReadonlyArray<DotTimelineItem>;
  readonly dot: DotIdentity;
  readonly showAvatars: boolean;
  readonly acksEnabled?: boolean | undefined;
  readonly reactions?: DotReactionsMap | undefined;
  readonly onDraftChange: (draft: DotDraft) => void;
  readonly cwd: string | undefined;
  readonly openedAt: number;
  readonly onRetry: (text: string) => void;
  readonly onReply: ((bubble: string, response: DotResponse) => void) | undefined;
  readonly onReplyYou?: ((quote: string, itemId: string) => void) | undefined;
  /** Sets my reaction on one of the dot's messages; `""` removes it. */
  readonly onReact?:
    | ((messageId: string, emoji: string, bubble: number | undefined) => void)
    | undefined;
  readonly onJumpToItem?: ((itemId: string) => void) | undefined;
  readonly highlightedItemId?: string | null | undefined;
  readonly findQuery?: string | undefined;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const threadRef = scopeThreadRef(props.dot.environmentId, props.dot.threadId);
  const visible = useTimelineVisibleTurnItems(threadRef);
  const entries = useIncrementalTimelineEntries(scopedThreadKey(threadRef), {
    visibleTurnItems: visible.filter(
      ({ item }) => item.type === "user_message" || item.type === "assistant_message",
    ),
    optimisticMessages: [],
  });
  const messages = new Map<string, MessageEntry>();
  for (const entry of entries) {
    if (entry.kind === "message") messages.set(entry.message.id, entry);
  }
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const repo = useContext(DotRepoContext);
  const defaultAcksEnabled = useForkFeature("pipMessageAcks");
  const prVisualsEnabled = useForkFeature("chatPullRequestVisuals");
  const pullRequestRollup = useForkFeature("chatPullRequestRollup");
  const acksEnabled = props.acksEnabled ?? defaultAcksEnabled;
  const reactEnabled = useForkFeature("pipReactToMessages");
  const resolvedReactions =
    acksEnabled && props.reactions
      ? resolveDotReactions(props.items, props.reactions, props.dot.threadId)
      : null;
  const yourReactions =
    reactEnabled && props.reactions
      ? resolveYourReactions(props.items, props.reactions, props.dot.threadId)
      : null;
  const onReact = reactEnabled ? props.onReact : undefined;
  const visualPrsByItem = selectVisualPullRequestsByItem(props.items, repo, prVisualsEnabled);

  const analyzedBubblesByItem = new Map<string, ReadonlyArray<AnalyzedDotBubble>>();
  const splitReplyByItem = new Map<string, ReturnType<typeof splitReply>>();
  const showAckByItem = new Map<string, boolean>();
  const reactionByItem = new Map<string, DotMessageReaction | null>();

  const groupInputs: Array<DotBubbleGroupItem> = props.items.map((item, index) => {
    const next = props.items[index + 1];
    if (item.kind === "you") {
      const parsedReply = splitReply(item.text, item.replyContext);
      splitReplyByItem.set(item.id, parsedReply);
      const nextIsSameUserGroup =
        next?.kind === "you" &&
        next.at - item.at <= DOT_STAMP_GAP_MS &&
        (next.ack ?? null) === (item.ack ?? null);
      const showAck = acksEnabled && !nextIsSameUserGroup;
      showAckByItem.set(item.id, showAck);
      const reaction = resolvedReactions?.get(item.id) ?? null;
      reactionByItem.set(item.id, reaction);
      const hasImages = selectMessageImageResources(item.attachments).length > 0;
      const hasBottomFooter = acksEnabled ? showAck && Boolean(item.ack) : Boolean(item.queued);
      return {
        kind: "you",
        at: item.at,
        hasText: Boolean(parsedReply.text),
        hasQuote: parsedReply.quote !== null,
        hasImages,
        hasBottomFooter,
        hasReaction: acksEnabled && reaction !== null,
      };
    }
    if (item.kind === "dot") {
      const visualPrsPerBubble = visualPrsByItem.get(item.id);
      const analyzed = item.bubbles.map((bubble, bubbleIndex): AnalyzedDotBubble => {
        const lead = leadingUserReply(bubble);
        // A bare reply link with nothing after it answers nothing; it stays as written.
        const reply = lead?.rest ? lead : null;
        const text = reply ? reply.rest : bubble;
        const hasPrBatch = pullRequestRollup && isPullRequestBatch(text, repo);
        const media = bubbleMedia(text, props.cwd);
        const visualPrs = hasPrBatch ? [] : (visualPrsPerBubble?.[bubbleIndex] ?? []);
        return {
          text,
          reply: reply && { excerpt: reply.excerpt, messageId: reply.messageId },
          hasPrBatch,
          ...media,
          visualPrs,
        };
      });
      analyzedBubblesByItem.set(item.id, analyzed);
      return {
        kind: "dot",
        at: item.at,
        ping: item.level === "ping",
        hasHeader: item.source !== null || item.session !== null,
        hasMore: Boolean(item.more),
        hasReaction: hasYourReactionBelow(
          yourReactions?.get(item.id),
          item.bubbles.length,
          item.more,
        ),
        bubbles: analyzed.map((entry, index) => ({
          mediaOnly: entry.mediaOnly,
          hasVisualPrs: entry.visualPrs.length > 0,
          hasReaction: yourReactions?.get(item.id)?.has(index) ?? false,
          hasReply: entry.reply !== null,
        })),
      };
    }
    return { kind: "other", at: item.at };
  });

  const groupings = computeDotBubbleGrouping(groupInputs);
  // Most chats quote nothing, and only then is each of my messages read as plain words.
  const quoteCandidates = props.items.some(
    (item) =>
      item.kind === "dot" &&
      (item.bubbles.some((bubble) => bubble.includes("](t3-")) ||
        Boolean(item.more?.includes("](t3-"))),
  )
    ? dotQuoteCandidates(props.items)
    : [];

  return props.items.map((item, index) => {
    const previous = props.items[index - 1];
    const stamp =
      !previous || item.at - previous.at > DOT_STAMP_GAP_MS
        ? `${dayLabel(item.at, now)} ${TIME.format(item.at)}`
        : null;
    const sameSide = previous !== undefined && side(previous) === side(item) && stamp === null;
    const consecutiveDraft = previous?.kind === "draft" && item.kind === "draft" && stamp === null;
    const grouping = groupings[index] ?? EMPTY_GROUPING;
    const showAck = showAckByItem.get(item.id) ?? false;
    const reaction = reactionByItem.get(item.id) ?? null;
    const parsedReply = splitReplyByItem.get(item.id);
    const replyTargetId =
      item.kind === "you" && parsedReply
        ? findReplyTargetItemId(props.items, index, parsedReply)
        : null;
    const highlighted = props.highlightedItemId === item.id;
    const newlyArrived =
      item.at > props.openedAt &&
      item.kind !== "typing" &&
      item.kind !== "draft" &&
      item.kind !== "idea" &&
      item.kind !== "html-render" &&
      item.kind !== "build-summary";
    const rowMarginClass = consecutiveDraft
      ? "mt-0"
      : grouping.groupedWithPrevious
        ? "-mt-0.5"
        : grouping.afterReaction
          ? "mt-2"
          : sameSide
            ? "mt-1.5"
            : "mt-3";
    return (
      <div
        key={item.id}
        data-timeline-row-id={item.id}
        data-dot-item-id={item.id}
        data-dot-highlighted={highlighted ? "true" : undefined}
        className={cn(
          "flex min-w-0 flex-col transition-colors duration-300 motion-reduce:transition-none",
          rowMarginClass,
          highlighted && "rounded-2xl bg-primary/8 ring-1 ring-primary/35",
          newlyArrived &&
            (item.kind === "you"
              ? "origin-bottom-right motion-safe:animate-dot-msg-in"
              : "origin-bottom-left motion-safe:animate-dot-msg-in"),
        )}
      >
        {stamp ? (
          <p className="mb-2 text-center text-2xs font-medium text-muted-foreground">{stamp}</p>
        ) : null}
        {item.kind === "idea" ? (
          <DotIdeaCard idea={item.idea} avatarGutter={props.showAvatars} />
        ) : item.kind === "draft" ? (
          <DotDraftCard
            draft={item.draft}
            environmentId={props.dot.environmentId}
            dotThreadId={props.dot.threadId}
            avatarGutter={props.showAvatars}
            findQuery={props.findQuery}
            onChange={props.onDraftChange}
          />
        ) : (
          <UserQuoteContext
            value={
              item.kind === "dot"
                ? {
                    candidates: quoteCandidates.filter((candidate) => candidate.index < index),
                    jump: (id) => props.onJumpToItem?.(id),
                  }
                : null
            }
          >
            <ChatItem
              item={item}
              message={
                item.kind === "you" && item.messageId
                  ? messages.get(item.messageId)
                  : item.kind === "dot" && item.response
                    ? messages.get(item.response.messageId)
                    : undefined
              }
              dot={props.dot}
              showAvatars={props.showAvatars}
              acksEnabled={acksEnabled}
              showAck={showAck}
              reaction={reaction}
              yourReactions={yourReactions?.get(item.id) ?? null}
              replyTargetId={replyTargetId}
              grouping={grouping}
              analyzedBubbles={analyzedBubblesByItem.get(item.id)}
              cwd={props.cwd}
              openedAt={props.openedAt}
              findQuery={props.findQuery}
              onRetry={props.onRetry}
              onReply={props.onReply}
              onReplyYou={props.onReplyYou}
              onReact={onReact}
              onJumpToItem={props.onJumpToItem}
              onImageExpand={props.onImageExpand}
            />
          </UserQuoteContext>
        )}
      </div>
    );
  });
}

/** Whether my reaction hangs below a dot message's last bubble, its More fold or the whole message. */
function hasYourReactionBelow(
  byBubble: ReadonlyMap<number, DotMessageReaction> | undefined,
  bubbleCount: number,
  more: string | null,
) {
  if (byBubble === undefined) return false;
  return (
    byBubble.has(WHOLE_MESSAGE_BUBBLE) ||
    byBubble.has(bubbleCount - 1) ||
    (more !== null && byBubble.has(bubbleCount))
  );
}

function side(item: DotTimelineItem) {
  return item.kind === "you" ? "right" : item.kind === "note" ? "center" : "left";
}

function ChatItem(props: {
  readonly item: DotChatItem;
  readonly message: MessageEntry | undefined;
  readonly dot: DotIdentity;
  readonly showAvatars: boolean;
  readonly acksEnabled: boolean;
  readonly showAck: boolean;
  readonly reaction: DotMessageReaction | null;
  /** Mine, on a dot message's bubbles; `WHOLE_MESSAGE_BUBBLE` for one on the whole message. */
  readonly yourReactions: ReadonlyMap<number, DotMessageReaction> | null;
  readonly replyTargetId: string | null;
  readonly grouping: DotItemBubbleGrouping;
  readonly analyzedBubbles?: ReadonlyArray<AnalyzedDotBubble> | undefined;
  readonly cwd: string | undefined;
  readonly openedAt: number;
  readonly findQuery?: string | undefined;
  readonly onRetry: (text: string) => void;
  readonly onReply: ((bubble: string, response: DotResponse) => void) | undefined;
  readonly onReplyYou?: ((quote: string, itemId: string) => void) | undefined;
  readonly onReact?:
    | ((messageId: string, emoji: string, bubble: number | undefined) => void)
    | undefined;
  readonly onJumpToItem?: ((itemId: string) => void) | undefined;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const { item, dot, showAvatars, grouping } = props;
  const [showMore, setShowMore] = useState(false);
  const moreFoldRef = useRef<HTMLDivElement | null>(null);
  const repo = useContext(DotRepoContext);
  const pullRequestRollup = useForkFeature("chatPullRequestRollup");
  const compareEnabled = useForkFeature("imageCompareSlider");
  const moreText = item.kind === "dot" ? item.more : null;
  const mountHiddenMore =
    item.kind === "dot" &&
    moreText !== null &&
    !showMore &&
    Boolean(props.findQuery) &&
    dotTextMatchesQuery(moreText, props.findQuery ?? "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to DOM beforematch events dispatched by in-chat find to expand hidden --- details on navigation
  useEffect(() => {
    const fold = moreFoldRef.current;
    if (!fold || !mountHiddenMore) return;
    const onBeforeMatch = () => setShowMore(true);
    fold.addEventListener("beforematch", onBeforeMatch);
    return () => fold.removeEventListener("beforematch", onBeforeMatch);
  }, [mountHiddenMore]);

  switch (item.kind) {
    case "you": {
      const { quote, author: replyAuthor, text } = splitReply(item.text, item.replyContext);
      const hasImages = selectMessageImageResources(item.attachments).length > 0;
      const createdAt = new Date(item.at).toISOString();
      const message = props.message?.message ?? {
        id: MessageId.make(item.messageId ?? item.id),
        role: "user" as const,
        runId: null,
        attachments: item.attachments,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      };
      const canJumpToQuote = props.replyTargetId !== null && props.onJumpToItem !== undefined;
      const replyLabel =
        replyAuthor === "you" ? "You replied to yourself" : `You replied to ${dot.name}`;
      const bubbleGroupedPrev = grouping.groupedWithPrevious || hasImages || quote !== null;
      const bubbleGroupedNext = grouping.groupedWithNext;
      const bubblePosition = dotBubblePosition(bubbleGroupedPrev, bubbleGroupedNext);
      const quoteConnectsToBubble = !hasImages && Boolean(text);
      const reactionPill =
        props.acksEnabled && props.reaction ? (
          <DotReactionPill
            key={props.reaction.emoji}
            emoji={props.reaction.emoji}
            dotName={dot.name}
          />
        ) : null;
      return (
        <div
          className={cn(
            "flex min-w-0 flex-col items-end gap-0.5 pl-10",
            !grouping.groupedWithNext && "pb-0.5",
          )}
        >
          {quote === null ? null : (
            <>
              <p
                data-thread-find-ignore=""
                className="flex items-center gap-1 pr-1 text-2xs text-muted-foreground"
              >
                <ReplyIcon className="size-3" />
                {replyLabel}
              </p>
              {canJumpToQuote ? (
                <button
                  type="button"
                  data-slot="dot-reply-quote"
                  data-reply-author={replyAuthor ?? "dot"}
                  data-thread-find-ignore=""
                  aria-label="Jump to original message"
                  onClick={() => props.onJumpToItem?.(props.replyTargetId!)}
                  className={cn(
                    "min-w-0 max-w-[68%] cursor-pointer rounded-2xl bg-foreground/5 px-3 py-1.5 text-left text-xs text-muted-foreground outline-hidden transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    quoteConnectsToBubble && "rounded-br-md",
                  )}
                >
                  <div className="line-clamp-2 wrap-anywhere">
                    <DotText text={quote} compact />
                  </div>
                </button>
              ) : (
                <div
                  data-slot="dot-reply-quote"
                  data-reply-author={replyAuthor ?? "dot"}
                  data-thread-find-ignore=""
                  className={cn(
                    "min-w-0 max-w-[68%] rounded-2xl bg-foreground/5 px-3 py-1.5 text-xs text-muted-foreground",
                    quoteConnectsToBubble && "rounded-br-md",
                  )}
                >
                  <div className="line-clamp-2 wrap-anywhere">
                    <DotText text={quote} compact />
                  </div>
                </div>
              )}
            </>
          )}
          <UserTimelineRow
            row={{
              kind: "message",
              id: item.id,
              createdAt: message.createdAt,
              message: { ...message, text },
              showAssistantMeta: false,
              showAssistantCopyButton: false,
              assistantCopyStreaming: false,
              groupedWithPrevious: bubbleGroupedPrev,
              groupedWithNext: bubbleGroupedNext,
            }}
            note={null}
            renderBubble={({ above, body, standalone }) => (
              <>
                {above}
                <div
                  data-slot="dot-you-row"
                  className="group/row flex w-full min-w-0 items-center justify-end gap-2.5"
                >
                  {text && props.onReplyYou ? (
                    <button
                      type="button"
                      data-slot="dot-reply-button"
                      aria-label="Reply"
                      onClick={() => props.onReplyYou?.(text, item.id)}
                      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 outline-hidden transition-opacity group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:opacity-100"
                    >
                      <ReplyIcon className="size-3.5" />
                    </button>
                  ) : null}
                  <div
                    data-slot="dot-you-bubble-wrap"
                    className={cn(
                      "relative flex min-w-0 justify-end",
                      text ? "max-w-[75%]" : "max-w-[80%]",
                    )}
                  >
                    <div
                      data-slot="dot-you-bubble"
                      data-bubble-position={bubblePosition}
                      className={cn(
                        "min-w-0 max-w-full",
                        !standalone &&
                          "bg-primary px-3.5 py-2 text-sm text-primary-foreground [--context-chip-message-ink:currentColor] [&_.user-message-markdown]:leading-5 [&_.user-message-markdown]:text-inherit",
                        !standalone &&
                          "[&_.chat-markdown_a:not([data-reference-chip],[data-slot=context-chip])]:text-primary-foreground! [&_.chat-markdown_a:not([data-reference-chip],[data-slot=context-chip])]:underline!",
                        !standalone &&
                          "[&_button[data-slot=context-chip]]:h-4.5 [&_button[data-slot=context-chip]]:rounded-full [&_button[data-slot=context-chip]]:bg-primary-foreground/15 [&_button[data-slot=context-chip]]:text-primary-foreground [&_button[data-slot=context-chip]]:ring-1 [&_button[data-slot=context-chip]]:ring-primary-foreground/25 [&_button[data-slot=context-chip]]:px-1.5 [&_button[data-slot=context-chip]]:text-xs",
                        !standalone && dotBubbleCornerClassName("right", bubblePosition),
                        item.queued && "opacity-60",
                      )}
                    >
                      <ReferenceChipContext
                        value={{ onAccent: true, Media: PullRequestChipMediaTrigger }}
                      >
                        {body}
                      </ReferenceChipContext>
                    </div>
                    {reactionPill}
                  </div>
                </div>
              </>
            )}
          />
          {props.acksEnabled ? (
            props.showAck && item.ack ? (
              <DotMessageAckStatus ack={item.ack} queued={item.queued === true} />
            ) : null
          ) : item.queued ? (
            <p className="flex items-center gap-1 pr-1 text-2xs text-muted-foreground">
              <ClockIcon className="size-3" />
              Queued
            </p>
          ) : null}
        </div>
      );
    }
    case "note":
      return (
        <p data-thread-find-text="true" className="text-center text-xs text-muted-foreground">
          {item.text}
          {item.retry ? (
            <>
              {" "}
              <button
                type="button"
                data-thread-find-ignore=""
                onClick={() => props.onRetry(item.retry!)}
                className="cursor-pointer underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:text-foreground"
              >
                Try again
              </button>
            </>
          ) : null}
        </p>
      );
    case "typing":
      return (
        <TypingBubble
          dot={dot}
          showAvatars={showAvatars}
          since={item.since}
          openedAt={props.openedAt}
        />
      );
    case "build-summary":
    case "html-render":
      return (
        <div className="flex min-w-0 flex-col gap-0.5">
          <DotSourceHeader
            dot={dot}
            source={item.source}
            session={item.session}
            showAvatars={false}
          />
          {item.kind === "build-summary" ? (
            <BuildkiteSummary
              environmentId={dot.environmentId}
              threadId={dot.threadId}
              itemId={item.itemId}
              revision={item.revision}
            />
          ) : (
            <div data-slot="dot-html-render-lane" className="html-preview-lane min-w-0">
              <div
                data-slot="dot-html-render"
                className="min-w-0 overflow-hidden rounded-2xl border border-border/60 bg-background shadow-2xs"
              >
                <HtmlRenderFrame
                  key={item.htmlRender.attachmentId}
                  environmentId={dot.environmentId}
                  htmlRender={item.htmlRender}
                  threadRef={scopeThreadRef(dot.environmentId, dot.threadId)}
                />
              </div>
            </div>
          )}
        </div>
      );
    case "dot": {
      const moreHasBatch =
        moreText !== null && pullRequestRollup && isPullRequestBatch(moreText, repo);
      const moreMedia = moreText ? bubbleMedia(moreText, props.cwd) : null;
      const moreHasCompare = compareEnabled && Boolean(moreMedia?.compare);
      const moreHasVideo = Boolean(moreMedia?.video);
      const moreMediaOnly = Boolean(moreMedia?.mediaOnly);
      const analyzedBubbles = props.analyzedBubbles ?? [];
      const lastBubbleEntry = analyzedBubbles.at(-1);
      const moreConnectsToLastBubble =
        showMore &&
        moreText !== null &&
        !moreMediaOnly &&
        item.level !== "ping" &&
        lastBubbleEntry !== undefined &&
        !lastBubbleEntry.mediaOnly &&
        lastBubbleEntry.visualPrs.length === 0;
      const morePosition = dotBubblePosition(moreConnectsToLastBubble, false);
      const messageId = item.response?.messageId ?? null;
      const onReact = props.onReact;
      // Each bubble reads as its own message, so each takes its own reaction; More is the last.
      const moreBubble = analyzedBubbles.length;
      const lastShownBubble = showMore && moreText !== null ? moreBubble : moreBubble - 1;
      const wholeMessage = props.yourReactions?.get(WHOLE_MESSAGE_BUBBLE) ?? null;
      const reactionOn = (bubble: number) =>
        props.yourReactions?.get(bubble) ?? (bubble === lastShownBubble ? wholeMessage : null);
      const reactionControls = (bubble: number) => {
        const reaction = reactionOn(bubble);
        const yourEmoji = reaction?.emoji ?? null;
        // A reaction saved for the whole message is taken back as it was saved.
        const savedOn = reaction !== null && reaction.bubble === undefined ? undefined : bubble;
        const reactTo =
          messageId !== null && onReact
            ? (emoji: string) => onReact(messageId, emoji, emoji === "" ? savedOn : bubble)
            : undefined;
        return {
          picker: reactTo ? (
            <DotReactionPicker
              current={yourEmoji}
              onPick={(emoji) => reactTo(emoji === yourEmoji ? "" : emoji)}
            />
          ) : null,
          pill:
            yourEmoji === null ? null : (
              <YourReactionPill
                key={yourEmoji}
                emoji={yourEmoji}
                onRemove={reactTo ? () => reactTo("") : undefined}
              />
            ),
        };
      };
      const moreControls = reactionControls(moreBubble);
      const citation =
        messageId === null
          ? undefined
          : { messageId, environmentId: dot.environmentId, threadId: dot.threadId };
      const quoteSource = use(UserQuoteContext);
      return (
        <div className="flex min-w-0 flex-col gap-0.5" data-image-gallery>
          <DotSourceHeader
            dot={dot}
            source={item.source}
            session={item.session}
            showAvatars={showAvatars}
          />
          {analyzedBubbles.map((entry, index) => {
            const hasCompare = compareEnabled && entry.compare;
            const hasVideo = entry.video;
            const isLastBubbleInItem = index === analyzedBubbles.length - 1;
            const baseBubbleGroup = grouping.bubbles[index] ?? {
              groupedWithPrevious: false,
              groupedWithNext: false,
              position: "single" as const,
            };
            // A reply's bubble hangs from its quote, the way mine does.
            const bubbleGroupedPrev = baseBubbleGroup.groupedWithPrevious || entry.reply !== null;
            const bubbleGroupedNext =
              isLastBubbleInItem && moreConnectsToLastBubble
                ? true
                : baseBubbleGroup.groupedWithNext;
            const bubblePosition = dotBubblePosition(bubbleGroupedPrev, bubbleGroupedNext);
            const showRowAvatar =
              isLastBubbleInItem && !(item.more && showMore) && !grouping.groupedWithNext;
            const controls = reactionControls(index);
            return (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- the text changes while a reply streams
                key={`${item.response?.messageId ?? item.id}:${index}`}
                className={cn(
                  "flex min-w-0 flex-col gap-1.5",
                  index > 0 && !baseBubbleGroup.groupedWithPrevious && "mt-1",
                  index > 0 && entry.reply !== null && "mt-2",
                )}
              >
                {entry.reply ? (
                  <DotReplyHeader
                    dot={dot}
                    reply={entry.reply}
                    source={quoteSource}
                    showAvatars={showAvatars}
                  />
                ) : null}
                <DotRow
                  dot={dot}
                  showAvatars={showAvatars}
                  wide={
                    hasCompare
                      ? "full"
                      : entry.hasPrBatch
                        ? "batch"
                        : hasVideo
                          ? entry.mediaOnly
                            ? "video"
                            : "batch"
                          : undefined
                  }
                  avatar={showRowAvatar}
                  react={controls.picker}
                  onReply={
                    item.response === null || !props.onReply
                      ? undefined
                      : () => props.onReply?.(entry.text, item.response as DotResponse)
                  }
                >
                  <DotBubble
                    text={entry.text}
                    message={props.message}
                    streaming={Boolean(item.streaming)}
                    streamingId={`${item.response?.messageId ?? item.id}:${index}`}
                    mediaOnly={entry.mediaOnly}
                    position={bubblePosition}
                    ping={item.level === "ping"}
                    hasPrBatch={entry.hasPrBatch}
                    hasCompare={hasCompare}
                    hasVideo={hasVideo}
                    citation={citation}
                    overlay={controls.pill}
                  />
                </DotRow>
                {entry.visualPrs.length > 0 ? (
                  <div
                    className={cn(
                      "flex min-w-0 flex-col gap-1.5",
                      showAvatars && "pl-10",
                      "max-w-[min(86%,30rem)]",
                    )}
                  >
                    {entry.visualPrs.map((pr) => (
                      <PullRequestVisualCard
                        key={pr.key}
                        pr={pr}
                        onImageExpand={props.onImageExpand}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {moreText !== null ? (
            <>
              {showMore || mountHiddenMore ? (
                <div
                  ref={moreFoldRef}
                  hidden={showMore ? undefined : true}
                  data-thread-find-fold={showMore ? undefined : ""}
                  className={showMore && !moreConnectsToLastBubble ? "mt-1" : undefined}
                >
                  <DotRow
                    dot={dot}
                    showAvatars={showAvatars}
                    wide={
                      moreHasCompare
                        ? "full"
                        : moreHasBatch
                          ? "batch"
                          : moreHasVideo
                            ? moreMediaOnly
                              ? "video"
                              : "batch"
                            : undefined
                    }
                    react={moreControls.picker}
                  >
                    <DotBubble
                      text={moreText}
                      mediaOnly={moreMediaOnly}
                      position={morePosition}
                      ping={false}
                      hasPrBatch={moreHasBatch}
                      hasCompare={moreHasCompare}
                      hasVideo={moreHasVideo}
                      message={props.message}
                      streaming={Boolean(item.streaming)}
                      streamingId={`${item.response?.messageId ?? item.id}:more`}
                      citation={citation}
                      overlay={moreControls.pill}
                    />
                  </DotRow>
                </div>
              ) : null}
              <DotMoreToggle
                expanded={showMore}
                hint={dotMoreHint(moreText)}
                indent={showAvatars}
                onToggle={() => setShowMore((value) => !value)}
              />
            </>
          ) : null}
        </div>
      );
    }
  }
}

/** Opens the details the dot put after `---`; loud enough to notice, quiet once open. */
function DotMoreToggle(props: {
  readonly expanded: boolean;
  readonly hint: string;
  readonly indent: boolean;
  readonly onToggle: () => void;
}) {
  const Chevron = props.expanded ? ChevronUpIcon : ChevronDownIcon;
  return (
    <button
      type="button"
      data-slot="dot-more-toggle"
      aria-expanded={props.expanded}
      data-scroll-anchor-ignore
      onClick={props.onToggle}
      className={cn(
        "mt-1 inline-flex h-7 w-fit max-w-full cursor-pointer items-center gap-1 rounded-full pr-2 pl-3 text-xs font-medium outline-hidden transition-[background-color,color,scale] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-9 pointer-coarse:px-3.5",
        props.expanded
          ? "text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
          : "bg-primary/10 text-primary ring-1 ring-primary/24 ring-inset hover:bg-primary/16 dark:bg-primary/32 dark:text-foreground dark:ring-primary/60 dark:hover:bg-primary/42",
        props.indent && "ml-10",
      )}
    >
      <span className="truncate">
        {props.expanded ? "Show less" : props.hint ? `Show more · ${props.hint}` : "Show more"}
      </span>
      <Chevron aria-hidden className="size-3.5 shrink-0" />
    </button>
  );
}

/** A short pause right after sending in this view, and immediate when returning to an active run. */
function TypingBubble(props: {
  readonly dot: DotIdentity;
  readonly showAvatars: boolean;
  readonly since: number;
  readonly openedAt: number;
}) {
  // Lock on mount so follow-ups steered into the same run never hide a bubble already shown.
  const [delayMs] = useState(() =>
    typingDelayMs({
      since: props.since,
      openedAt: props.openedAt,
      now: toServerClock(props.dot.environmentId, Date.now()),
    }),
  );
  return (
    <div
      className={delayMs > 0 ? "motion-safe:animate-step-in" : undefined}
      style={
        delayMs > 0 ? { animationDelay: `${delayMs}ms`, animationFillMode: "both" } : undefined
      }
    >
      <DotRow dot={props.dot} showAvatars={props.showAvatars}>
        <span
          aria-label={`${props.dot.name} is typing`}
          data-slot="dot-typing-bubble"
          className="flex w-fit items-center gap-1 rounded-3xl bg-foreground/8 px-4 py-3.5"
        >
          <span
            className="size-1.5 rounded-full bg-muted-foreground/75 motion-safe:animate-dot-typing-dot"
            style={{ animationDelay: "0ms" }}
          />
          <span
            className="size-1.5 rounded-full bg-muted-foreground/75 motion-safe:animate-dot-typing-dot"
            style={{ animationDelay: "120ms" }}
          />
          <span
            className="size-1.5 rounded-full bg-muted-foreground/75 motion-safe:animate-dot-typing-dot"
            style={{ animationDelay: "240ms" }}
          />
        </span>
      </DotRow>
    </div>
  );
}

/**
 * Above a bubble that answers one of my messages: whose words it answers, mirroring my own replies.
 * Clicking it goes to my message; when that message is not found, the dot's words show unlinked.
 */
function DotReplyHeader(props: {
  readonly dot: DotIdentity;
  readonly reply: NonNullable<AnalyzedDotBubble["reply"]>;
  readonly source: UserQuoteSource | null;
  readonly showAvatars: boolean;
}) {
  const match = props.source ? findUserQuote(props.source.candidates, props.reply) : null;
  const preview = replyBannerPreview(match ? match.text : props.reply.excerpt);
  const pillClassName =
    "min-w-0 max-w-[68%] rounded-2xl rounded-bl-md bg-foreground/5 px-3 py-1.5 text-left text-xs text-muted-foreground";
  return (
    <div
      data-slot="dot-reply-header"
      className={cn(
        "-mb-1 flex min-w-0 flex-col items-start gap-0.5",
        props.showAvatars && "pl-10",
      )}
    >
      <p
        data-thread-find-ignore=""
        className="flex items-center gap-1 pl-1 text-2xs text-muted-foreground"
      >
        <ReplyIcon className="size-3 -scale-x-100" />
        {props.dot.name} replied to you
      </p>
      {match && props.source ? (
        <button
          type="button"
          data-slot="dot-reply-quote"
          data-reply-author="you"
          data-thread-find-ignore=""
          aria-label="Jump to your message"
          onClick={() => props.source?.jump(match.id)}
          className={cn(
            pillClassName,
            "cursor-pointer outline-hidden transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          <span className="line-clamp-2 wrap-anywhere">{preview}</span>
        </button>
      ) : (
        <div data-slot="dot-reply-quote" data-thread-find-ignore="" className={pillClassName}>
          <span className="line-clamp-2 wrap-anywhere">{preview}</span>
        </div>
      )}
    </div>
  );
}

function DotSourceHeader(props: {
  readonly dot: DotIdentity;
  readonly source: string | null;
  readonly session: DotIdentity["threadId"] | null;
  readonly showAvatars: boolean;
}) {
  return (
    <>
      {props.source ? (
        <p
          data-thread-find-text="true"
          className={cn("mb-0.5 text-2xs text-muted-foreground", props.showAvatars && "pl-10")}
        >
          {routineEmoji(props.source)} {props.source}
        </p>
      ) : null}
      {props.session ? (
        <p
          data-thread-find-text="true"
          className={cn(
            "mb-0.5 flex items-center gap-1 text-2xs text-muted-foreground",
            props.showAvatars && "pl-10",
          )}
        >
          After a report from
          <MarkdownThreadLink
            environmentId={props.dot.environmentId}
            link={{ environmentId: props.dot.environmentId, threadId: props.session }}
            label={null}
          />
        </p>
      ) : null}
    </>
  );
}

function DotRow(props: {
  readonly dot: DotIdentity;
  readonly avatar?: boolean;
  readonly showAvatars?: boolean;
  readonly wide?: "batch" | "full" | "video" | undefined;
  /** The reaction picker, shown on hover beside Reply. */
  readonly react?: React.ReactNode;
  readonly onReply?: (() => void) | undefined;
  readonly children: React.ReactNode;
}) {
  const showGutter = props.showAvatars !== false;
  return (
    <div data-slot="dot-row" className="group/row flex min-w-0 items-end gap-2">
      {showGutter ? (
        <span data-slot="dot-avatar-gutter" className="flex w-8 shrink-0 justify-center">
          {props.avatar === false ? null : <DotAvatar hue={props.dot.hue} mood="happy" size={26} />}
        </span>
      ) : null}
      <div
        data-slot="dot-row-content"
        className={cn(
          "min-w-0",
          props.wide === "full"
            ? "flex-1"
            : props.wide === "batch"
              ? "w-full max-w-[min(88%,42rem)]"
              : props.wide === "video"
                ? "w-full max-w-[min(82%,30rem)]"
                : "max-w-[82%]",
        )}
      >
        {props.children}
      </div>
      {props.react}
      {props.onReply ? (
        <button
          type="button"
          data-slot="dot-reply-button"
          aria-label="Reply"
          onClick={props.onReply}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center self-center rounded-full text-muted-foreground opacity-0 outline-hidden transition-opacity group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:opacity-100"
        >
          <ReplyIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function DotBubble(props: {
  readonly text: string;
  readonly message: MessageEntry | undefined;
  readonly streaming: boolean;
  readonly streamingId: string;
  readonly mediaOnly: boolean;
  readonly position: DotBubblePosition;
  readonly ping: boolean;
  readonly hasPrBatch: boolean;
  readonly hasCompare: boolean;
  readonly hasVideo?: boolean;
  /** Marks the text as one of the dot's messages, so selecting part of it can cite it. */
  readonly citation?:
    | { readonly messageId: string; readonly environmentId: string; readonly threadId: string }
    | undefined;
  /** Pinned to the bubble's edge, such as my reaction. */
  readonly overlay?: React.ReactNode;
}) {
  const repo = useContext(DotRepoContext);
  const citationSource = props.citation
    ? {
        "data-assistant-citation-source": props.citation.messageId,
        "data-assistant-citation-environment": props.citation.environmentId,
        "data-assistant-citation-thread": props.citation.threadId,
      }
    : {};
  const body = (
    <ReferenceChipContext value={{ onAccent: false, Media: PullRequestChipMediaTrigger }}>
      <AssistantMessageBody
        text={props.text}
        streaming={props.streaming}
        streamingId={props.streamingId}
        mediaSizes={props.message?.message.mediaSizes}
        projectedItem={props.message?.projectedItem}
        compactPullRequestChips={props.hasPrBatch}
        className="text-inherit"
      />
    </ReferenceChipContext>
  );
  if (props.mediaOnly) {
    return (
      <div
        data-dot-frameless-media=""
        data-thread-find-text="true"
        {...citationSource}
        className={cn(
          "relative min-w-0 max-w-full",
          props.hasCompare || props.hasVideo ? "w-full" : "w-fit",
        )}
      >
        {body}
        {props.overlay}
      </div>
    );
  }
  return (
    <Bubble
      ping={props.ping}
      position={props.position}
      fullWidth={props.hasPrBatch || props.hasCompare || Boolean(props.hasVideo)}
    >
      <div data-thread-find-text="true" {...citationSource} className="min-w-0">
        {body}
        {props.hasPrBatch ? (
          <PullRequestRollup text={props.text} repo={repo} variant="bubble" className="mt-2.5" />
        ) : null}
      </div>
      {props.overlay}
    </Bubble>
  );
}

const ACK_LABELS: Record<DotMessageAck, string> = {
  queued: "Queued",
  picked_up: "Picked up",
  handled: "Handled",
};

function DotMessageAckStatus(props: { readonly ack: DotMessageAck; readonly queued: boolean }) {
  const label = ACK_LABELS[props.ack];
  return (
    <div
      data-slot="dot-message-ack"
      data-ack={props.ack}
      className="flex h-4 items-center justify-end pr-0.5"
    >
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={cn(
              "inline-flex items-center transition-colors duration-150",
              props.ack === "queued"
                ? "gap-1 text-2xs text-muted-foreground"
                : "text-info-foreground/85",
            )}
          />
        }
        label={label}
        side="left"
      >
        {props.ack === "queued" ? (
          <>
            <ClockIcon className="size-3" />
            {props.queued ? label : null}
          </>
        ) : (
          <CheckCheckIcon className="size-3.5" strokeWidth={2.1} />
        )}
      </SharedTooltipTrigger>
    </div>
  );
}

function DotReactionPill(props: { readonly emoji: string; readonly dotName: string }) {
  const tooltip = `${props.dotName} reacted`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-slot="dot-reaction-pill"
          role="img"
          aria-label={`${tooltip} ${props.emoji}`}
          className="motion-safe:animate-reaction-pop absolute -bottom-1.5 -left-2 z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-border/80 bg-card px-1.5 text-xs leading-none shadow-xs ring-2 ring-background select-none"
        />
      }
      label={tooltip}
      side="bottom"
    >
      {props.emoji}
    </SharedTooltipTrigger>
  );
}

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🙏"] as const;

/** Picks my reaction on a dot message; the same markup as T3's pull request reaction picker. */
function DotReactionPicker(props: {
  readonly current: string | null;
  readonly onPick: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-slot="dot-react-button"
            aria-label="React"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center self-center rounded-full text-muted-foreground opacity-0 outline-hidden transition-opacity group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:opacity-100 pointer-coarse:opacity-100"
          />
        }
      >
        <SmilePlusIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup align="center" side="top" padding="compact">
        <div
          role="group"
          aria-label="Reactions"
          data-slot="dot-reaction-picker"
          className="flex items-center gap-0.5"
        >
          {QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={props.current === emoji}
              aria-label={props.current === emoji ? `Remove ${emoji}` : `React ${emoji}`}
              className={cn(
                "flex size-7 cursor-pointer items-center justify-center rounded-md text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                props.current === emoji &&
                  "bg-primary/10 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
              )}
              onClick={() => {
                setOpen(false);
                props.onPick(emoji);
              }}
            >
              <span aria-hidden>{emoji}</span>
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** My reaction, tucked on the dot bubble's outer edge; clicking it takes it back. */
function YourReactionPill(props: {
  readonly emoji: string;
  readonly onRemove?: (() => void) | undefined;
}) {
  const label = props.onRemove
    ? `You reacted ${props.emoji}. Remove`
    : `You reacted ${props.emoji}`;
  const className =
    "motion-safe:animate-reaction-pop absolute -right-2 -bottom-1.5 z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-border/80 bg-card px-1.5 text-xs leading-none shadow-xs ring-2 ring-background select-none";
  return (
    <SharedTooltipTrigger
      render={
        props.onRemove ? (
          <button
            type="button"
            data-slot="dot-your-reaction-pill"
            data-thread-find-ignore=""
            aria-label={label}
            onClick={props.onRemove}
            className={cn(
              className,
              "cursor-pointer outline-hidden hover:border-primary/60 focus-visible:ring-ring",
            )}
          />
        ) : (
          <span
            data-slot="dot-your-reaction-pill"
            data-thread-find-ignore=""
            role="img"
            aria-label={label}
            className={className}
          />
        )
      }
      label={props.onRemove ? "You reacted · click to remove" : "You reacted"}
      side="bottom"
    >
      {props.emoji}
    </SharedTooltipTrigger>
  );
}

function Bubble(props: {
  readonly ping: boolean;
  readonly position?: DotBubblePosition | undefined;
  readonly fullWidth?: boolean;
  readonly children: React.ReactNode;
}) {
  const position = props.position ?? "single";
  return (
    <div
      data-slot="dot-bubble"
      data-bubble-position={position}
      className={cn(
        "relative min-w-0 max-w-full bg-foreground/8 text-sm",
        dotBubbleCornerClassName("left", position),
        props.fullWidth ? "w-full px-3.5 py-2.5" : "w-fit px-3.5 py-2",
        props.ping && "bg-warning/14",
      )}
    >
      {props.children}
    </div>
  );
}
