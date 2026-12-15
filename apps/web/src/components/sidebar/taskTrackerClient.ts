import { useEffect } from "react";
import { create } from "zustand";

import { forkDelete, forkPost, resolveForkPostUrl } from "../../forkFeatures/forkPost";
import {
  sanitizeTaskTrackerStore,
  type TaskTrackerStore,
  type TrackedTask,
} from "../../../vite/forkTaskTrackerModel";

const LIST_ENDPOINT = "/__fork/task-tracker";
const EVENTS_ENDPOINT = "/__fork/task-tracker/events";
const FALLBACK_POLL_MS = 15_000;
const INITIAL_RECONNECT_MS = 1_500;
const MAX_RECONNECT_MS = 20_000;

export interface TaskTrackerClientState {
  readonly tasks: ReadonlyArray<TrackedTask>;
  readonly updatedAt: string | null;
  readonly connected: boolean;
  readonly loaded: boolean;
  readonly pendingIds: Readonly<Record<string, boolean>>;
}

export const useTaskTrackerStore = create<TaskTrackerClientState>()(() => ({
  tasks: [],
  updatedAt: null,
  connected: false,
  loaded: false,
  pendingIds: {},
}));

function applyServerPayload(payload: unknown): void {
  const sanitized: TaskTrackerStore = sanitizeTaskTrackerStore(payload);
  useTaskTrackerStore.setState({
    tasks: sanitized.tasks,
    updatedAt: sanitized.updatedAt,
    loaded: true,
  });
}

export async function fetchTaskTrackerSnapshot(): Promise<boolean> {
  try {
    const response = await fetch(LIST_ENDPOINT, { cache: "no-store" });
    if (!response.ok || !response.headers.get("content-type")?.includes("json")) {
      return false;
    }
    const payload = (await response.json()) as unknown;
    applyServerPayload(payload);
    return true;
  } catch {
    return false;
  }
}

function setPendingId(id: string, pending: boolean): void {
  useTaskTrackerStore.setState((state) => {
    if (pending) {
      return { pendingIds: { ...state.pendingIds, [id]: true } };
    }
    const { [id]: _removed, ...rest } = state.pendingIds;
    return { pendingIds: rest };
  });
}

export async function acknowledgeTrackedTask(id: string): Promise<boolean> {
  const previous = useTaskTrackerStore.getState().tasks;
  const nowIso = new Date().toISOString();
  setPendingId(id, true);
  useTaskTrackerStore.setState({
    tasks: previous.map((task) =>
      task.id === id ? { ...task, acknowledgedAt: nowIso, updatedAt: nowIso } : task,
    ),
  });
  try {
    const response = await forkPost(`/__fork/task-tracker/${encodeURIComponent(id)}/ack`, {});
    if (!response.ok) {
      useTaskTrackerStore.setState({ tasks: previous });
      return false;
    }
    const payload = (await response.json().catch(() => null)) as unknown;
    if (payload && typeof payload === "object" && "tasks" in payload) {
      applyServerPayload(payload);
    }
    return true;
  } catch {
    useTaskTrackerStore.setState({ tasks: previous });
    return false;
  } finally {
    setPendingId(id, false);
  }
}

export async function removeTrackedTask(id: string): Promise<boolean> {
  const previous = useTaskTrackerStore.getState().tasks;
  setPendingId(id, true);
  useTaskTrackerStore.setState({
    tasks: previous.filter((task) => task.id !== id),
  });
  try {
    const response = await forkDelete(`/__fork/task-tracker/${encodeURIComponent(id)}`);
    if (!response.ok) {
      useTaskTrackerStore.setState({ tasks: previous });
      return false;
    }
    const payload = (await response.json().catch(() => null)) as unknown;
    if (payload && typeof payload === "object" && "tasks" in payload) {
      applyServerPayload(payload);
    }
    return true;
  } catch {
    useTaskTrackerStore.setState({ tasks: previous });
    return false;
  } finally {
    setPendingId(id, false);
  }
}

export async function acknowledgeAllDoneTasks(tasks: ReadonlyArray<TrackedTask>): Promise<void> {
  const doneIds = tasks
    .filter((task) => task.acknowledgedAt === null && task.state === "done")
    .map((task) => task.id);
  for (const id of doneIds) {
    await acknowledgeTrackedTask(id);
  }
}

// Single shared SSE subscription across any mounted tracker view.
let subscriberCount = 0;
let stopSharedConnection: (() => void) | null = null;

function startSharedTaskTrackerConnection(): () => void {
  let disposed = false;
  let source: EventSource | null = null;
  let reconnectTimer: number | null = null;
  let pollTimer: number | null = null;
  let reconnectDelay = INITIAL_RECONNECT_MS;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const closeSource = () => {
    if (source !== null) {
      source.close();
      source = null;
    }
  };

  const startFallbackPoll = () => {
    if (pollTimer !== null) return;
    pollTimer = window.setInterval(() => {
      if (!disposed && !useTaskTrackerStore.getState().connected) {
        void fetchTaskTrackerSnapshot();
      }
    }, FALLBACK_POLL_MS);
  };

  const scheduleReconnect = () => {
    if (disposed || reconnectTimer !== null) return;
    const wait = reconnectDelay;
    reconnectDelay = Math.min(MAX_RECONNECT_MS, Math.round(reconnectDelay * 1.8));
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, wait);
  };

  const connect = async () => {
    if (disposed) return;
    closeSource();
    if (typeof EventSource === "undefined") {
      startFallbackPoll();
      return;
    }
    const sseUrl = await resolveForkPostUrl(EVENTS_ENDPOINT);
    if (disposed) return;
    try {
      const nextSource = new EventSource(sseUrl);
      source = nextSource;

      nextSource.onopen = () => {
        if (disposed) return;
        reconnectDelay = INITIAL_RECONNECT_MS;
        useTaskTrackerStore.setState({ connected: true });
      };

      const handleTasksEvent = (event: MessageEvent<string>) => {
        if (disposed) return;
        try {
          applyServerPayload(JSON.parse(event.data));
        } catch {
          // Ignore malformed event payloads.
        }
      };

      nextSource.addEventListener("tasks", handleTasksEvent as EventListener);
      nextSource.onmessage = handleTasksEvent;

      nextSource.onerror = () => {
        if (disposed) return;
        useTaskTrackerStore.setState({ connected: false });
        closeSource();
        startFallbackPoll();
        scheduleReconnect();
      };
    } catch {
      useTaskTrackerStore.setState({ connected: false });
      startFallbackPoll();
      scheduleReconnect();
    }
  };

  const onFocusOrOnline = () => {
    if (!disposed && !useTaskTrackerStore.getState().connected) {
      void fetchTaskTrackerSnapshot();
    }
  };

  window.addEventListener("focus", onFocusOrOnline);
  window.addEventListener("online", onFocusOrOnline);

  void fetchTaskTrackerSnapshot();
  void connect();

  return () => {
    disposed = true;
    clearTimers();
    closeSource();
    window.removeEventListener("focus", onFocusOrOnline);
    window.removeEventListener("online", onFocusOrOnline);
    useTaskTrackerStore.setState({ connected: false });
  };
}

export function useLiveTaskTracker(enabled: boolean): TaskTrackerClientState {
  const state = useTaskTrackerStore();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to local task-tracker SSE stream while feature is enabled
  useEffect(() => {
    if (!enabled) return;
    subscriberCount += 1;
    if (subscriberCount === 1) {
      stopSharedConnection = startSharedTaskTrackerConnection();
    }
    return () => {
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0 && stopSharedConnection !== null) {
        stopSharedConnection();
        stopSharedConnection = null;
      }
    };
  }, [enabled]);

  return state;
}
