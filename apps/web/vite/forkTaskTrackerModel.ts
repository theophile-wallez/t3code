// Fork-only: pure data model, validation, persistence transforms, and sorting for the
// sidebar live task tracker. Kept free of Node builtins so Vite middleware, browser UI,
// and tests can all share one source of truth.

export type TaskTrackerState = "running" | "waiting" | "blocked" | "done" | "error";

export type TaskTrackerStepState = "pending" | "active" | "done" | "blocked" | "error";

export interface TaskTrackerStep {
  readonly id?: string | undefined;
  readonly label: string;
  readonly state: TaskTrackerStepState;
  readonly detail?: string | undefined;
}

export interface TaskTrackerLink {
  readonly label: string;
  readonly url: string;
}

export interface TaskTrackerHistoryEntry {
  readonly at: string;
  readonly state: TaskTrackerState;
  readonly status: string;
  readonly updatedBy?: string | undefined;
}

export interface TrackedTask {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly state: TaskTrackerState;
  readonly progress: number | null;
  readonly steps: ReadonlyArray<TaskTrackerStep>;
  readonly links: ReadonlyArray<TaskTrackerLink>;
  readonly updatedBy?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly acknowledgedAt: string | null;
  readonly history: ReadonlyArray<TaskTrackerHistoryEntry>;
}

export interface TaskTrackerStore {
  readonly version: 1;
  readonly updatedAt: string;
  readonly tasks: ReadonlyArray<TrackedTask>;
}

export interface TaskTrackerUpsertInput {
  readonly id: string;
  readonly title?: string | undefined;
  readonly status?: string | undefined;
  readonly state?: TaskTrackerState | undefined;
  readonly progress?: number | null | undefined;
  readonly steps?: ReadonlyArray<TaskTrackerStep> | undefined;
  readonly links?: ReadonlyArray<TaskTrackerLink> | undefined;
  readonly updatedBy?: string | undefined;
  readonly history?: ReadonlyArray<TaskTrackerHistoryEntry> | undefined;
  readonly acknowledgedAt?: string | null | undefined;
}

export const TASK_TRACKER_STATES = new Set<TaskTrackerState>([
  "running",
  "waiting",
  "blocked",
  "done",
  "error",
]);

export const TASK_TRACKER_STEP_STATES = new Set<TaskTrackerStepState>([
  "pending",
  "active",
  "done",
  "blocked",
  "error",
]);

const TASK_ID_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;
const MAX_TITLE_LENGTH = 160;
const MAX_STATUS_LENGTH = 500;
const MAX_UPDATED_BY_LENGTH = 80;
const MAX_STEP_LABEL_LENGTH = 80;
const MAX_STEP_DETAIL_LENGTH = 240;
const MAX_STEPS = 24;
const MAX_LINKS = 12;
const MAX_LINK_LABEL_LENGTH = 80;
const MAX_LINK_URL_LENGTH = 2000;
const MAX_HISTORY_ENTRIES = 20;
const MAX_ACKNOWLEDGED_TASKS = 30;
const ACKNOWLEDGED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function isValidTaskId(value: unknown): value is string {
  return typeof value === "string" && TASK_ID_PATTERN.test(value.trim());
}

export function isSafeTaskLinkUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_LINK_URL_LENGTH) return false;
  if (trimmed.startsWith("t3-thread://")) return !/[\s<>"]/.test(trimmed);
  const parsed = URL.parse(trimmed);
  if (!parsed) return false;
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

function trimString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function parseIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) return fallback;
  return trimmed;
}

export function normalizeTaskState(value: unknown): TaskTrackerState | null {
  if (typeof value !== "string") return null;
  const lowered = value.trim().toLowerCase() as TaskTrackerState;
  return TASK_TRACKER_STATES.has(lowered) ? lowered : null;
}

export function normalizeStepState(value: unknown): TaskTrackerStepState | null {
  if (typeof value !== "string") return null;
  const lowered = value.trim().toLowerCase() as TaskTrackerStepState;
  return TASK_TRACKER_STEP_STATES.has(lowered) ? lowered : null;
}

export function sanitizeSteps(value: unknown): Array<TaskTrackerStep> {
  if (!Array.isArray(value)) return [];
  const out: Array<TaskTrackerStep> = [];
  for (const item of value) {
    if (out.length >= MAX_STEPS) break;
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const label = trimString(record.label, MAX_STEP_LABEL_LENGTH);
    if (!label) continue;
    const state = normalizeStepState(record.state) ?? "pending";
    const id = trimString(record.id, 64);
    const detail = trimString(record.detail, MAX_STEP_DETAIL_LENGTH);
    out.push({
      ...(id ? { id } : {}),
      label,
      state,
      ...(detail ? { detail } : {}),
    });
  }
  return out;
}

export function sanitizeLinks(value: unknown): Array<TaskTrackerLink> {
  if (!Array.isArray(value)) return [];
  const out: Array<TaskTrackerLink> = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= MAX_LINKS) break;
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!isSafeTaskLinkUrl(record.url)) continue;
    const url = record.url.trim();
    if (seen.has(url)) continue;
    seen.add(url);
    const label = trimString(record.label, MAX_LINK_LABEL_LENGTH) ?? url;
    out.push({ label, url });
  }
  return out;
}

export function sanitizeHistory(
  value: unknown,
  fallbackIso: string,
): Array<TaskTrackerHistoryEntry> {
  if (!Array.isArray(value)) return [];
  const out: Array<TaskTrackerHistoryEntry> = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const status = trimString(record.status, MAX_STATUS_LENGTH);
    const state = normalizeTaskState(record.state);
    if (!status && !state) continue;
    const updatedBy = trimString(record.updatedBy, MAX_UPDATED_BY_LENGTH);
    out.push({
      at: parseIsoTimestamp(record.at, fallbackIso),
      state: state ?? "running",
      status: status ?? "",
      ...(updatedBy ? { updatedBy } : {}),
    });
  }
  return out.slice(-MAX_HISTORY_ENTRIES);
}

export function clampProgress(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function computeTaskProgress(
  state: TaskTrackerState,
  steps: ReadonlyArray<TaskTrackerStep>,
  explicitProgress: number | null,
): number | null {
  if (explicitProgress !== null) return clampProgress(explicitProgress);
  if (state === "done") return 100;
  if (steps.length === 0) return null;
  let score = 0;
  for (const step of steps) {
    if (step.state === "done") score += 1;
    else if (step.state === "active") score += 0.45;
    else if (step.state === "blocked" || step.state === "error") score += 0.5;
  }
  return Math.max(0, Math.min(100, Math.round((score / steps.length) * 100)));
}

export function emptyTaskTrackerStore(nowIso = new Date().toISOString()): TaskTrackerStore {
  return {
    version: 1,
    updatedAt: nowIso,
    tasks: [],
  };
}

export function sanitizeTaskTrackerStore(
  raw: unknown,
  nowIso = new Date().toISOString(),
): TaskTrackerStore {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return emptyTaskTrackerStore(nowIso);
  }
  const record = raw as Record<string, unknown>;
  const updatedAt = parseIsoTimestamp(record.updatedAt, nowIso);
  const rawTasks = Array.isArray(record.tasks) ? record.tasks : [];
  const byId = new Map<string, TrackedTask>();
  for (const item of rawTasks) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (!isValidTaskId(entry.id)) continue;
    const id = entry.id.trim();
    const title = trimString(entry.title, MAX_TITLE_LENGTH);
    if (!title) continue;
    const state = normalizeTaskState(entry.state) ?? "running";
    const status = trimString(entry.status, MAX_STATUS_LENGTH) ?? "";
    const steps = sanitizeSteps(entry.steps);
    const links = sanitizeLinks(entry.links);
    const explicitProgress = clampProgress(entry.progress);
    const progress = computeTaskProgress(state, steps, explicitProgress);
    const updatedBy = trimString(entry.updatedBy, MAX_UPDATED_BY_LENGTH);
    const createdAt = parseIsoTimestamp(entry.createdAt, updatedAt);
    const taskUpdatedAt = parseIsoTimestamp(entry.updatedAt, createdAt);
    const acknowledgedAt =
      typeof entry.acknowledgedAt === "string" && !Number.isNaN(Date.parse(entry.acknowledgedAt))
        ? entry.acknowledgedAt.trim()
        : null;
    const history = sanitizeHistory(entry.history, taskUpdatedAt);
    byId.set(id, {
      id,
      title,
      status,
      state,
      progress,
      steps,
      links,
      ...(updatedBy ? { updatedBy } : {}),
      createdAt,
      updatedAt: taskUpdatedAt,
      acknowledgedAt,
      history,
    });
  }
  return {
    version: 1,
    updatedAt,
    tasks: [...byId.values()],
  };
}

export function pruneAcknowledgedTasks(
  tasks: ReadonlyArray<TrackedTask>,
  nowMs: number,
): Array<TrackedTask> {
  const active: Array<TrackedTask> = [];
  const acked: Array<TrackedTask> = [];
  for (const task of tasks) {
    if (task.acknowledgedAt === null) {
      active.push(task);
    } else {
      const ackMs = Date.parse(task.acknowledgedAt);
      if (!Number.isNaN(ackMs) && nowMs - ackMs <= ACKNOWLEDGED_RETENTION_MS) {
        acked.push(task);
      }
    }
  }
  acked.sort(
    (a, b) =>
      Date.parse(b.acknowledgedAt ?? b.updatedAt) - Date.parse(a.acknowledgedAt ?? a.updatedAt),
  );
  return [...active, ...acked.slice(0, MAX_ACKNOWLEDGED_TASKS)];
}

export function upsertTaskInStore(
  store: TaskTrackerStore,
  rawInput: Record<string, unknown>,
  nowIso = new Date().toISOString(),
): { readonly store: TaskTrackerStore; readonly task: TrackedTask } {
  if (!isValidTaskId(rawInput.id)) {
    throw new Error("Invalid or missing task id (allowed: letters, numbers, . _ : @ -)");
  }
  const id = rawInput.id.trim();
  const existing = store.tasks.find((item) => item.id === id) ?? null;

  const hasTitle = "title" in rawInput && rawInput.title !== undefined;
  const title = hasTitle ? trimString(rawInput.title, MAX_TITLE_LENGTH) : existing?.title;
  if (!title) {
    throw new Error("Task title is required");
  }

  const hasState = "state" in rawInput && rawInput.state !== undefined;
  const parsedState = hasState ? normalizeTaskState(rawInput.state) : null;
  if (hasState && parsedState === null) {
    throw new Error("Invalid task state (expected: running, waiting, blocked, done, error)");
  }
  const state: TaskTrackerState = parsedState ?? existing?.state ?? "running";

  const hasStatus = "status" in rawInput && rawInput.status !== undefined;
  const status = hasStatus
    ? (trimString(rawInput.status, MAX_STATUS_LENGTH) ?? "")
    : (existing?.status ?? "");

  const hasSteps = "steps" in rawInput && rawInput.steps !== undefined;
  const steps = hasSteps ? sanitizeSteps(rawInput.steps) : (existing?.steps ?? []);

  const hasLinks = "links" in rawInput && rawInput.links !== undefined;
  const links = hasLinks ? sanitizeLinks(rawInput.links) : (existing?.links ?? []);

  const hasUpdatedBy = "updatedBy" in rawInput && rawInput.updatedBy !== undefined;
  const updatedBy = hasUpdatedBy
    ? trimString(rawInput.updatedBy, MAX_UPDATED_BY_LENGTH)
    : existing?.updatedBy;

  const hasProgress = "progress" in rawInput;
  let explicitProgress: number | null;
  if (hasProgress) {
    explicitProgress = rawInput.progress === null ? null : clampProgress(rawInput.progress);
  } else if (hasSteps) {
    explicitProgress = null;
  } else if (state === "done") {
    explicitProgress = 100;
  } else {
    explicitProgress = existing?.steps.length ? null : (existing?.progress ?? null);
  }
  const progress = computeTaskProgress(state, steps, explicitProgress);

  const hasExplicitAck = "acknowledgedAt" in rawInput;
  const acknowledgedAt = hasExplicitAck
    ? typeof rawInput.acknowledgedAt === "string" &&
      !Number.isNaN(Date.parse(rawInput.acknowledgedAt))
      ? rawInput.acknowledgedAt.trim()
      : null
    : // Any fresh upsert on an acknowledged task re-opens it unless explicitly kept acknowledged.
      null;

  const hasExplicitHistory = Array.isArray(rawInput.history);
  let history: Array<TaskTrackerHistoryEntry> = hasExplicitHistory
    ? sanitizeHistory(rawInput.history, nowIso)
    : [...(existing?.history ?? [])];

  const changedStatusOrState =
    existing === null || existing.status !== status || existing.state !== state;
  const lastEntry = history.at(-1);
  if (
    !hasExplicitHistory &&
    changedStatusOrState &&
    (status.length > 0 || existing !== null) &&
    (!lastEntry || lastEntry.status !== status || lastEntry.state !== state)
  ) {
    history = [
      ...history,
      {
        at: nowIso,
        state,
        status: status || stateLabel(state),
        ...(updatedBy ? { updatedBy } : {}),
      },
    ].slice(-MAX_HISTORY_ENTRIES);
  }

  const task: TrackedTask = {
    id,
    title,
    status,
    state,
    progress,
    steps,
    links,
    ...(updatedBy ? { updatedBy } : {}),
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    acknowledgedAt,
    history,
  };

  const nextTasks = pruneAcknowledgedTasks(
    [...store.tasks.filter((item) => item.id !== id), task],
    Date.parse(nowIso) || Date.now(),
  );

  return {
    task,
    store: {
      version: 1,
      updatedAt: nowIso,
      tasks: nextTasks,
    },
  };
}

export function acknowledgeTaskInStore(
  store: TaskTrackerStore,
  id: string,
  nowIso = new Date().toISOString(),
): { readonly store: TaskTrackerStore; readonly task: TrackedTask } | null {
  const existing = store.tasks.find((item) => item.id === id);
  if (!existing) return null;
  const task: TrackedTask = {
    ...existing,
    acknowledgedAt: nowIso,
    updatedAt: nowIso,
  };
  const nextTasks = pruneAcknowledgedTasks(
    store.tasks.map((item) => (item.id === id ? task : item)),
    Date.parse(nowIso) || Date.now(),
  );
  return {
    task,
    store: {
      version: 1,
      updatedAt: nowIso,
      tasks: nextTasks,
    },
  };
}

export function removeTaskFromStore(
  store: TaskTrackerStore,
  id: string,
  nowIso = new Date().toISOString(),
): { readonly store: TaskTrackerStore; readonly removed: boolean } {
  const remaining = store.tasks.filter((item) => item.id !== id);
  if (remaining.length === store.tasks.length) {
    return { store, removed: false };
  }
  return {
    removed: true,
    store: {
      version: 1,
      updatedAt: nowIso,
      tasks: remaining,
    },
  };
}

const STATE_PRIORITY: Readonly<Record<TaskTrackerState, number>> = {
  error: 0,
  blocked: 1,
  done: 2,
  running: 3,
  waiting: 4,
};

export function stateLabel(state: TaskTrackerState): string {
  switch (state) {
    case "running":
      return "Running";
    case "waiting":
      return "Waiting";
    case "blocked":
      return "Blocked";
    case "done":
      return "Done";
    case "error":
      return "Error";
  }
}

export function sortActiveTasks(tasks: ReadonlyArray<TrackedTask>): Array<TrackedTask> {
  return [...tasks].sort((left, right) => {
    const priorityDiff = STATE_PRIORITY[left.state] - STATE_PRIORITY[right.state];
    if (priorityDiff !== 0) return priorityDiff;
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  });
}

export function partitionTrackedTasks(tasks: ReadonlyArray<TrackedTask>): {
  readonly active: Array<TrackedTask>;
  readonly acknowledged: Array<TrackedTask>;
} {
  const active: Array<TrackedTask> = [];
  const acknowledged: Array<TrackedTask> = [];
  for (const task of tasks) {
    if (task.acknowledgedAt === null) {
      active.push(task);
    } else {
      acknowledged.push(task);
    }
  }
  acknowledged.sort(
    (left, right) =>
      Date.parse(right.acknowledgedAt ?? right.updatedAt) -
      Date.parse(left.acknowledgedAt ?? left.updatedAt),
  );
  return {
    active: sortActiveTasks(active),
    acknowledged,
  };
}

export function formatTaskCompactCounter(task: TrackedTask): string {
  if (task.state === "done") return "Done";
  if (task.state === "error") return "Error";
  if (task.state === "blocked") return "Blocked";
  if (task.steps.length > 0) {
    const doneCount = task.steps.filter((step) => step.state === "done").length;
    return `${doneCount}/${task.steps.length}`;
  }
  if (task.progress !== null) return `${task.progress}%`;
  return task.state === "waiting" ? "Waiting" : "Live";
}

export function formatRelativeTaskTime(isoTimestamp: string, nowMs: number): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return "";
  const deltaSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (deltaSeconds < 15) return "just now";
  if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
