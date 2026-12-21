// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

import { expandHome, linkCommandOnPath } from "./forkConfig";
import {
  acknowledgeTaskInStore,
  emptyTaskTrackerStore,
  isValidTaskId,
  removeTaskFromStore,
  sanitizeTaskTrackerStore,
  upsertTaskInStore,
  type TaskTrackerStore,
} from "./forkTaskTrackerModel";

const ROUTE_PREFIX = "/__fork/task-tracker";
const MAX_BODY_BYTES = 256 * 1024;
const WATCH_DEBOUNCE_MS = 50;
const HEARTBEAT_MS = 25_000;

const CLI_SOURCE = new URL("./pipTrackCli.mjs", import.meta.url);
const DEFAULT_DOTS_DIR =
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots");
const DEFAULT_CLI_PATH = NodePath.join(DEFAULT_DOTS_DIR, "bin", "pip-track.mjs");

export interface ForkTaskTrackerPluginOptions {
  readonly filePath?: () => string;
  readonly cliPath?: string | null;
  readonly now?: () => string;
}

export function defaultTaskTrackerFilePath(): string {
  const fromEnv = process.env.T3_TASK_TRACKER_PATH?.trim();
  if (fromEnv) return expandHome(fromEnv);
  return NodePath.join(NodeOS.homedir(), ".t3", "task-tracker.json");
}

export async function readTaskTrackerStore(
  filePath: string,
  nowIso = new Date().toISOString(),
): Promise<TaskTrackerStore> {
  try {
    const raw = await NodeFSP.readFile(filePath, "utf8");
    return sanitizeTaskTrackerStore(JSON.parse(raw), nowIso);
  } catch {
    return emptyTaskTrackerStore(nowIso);
  }
}

export async function writeTaskTrackerStore(
  filePath: string,
  store: TaskTrackerStore,
): Promise<void> {
  const dir = NodePath.dirname(filePath);
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  await NodeFSP.writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  await NodeFSP.rename(temp, filePath);
}

export async function installTaskTrackerCli(targetPath = DEFAULT_CLI_PATH): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(targetPath), { recursive: true, mode: 0o700 });
  await NodeFSP.copyFile(CLI_SOURCE, targetPath);
  await NodeFSP.chmod(targetPath, 0o700);
  if (targetPath === DEFAULT_CLI_PATH) await linkCommandOnPath("pip-track", targetPath);
}

function sendJson(response: NodeHttp.ServerResponse, body: unknown, statusCode = 200): void {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

function readJsonBody(request: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = "";
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        request.destroy();
        return;
      }
      raw += chunk.toString("utf8");
    });
    request.on("end", () => {
      try {
        const parsed = JSON.parse(raw || "{}") as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("Expected JSON object"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.on("error", reject);
  });
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return isValidTaskId(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function writeSseChunk(response: NodeHttp.ServerResponse, chunk: string): void {
  if (response.writableEnded || response.destroyed) return;
  response.write(chunk);
  (response as { flush?: () => void }).flush?.();
}

export function forkTaskTrackerPlugin(options: ForkTaskTrackerPluginOptions = {}): Plugin {
  const getFilePath = options.filePath ?? defaultTaskTrackerFilePath;
  const nowIso = options.now ?? (() => new Date().toISOString());

  let writeQueue: Promise<void> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writeQueue.then(work, work);
    writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  return {
    name: "t3code-fork:task-tracker",
    apply: "serve",
    configureServer(server) {
      const isTestMode = Boolean(process.env.VITEST) || server.config?.mode === "test";
      if (isTestMode && !options.filePath && !process.env.T3_TASK_TRACKER_PATH?.trim()) {
        return;
      }

      if (options.cliPath !== null && (!isTestMode || options.cliPath !== undefined)) {
        void installTaskTrackerCli(options.cliPath).catch(() => undefined);
      }

      const clients = new Set<NodeHttp.ServerResponse>();
      let watcher: NodeFS.FSWatcher | null = null;
      let watchDebounce: ReturnType<typeof setTimeout> | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let lastBroadcastJson = "";

      const serializePublicPayload = (store: TaskTrackerStore) =>
        JSON.stringify({ tasks: store.tasks, updatedAt: store.updatedAt });

      const broadcastPayload = (json: string, force = false) => {
        if (!force && json === lastBroadcastJson) return;
        lastBroadcastJson = json;
        const frame = `event: tasks\ndata: ${json}\n\n`;
        for (const client of clients) {
          if (client.writableEnded || client.destroyed) {
            clients.delete(client);
            continue;
          }
          writeSseChunk(client, frame);
        }
      };

      const broadcastFromDisk = () => {
        if (clients.size === 0) return;
        void readTaskTrackerStore(getFilePath(), nowIso())
          .then((store) => broadcastPayload(serializePublicPayload(store)))
          .catch(() => undefined);
      };

      const stopWatching = () => {
        if (watchDebounce !== null) {
          clearTimeout(watchDebounce);
          watchDebounce = null;
        }
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (watcher !== null) {
          watcher.close();
          watcher = null;
        }
      };

      const ensureWatching = () => {
        if (heartbeat === null) {
          heartbeat = setInterval(() => {
            for (const client of clients) {
              if (client.writableEnded || client.destroyed) {
                clients.delete(client);
                continue;
              }
              writeSseChunk(client, ": ping\n\n");
            }
            if (clients.size === 0) stopWatching();
          }, HEARTBEAT_MS);
          heartbeat.unref?.();
        }
        if (watcher !== null) return;
        const filePath = getFilePath();
        const dir = NodePath.dirname(filePath);
        const basename = NodePath.basename(filePath);
        try {
          NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
          // Watch the parent directory so atomic temp-file + rename keeps firing on macOS/Linux.
          watcher = NodeFS.watch(dir, (_eventType, filename) => {
            if (filename && filename !== basename) return;
            if (watchDebounce !== null) clearTimeout(watchDebounce);
            watchDebounce = setTimeout(() => {
              watchDebounce = null;
              broadcastFromDisk();
            }, WATCH_DEBOUNCE_MS);
          });
          watcher.on("error", () => {
            watcher?.close();
            watcher = null;
          });
        } catch {
          watcher = null;
        }
      };

      server.httpServer?.once("close", () => {
        stopWatching();
        for (const client of clients) {
          if (!client.writableEnded) client.end();
        }
        clients.clear();
      });

      server.middlewares.use(ROUTE_PREFIX, (request, response, next) => {
        const parsedUrl = URL.parse(request.url ?? "/", "http://127.0.0.1");
        const pathname = parsedUrl?.pathname ?? "/";

        // GET /__fork/task-tracker
        if (pathname === "/" || pathname === "") {
          if (request.method !== "GET" && request.method !== "HEAD") {
            sendJson(response, { error: "GET only" }, 405);
            return;
          }
          void readTaskTrackerStore(getFilePath(), nowIso())
            .then((store) => sendJson(response, { tasks: store.tasks, updatedAt: store.updatedAt }))
            .catch((error) =>
              sendJson(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                500,
              ),
            );
          return;
        }

        // GET /__fork/task-tracker/events (SSE)
        if (pathname === "/events") {
          if (request.method !== "GET") {
            sendJson(response, { error: "GET only" }, 405);
            return;
          }
          response.statusCode = 200;
          response.setHeader("content-type", "text/event-stream; charset=utf-8");
          response.setHeader("cache-control", "no-store, no-transform");
          response.setHeader("connection", "keep-alive");
          response.setHeader("x-accel-buffering", "no");
          response.flushHeaders?.();
          writeSseChunk(response, "retry: 2000\n\n");

          clients.add(response);
          ensureWatching();

          const cleanup = () => {
            clients.delete(response);
            if (clients.size === 0) stopWatching();
          };
          request.on("close", cleanup);
          response.on("close", cleanup);

          void readTaskTrackerStore(getFilePath(), nowIso())
            .then((store) => {
              const json = serializePublicPayload(store);
              lastBroadcastJson = json;
              writeSseChunk(response, `event: tasks\ndata: ${json}\n\n`);
            })
            .catch(() => undefined);
          return;
        }

        // POST /__fork/task-tracker/upsert
        if (pathname === "/upsert") {
          if (request.method !== "POST") {
            sendJson(response, { error: "POST only" }, 405);
            return;
          }
          if (!request.headers["content-type"]?.startsWith("application/json")) {
            sendJson(response, { error: "JSON body required" }, 415);
            return;
          }
          void (async () => {
            try {
              const body = await readJsonBody(request);
              const result = await serialize(async () => {
                const filePath = getFilePath();
                const current = await readTaskTrackerStore(filePath, nowIso());
                const next = upsertTaskInStore(current, body, nowIso());
                await writeTaskTrackerStore(filePath, next.store);
                return next;
              });
              broadcastPayload(serializePublicPayload(result.store), true);
              sendJson(response, {
                task: result.task,
                tasks: result.store.tasks,
                updatedAt: result.store.updatedAt,
              });
            } catch (error) {
              sendJson(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                400,
              );
            }
          })();
          return;
        }

        // POST /__fork/task-tracker/:id/ack
        const ackMatch = /^\/([^/]+)\/ack$/.exec(pathname);
        if (ackMatch) {
          if (request.method !== "POST") {
            sendJson(response, { error: "POST only" }, 405);
            return;
          }
          const id = decodeSegment(ackMatch[1]!);
          if (!id) {
            sendJson(response, { error: "Invalid task id" }, 400);
            return;
          }
          void (async () => {
            try {
              const result = await serialize(async () => {
                const filePath = getFilePath();
                const current = await readTaskTrackerStore(filePath, nowIso());
                const next = acknowledgeTaskInStore(current, id, nowIso());
                if (!next) return null;
                await writeTaskTrackerStore(filePath, next.store);
                return next;
              });
              if (!result) {
                sendJson(response, { error: `No such task: ${id}` }, 404);
                return;
              }
              broadcastPayload(serializePublicPayload(result.store), true);
              sendJson(response, {
                task: result.task,
                tasks: result.store.tasks,
                updatedAt: result.store.updatedAt,
              });
            } catch (error) {
              sendJson(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                500,
              );
            }
          })();
          return;
        }

        // DELETE /__fork/task-tracker/:id  (plus POST /:id/delete alias)
        const deleteMatch =
          request.method === "DELETE"
            ? /^\/([^/]+)$/.exec(pathname)
            : request.method === "POST"
              ? /^\/([^/]+)\/delete$/.exec(pathname)
              : null;
        if (deleteMatch) {
          const id = decodeSegment(deleteMatch[1]!);
          if (!id) {
            sendJson(response, { error: "Invalid task id" }, 400);
            return;
          }
          void (async () => {
            try {
              const result = await serialize(async () => {
                const filePath = getFilePath();
                const current = await readTaskTrackerStore(filePath, nowIso());
                const next = removeTaskFromStore(current, id, nowIso());
                if (!next.removed) return null;
                await writeTaskTrackerStore(filePath, next.store);
                return next.store;
              });
              if (!result) {
                sendJson(response, { error: `No such task: ${id}` }, 404);
                return;
              }
              broadcastPayload(serializePublicPayload(result), true);
              sendJson(response, {
                ok: true,
                id,
                tasks: result.tasks,
                updatedAt: result.updatedAt,
              });
            } catch (error) {
              sendJson(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                500,
              );
            }
          })();
          return;
        }

        next();
      });
    },
  };
}
