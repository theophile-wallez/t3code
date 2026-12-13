import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectDotDelegatedThreadIds,
  DEFAULT_DELEGATION_WINDOW_MS,
  extractThreadIdsFromToolPayload,
  formatWorkerElapsed,
  formatWorkerTitle,
  isDotWorkGroup,
  resolveLiveWorkerState,
  selectLiveWorkers,
  type DotLiveWorkersContext,
  type LiveWorkerCandidate,
} from "./dotLiveWorkers.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const PROJECT_1 = ProjectId.make("proj-1");
const DOT_THREAD = ThreadId.make("thread-dot-home");

function makeCandidate(
  overrides: Partial<Omit<LiveWorkerCandidate, "id">> & { readonly id: string },
): LiveWorkerCandidate {
  return {
    environmentId: ENV_A,
    projectId: PROJECT_1,
    title: "Worker session",
    createdBy: "user",
    creationSource: "web",
    group: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
    },
    delegatedFrom: null,
    runtimeStatus: "running",
    remoteWorking: false,
    blockedOnThreadWait: false,
    holdsCompletion: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    startedAt: "2026-12-13T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
    id: ThreadId.make(overrides.id),
  };
}

function makeContext(overrides: Partial<DotLiveWorkersContext> = {}): DotLiveWorkersContext {
  return {
    dotEnvironmentId: ENV_A,
    dotThreadId: DOT_THREAD,
    dotName: "Pip",
    delegatedThreadIds: new Set<string>(),
    ...overrides,
  };
}

describe("isDotWorkGroup", () => {
  it("matches possessive work group names and slugs for any dot name", () => {
    expect(isDotWorkGroup({ id: "g1", name: "Pip's work" }, "Pip")).toBe(true);
    expect(isDotWorkGroup({ id: "g1", name: "Pip’s work" }, "Pip")).toBe(true);
    expect(isDotWorkGroup({ id: "g1", name: "pip's tasks" }, "Pip")).toBe(true);
    expect(isDotWorkGroup({ id: "pips-work", name: "Active" }, "Pip")).toBe(true);
    expect(isDotWorkGroup({ id: "pip_work", name: "Active" }, "Pip")).toBe(true);
    expect(isDotWorkGroup({ id: "g2", name: "Mochi's work" }, "Mochi")).toBe(true);
  });

  it("ignores unrelated groups", () => {
    expect(isDotWorkGroup(null, "Pip")).toBe(false);
    expect(isDotWorkGroup({ id: "personal", name: "Personal" }, "Pip")).toBe(false);
    expect(isDotWorkGroup({ id: "reviews", name: "PR reviews" }, "Pip")).toBe(false);
    expect(isDotWorkGroup({ id: "g1", name: "Pip's work" }, "Mochi")).toBe(false);
  });
});

describe("extractThreadIdsFromToolPayload & collectDotDelegatedThreadIds", () => {
  const NOW = Date.parse("2026-12-13T12:00:00.000Z");

  it("extracts thread IDs from structured objects, arrays, JSON strings, and thread links", () => {
    const out = new Set<string>();
    extractThreadIdsFromToolPayload({ threadId: "t-direct" }, out);
    extractThreadIdsFromToolPayload(
      JSON.stringify({ threads: [{ threadId: "t-batch-1" }, { threadId: "t-batch-2" }] }),
      out,
    );
    extractThreadIdsFromToolPayload(
      "Sent update to [Train overview](t3-thread://v2/env-a/t-link)",
      out,
    );
    expect([...out].toSorted()).toEqual(["t-batch-1", "t-batch-2", "t-direct", "t-link"]);
  });

  it("collects created, subagent, recent delegated, and recently linked threads while excluding stale user links and the dot itself", () => {
    const ids = collectDotDelegatedThreadIds({
      dotThreadId: DOT_THREAD,
      nowMs: NOW,
      turnItems: [
        { type: "thread_created", targetThreadId: "t-created" },
        {
          type: "subagent",
          childThreadId: "t-sub-local",
          remoteChild: { threadId: "t-sub-remote" },
        },
        {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__t3_thread_send",
          updatedAtMs: NOW - 5 * 60_000,
          input: { threadId: "t-sent-recent" },
        },
        {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__t3_thread_send",
          updatedAtMs: NOW - DEFAULT_DELEGATION_WINDOW_MS - 60_000,
          input: { threadId: "t-sent-stale" },
        },
        {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__t3_thread_launch",
          updatedAtMs: NOW - DEFAULT_DELEGATION_WINDOW_MS * 3,
          output: { threadId: "t-launched-old" },
        },
        {
          type: "user_message",
          senderThreadId: "t-reported-recent",
          updatedAtMs: NOW - 10 * 60_000,
        },
      ],
      messages: [
        {
          role: "assistant",
          text: `Checking [Overview](t3-thread://v2/env-a/t-linked-recent) and [Self](t3-thread://v2/env-a/${DOT_THREAD}).`,
          createdAtMs: NOW - 30 * 60_000,
        },
        {
          role: "assistant",
          text: "Old note [Ancient](t3-thread://v2/env-a/t-linked-stale)",
          createdAtMs: NOW - DEFAULT_DELEGATION_WINDOW_MS - 1_000,
        },
      ],
    });

    expect([...ids].toSorted()).toEqual([
      "t-created",
      "t-launched-old",
      "t-linked-recent",
      "t-reported-recent",
      "t-sent-recent",
      "t-sub-local",
      "t-sub-remote",
    ]);
  });
});

describe("resolveLiveWorkerState", () => {
  it("prioritizes waitingForInput over running and queued", () => {
    expect(
      resolveLiveWorkerState(
        makeCandidate({ id: "t1", runtimeStatus: "running", hasPendingApprovals: true }),
      ),
    ).toBe("waitingForInput");
    expect(
      resolveLiveWorkerState(
        makeCandidate({ id: "t2", runtimeStatus: "idle", hasPendingUserInput: true }),
      ),
    ).toBe("waitingForInput");
    expect(
      resolveLiveWorkerState(
        makeCandidate({
          id: "t3",
          runtimeStatus: "running",
          pendingSubagentRequest: "approval",
        }),
      ),
    ).toBe("waitingForInput");
  });

  it("classifies active, queued, and idle states accurately", () => {
    expect(resolveLiveWorkerState(makeCandidate({ id: "t1", runtimeStatus: "queued" }))).toBe(
      "queued",
    );
    for (const status of ["running", "starting", "preparing", "waiting"] as const) {
      expect(
        resolveLiveWorkerState(makeCandidate({ id: `t-${status}`, runtimeStatus: status })),
      ).toBe("running");
    }
    expect(
      resolveLiveWorkerState(
        makeCandidate({ id: "t-bg", runtimeStatus: "idle", holdsCompletion: true }),
      ),
    ).toBe("running");
    expect(
      resolveLiveWorkerState(
        makeCandidate({ id: "t-remote", runtimeStatus: "idle", remoteWorking: true }),
      ),
    ).toBe("running");
    for (const status of ["idle", "completed", "failed", "interrupted", "cancelled"] as const) {
      expect(
        resolveLiveWorkerState(makeCandidate({ id: `t-${status}`, runtimeStatus: status })),
      ).toBeNull();
    }
  });
});

describe("selectLiveWorkers", () => {
  it("includes agent, mcp, work-group, direct child, and delegated user threads across environments", () => {
    const context = makeContext({
      delegatedThreadIds: new Set(["t-delegated-user"]),
    });
    const candidates: Array<LiveWorkerCandidate> = [
      makeCandidate({
        id: DOT_THREAD,
        title: "Pip home",
        createdBy: "agent",
        creationSource: "mcp",
      }),
      makeCandidate({
        id: "t-agent",
        title: "Build strip",
        createdBy: "agent",
        startedAt: "2026-12-13T10:02:00.000Z",
      }),
      makeCandidate({
        id: "t-mcp",
        environmentId: ENV_B,
        title: "Remote check",
        creationSource: "mcp",
        startedAt: "2026-12-13T10:01:00.000Z",
      }),
      makeCandidate({
        id: "t-group",
        title: "Grouped work",
        group: { id: "g-work", name: "Pip's work" },
        startedAt: "2026-12-13T10:03:00.000Z",
      }),
      makeCandidate({
        id: "t-delegated-user",
        title: "Stacked PR Train Progress Overview",
        createdBy: "user",
        creationSource: "web",
        startedAt: "2026-12-13T10:00:00.000Z",
      }),
      makeCandidate({
        id: "t-direct-subagent",
        title: "Direct child",
        lineage: { parentThreadId: DOT_THREAD, relationshipToParent: "subagent" },
        startedAt: "2026-12-13T10:04:00.000Z",
      }),
      makeCandidate({
        id: "t-nested-subagent",
        title: "Subagent of another worker",
        createdBy: "agent",
        lineage: { parentThreadId: ThreadId.make("t-agent"), relationshipToParent: "subagent" },
      }),
      makeCandidate({
        id: "t-side-chat",
        title: "Side chat",
        createdBy: "agent",
        lineage: { parentThreadId: DOT_THREAD, relationshipToParent: null, sideChat: true },
      }),
      makeCandidate({
        id: "t-unrelated-user",
        title: "Manual user chat",
        createdBy: "user",
        creationSource: "web",
      }),
      makeCandidate({
        id: "t-archived",
        title: "Archived worker",
        createdBy: "agent",
        archivedAt: "2026-12-13T10:05:00.000Z",
      }),
      makeCandidate({
        id: "t-idle",
        title: "Finished worker",
        createdBy: "agent",
        runtimeStatus: "completed",
      }),
    ];

    const workers = selectLiveWorkers(candidates, context);
    expect(workers.map((worker) => worker.candidate.id)).toEqual([
      "t-delegated-user",
      "t-mcp",
      "t-agent",
      "t-group",
      "t-direct-subagent",
    ]);
  });

  it("sorts waitingForInput first, then running (oldest first), then queued", () => {
    const context = makeContext();
    const workers = selectLiveWorkers(
      [
        makeCandidate({
          id: "t-queued",
          createdBy: "agent",
          runtimeStatus: "queued",
          startedAt: "2026-12-13T09:50:00.000Z",
        }),
        makeCandidate({
          id: "t-running-new",
          createdBy: "agent",
          runtimeStatus: "running",
          startedAt: "2026-12-13T10:05:00.000Z",
        }),
        makeCandidate({
          id: "t-running-null",
          createdBy: "agent",
          runtimeStatus: "starting",
          startedAt: null,
        }),
        makeCandidate({
          id: "t-running-old",
          createdBy: "agent",
          runtimeStatus: "running",
          startedAt: "2026-12-13T10:00:00.000Z",
        }),
        makeCandidate({
          id: "t-input",
          createdBy: "agent",
          runtimeStatus: "running",
          hasPendingUserInput: true,
          startedAt: "2026-12-13T10:09:00.000Z",
        }),
      ],
      context,
    );

    expect(workers.map((worker) => [worker.candidate.id, worker.state])).toEqual([
      ["t-input", "waitingForInput"],
      ["t-running-old", "running"],
      ["t-running-new", "running"],
      ["t-running-null", "running"],
      ["t-queued", "queued"],
    ]);
  });
});

describe("formatWorkerElapsed & formatWorkerTitle", () => {
  it("formats seconds, minutes, and hours concisely", () => {
    expect(formatWorkerElapsed(-5_000)).toBe("0s");
    expect(formatWorkerElapsed(Number.NaN)).toBe("0s");
    expect(formatWorkerElapsed(0)).toBe("0s");
    expect(formatWorkerElapsed(45_900)).toBe("45s");
    expect(formatWorkerElapsed(60_000)).toBe("1m");
    expect(formatWorkerElapsed(2 * 60_000 + 30_000)).toBe("2m");
    expect(formatWorkerElapsed(60 * 60_000)).toBe("1h");
    expect(formatWorkerElapsed(65 * 60_000)).toBe("1h 5m");
  });

  it("trims titles and falls back cleanly on blank input", () => {
    expect(formatWorkerTitle("  Refactor router  ")).toBe("Refactor router");
    expect(formatWorkerTitle("   ")).toBe("Worker");
  });
});
