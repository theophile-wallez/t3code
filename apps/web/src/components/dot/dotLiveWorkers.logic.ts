// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
  type ThreadRuntimeSummary,
} from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

import { dotSegments, dotSlug } from "./dot.logic";

export type LiveWorkerState = "waitingForInput" | "running" | "queued";

export interface LiveWorkerCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly group?: { readonly id: string; readonly name: string } | null | undefined;
  readonly lineage: {
    readonly parentThreadId: ThreadId | null;
    readonly relationshipToParent: "fork" | "subagent" | null;
    readonly sideChat?: boolean | undefined;
    readonly workflowStep?: boolean | undefined;
  };
  readonly delegatedFrom?:
    | { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
    | null
    | undefined;
  readonly runtimeStatus: ThreadRuntimeSummary["status"] | null;
  readonly remoteWorking?: boolean | undefined;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly holdsCompletion?: boolean | undefined;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: "approval" | "user_input" | null | undefined;
  readonly startedAt: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
}

export interface LiveWorker<T extends LiveWorkerCandidate = LiveWorkerCandidate> {
  readonly candidate: T;
  readonly state: LiveWorkerState;
  readonly title: string;
  readonly startedAtMs: number | null;
}

export interface DotLiveWorkersContext {
  readonly dotEnvironmentId: EnvironmentId;
  readonly dotThreadId: ThreadId;
  readonly dotName: string;
  readonly delegatedThreadIds: ReadonlySet<string>;
}

/** How long a user-created thread messaged or linked by the dot stays matched when active. */
export const DEFAULT_DELEGATION_WINDOW_MS = 24 * 60 * 60 * 1000;

const DELEGATION_TOOL_RE = /(?:^|__)(?:t3_thread_(?:send|launch|wait)|create_threads)$/;
const PERMANENT_CREATE_TOOL_RE = /(?:^|__)(?:t3_thread_launch|create_threads)$/;

const STATE_PRIORITY: Record<LiveWorkerState, number> = {
  waitingForInput: 0,
  running: 1,
  queued: 2,
};

function normalizeApostrophes(value: string): string {
  return value.replace(/[‘’]/g, "'").trim().toLowerCase();
}

/** Matches groups belonging to the dot, e.g. "Pip's work" or id "pip-work" / "pips-work". */
export function isDotWorkGroup(
  group: { readonly id: string; readonly name: string } | null | undefined,
  dotName: string,
): boolean {
  if (!group) return false;
  const normalizedName = normalizeApostrophes(dotName);
  if (!normalizedName) return false;
  const groupName = normalizeApostrophes(group.name);
  if (
    groupName === normalizedName ||
    groupName === `${normalizedName}'s work` ||
    groupName.startsWith(`${normalizedName}'s `)
  ) {
    return true;
  }
  const slug = dotSlug(dotName);
  const groupId = group.id.trim().toLowerCase();
  return (
    groupId === slug ||
    groupId.startsWith(`${slug}-`) ||
    groupId.startsWith(`${slug}_`) ||
    groupId === `${slug}s` ||
    groupId.startsWith(`${slug}s-`) ||
    groupId.startsWith(`${slug}s_`)
  );
}

/** Extracts thread IDs referenced in MCP tool call inputs/outputs (`t3_thread_send`, etc.). */
export function extractThreadIdsFromToolPayload(value: unknown, out: Set<string>, depth = 0): void {
  if (value == null || depth > 4) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        extractThreadIdsFromToolPayload(JSON.parse(trimmed), out, depth + 1);
        return;
      } catch {
        // Fall through to link scanning.
      }
    }
    const direct = parseThreadLinkHref(trimmed);
    if (direct) {
      out.add(direct.threadId);
      return;
    }
    for (const segment of dotSegments(trimmed)) {
      if (segment.kind === "thread") out.add(segment.link.threadId);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) extractThreadIdsFromToolPayload(entry, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.threadId === "string" && record.threadId.trim()) {
      out.add(record.threadId.trim());
    }
    if (typeof record.targetThreadId === "string" && record.targetThreadId.trim()) {
      out.add(record.targetThreadId.trim());
    }
    if (typeof record.link === "string") {
      const parsed = parseThreadLinkHref(record.link.trim());
      if (parsed) out.add(parsed.threadId);
    }
    for (const key of ["threads", "results", "created", "content", "items"]) {
      if (key in record) extractThreadIdsFromToolPayload(record[key], out, depth + 1);
    }
  }
}

export interface DotDelegationTurnItem {
  readonly type: string;
  readonly updatedAtMs?: number | undefined;
  readonly targetThreadId?: string | undefined;
  readonly childThreadId?: string | null | undefined;
  readonly remoteChild?: { readonly threadId: string } | undefined;
  readonly senderThreadId?: string | undefined;
  readonly toolName?: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
}

export interface DotDelegationMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly senderThreadId?: string | undefined;
  readonly createdAtMs: number;
}

/**
 * Collects worker thread IDs created, messaged, or recently linked by the dot from its own
 * thread projection so delegated user-created threads appear while active.
 */
export function collectDotDelegatedThreadIds(input: {
  readonly dotThreadId: string;
  readonly turnItems: ReadonlyArray<DotDelegationTurnItem>;
  readonly messages: ReadonlyArray<DotDelegationMessage>;
  readonly nowMs: number;
  readonly windowMs?: number | undefined;
}): Set<string> {
  const windowMs = input.windowMs ?? DEFAULT_DELEGATION_WINDOW_MS;
  const cutoff = input.nowMs - windowMs;
  const ids = new Set<string>();
  const isRecent = (atMs: number | undefined) => atMs === undefined || atMs >= cutoff;

  for (const item of input.turnItems) {
    if (item.type === "thread_created" && item.targetThreadId) {
      ids.add(item.targetThreadId);
    } else if (item.type === "subagent") {
      if (item.childThreadId) ids.add(item.childThreadId);
      if (item.remoteChild?.threadId) ids.add(item.remoteChild.threadId);
    } else if (item.type === "user_message" && item.senderThreadId && isRecent(item.updatedAtMs)) {
      ids.add(item.senderThreadId);
    } else if (
      item.type === "dynamic_tool" &&
      item.toolName &&
      DELEGATION_TOOL_RE.test(item.toolName) &&
      (PERMANENT_CREATE_TOOL_RE.test(item.toolName) || isRecent(item.updatedAtMs))
    ) {
      extractThreadIdsFromToolPayload(item.input, ids);
      extractThreadIdsFromToolPayload(item.output, ids);
    }
  }

  for (const message of input.messages) {
    if (message.createdAtMs < cutoff) continue;
    if (message.senderThreadId) ids.add(message.senderThreadId);
    if (message.role === "assistant" && message.text) {
      for (const segment of dotSegments(message.text)) {
        if (segment.kind === "thread") ids.add(segment.link.threadId);
      }
    }
  }

  ids.delete(input.dotThreadId);
  return ids;
}

export function resolveLiveWorkerState(candidate: LiveWorkerCandidate): LiveWorkerState | null {
  if (
    candidate.hasPendingApprovals ||
    candidate.hasPendingUserInput ||
    candidate.pendingSubagentRequest === "approval" ||
    candidate.pendingSubagentRequest === "user_input"
  ) {
    return "waitingForInput";
  }
  if (candidate.runtimeStatus === "queued") return "queued";
  if (
    candidate.runtimeStatus === "running" ||
    candidate.runtimeStatus === "starting" ||
    candidate.runtimeStatus === "preparing" ||
    candidate.runtimeStatus === "waiting" ||
    candidate.remoteWorking === true ||
    candidate.holdsCompletion === true
  ) {
    return "running";
  }
  return null;
}

export function isDotWorkerCandidate(
  candidate: LiveWorkerCandidate,
  context: DotLiveWorkersContext,
): boolean {
  if (
    candidate.environmentId === context.dotEnvironmentId &&
    candidate.id === context.dotThreadId
  ) {
    return false;
  }
  if (candidate.archivedAt !== null || candidate.deletedAt !== null) return false;
  if (candidate.lineage.sideChat === true || candidate.lineage.workflowStep === true) return false;

  const isDirectChild =
    candidate.lineage.parentThreadId === context.dotThreadId ||
    candidate.delegatedFrom?.threadId === context.dotThreadId;

  // Subagents spawned by other workers stay nested inside their own parent thread.
  if (candidate.lineage.relationshipToParent === "subagent" && !isDirectChild) {
    return false;
  }

  if (isDirectChild) return true;
  if (candidate.createdBy === "agent" || candidate.creationSource === "mcp") return true;
  if (isDotWorkGroup(candidate.group, context.dotName)) return true;
  if (context.delegatedThreadIds.has(candidate.id)) return true;
  return false;
}

export function formatWorkerTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed || "Worker";
}

function parseTimestampMs(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function compareLiveWorkers<T extends LiveWorkerCandidate>(
  a: LiveWorker<T>,
  b: LiveWorker<T>,
): number {
  const priorityDelta = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
  if (priorityDelta !== 0) return priorityDelta;
  if (a.startedAtMs !== null && b.startedAtMs !== null && a.startedAtMs !== b.startedAtMs) {
    return a.startedAtMs - b.startedAtMs;
  }
  if (a.startedAtMs !== null && b.startedAtMs === null) return -1;
  if (a.startedAtMs === null && b.startedAtMs !== null) return 1;
  return a.candidate.id.localeCompare(b.candidate.id);
}

export function selectLiveWorkers<T extends LiveWorkerCandidate>(
  candidates: ReadonlyArray<T>,
  context: DotLiveWorkersContext,
): Array<LiveWorker<T>> {
  const workers: Array<LiveWorker<T>> = [];
  for (const candidate of candidates) {
    if (!isDotWorkerCandidate(candidate, context)) continue;
    const state = resolveLiveWorkerState(candidate);
    if (state === null) continue;
    workers.push({
      candidate,
      state,
      title: formatWorkerTitle(candidate.title),
      startedAtMs: parseTimestampMs(candidate.startedAt),
    });
  }
  return workers.toSorted(compareLiveWorkers);
}

export function formatWorkerElapsed(elapsedMs: number): string {
  const seconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
}

export interface ShellLiveWorkerCandidate extends LiveWorkerCandidate {
  readonly shell: EnvironmentThreadShell;
}

export function toLiveWorkerCandidate(shell: EnvironmentThreadShell): ShellLiveWorkerCandidate {
  const holdsCompletion = backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks);
  return {
    shell,
    environmentId: shell.environmentId,
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    createdBy: shell.source.createdBy,
    creationSource: shell.source.creationSource,
    group: shell.group,
    lineage: shell.lineage,
    delegatedFrom: shell.delegatedFrom,
    runtimeStatus: shell.runtime?.status ?? null,
    remoteWorking: shell.remoteWorking,
    blockedOnThreadWait: shell.blockedOnThreadWait,
    holdsCompletion,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
    pendingSubagentRequest: shell.pendingSubagentRequest,
    startedAt:
      resolveThreadWorkingStartedAt(shell) ??
      (holdsCompletion
        ? (shell.latestRun?.startedAt ?? shell.latestRun?.completedAt ?? null)
        : null),
    archivedAt: shell.archivedAt,
    deletedAt: shell.deletedAt,
  };
}
