// oxlint-disable effecttsgo/node-builtin-import -- unit test for Vite dev-server plugin and CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { describe, expect, it } from "vite-plus/test";
import { createServer } from "vite-plus";

import { forkDesktopActionsPlugin } from "../../../vite/forkDesktopActions";
import {
  forkTaskTrackerPlugin,
  readTaskTrackerStore,
  writeTaskTrackerStore,
} from "../../../vite/forkTaskTracker";
import {
  acknowledgeTaskInStore,
  computeTaskProgress,
  emptyTaskTrackerStore,
  formatTaskCompactCounter,
  isSafeTaskLinkUrl,
  isValidTaskId,
  partitionTrackedTasks,
  pruneAcknowledgedTasks,
  removeTaskFromStore,
  upsertTaskInStore,
} from "../../../vite/forkTaskTrackerModel";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const CLI_PATH = NodePath.resolve(import.meta.dirname, "../../../vite/pipTrackCli.mjs");

async function readSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  bufferRef: { text: string },
): Promise<{ readonly event: string; readonly data: string }> {
  const decoder = new TextDecoder();
  for (;;) {
    const boundary = bufferRef.text.indexOf("\n\n");
    if (boundary !== -1) {
      const block = bufferRef.text.slice(0, boundary);
      bufferRef.text = bufferRef.text.slice(boundary + 2);
      const lines = block.split("\n");
      let event = "message";
      const dataLines: Array<string> = [];
      for (const line of lines) {
        if (line.startsWith(":") || line.startsWith("retry:")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        return { event, data: dataLines.join("\n") };
      }
      continue;
    }
    const next = await reader.read();
    if (next.done) throw new Error("SSE stream closed before event arrived");
    bufferRef.text += decoder.decode(next.value, { stream: true });
  }
}

describe("forkTaskTrackerModel", () => {
  it("validates task ids and link URLs safely", () => {
    expect(isValidTaskId("pr-1234")).toBe(true);
    expect(isValidTaskId("task_1:build@2")).toBe(true);
    expect(isValidTaskId("../escape")).toBe(false);
    expect(isValidTaskId("a/b")).toBe(false);
    expect(isValidTaskId("")).toBe(false);

    expect(isSafeTaskLinkUrl("https://github.com/org/repo/pull/42")).toBe(true);
    expect(isSafeTaskLinkUrl("http://127.0.0.1:3000/preview")).toBe(true);
    expect(isSafeTaskLinkUrl("t3-thread://v2/env-1/thread-1")).toBe(true);
    expect(isSafeTaskLinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeTaskLinkUrl("data:text/html,hi")).toBe(false);
  });

  it("auto-computes progress from steps, appends deduplicated history, and re-opens acknowledged tasks", () => {
    const t0 = "2026-12-15T10:00:00.000Z";
    const t1 = "2026-12-15T10:02:00.000Z";
    const t2 = "2026-12-15T10:05:00.000Z";
    const t3 = "2026-12-15T10:08:00.000Z";

    const initial = emptyTaskTrackerStore(t0);
    const created = upsertTaskInStore(
      initial,
      {
        id: "release-1",
        title: "Ship release",
        state: "running",
        status: "Running unit tests",
        updatedBy: "agent",
        steps: [
          { label: "Fixes", state: "done" },
          { label: "Tests", state: "active", detail: "vitest" },
          { label: "Push", state: "pending" },
          { label: "Preview", state: "pending" },
        ],
        links: [
          { label: "PR #42", url: "https://github.com/org/repo/pull/42" },
          { label: "Bad", url: "javascript:void(0)" },
        ],
      },
      t0,
    );

    expect(created.task.progress).toBe(36); // (1 + 0.45) / 4 = 36.25 -> 36
    expect(created.task.links).toEqual([
      { label: "PR #42", url: "https://github.com/org/repo/pull/42" },
    ]);
    expect(created.task.history).toHaveLength(1);
    expect(formatTaskCompactCounter(created.task)).toBe("1/4");

    // Partial update preserves title & links and deduplicates identical status/state history.
    const sameStatus = upsertTaskInStore(
      created.store,
      { id: "release-1", status: "Running unit tests" },
      t1,
    );
    expect(sameStatus.task.title).toBe("Ship release");
    expect(sameStatus.task.history).toHaveLength(1);

    // Mark done -> progress becomes 100, stays active until acknowledged.
    const finished = upsertTaskInStore(
      sameStatus.store,
      { id: "release-1", state: "done", status: "Ready for review" },
      t2,
    );
    expect(finished.task.progress).toBe(100);
    expect(finished.task.acknowledgedAt).toBeNull();
    expect(finished.task.history).toHaveLength(2);
    expect(formatTaskCompactCounter(finished.task)).toBe("Done");

    // Acknowledge moves it out of active list.
    const acked = acknowledgeTaskInStore(finished.store, "release-1", t2);
    expect(acked?.task.acknowledgedAt).toBe(t2);
    expect(partitionTrackedTasks(acked!.store.tasks).active).toHaveLength(0);
    expect(partitionTrackedTasks(acked!.store.tasks).acknowledged).toHaveLength(1);

    // Re-upserting re-opens the task cleanly.
    const reopened = upsertTaskInStore(
      acked!.store,
      { id: "release-1", state: "running", status: "Addressing review comment" },
      t3,
    );
    expect(reopened.task.acknowledgedAt).toBeNull();
    expect(partitionTrackedTasks(reopened.store.tasks).active).toHaveLength(1);
  });

  it("sorts active tasks by urgency then recency and prunes only stale acknowledged tasks", () => {
    const base = emptyTaskTrackerStore("2026-12-15T10:00:00.000Z");
    let store = base;
    store = upsertTaskInStore(
      store,
      { id: "wait", title: "Wait", state: "waiting", status: "CI" },
      "2026-12-15T10:05:00.000Z",
    ).store;
    store = upsertTaskInStore(
      store,
      { id: "run", title: "Run", state: "running", status: "Build" },
      "2026-12-15T10:04:00.000Z",
    ).store;
    store = upsertTaskInStore(
      store,
      { id: "done", title: "Done", state: "done", status: "Ready" },
      "2026-12-15T10:01:00.000Z",
    ).store;
    store = upsertTaskInStore(
      store,
      { id: "err", title: "Err", state: "error", status: "Failed" },
      "2026-12-15T10:00:00.000Z",
    ).store;
    store = upsertTaskInStore(
      store,
      { id: "blk", title: "Blk", state: "blocked", status: "Needs input" },
      "2026-12-15T10:02:00.000Z",
    ).store;

    const { active } = partitionTrackedTasks(store.tasks);
    expect(active.map((task) => task.id)).toEqual(["err", "blk", "done", "run", "wait"]);

    // Stale acknowledged task gets pruned, while active tasks from 30 days ago stay.
    const staleAcked = acknowledgeTaskInStore(store, "done", "2026-11-01T00:00:00.000Z")!.store;
    const pruned = pruneAcknowledgedTasks(staleAcked.tasks, Date.parse("2026-12-15T12:00:00.000Z"));
    expect(pruned.some((t) => t.id === "done")).toBe(false);
    expect(pruned.some((t) => t.id === "err")).toBe(true);

    expect(computeTaskProgress("running", [], null)).toBeNull();
    expect(removeTaskFromStore(store, "missing").removed).toBe(false);
    expect(removeTaskFromStore(store, "wait").removed).toBe(true);
  });
});

describe("forkTaskTrackerPlugin & pip-track CLI", () => {
  it("serves CRUD + live SSE updates for HTTP writes and external atomic file writes, plus desktop CORS", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-task-tracker-"));
    const trackerFile = NodePath.join(tmpDir, "task-tracker.json");
    const installedCli = NodePath.join(tmpDir, "bin", "pip-track.mjs");

    const server = await createServer({
      configFile: false,
      root: tmpDir,
      logLevel: "silent",
      plugins: [
        forkDesktopActionsPlugin(),
        forkTaskTrackerPlugin({
          filePath: () => trackerFile,
          cliPath: installedCli,
        }),
      ],
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null },
    });

    const sseController = new AbortController();
    try {
      await server.listen();
      const origin = new URL(server.resolvedUrls!.local[0]!).origin;

      // CLI copied with executable mode.
      const stat = await NodeFSP.stat(installedCli);
      expect(stat.mode & 0o100).toBeTruthy();

      // Initial GET is empty.
      const initialResp = await fetch(`${origin}/__fork/task-tracker`);
      expect(initialResp.status).toBe(200);
      expect(((await initialResp.json()) as { tasks: Array<unknown> }).tasks).toEqual([]);

      // Desktop CORS preflight allows DELETE from t3code://app, blocks foreign web origin.
      const preflight = await fetch(`${origin}/__fork/task-tracker/demo`, {
        method: "OPTIONS",
        headers: {
          origin: "t3code://app",
          "access-control-request-method": "DELETE",
          "access-control-request-headers": "x-fork-action",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("t3code://app");
      expect(preflight.headers.get("access-control-allow-methods")).toContain("DELETE");

      const forbiddenDelete = await fetch(`${origin}/__fork/task-tracker/demo`, {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      });
      expect(forbiddenDelete.status).toBe(403);

      // Connect SSE client and verify initial snapshot + live mutations + external file write.
      const sseResp = await fetch(`${origin}/__fork/task-tracker/events`, {
        signal: sseController.signal,
      });
      expect(sseResp.status).toBe(200);
      expect(sseResp.headers.get("content-type")).toContain("text/event-stream");
      const reader = sseResp.body!.getReader();
      const bufferRef = { text: "" };

      const firstEvent = await readSseEvent(reader, bufferRef);
      expect(firstEvent.event).toBe("tasks");
      expect((JSON.parse(firstEvent.data) as { tasks: Array<unknown> }).tasks).toEqual([]);

      // Upsert via HTTP -> triggers instant SSE broadcast.
      const upsertResp = await fetch(`${origin}/__fork/task-tracker/upsert`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
        body: JSON.stringify({
          id: "deploy-1",
          title: "Deploy stack",
          status: "Running checks",
          state: "running",
          steps: [
            { label: "Build", state: "done" },
            { label: "Checks", state: "active" },
          ],
          updatedBy: "agent",
        }),
      });
      expect(upsertResp.status).toBe(200);

      const secondEvent = await readSseEvent(reader, bufferRef);
      const secondPayload = JSON.parse(secondEvent.data) as {
        tasks: Array<{ id: string; state: string; progress: number }>;
      };
      expect(secondPayload.tasks).toHaveLength(1);
      expect(secondPayload.tasks[0]?.id).toBe("deploy-1");
      expect(secondPayload.tasks[0]?.progress).toBe(73);

      // Acknowledge via HTTP -> triggers SSE broadcast.
      const ackResp = await fetch(`${origin}/__fork/task-tracker/deploy-1/ack`, {
        method: "POST",
        headers: { "x-fork-action": "1" },
      });
      expect(ackResp.status).toBe(200);
      const thirdEvent = await readSseEvent(reader, bufferRef);
      const thirdPayload = JSON.parse(thirdEvent.data) as {
        tasks: Array<{ id: string; acknowledgedAt: string | null }>;
      };
      expect(thirdPayload.tasks[0]?.acknowledgedAt).not.toBeNull();

      // External atomic file write (simulating offline fallback or script) -> fs.watch pushes SSE!
      const currentOnDisk = await readTaskTrackerStore(trackerFile);
      const externalUpdate = upsertTaskInStore(currentOnDisk, {
        id: "external-1",
        title: "External script",
        status: "Written directly to disk",
        state: "running",
      });
      await writeTaskTrackerStore(trackerFile, externalUpdate.store);

      const fourthEvent = await readSseEvent(reader, bufferRef);
      const fourthPayload = JSON.parse(fourthEvent.data) as {
        tasks: Array<{ id: string }>;
      };
      expect(fourthPayload.tasks.map((task) => task.id)).toContain("external-1");

      // DELETE via HTTP removes the task.
      const deleteResp = await fetch(`${origin}/__fork/task-tracker/external-1`, {
        method: "DELETE",
        headers: { "x-fork-action": "1" },
      });
      expect(deleteResp.status).toBe(200);
      const fifthEvent = await readSseEvent(reader, bufferRef);
      const fifthPayload = JSON.parse(fifthEvent.data) as { tasks: Array<{ id: string }> };
      expect(fifthPayload.tasks.map((task) => task.id)).not.toContain("external-1");

      // CLI end-to-end against live HTTP server.
      const env = {
        ...process.env,
        T3_TASK_TRACKER_URL: origin,
        T3_TASK_TRACKER_PATH: trackerFile,
      };
      const helpOut = await execFileAsync(process.execPath, [CLI_PATH, "--help"], { env });
      expect(helpOut.stdout).toContain("pip-track start");

      await execFileAsync(
        process.execPath,
        [
          CLI_PATH,
          "start",
          "cli-task",
          "--title",
          "CLI task",
          "--steps",
          "Fixes:done,Tests:active,Push:pending",
          "--status",
          "Running tests",
          "--link",
          "PR=https://github.com/org/repo/pull/99",
          "--by",
          "worker",
        ],
        { env },
      );

      await execFileAsync(
        process.execPath,
        [
          CLI_PATH,
          "update",
          "cli-task",
          "--set-step",
          "Tests=done",
          "--set-step",
          "Push=active:pushing branch",
          "--add-link",
          "Thread=t3-thread://v2/env-1/t-99",
          "--status",
          "Pushing branch",
        ],
        { env },
      );

      const listJson = await execFileAsync(process.execPath, [CLI_PATH, "list", "--json"], { env });
      const listed = JSON.parse(listJson.stdout) as {
        tasks: Array<{
          id: string;
          steps: Array<{ label: string; state: string; detail?: string }>;
          links: Array<{ label: string; url: string }>;
        }>;
      };
      const cliTask = listed.tasks.find((task) => task.id === "cli-task");
      expect(cliTask?.steps).toEqual([
        { label: "Fixes", state: "done" },
        { label: "Tests", state: "done" },
        { label: "Push", state: "active", detail: "pushing branch" },
      ]);
      expect(cliTask?.links).toHaveLength(2);

      await execFileAsync(
        process.execPath,
        [CLI_PATH, "done", "cli-task", "--status", "All checks passed"],
        { env },
      );
      const afterDone = await readTaskTrackerStore(trackerFile);
      const doneTask = afterDone.tasks.find((task) => task.id === "cli-task");
      expect(doneTask?.state).toBe("done");
      expect(doneTask?.progress).toBe(100);
      expect(doneTask?.steps.every((step) => step.state === "done")).toBe(true);

      await execFileAsync(process.execPath, [CLI_PATH, "ack", "cli-task"], { env });
      await execFileAsync(process.execPath, [CLI_PATH, "remove", "cli-task"], { env });
      const afterRemove = await readTaskTrackerStore(trackerFile);
      expect(afterRemove.tasks.some((task) => task.id === "cli-task")).toBe(false);
    } finally {
      sseController.abort();
      await server.close();
      await NodeFSP.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back to direct atomic file writes when the HTTP frontend is offline", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-task-tracker-cli-"));
    const trackerFile = NodePath.join(tmpDir, "task-tracker.json");
    // Grab and close an ephemeral port so the URL is guaranteed unreachable.
    const probe = NodeHttp.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const closedPort = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const env = {
      ...process.env,
      T3_TASK_TRACKER_URL: `http://127.0.0.1:${closedPort}`,
      T3_TASK_TRACKER_PATH: trackerFile,
    };

    try {
      const startRes = await execFileAsync(
        process.execPath,
        [
          CLI_PATH,
          "start",
          "offline-1",
          "--title",
          "Offline job",
          "--steps",
          "Prep:done,Run:active",
          "--status",
          "Working offline",
          "--by",
          "script",
        ],
        { env },
      );
      expect(startRes.stdout).toContain("file fallback");

      await execFileAsync(
        process.execPath,
        [CLI_PATH, "block", "offline-1", "--status", "Waiting on approval"],
        { env },
      );
      let store = await readTaskTrackerStore(trackerFile);
      expect(store.tasks[0]?.state).toBe("blocked");
      expect(store.tasks[0]?.steps[1]?.state).toBe("blocked");

      await execFileAsync(
        process.execPath,
        [CLI_PATH, "done", "offline-1", "--status", "Finished"],
        { env },
      );
      await execFileAsync(process.execPath, [CLI_PATH, "ack", "offline-1"], { env });
      store = await readTaskTrackerStore(trackerFile);
      expect(store.tasks[0]?.acknowledgedAt).not.toBeNull();

      await execFileAsync(process.execPath, [CLI_PATH, "remove", "offline-1"], { env });
      store = await readTaskTrackerStore(trackerFile);
      expect(store.tasks).toEqual([]);
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
