// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { MessageId, type ChatAttachment } from "@t3tools/contracts";
import {
  CheckCheckIcon,
  CheckIcon,
  ClockIcon,
  HeartPulseIcon,
  MessageSquareTextIcon,
  ReplyIcon,
  SettingsIcon,
} from "lucide-react";
import { type CSSProperties, useContext, useEffect, useRef, useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { ComposerHandleContext } from "../../composerHandleContext";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import {
  captureAssistantMessageOpening,
  createAssistantTextSelector,
} from "../../lib/assistantTextSelection";
import { responseContextRecord } from "../../lib/composerContextRecords";
import { cn } from "../../lib/utils";
import { selectMessageImageResources } from "../../session-logic";
import { useProject } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import ChatView from "../ChatView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ChatCanvasTimelineContext } from "../chat/ChatCanvasContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { ComposerDictationOff, FollowUpBehaviorOverride } from "../chat/followUpBehaviorOverride";
import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { usePipMessageAvatars } from "../../forkFeatures/forkNetworkStore";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { DotAvatar } from "./DotAvatar";
import { DOT_SETTINGS_PATH } from "./DotCoordinator";
import { useDotWatches } from "./DotAutonomy";
import { DotDraftCard, useDotDrafts } from "./DotDraftCard";
import { DotHatch } from "./DotHatch";
import { DotLiveWorkers } from "./DotLiveWorkers";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { StandaloneLinkCards } from "../references/StandaloneLinkCard";
import { parseStandaloneLinks } from "../references/standaloneLink.logic";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import { isPullRequestBatch } from "../references/pullRequestBatch.logic";
import { PullRequestRollup } from "../references/ReferenceSummary";
import { pairBeforeAfterImages } from "../media/imageCompare.logic";
import { DotBubbleContent, DotRepoContext, DotText } from "./DotText";
import {
  buildDotChat,
  CHARTER_VERSION,
  dotBubbleBlocks,
  dotSegments,
  plainText,
  routineEmoji,
  splitReply,
  typingDelayMs,
  usualRepo,
  type DotChatItem,
  type DotMessageAck,
  type DotResponse,
  type DotMood,
} from "./dot.logic";
import { withDrafts, type DotTimelineItem } from "./dotDrafts.logic";
import { useDotStore, type DotIdentity } from "./dotStore";
import { useDot, useDotFeed, useDotMood, type DotState } from "./useDot";
import { useDotActions } from "./useDotActions";
import { useDotReactions } from "./useDotReactions";
import type { DotDraft } from "../../../vite/dotDraftsModel";
import {
  resolveDotReactions,
  type DotMessageReaction,
  type DotReactionsMap,
} from "../../../vite/dotReactionsModel";

const QUICK_ASKS = ["Catch me up", "What should I focus on today?", "Anything I'm forgetting?"];

export function DotPage() {
  const state = useDot();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {state.dot ? (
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
  const feed = useDotFeed(dot, state.jobs);
  const { mood, unread } = useDotMood(state);
  const project = useProject({ environmentId: dot.environmentId, projectId: dot.projectId });
  // T3's own composer, through ChatView; replying to a bubble goes through its handle.
  const composer = useRef<ChatComposerHandle | null>(null);
  const replyEnabled = useForkFeature("pipReplyToBubble");
  const dictation = useForkFeature("pipDictation");
  const liveWorkersEnabled = useForkFeature("pipLiveWorkers");
  const showMessageAvatars = usePipMessageAvatars();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const columnWidthStyle =
    chatWidth === "comfortable"
      ? ({ "--chat-content-max-width": "58rem" } as CSSProperties)
      : undefined;
  const [openedAt] = useState(() => toServerClock(dot.environmentId, Date.now()));
  const [waking, setWaking] = useState(false);
  const items = feed ? buildDotChat(feed, dot.name) : null;
  const draftsEnabled = useForkFeature("pipDrafts");
  const acksEnabled = useForkFeature("pipMessageAcks");
  const drafts = useDotDrafts(draftsEnabled);
  const timeline = items && draftsEnabled ? withDrafts(items, drafts.drafts ?? []) : items;
  const typing = items?.at(-1)?.kind === "typing";
  const reactions = useDotReactions(acksEnabled, state.running || typing);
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

  const threadRef = scopeThreadRef(dot.environmentId, dot.threadId);
  const threadKey = scopedThreadKey(threadRef);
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

  const wake = async () => {
    setWaking(true);
    await actions.enableAutonomy(dot, state.shell?.modelSelection ?? null, state.jobs, {
      introduce: true,
    });
    setWaking(false);
  };

  const askedSomething = items?.some((item) => item.kind === "you") ?? false;

  const header = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <DotAvatar hue={dot.hue} mood={mood} size={28} />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-sm font-semibold">{dot.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {typing ? "typing…" : presence(mood, autonomous, watching)}
        </div>
      </div>
    </div>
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

  // The composer floats over the conversation's bottom edge, so the conversation pads for it.
  const conversation = (composerInset: number) => (
    <>
      {liveWorkersEnabled ? <DotLiveWorkers dot={dot} /> : null}
      <DotConversationScroll composerInset={composerInset}>
        {items === null ? (
          <div className="mx-auto h-10 w-40 animate-pulse rounded-full bg-muted/60" />
        ) : items.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            Say hi to {dot.name}. Ask anything, or hand over something to look after.
          </p>
        ) : (
          <ChatItems
            items={timeline ?? items}
            dot={dot}
            showAvatars={showMessageAvatars}
            acksEnabled={acksEnabled}
            reactions={reactions}
            onDraftChange={drafts.replace}
            cwd={project?.workspaceRoot}
            openedAt={openedAt}
            onRetry={(text) => void actions.ask(dot, text)}
            onReply={replyEnabled ? reply : undefined}
            onImageExpand={expandImage}
          />
        )}

        {state.needsInput ? (
          <SystemCard>
            <span className="flex-1">{dot.name} needs your OK on something.</span>
            <Button size="sm" onClick={openThread}>
              <MessageSquareTextIcon />
              Take a look
            </Button>
          </SystemCard>
        ) : null}
        {autonomous || items === null ? null : (
          <SystemCard>
            <HeartPulseIcon className="size-4 shrink-0 text-destructive-foreground" />
            <span className="flex-1">
              {dot.name} only works when you text it. Let it look after things in the background?
            </span>
            <Button size="sm" disabled={waking} onClick={() => void wake()}>
              {waking ? "Waking up…" : "Yes, wake up"}
            </Button>
          </SystemCard>
        )}
        {askedSomething ? null : (
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {QUICK_ASKS.map((ask) => (
              <button
                key={ask}
                type="button"
                onClick={() => void actions.ask(dot, ask)}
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

  return (
    <DotRepoContext value={repo}>
      <ReferenceThreadContext value={{ environmentId: dot.environmentId, threadId: dot.threadId }}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={columnWidthStyle}>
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
                      <Button size="sm" onClick={() => void actions.rehome(dot, state.jobs, null)}>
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
                  <ChatView
                    environmentId={dot.environmentId}
                    threadId={dot.threadId}
                    routeKind="server"
                    forkHeader={header}
                    forkHeaderActions={settingsButton}
                    forkTimeline={conversation}
                  />
                </ComposerDictationOff>
              </FollowUpBehaviorOverride>
            </ComposerHandleContext>
          )}
        </div>
      </ReferenceThreadContext>
    </DotRepoContext>
  );
}

export function DotConversationScroll(props: {
  readonly composerInset: number;
  readonly children: React.ReactNode;
}) {
  const canvas = useContext(ChatCanvasTimelineContext);
  const paddingBottom =
    canvas?.previewEndInset == null
      ? props.composerInset
      : Math.max(props.composerInset, canvas.previewEndInset);
  return (
    /* Reversed so the view opens, and stays, scrolled to the newest message. */
    <div
      ref={canvas?.registerTimeline}
      data-slot="dot-chat-scroll"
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
const GAP_MS = 45 * 60_000;

function dayLabel(at: number, now: number) {
  const day = (value: number) => new Date(value).toDateString();
  if (day(at) === day(now)) return "Today";
  if (day(at) === day(now - 86_400_000)) return "Yesterday";
  if (now - at < 6 * 86_400_000) return WEEKDAY.format(at);
  return DATE.format(at);
}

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
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const defaultAcksEnabled = useForkFeature("pipMessageAcks");
  const acksEnabled = props.acksEnabled ?? defaultAcksEnabled;
  const resolvedReactions =
    acksEnabled && props.reactions
      ? resolveDotReactions(props.items, props.reactions, props.dot.threadId)
      : null;
  return props.items.map((item, index) => {
    const previous = props.items[index - 1];
    const next = props.items[index + 1];
    const stamp =
      !previous || item.at - previous.at > GAP_MS
        ? `${dayLabel(item.at, now)} ${TIME.format(item.at)}`
        : null;
    const sameSide = previous !== undefined && side(previous) === side(item) && stamp === null;
    const consecutiveDraft = previous?.kind === "draft" && item.kind === "draft" && stamp === null;
    const nextIsSameUserGroup =
      item.kind === "you" &&
      next?.kind === "you" &&
      next.at - item.at <= GAP_MS &&
      (next.ack ?? null) === (item.ack ?? null);
    const showAck = acksEnabled && item.kind === "you" && !nextIsSameUserGroup;
    const reaction = item.kind === "you" ? (resolvedReactions?.get(item.id) ?? null) : null;
    return (
      <div
        key={item.id}
        className={cn(
          "flex min-w-0 flex-col",
          consecutiveDraft ? "mt-0" : sameSide ? "mt-0.5" : "mt-3",
        )}
      >
        {stamp ? (
          <p className="mb-2 text-center text-2xs font-medium text-muted-foreground">{stamp}</p>
        ) : null}
        {item.kind === "draft" ? (
          <DotDraftCard
            draft={item.draft}
            environmentId={props.dot.environmentId}
            dotThreadId={props.dot.threadId}
            avatarGutter={props.showAvatars}
            onChange={props.onDraftChange}
          />
        ) : (
          <ChatItem
            item={item}
            dot={props.dot}
            showAvatars={props.showAvatars}
            acksEnabled={acksEnabled}
            showAck={showAck}
            reaction={reaction}
            cwd={props.cwd}
            openedAt={props.openedAt}
            onRetry={props.onRetry}
            onReply={props.onReply}
            onImageExpand={props.onImageExpand}
          />
        )}
      </div>
    );
  });
}

function side(item: DotTimelineItem) {
  return item.kind === "you" ? "right" : item.kind === "note" ? "center" : "left";
}

function ChatItem(props: {
  readonly item: DotChatItem;
  readonly dot: DotIdentity;
  readonly showAvatars: boolean;
  readonly acksEnabled: boolean;
  readonly showAck: boolean;
  readonly reaction: DotMessageReaction | null;
  readonly cwd: string | undefined;
  readonly openedAt: number;
  readonly onRetry: (text: string) => void;
  readonly onReply: ((bubble: string, response: DotResponse) => void) | undefined;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const { item, dot, showAvatars } = props;
  const [showMore, setShowMore] = useState(false);
  const repo = useContext(DotRepoContext);
  const pullRequestRollup = useForkFeature("chatPullRequestRollup");
  const compareEnabled = useForkFeature("imageCompareSlider");
  const referenceChipsEnabled = useForkFeature("chatReferenceChips");
  switch (item.kind) {
    case "you": {
      const { quote, text } = splitReply(item.text);
      const hasImages = selectMessageImageResources(item.attachments).length > 0;
      const standaloneLinks = referenceChipsEnabled && text ? parseStandaloneLinks(text) : null;
      const reactionPill =
        props.acksEnabled && props.reaction ? (
          <DotReactionPill
            key={props.reaction.emoji}
            emoji={props.reaction.emoji}
            dotName={dot.name}
          />
        ) : null;
      return (
        <div className="flex min-w-0 flex-col items-end gap-0.5 pb-0.5 pl-10">
          {quote === null ? null : (
            <>
              <p className="flex items-center gap-1 pr-1 text-2xs text-muted-foreground">
                <ReplyIcon className="size-3" />
                You replied to {dot.name}
              </p>
              <div className="min-w-0 max-w-[68%] rounded-2xl bg-foreground/5 px-3 py-1.5 text-xs text-muted-foreground">
                <div className="line-clamp-2 wrap-anywhere">
                  <DotText text={quote} compact />
                </div>
              </div>
            </>
          )}
          {hasImages ? (
            text ? (
              <DotAttachments environmentId={dot.environmentId} attachments={item.attachments} />
            ) : (
              <div
                data-slot="dot-you-bubble-wrap"
                className="relative flex min-w-0 max-w-[80%] justify-end"
              >
                <DotAttachments
                  environmentId={dot.environmentId}
                  attachments={item.attachments}
                  fullWidth
                />
                {reactionPill}
              </div>
            )
          ) : null}
          {text ? (
            <div
              data-slot="dot-you-bubble-wrap"
              className="relative flex min-w-0 max-w-[75%] justify-end"
            >
              {standaloneLinks ? (
                <div
                  data-slot="dot-you-bubble"
                  className={cn("min-w-0 max-w-full", item.queued && "opacity-60")}
                >
                  <StandaloneLinkCards
                    items={standaloneLinks}
                    thread={{ environmentId: dot.environmentId, threadId: dot.threadId }}
                    groupedWithPrevious={hasImages || quote !== null}
                  />
                </div>
              ) : (
                <p
                  data-slot="dot-you-bubble"
                  className={cn(
                    "min-w-0 max-w-full rounded-3xl rounded-br-lg bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-primary-foreground [&_a:not([data-reference-chip])]:text-primary-foreground [&_a:not([data-reference-chip])]:underline",
                    item.queued && "opacity-60",
                  )}
                >
                  <DotText text={text} tone="user" />
                </p>
              )}
              {reactionPill}
            </div>
          ) : null}
          {props.acksEnabled ? (
            props.showAck && item.ack ? (
              <DotMessageAckStatus ack={item.ack} />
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
        <p className="text-center text-xs text-muted-foreground">
          {item.text}
          {item.retry ? (
            <>
              {" "}
              <button
                type="button"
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
    case "dot": {
      const moreText = item.more ? plainText(item.more) : null;
      const moreHasBatch =
        moreText !== null && pullRequestRollup && isPullRequestBatch(moreText, repo);
      const moreBlocks =
        item.more !== null ? dotBubbleBlocks(dotSegments(item.more, repo, props.cwd)) : [];
      const moreHasCompare = compareEnabled && hasCompareImagePair(moreBlocks);
      const moreMediaOnly =
        !moreHasBatch &&
        moreBlocks.length > 0 &&
        moreBlocks.every((block) => block.kind === "images");
      return (
        <div className="flex min-w-0 flex-col gap-0.5" data-image-gallery>
          {item.source ? (
            <p className={cn("mb-0.5 text-2xs text-muted-foreground", showAvatars && "pl-10")}>
              {routineEmoji(item.source)} {item.source}
            </p>
          ) : null}
          {item.session ? (
            <p
              className={cn(
                "mb-0.5 flex items-center gap-1 text-2xs text-muted-foreground",
                showAvatars && "pl-10",
              )}
            >
              After a report from
              <MarkdownThreadLink
                environmentId={dot.environmentId}
                link={{ environmentId: dot.environmentId, threadId: item.session }}
                label={null}
              />
            </p>
          ) : null}
          {item.bubbles.map((bubble, index) => {
            const hasPrBatch = pullRequestRollup && isPullRequestBatch(bubble, repo);
            const blocks = dotBubbleBlocks(dotSegments(bubble, repo, props.cwd));
            const hasCompare = compareEnabled && hasCompareImagePair(blocks);
            return (
              <DotRow
                key={bubble}
                dot={dot}
                showAvatars={showAvatars}
                wide={hasCompare ? "full" : hasPrBatch ? "batch" : undefined}
                avatar={index === item.bubbles.length - 1 && !(item.more && showMore)}
                onReply={
                  item.response === null || !props.onReply
                    ? undefined
                    : () => props.onReply?.(bubble, item.response as DotResponse)
                }
              >
                <DotBubble
                  text={bubble}
                  blocks={blocks}
                  ping={item.level === "ping"}
                  hasPrBatch={hasPrBatch}
                  hasCompare={hasCompare}
                  cwd={props.cwd}
                  onImageExpand={props.onImageExpand}
                />
              </DotRow>
            );
          })}
          {moreText !== null ? (
            showMore ? (
              <DotRow
                dot={dot}
                showAvatars={showAvatars}
                wide={moreHasCompare ? "full" : moreHasBatch ? "batch" : undefined}
              >
                {moreMediaOnly ? (
                  <div className={cn("min-w-0 max-w-full", moreHasCompare ? "w-full" : "w-fit")}>
                    <div className="min-w-0 max-w-full overflow-x-auto [&_[role=alert]]:w-64 [&_[role=alert]]:max-w-full [&_[role=status]]:w-64 [&_[role=status]]:max-w-full">
                      <ChatMarkdown
                        text={moreText}
                        cwd={props.cwd}
                        threadRef={scopeThreadRef(dot.environmentId, dot.threadId)}
                        onImageExpand={props.onImageExpand}
                      />
                    </div>
                  </div>
                ) : (
                  <Bubble ping={false} fullWidth={moreHasBatch || moreHasCompare}>
                    <div className="min-w-0 max-w-full overflow-x-auto [&_[role=alert]]:w-64 [&_[role=alert]]:max-w-full [&_[role=status]]:w-64 [&_[role=status]]:max-w-full">
                      <ChatMarkdown
                        text={moreText}
                        cwd={props.cwd}
                        threadRef={scopeThreadRef(dot.environmentId, dot.threadId)}
                        compactPullRequestChips={moreHasBatch}
                        onImageExpand={props.onImageExpand}
                      />
                    </div>
                    {moreHasBatch ? (
                      <PullRequestRollup
                        text={moreText}
                        repo={repo}
                        variant="bubble"
                        className="mt-2.5"
                      />
                    ) : null}
                  </Bubble>
                )}
              </DotRow>
            ) : (
              <button
                type="button"
                onClick={() => setShowMore(true)}
                className={cn(
                  "w-fit cursor-pointer text-xs font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:text-foreground",
                  showAvatars && "ml-10",
                )}
              >
                More
              </button>
            )
          ) : null}
        </div>
      );
    }
  }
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
          className="flex w-fit gap-1 rounded-3xl rounded-bl-lg bg-foreground/8 px-4 py-3.5 motion-safe:animate-pulse"
        >
          <span className="size-1.5 rounded-full bg-muted-foreground/70" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70" />
        </span>
      </DotRow>
    </div>
  );
}

/** The images I pasted or attached, as T3's thread shows them. */
function DotAttachments(props: {
  readonly environmentId: DotIdentity["environmentId"];
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly fullWidth?: boolean;
}) {
  const resources = selectMessageImageResources(props.attachments);
  const urls = useAssetUrls(props.environmentId, resources);
  if (resources.length === 0) return null;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap justify-end gap-1",
        props.fullWidth ? "max-w-full" : "max-w-[80%]",
      )}
    >
      {resources.map((resource, index) => {
        const url = urls[index];
        return url ? (
          <a
            key={resource.attachmentId}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 max-w-full"
          >
            <img src={url} alt="" className="max-h-48 max-w-full rounded-2xl border object-cover" />
          </a>
        ) : (
          <span
            key={resource.attachmentId}
            className="size-24 animate-pulse rounded-2xl bg-muted"
          />
        );
      })}
    </div>
  );
}

function hasCompareImagePair(blocks: ReturnType<typeof dotBubbleBlocks>) {
  return blocks.some(
    (block) =>
      block.kind === "images" &&
      pairBeforeAfterImages(block.images, (image) => image.alt).some(
        (entry) => entry.kind === "compare",
      ),
  );
}

function DotRow(props: {
  readonly dot: DotIdentity;
  readonly avatar?: boolean;
  readonly showAvatars?: boolean;
  readonly wide?: "batch" | "full" | undefined;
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
              : "max-w-[82%]",
        )}
      >
        {props.children}
      </div>
      {props.onReply ? (
        <button
          type="button"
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
  readonly blocks: ReturnType<typeof dotBubbleBlocks>;
  readonly ping: boolean;
  readonly hasPrBatch: boolean;
  readonly hasCompare: boolean;
  readonly cwd: string | undefined;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const repo = useContext(DotRepoContext);
  const mediaOnly =
    !props.hasPrBatch &&
    props.blocks.length > 0 &&
    props.blocks.every((block) => block.kind === "images");
  // Standalone media/compare cards already carry their own rounded frame; avoid box-in-a-box.
  if (mediaOnly) {
    return (
      <div
        data-dot-frameless-media=""
        className={cn("min-w-0 max-w-full", props.hasCompare ? "w-full" : "w-fit")}
      >
        <DotBubbleContent
          blocks={props.blocks}
          cwd={props.cwd}
          onImageExpand={props.onImageExpand}
        />
      </div>
    );
  }
  return (
    <Bubble ping={props.ping} fullWidth={props.hasPrBatch || props.hasCompare}>
      <DotBubbleContent
        blocks={props.blocks}
        cwd={props.cwd}
        compactPullRequests={props.hasPrBatch}
        onImageExpand={props.onImageExpand}
      />
      {props.hasPrBatch ? (
        <PullRequestRollup text={props.text} repo={repo} variant="bubble" className="mt-2.5" />
      ) : null}
    </Bubble>
  );
}

const ACK_LABELS: Record<DotMessageAck, string> = {
  queued: "Queued",
  picked_up: "Picked up",
  handled: "Handled",
};

function DotMessageAckStatus(props: { readonly ack: DotMessageAck }) {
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
              props.ack === "queued" ? "text-muted-foreground/75" : "text-info-foreground/85",
            )}
          />
        }
        label={label}
        side="left"
      >
        {props.ack === "queued" ? (
          <CheckIcon className="size-3" strokeWidth={2.25} />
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

function Bubble(props: {
  readonly ping: boolean;
  readonly fullWidth?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "min-w-0 max-w-full rounded-3xl rounded-bl-lg bg-foreground/8 text-sm [&_p]:my-0",
        props.fullWidth ? "w-full px-3.5 py-2.5" : "w-fit px-3.5 py-2",
        props.ping && "bg-warning/14",
      )}
    >
      {props.children}
    </div>
  );
}
