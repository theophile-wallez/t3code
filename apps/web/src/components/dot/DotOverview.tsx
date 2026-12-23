// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { MessagesSquareIcon, NetworkIcon, SettingsIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { isElectron } from "../../env";
import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadActions } from "../../hooks/useThreadActions";
import { newMessageId, newThreadId } from "../../lib/utils";
import { useProjects, useQuietThreadProjection, useQuietThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import { useLiveTaskTracker } from "../sidebar/taskTrackerClient";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DotAvatar } from "./DotAvatar";
import { HeavyJobsBadge } from "./DotCanvasTools";
import { CanvasMessages, DotCanvas, type CanvasMessage } from "./DotCanvas";
import { DOT_SETTINGS_PATH } from "./DotCoordinator";
import { dotHue, parseDotReply, withReply, type DotFeedEntry } from "./dot.logic";
import { shortTitle, type CanvasNode } from "./dotCanvas.logic";
import {
  askReferences,
  answeredMessageIds,
  buildOverview,
  MAX_PINS,
  overviewAt,
  overviewPullRequests,
  pipAsks,
  replayMarks,
  topicMessage,
  topicMessageText,
  type Overview,
  type OverviewAsk,
  type OverviewNode,
  type OverviewThread,
  type OverviewTopic,
  type PipQuestionForm,
} from "./dotOverview.logic";
import type { DotIdentity } from "./dotStore";
import { useDotActions } from "./useDotActions";
import { useDotFeed, useDotMood, type DotState } from "./useDot";

// Fork-only: Pip's overview mode. A switch in Pip's header between the chat and a canvas of
// everything in flight; this file feeds the canvas from live thread shells and Pip's feed.

const DotView = Schema.Literals(["chat", "overview"]);
const VIEW_KEY = "t3code:fork:pip:view";
const DISMISSED_KEY = "t3code:fork:pip:overview-dismissed";
const Dismissed = Schema.Array(Schema.String);
const NO_DISMISSED: ReadonlyArray<string> = [];

/** Chat or overview; always chat while the feature is off. */
export function useDotView() {
  const enabled = useForkFeature("pipOverview");
  const [view, setView] = useLocalStorage(VIEW_KEY, "chat", DotView);
  return [enabled ? view : "chat", setView] as const;
}

/** The Chat / Overview switch in the chat's header, counting what waits on me only while it shows. */
export function DotChatViewToggle(props: {
  readonly dot: DotIdentity;
  readonly feed: ReadonlyArray<DotFeedEntry> | null;
}) {
  if (!useForkFeature("pipOverview")) return null;
  return <CountedViewToggle {...props} />;
}

function CountedViewToggle(props: {
  readonly dot: DotIdentity;
  readonly feed: ReadonlyArray<DotFeedEntry> | null;
}) {
  return <DotViewToggle count={useOverview(props.dot, props.feed).overview.waiting} />;
}

/** The Chat / Overview switch in Pip's header. */
function DotViewToggle(props: { readonly count: number }) {
  const [view, setView] = useDotView();
  return (
    <ToggleGroup
      aria-label="Pip view"
      className="[-webkit-app-region:no-drag]"
      value={[view]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "chat" || value === "overview") setView(value);
      }}
    >
      <Toggle value="chat" aria-label="Chat">
        <MessagesSquareIcon className="size-3.5" />
        <span className="max-sm:hidden">Chat</span>
      </Toggle>
      <Toggle value="overview" aria-label="Overview">
        <span className="relative flex">
          <NetworkIcon className="size-3.5" />
          {/* A corner badge: a count appearing must not push the switch's labels sideways. */}
          {props.count > 0 ? (
            <span className="absolute -end-1 -top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning px-0.5 text-3xs font-semibold text-black tabular-nums">
              {props.count}
            </span>
          ) : null}
        </span>
        <span className="max-sm:hidden">Overview</span>
      </Toggle>
    </ToggleGroup>
  );
}

function overviewThread(shell: EnvironmentThreadShell, now: number): OverviewThread {
  const active = threadRuntimeIsActive(shell.runtime);
  const queued = shell.runtime?.status === "queued";
  const runStatus = shell.latestRun?.status;
  return {
    environmentId: shell.environmentId,
    id: shell.id,
    title: shell.title,
    group: shell.group ?? null,
    parentThreadId: shell.lineage.parentThreadId,
    running: (active && !queued) || shell.remoteWorking === true,
    queued,
    needsInput: shell.hasPendingApprovals
      ? "approval"
      : shell.hasPendingUserInput || shell.pendingSubagentRequest
        ? "input"
        : null,
    failed: runStatus === "failed",
    runningSince: active
      ? Date.parse(shell.runtime?.activityStartedAt ?? shell.latestRun?.startedAt ?? "") || null
      : null,
    completedAt: active ? null : Date.parse(shell.latestRun?.completedAt ?? "") || null,
    createdAt: Date.parse(shell.createdAt) || 0,
    startedAt: Date.parse(shell.latestRun?.startedAt ?? "") || null,
    lastVisitedAt: Date.parse(shell.lastVisitedAt ?? "") || null,
    settled: shell.settledOverride === "settled",
    settledAt: Date.parse(shell.settledAt ?? "") || null,
    snoozed: shell.snoozedUntil !== null && Date.parse(shell.snoozedUntil) > now,
    archived: shell.archivedAt !== null,
    activityAt: Math.max(
      Date.parse(shell.updatedAt) || 0,
      Date.parse(shell.latestRun?.completedAt ?? "") || 0,
      Date.parse(shell.latestUserMessageAt ?? "") || 0,
    ),
    pullRequests: overviewPullRequests(shell.pullRequests, now),
    issues: (shell.issues ?? []).map((issue) => ({ key: issue.displayKey, url: issue.url })),
  };
}

export interface TopicHistoryEntry {
  readonly id: string;
  readonly who: "you" | "pip";
  readonly text: string;
  readonly at: number;
}

function threadIdsOf(topic: OverviewTopic) {
  const ids = new Set<string>();
  const visit = (node: OverviewNode) => {
    ids.add(node.thread.id);
    node.children.forEach(visit);
  };
  topic.roots.forEach(visit);
  return ids;
}

/** What Pip and I said about a topic: messages I sent from its composer, and replies naming it. */
function topicHistory(feed: ReadonlyArray<DotFeedEntry>, topic: OverviewTopic) {
  const ids = threadIdsOf(topic);
  const prs = new Set(topic.pullRequests.map((pr) => pr.number));
  const entries: Array<TopicHistoryEntry> = [];
  for (const entry of feed) {
    const mine = entry.trigger.kind === "you" ? entry.trigger.text : null;
    const sentHere = mine === null ? null : topicMessageText(topic.name, mine);
    const aboutTopic = sentHere !== null;
    const refs = entry.reply ? askReferences(entry.reply.body) : null;
    const namesTopic =
      refs !== null &&
      (refs.threadIds.some((id) => ids.has(id)) || refs.prNumbers.some((pr) => prs.has(pr)));
    if (!aboutTopic && !namesTopic) continue;
    if (entry.reply && entry.response) {
      entries.push({
        id: `${entry.runId}:pip`,
        who: "pip",
        text: entry.reply.body,
        at: entry.completedAt ?? entry.at,
      });
    }
    if (mine !== null) {
      entries.push({
        id: `${entry.runId}:you`,
        who: "you",
        text: sentHere ?? mine,
        at: entry.at,
      });
    }
    if (entries.length >= 8) break;
  }
  return entries.toReversed();
}

const PINS_KEY = "t3code:fork:pip:canvas-pins";
const Pins = Schema.Array(Schema.String);
const NO_PINS: ReadonlyArray<string> = [];
const BRANCHES_KEY = "t3code:fork:pip:canvas-branches";
const BranchParents = Schema.Record(Schema.String, Schema.String);
const NO_BRANCHES: Readonly<Record<string, string>> = {};
const MESSAGES_SHOWN = 3;

const OPEN_FORM = new Set(["idle", "pending", "running", "waiting"]);

/**
 * What Pip's thread says about its questions: the forms it opened, answered or not, and the
 * messages of its I replied to or cited.
 */
function usePipAnswers(dot: DotIdentity) {
  const thread = useQuietThreadProjection(scopeThreadRef(dot.environmentId, dot.threadId));
  const answered = answeredMessageIds(
    (thread?.projection.messages ?? []).flatMap((message) =>
      message.role === "user" && message.createdBy !== "agent" && !message.senderThreadId
        ? [{ text: message.text, records: message.context?.records ?? [] }]
        : [],
    ),
  );
  const forms: Array<PipQuestionForm> = [];
  for (const item of thread?.projection.turnItems ?? []) {
    if (item.type !== "user_input_request") continue;
    const done = item.questionAnswer !== undefined;
    forms.push({
      id: item.id,
      at: DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
      question: item.questions[0]?.question ?? "",
      answeredAt:
        done && item.answeredBy === undefined
          ? DateTime.toEpochMillis(item.completedAt ?? item.updatedAt)
          : null,
      open: !done && OPEN_FORM.has(item.status),
    });
  }
  return { forms, answered };
}

/** What the canvas and the tab counter read: every topic in flight, with Pip's open questions. */
function useOverview(dot: DotIdentity, feed: ReadonlyArray<DotFeedEntry> | null) {
  const shells = useQuietThreadShells();
  const { forms, answered } = usePipAnswers(dot);
  const [dismissedList, setDismissed] = useLocalStorage(DISMISSED_KEY, NO_DISMISSED, Dismissed);
  const [pins, setPins] = useLocalStorage(PINS_KEY, NO_PINS, Pins);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const input = {
    // Most of the list settled before today; skip mapping those.
    threads: shells.flatMap((shell) =>
      shell.settledOverride === "settled" && (Date.parse(shell.settledAt ?? "") || 0) < dayStart
        ? []
        : [overviewThread(shell, now)],
    ),
    asks: pipAsks({ feed: feed ?? [], forms, answered, dismissed: new Set(dismissedList), now }),
    pipName: dot.name,
    pipThreadId: dot.threadId,
    dayStart,
    pins,
  };
  const overview = buildOverview(input);
  const replay = {
    at: (time: number) => overviewAt(input, time),
    marks: replayMarks(overview, dayStart),
  };
  const dismiss = (ask: OverviewAsk) => setDismissed((list) => [...list, ask.id].slice(-200));
  const togglePin = (threadId: string) =>
    setPins((list) => {
      // Threads that left the app no longer hold a pin.
      const kept = list.filter((id) => id !== threadId && shells.some((shell) => shell.id === id));
      return list.includes(threadId) ? kept : [...kept, threadId].slice(-MAX_PINS);
    });
  return { overview, replay, shells, now, dayStart, dismiss, pins, togglePin };
}

/** The last messages of a thread, for its focused card. */
function ThreadMessages(props: { readonly threadRef: ScopedThreadRef; readonly now: number }) {
  const thread = useQuietThreadProjection(props.threadRef);
  if (!thread) return null;
  const messages: Array<CanvasMessage> = [];
  for (const message of thread.projection.messages.toReversed()) {
    if (message.role === "system" || message.text.trim() === "") continue;
    messages.push({
      id: message.id,
      who: message.role === "user" && message.createdBy !== "agent" ? "you" : "agent",
      text: parseDotReply(message.text).body,
      at: DateTime.toEpochMillis(message.createdAt),
    });
    if (messages.length >= MESSAGES_SHOWN) break;
  }
  return <CanvasMessages messages={messages.toReversed()} now={props.now} agentName="Agent" />;
}

/** What Pip and I said lately, newest last. The feed comes newest first. */
function pipMessages(feed: ReadonlyArray<DotFeedEntry>): Array<CanvasMessage> {
  const messages: Array<CanvasMessage> = [];
  for (const entry of feed) {
    if (entry.reply && entry.response && entry.reply.level !== "quiet") {
      messages.push({
        id: `${entry.runId}:pip`,
        who: "agent",
        text: entry.reply.body,
        at: entry.completedAt ?? entry.at,
      });
    }
    if (entry.trigger.kind === "you") {
      messages.push({
        id: `${entry.runId}:you`,
        who: "you",
        text: entry.trigger.text,
        at: entry.at,
      });
    }
    if (messages.length >= MESSAGES_SHOWN) break;
  }
  return messages.slice(0, MESSAGES_SHOWN).toReversed();
}

/** Pip's canvas page: a radial graph of everything in flight, Pip at the centre. */
export function DotOverviewPage(props: { readonly state: DotState; readonly dot: DotIdentity }) {
  const { state, dot } = props;
  const navigate = useNavigate();
  const actions = useDotActions();
  const { settleThread } = useThreadActions();
  // Failures surface as toasts: the card keeps the draft, so I can send again.
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    label: "send the message",
  });
  const startBranch = useOrchestrationCommand(threadEnvironment.startTurn, {
    label: "start the branch",
  });
  const feed = useDotFeed(dot, state.jobs);
  const { mood } = useDotMood(state);
  const { overview, replay, shells, now, dayStart, dismiss, pins, togglePin } = useOverview(
    dot,
    feed,
  );
  const { tasks } = useLiveTaskTracker(true);
  const [branchList, setBranchList] = useLocalStorage(BRANCHES_KEY, NO_BRANCHES, BranchParents);
  const projects = useProjects();
  const shellsById = new Map(shells.map((shell) => [shell.id as string, shell]));
  const refOf = (threadId: string) => {
    const shell = shellsById.get(threadId);
    return shell ? scopeThreadRef(shell.environmentId, shell.id) : null;
  };

  const send = async (shell: EnvironmentThreadShell, text: string) => {
    const result = await startTurn({
      environmentId: shell.environmentId,
      input: {
        threadId: shell.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    return result._tag === "Success";
  };

  /** A new thread off a node: same project and model as its source, in its group. */
  const branchOff = async (source: CanvasNode, text: string): Promise<string | null> => {
    const sourceThreadId =
      source.kind === "thread"
        ? source.thread.id
        : source.kind === "topic"
          ? (source.topic.roots[0]?.thread.id ?? dot.threadId)
          : dot.threadId;
    const shell = shellsById.get(sourceThreadId) ?? shellsById.get(dot.threadId);
    if (!shell) return null;
    const firstLine = text.split("\n")[0]!.trim() || text.trim();
    // A branch of a thread or topic is new work: its own worktree off the source's branch, so two
    // agents never write to one checkout. A new topic from Pip starts in Pip's project root.
    let prepareWorktree: { projectCwd: string; baseBranch?: string } | null = null;
    if (source.kind !== "pip") {
      const project = projects.find(
        (each) => each.environmentId === shell.environmentId && each.id === shell.projectId,
      );
      if (!project) return null;
      const approval = await ensureWorktreeLayoutApproved({
        environmentId: shell.environmentId,
        projectId: shell.projectId,
        projectTitle: project.title,
      });
      if (approval.status === "cancelled") return null;
      if (approval.status === "blocked") {
        toastManager.add({
          type: "error",
          title: "Could not start the branch",
          description: approval.message,
        });
        return null;
      }
      prepareWorktree = {
        projectCwd: project.workspaceRoot,
        ...(shell.branch ? { baseBranch: shell.branch } : {}),
      };
    }
    const group =
      source.kind === "pip"
        ? {
            id: `canvas-${newThreadId()
              .replace(/[^a-zA-Z0-9]/g, "")
              .slice(-12)}`,
            // Group names refuse control characters: name the topic after the first line only.
            name: shortTitle(firstLine, 40),
          }
        : source.kind === "topic"
          ? source.topic.kind === "group"
            ? shellsById.get(sourceThreadId)?.group
            : undefined
          : shell.group;
    const context =
      source.kind === "thread"
        ? `\n\n---\nBranched from [${source.thread.title}](t3-thread://v2/${shell.environmentId}/${shell.id}) on Pip's canvas. Read it with t3_thread_read for context before you start.`
        : source.kind === "topic"
          ? `\n\n---\nStarted from the "${source.topic.name}" topic on Pip's canvas.`
          : "";
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const result = await startBranch({
      environmentId: shell.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: `${text}${context}`,
          attachments: [],
        },
        modelSelection: shell.modelSelection,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        bootstrap: {
          createThread: {
            projectId: shell.projectId,
            title: shortTitle(firstLine, 60),
            modelSelection: shell.modelSelection,
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            branch: prepareWorktree ? null : shell.branch,
            worktreePath: prepareWorktree ? null : shell.worktreePath,
            createdAt,
            ...(group ? { group } : {}),
          },
          ...(prepareWorktree ? { prepareWorktree, runSetupScript: true } : {}),
        },
        createdAt,
      },
    });
    if (result._tag !== "Success") return null;
    if (source.kind === "thread") {
      // Threads that left (archived, deleted) no longer need a parent.
      setBranchList((map) => ({
        ...Object.fromEntries(Object.entries(map).filter(([id]) => shellsById.has(id))),
        [threadId]: source.thread.id,
      }));
    }
    return threadId;
  };

  const hue = dotHue(dot.hue);
  const ambientStyle: CSSProperties = {
    backgroundImage: `radial-gradient(ellipse 60% 50% at 50% 50%, color-mix(in srgb, ${hue.from} 6%, transparent), transparent 72%)`,
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={ambientStyle}>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <DotAvatar hue={dot.hue} mood={mood} size={28} title={dot.name} interactive />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-semibold">{dot.name}</div>
            <div className="flex min-w-0 items-center gap-2">
              <div className="truncate text-xs text-muted-foreground">{summaryLine(overview)}</div>
              <HeavyJobsBadge />
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DotViewToggle count={overview.waiting} />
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
        </div>
      </WorkspacePageHeader>
      <DotCanvas
        overview={overview}
        pipName={dot.name}
        pipHue={dot.hue}
        pipMood={mood}
        now={now}
        dayStart={dayStart}
        replay={replay}
        tasks={tasks}
        branchParents={new Map(Object.entries(branchList))}
        pins={pins}
        onTogglePin={(thread) => togglePin(thread.id)}
        renderMessages={(node) => {
          if (node.kind === "thread") {
            const ref = refOf(node.thread.id);
            return ref ? <ThreadMessages threadRef={ref} now={now} /> : null;
          }
          if (node.kind === "topic") {
            const history = topicHistory(feed ?? [], node.topic).slice(-MESSAGES_SHOWN);
            return (
              <CanvasMessages
                now={now}
                agentName={dot.name}
                messages={history.map((entry) => ({
                  ...entry,
                  who: entry.who === "you" ? "you" : "agent",
                }))}
              />
            );
          }
          if (node.kind === "pip") {
            return (
              <CanvasMessages now={now} agentName={dot.name} messages={pipMessages(feed ?? [])} />
            );
          }
          return null;
        }}
        onOpenThread={(thread) => {
          const ref = refOf(thread.id);
          if (ref)
            void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
        }}
        onSettle={(thread) => {
          const ref = refOf(thread.id);
          if (ref) void settleThread(ref);
        }}
        onAnswer={async (ask, answer) => {
          const sent = await actions.ask(dot, withReply(ask.headline, answer));
          if (sent) dismiss(ask);
          return sent;
        }}
        onDismiss={dismiss}
        onOpenForm={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(dot.environmentId, dot.threadId)),
          })
        }
        onSendToThread={async (thread, text) => {
          const shell = shellsById.get(thread.id);
          return shell ? send(shell, text) : false;
        }}
        onSendToPip={(topic, text) =>
          actions.ask(dot, topic ? topicMessage(topic.name, text) : text)
        }
        onBranch={branchOff}
      />
    </div>
  );
}

function summaryLine(overview: Overview) {
  const parts = [
    overview.waiting > 0 ? `${overview.waiting} waiting on you` : null,
    overview.totals.fresh > 0
      ? `${overview.totals.fresh} new result${overview.totals.fresh === 1 ? "" : "s"}`
      : null,
    overview.totals.running > 0 ? `${overview.totals.running} running` : null,
    overview.totals.done > 0 ? `${overview.totals.done} done today` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "All quiet";
}
