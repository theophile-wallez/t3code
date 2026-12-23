import type { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { isForkFeatureOn } from "../../forkFeatures/forkFeatureStore";
import { resolveStorage } from "../../lib/storage";
import { newMessageId } from "../../lib/utils";
import { dotAskId } from "./dotQueue.logic";
import { dotMidRunAsk, type DotAutonomy } from "./dot.logic";

// Fork-only: who the dot is lives on this device; its jobs and home thread live on the server.
export interface DotIdentity {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly hue: string;
  readonly instructions: string;
  /** Fixed at hatch, so a rename keeps what the dot remembers. */
  readonly memory: string;
  /** Absent on dots hatched before autonomy existed: they run as helpers once it's turned on. */
  readonly autonomy?: DotAutonomy;
  readonly heartbeatJobId?: ScheduledTaskId;
  readonly eventsJobId?: ScheduledTaskId;
  /** Last confirmed binding, so the sidebar stays filtered while jobs reconnect. */
  readonly dispatcherThreadId?: ThreadId | null;
  /** The charter the dot was last told about; absent means the first one. */
  readonly charterVersion?: number;
  readonly hatchedAt: number;
}

export interface DotReport {
  readonly runId: string;
  readonly level: "ping" | "fyi" | "quiet" | "chat";
  readonly headline: string;
  readonly at: number;
}

const KEPT_REPORTS = 50;

interface DotStoreState {
  readonly dot: DotIdentity | null;
  /** Reports up to this time count as read. */
  readonly seenAt: number;
  /** Runs completed up to this time were already checked for pings. */
  readonly handledAt: number;
  /** What the dot said lately, newest first, so the sidebar knows without reading the thread. */
  readonly reports: ReadonlyArray<DotReport>;
  /** When the dot last moved into a new home thread. */
  readonly homeSince: number | null;
  readonly hatch: (dot: DotIdentity) => void;
  readonly update: (patch: Partial<Omit<DotIdentity, "environmentId">>) => void;
  readonly release: () => void;
  readonly markSeen: (at: number) => void;
  readonly record: (reports: ReadonlyArray<DotReport>, handledAt: number) => void;
}

export const useDotStore = create<DotStoreState>()(
  persist(
    (set) => ({
      dot: null,
      seenAt: 0,
      handledAt: 0,
      reports: [],
      homeSince: null,
      hatch: (dot) =>
        set({ dot, seenAt: Date.now(), handledAt: Date.now(), reports: [], homeSince: Date.now() }),
      update: (patch) =>
        set((state) =>
          state.dot
            ? {
                dot: { ...state.dot, ...patch },
                ...(patch.threadId && patch.threadId !== state.dot.threadId
                  ? { homeSince: Date.now() }
                  : {}),
              }
            : state,
        ),
      release: () => set({ dot: null, reports: [] }),
      markSeen: (at) => set((state) => (at > state.seenAt ? { seenAt: at } : state)),
      record: (reports, handledAt) =>
        set((state) => {
          const known = new Set(reports.map((report) => report.runId));
          return {
            handledAt: Math.max(state.handledAt, handledAt),
            reports: [...reports, ...state.reports.filter((report) => !known.has(report.runId))]
              .toSorted((a, b) => b.at - a.at)
              .slice(0, KEPT_REPORTS),
          };
        }),
    }),
    {
      name: "t3code:fork:dot:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ dot, seenAt, handledAt, reports, homeSince }) => ({
        dot,
        seenAt,
        handledAt,
        reports,
        homeSince,
      }),
    },
  ),
);

export function isDotThread(environmentId: EnvironmentId, threadId: ThreadId) {
  const dot = useDotStore.getState().dot;
  return dot !== null && dot.environmentId === environmentId && dot.threadId === threadId;
}

export function newInteractiveMessageId(environmentId: EnvironmentId, threadId: ThreadId) {
  const id = newMessageId();
  return isForkFeatureOn("pip") && isDotThread(environmentId, threadId) ? dotAskId(id) : id;
}

/** What I type into the dot's run while it works joins that run, which must still answer me. */
export function interactiveMessageText(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  text: string,
  joinsRun: boolean,
) {
  return joinsRun && isForkFeatureOn("pip") && isDotThread(environmentId, threadId)
    ? dotMidRunAsk(text)
    : text;
}

export function unreadDotReports(reports: ReadonlyArray<DotReport>, seenAt: number) {
  return reports.filter(
    (report) => report.at > seenAt && (report.level === "ping" || report.level === "fyi"),
  );
}
