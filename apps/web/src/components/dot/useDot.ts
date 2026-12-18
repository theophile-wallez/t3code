import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { ScheduledTask, TurnItemId } from "@t3tools/contracts";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { htmlRenderFromToolItem, mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { useMessages } from "gt-react";

import { useThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { serverEnvironment } from "../../state/server";
import { isBuildkiteSummary } from "../chat/buildkiteSummary.logic";
import {
  buildDotFeed,
  dotJobRoute,
  dotMood,
  dotQuestionAnswerText,
  type DotFeedRender,
  type DotReplyContext,
} from "./dot.logic";
import { unreadDotReports, useDotStore, type DotIdentity } from "./dotStore";

const HOME_GRACE_MS = 2 * 60_000;
const NO_TASKS: ReadonlyArray<ScheduledTask> = [];

/** The dot, its home thread's state and its jobs, from data the sidebar already syncs. */
export function useDot() {
  const dot = useDotStore((state) => state.dot);
  const ref = dot ? scopeThreadRef(dot.environmentId, dot.threadId) : null;
  const shell = useQuietThreadShell(ref);
  const hasSnapshot = useEnvironmentShellHasSnapshot(dot?.environmentId ?? null);
  const homeSince = useDotStore((state) => state.homeSince);
  const nowMinute = Date.parse(`${useNowMinute()}:00.000Z`);
  const tasksQuery = useEnvironmentQuery(
    dot
      ? serverEnvironment.scheduledTasksLive({ environmentId: dot.environmentId, input: {} })
      : null,
    useMessages(),
  );
  const jobs = dot
    ? (tasksQuery.data?.tasks ?? NO_TASKS).filter((task) => dotJobRoute(dot, task) !== null)
    : NO_TASKS;
  const running = threadRuntimeIsActive(shell?.runtime);
  const needsInput = (shell?.hasPendingApprovals ?? false) || (shell?.hasPendingUserInput ?? false);
  return {
    dot,
    ref,
    shell,
    jobs,
    timeZone: tasksQuery.data?.timeZone,
    tasksError: tasksQuery.error,
    jobsSynced: tasksQuery.isSuccess,
    jobsLoaded: tasksQuery.data !== undefined,
    running,
    needsInput,
    /**
     * Archived and deleted threads leave the synced list. The grace period covers the moments
     * after hatching, before the new thread reaches it.
     */
    homeless:
      dot !== null &&
      shell === null &&
      hasSnapshot &&
      homeSince !== null &&
      nowMinute - homeSince > HOME_GRACE_MS,
  };
}

export type DotState = ReturnType<typeof useDot>;

function replyContextOf(records: ReadonlyArray<unknown> | undefined): DotReplyContext | undefined {
  if (!records) return undefined;
  for (const record of records) {
    if (typeof record !== "object" || record === null) continue;
    const candidate = record as {
      kind?: unknown;
      contextId?: unknown;
      citation?: { messageId?: unknown; text?: unknown } | null;
    };
    if (
      candidate.kind === "response" &&
      typeof candidate.contextId === "string" &&
      typeof candidate.citation?.messageId === "string" &&
      typeof candidate.citation?.text === "string"
    ) {
      return {
        contextId: candidate.contextId,
        messageId: candidate.citation.messageId,
        text: candidate.citation.text,
      };
    }
  }
  return undefined;
}

/** Reads the whole home thread, so only the dot page and the ping reader mount it. */
export function useDotFeed(dot: DotIdentity | null, jobs: ReadonlyArray<ScheduledTask>) {
  const thread = useThreadProjection(dot ? scopeThreadRef(dot.environmentId, dot.threadId) : null);
  if (!thread) return null;
  const taskTitles = new Map(jobs.map((job) => [job.id as string, job.title]));
  const itemIds = new Map<string, TurnItemId>();
  const commentary = new Set<string>();
  const messageOrdinals = new Map<string, number>();
  const renders: Array<DotFeedRender> = [];
  const answerTexts = new Map<string, string>();
  for (const item of thread.projection.turnItems) {
    if (item.type === "user_input_request" && item.questionAnswer) {
      const text = dotQuestionAnswerText(item.questions, item.questionAnswer);
      if (text !== null) answerTexts.set(`async-answer:${item.questionAnswer.requestId}`, text);
    } else if (item.type === "assistant_message") {
      itemIds.set(item.messageId as string, item.id);
      if (item.phase === "commentary") commentary.add(item.messageId);
      messageOrdinals.set(item.messageId as string, item.ordinal);
    } else if (item.type === "user_message") {
      messageOrdinals.set(item.messageId as string, item.ordinal);
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const htmlRender = htmlRenderFromToolItem(item);
      if (htmlRender === undefined && !isBuildkiteSummary(mcpAppFromToolItem(item))) continue;
      renders.push({
        id: item.id,
        runId: item.runId,
        ...(htmlRender ? { htmlRender } : { buildRevision: turnItemDetailRevision(item) }),
        ordinal: item.ordinal,
        at: DateTime.toEpochMillis(item.completedAt ?? item.startedAt ?? item.updatedAt),
      });
    }
  }
  return buildDotFeed({
    taskTitles,
    renders,
    runs: thread.projection.runs.map((run) => ({
      id: run.id,
      userMessageId: run.userMessageId,
      status: run.status,
      ordinal: run.ordinal,
      queuePosition: run.queuePosition ?? null,
      requestedAt: DateTime.toEpochMillis(run.requestedAt),
      startedAt: run.startedAt === null ? null : DateTime.toEpochMillis(run.startedAt),
      completedAt: run.completedAt === null ? null : DateTime.toEpochMillis(run.completedAt),
    })),
    messages: thread.projection.messages.map((message) => ({
      id: message.id,
      role: message.role,
      text: answerTexts.get(message.id) ?? message.text,
      runId: message.runId,
      scheduledTaskId: message.scheduledTaskId,
      senderThreadId: message.senderThreadId,
      createdBy: message.createdBy,
      creationSource: message.creationSource,
      attachments: message.attachments,
      replyContext: replyContextOf(message.context?.records),
      itemId: itemIds.get(message.id),
      ordinal: messageOrdinals.get(message.id),
      streaming: message.streaming,
      commentary: commentary.has(message.id),
      at: DateTime.toEpochMillis(message.createdAt),
    })),
  });
}

/** Mood and unread reports from the sidebar-cheap state: the shell, the jobs and the report log. */
export function useDotMood(state: DotState) {
  const seenAt = useDotStore((store) => store.seenAt);
  const reports = useDotStore((store) => store.reports);
  const unread = unreadDotReports(reports, seenAt);
  return {
    unread,
    mood: dotMood({
      hatched: state.dot !== null,
      running: state.running,
      needsInput: state.needsInput,
      unreadPings: unread.filter((report) => report.level === "ping").length,
      jobs: state.jobs,
      lastLevel: unread[0]?.level ?? null,
    }),
  };
}
