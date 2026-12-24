// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Plugin } from "vite-plus";

import { DEFAULT_GROUP_CONTEXT_DIR, expandHome, readForkConfig } from "./forkConfig";
import { forkFeatureRuns } from "./forkFeatures";
import {
  GROUP_CONTEXT_INDEX_FILE,
  buildObsidianOpenUrl,
  readGroupContextMeta,
  resolveGroupContextForGroup,
  resolveObsidianVaultName,
  syncGroupContextFolders,
  type GroupContextInput,
} from "./forkGroupContextModel";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const ROUTE_PREFIX = "/__fork/group-context";
const MAX_BODY_BYTES = 512 * 1024;
const SQLITE_TIMEOUT_MS = 2_000;

export interface ForkGroupContextPluginOptions {
  readonly baseDir?: () => string;
  readonly obsidianVaultName?: () => string;
  readonly stateDbPath?: () => string;
  readonly isEnabled?: () => Promise<boolean>;
  readonly openTarget?: (target: string) => Promise<void>;
}

function defaultStateDbPath(): string {
  const fromEnv = process.env.T3CODE_STATE_DB_PATH?.trim();
  if (fromEnv) return expandHome(fromEnv);
  return NodePath.join(NodeOS.homedir(), ".t3", "userdata", "statev2.sqlite");
}

function defaultBaseDir(): string {
  const fromEnv = process.env.T3CODE_GROUP_CONTEXT_DIR?.trim();
  if (fromEnv) return expandHome(fromEnv);
  const configured = readForkConfig().groupContext.baseDir || DEFAULT_GROUP_CONTEXT_DIR;
  return expandHome(configured);
}

function defaultVaultName(): string {
  return readForkConfig().groupContext.obsidianVaultName;
}

async function defaultOpenTarget(target: string): Promise<void> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- dev-server plugin outside Effect runtime; tests inject openTarget.
  const platform = NodeOS.platform();
  if (platform === "darwin") {
    await execFileAsync("open", [target], { timeout: 5_000 });
    return;
  }
  if (platform === "win32") {
    await execFileAsync("cmd", ["/c", "start", "", target], { timeout: 5_000 });
    return;
  }
  await execFileAsync("xdg-open", [target], { timeout: 5_000 });
}

// Bounds the ancestor walk so a malformed lineage cycle can't spin the query.
const MAX_LINEAGE_DEPTH = 8;

function escapeSqliteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export async function lookupThreadGroupFromStateDb(
  dbPath: string,
  threadId: string,
): Promise<GroupContextInput | null> {
  if (!threadId || threadId.length > 256 || /[\0\r\n]/.test(threadId)) return null;
  if (!NodeFS.existsSync(dbPath)) return null;

  const escaped = escapeSqliteString(threadId);
  // Read-only. A delegated subagent has no group of its own, so it takes its nearest grouped
  // ancestor's (`lineage.parentThreadId`). The newest non-settled thread's name wins, so an old
  // settled thread never rolls a renamed group's folder back to an old name.
  const sql = `WITH RECURSIVE chain(depth, gid, gname, parent) AS (
    SELECT 0,
           json_extract(payload_json, '$.group.id'),
           json_extract(payload_json, '$.group.name'),
           json_extract(payload_json, '$.lineage.parentThreadId')
    FROM orchestration_v2_projection_threads
    WHERE thread_id = ${escaped} AND deleted_at IS NULL
    UNION ALL
    SELECT chain.depth + 1,
           json_extract(t.payload_json, '$.group.id'),
           json_extract(t.payload_json, '$.group.name'),
           json_extract(t.payload_json, '$.lineage.parentThreadId')
    FROM orchestration_v2_projection_threads t
    JOIN chain ON t.thread_id = chain.parent
    WHERE chain.gid IS NULL AND chain.depth < ${MAX_LINEAGE_DEPTH} AND t.deleted_at IS NULL
  ),
  target AS (
    SELECT gid, gname FROM chain WHERE gid IS NOT NULL ORDER BY depth LIMIT 1
  )
  SELECT target.gid AS id,
         COALESCE(
           (SELECT json_extract(t2.payload_json, '$.group.name')
            FROM orchestration_v2_projection_threads t2
            WHERE t2.deleted_at IS NULL
              AND t2.archived_at IS NULL
              AND json_extract(t2.payload_json, '$.group.id') = target.gid
            ORDER BY
              CASE WHEN COALESCE(json_extract(t2.payload_json, '$.settledOverride'), '') != 'settled' THEN 0 ELSE 1 END,
              t2.updated_at DESC
            LIMIT 1),
           target.gname
         ) AS name
  FROM target
  WHERE target.gid IS NOT NULL;`;

  try {
    const { stdout } = await execFileAsync(
      "sqlite3",
      ["-readonly", "-cmd", ".timeout 1000", "-json", dbPath, sql],
      { timeout: SQLITE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const rows = JSON.parse(trimmed) as Array<{ id?: unknown; name?: unknown }>;
    const first = rows[0];
    const id = typeof first?.id === "string" ? first.id.trim() : "";
    const name = typeof first?.name === "string" ? first.name.trim() : "";
    return id && name ? { id, name } : null;
  } catch {
    return null;
  }
}

function parseGroupInput(raw: unknown): GroupContextInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!id || !name || id.length > 256 || name.length > 200) return null;
  return { id, name };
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

function requireForkPost(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
): boolean {
  if (request.method !== "POST") {
    sendJson(response, { error: "POST only" }, 405);
    return false;
  }
  if (
    request.headers["x-fork-action"] !== "1" ||
    !request.headers["content-type"]?.startsWith("application/json")
  ) {
    sendJson(response, { error: "JSON POST with x-fork-action only" }, 405);
    return false;
  }
  return true;
}

export function forkGroupContextPlugin(options: ForkGroupContextPluginOptions = {}): Plugin {
  const getBaseDir = options.baseDir ?? defaultBaseDir;
  const getVaultName = options.obsidianVaultName ?? defaultVaultName;
  const getStateDbPath = options.stateDbPath ?? defaultStateDbPath;
  const isEnabled = options.isEnabled ?? (() => forkFeatureRuns("sidebarGroupContext"));
  const openTarget = options.openTarget ?? defaultOpenTarget;

  // Serialize folder/metadata writes so concurrent /sync, /resolve, and /open never race.
  let fsQueue: Promise<void> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = fsQueue.then(work, work);
    fsQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const syncedThreadGroups = new Map<string, GroupContextInput>();
  const syncedGroupNames = new Map<string, string>();

  return {
    name: "t3code-fork:group-context",
    apply: "serve",
    configureServer(server) {
      // Never touch the user's real group context folder when Vitest runs browser tests unless
      // an explicit test baseDir or T3CODE_GROUP_CONTEXT_DIR override is configured.
      if (
        server.config?.mode === "test" &&
        !options.baseDir &&
        !process.env.T3CODE_GROUP_CONTEXT_DIR?.trim()
      ) {
        return;
      }
      server.middlewares.use(ROUTE_PREFIX, (request, response, next) => {
        const parsedUrl = URL.parse(request.url ?? "/", "http://127.0.0.1");
        const pathname = parsedUrl?.pathname ?? "/";

        if (pathname === "/status.json") {
          if (request.method !== "GET" && request.method !== "HEAD") {
            sendJson(response, { error: "GET only" }, 405);
            return;
          }
          void (async () => {
            try {
              const enabled = await isEnabled();
              const baseDir = getBaseDir();
              const vaultName = resolveObsidianVaultName(baseDir, getVaultName());
              const meta = await readGroupContextMeta(baseDir);
              const groups = Object.entries(meta.groups)
                .map(([id, entry]) => {
                  const folderPath = NodePath.join(baseDir, entry.folderName);
                  return {
                    id,
                    name: entry.name,
                    folderName: entry.folderName,
                    folderPath,
                    contextPath: NodePath.join(folderPath, GROUP_CONTEXT_INDEX_FILE),
                    obsidianUrl: buildObsidianOpenUrl(
                      vaultName,
                      `${entry.folderName}/${GROUP_CONTEXT_INDEX_FILE}`,
                    ),
                    updatedAt: entry.updatedAt,
                  };
                })
                .sort((a, b) => a.name.localeCompare(b.name));
              sendJson(response, { enabled, baseDir, vaultName, groups });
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

        if (pathname === "/resolve") {
          if (request.method !== "GET" && request.method !== "HEAD") {
            sendJson(response, { error: "GET only" }, 405);
            return;
          }
          const threadId = parsedUrl?.searchParams.get("threadId")?.trim() ?? "";
          if (!threadId) {
            sendJson(response, { error: "Missing threadId query parameter" }, 400);
            return;
          }
          void (async () => {
            try {
              const enabled = await isEnabled();
              if (!enabled) {
                sendJson(response, { enabled: false, group: null });
                return;
              }
              const dbGroup = await lookupThreadGroupFromStateDb(getStateDbPath(), threadId);
              const rawGroup = dbGroup ?? syncedThreadGroups.get(threadId) ?? null;
              if (!rawGroup) {
                sendJson(response, { enabled: true, group: null });
                return;
              }
              const canonicalName = syncedGroupNames.get(rawGroup.id) ?? rawGroup.name;
              const baseDir = getBaseDir();
              const obsidianVaultName = getVaultName();
              const resolved = await serialize(() =>
                resolveGroupContextForGroup(
                  baseDir,
                  { id: rawGroup.id, name: canonicalName },
                  { obsidianVaultName },
                ),
              );
              sendJson(response, { enabled: true, group: resolved });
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

        if (pathname === "/sync") {
          if (!requireForkPost(request, response)) return;
          void (async () => {
            try {
              const enabled = await isEnabled();
              const baseDir = getBaseDir();
              const vaultName = resolveObsidianVaultName(baseDir, getVaultName());
              if (!enabled) {
                sendJson(response, { enabled: false, baseDir, vaultName, groups: [] });
                return;
              }
              const body = await readJsonBody(request);
              const rawGroups = Array.isArray(body.groups) ? body.groups : [];
              const groups: Array<GroupContextInput> = [];
              for (const item of rawGroups) {
                const parsed = parseGroupInput(item);
                if (parsed) groups.push(parsed);
              }

              if (
                body.threadGroups &&
                typeof body.threadGroups === "object" &&
                !Array.isArray(body.threadGroups)
              ) {
                syncedThreadGroups.clear();
                for (const [threadId, value] of Object.entries(
                  body.threadGroups as Record<string, unknown>,
                )) {
                  const trimmedId = threadId.trim();
                  const parsed = parseGroupInput(value);
                  if (trimmedId && parsed) {
                    syncedThreadGroups.set(trimmedId, parsed);
                  }
                }
              }

              for (const group of groups) {
                syncedGroupNames.set(group.id, group.name);
              }

              const synced = await serialize(() =>
                syncGroupContextFolders(baseDir, groups, { obsidianVaultName: getVaultName() }),
              );
              sendJson(response, { enabled: true, baseDir, vaultName, groups: synced });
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

        if (pathname === "/open" || pathname === "/open-folder") {
          if (!requireForkPost(request, response)) return;
          void (async () => {
            try {
              const enabled = await isEnabled();
              if (!enabled) {
                sendJson(response, { error: "Shared group context is disabled" }, 403);
                return;
              }
              const body = await readJsonBody(request);
              const parsed = parseGroupInput(body);
              if (!parsed) {
                sendJson(response, { error: "Expected group id and name" }, 400);
                return;
              }
              const requestedTarget =
                pathname === "/open-folder"
                  ? "folder"
                  : body.target === "obsidian"
                    ? "obsidian"
                    : "folder";
              const baseDir = getBaseDir();
              const [synced] = await serialize(() =>
                syncGroupContextFolders(baseDir, [parsed], {
                  obsidianVaultName: getVaultName(),
                }),
              );
              if (!synced) {
                sendJson(response, { error: "Could not resolve group folder" }, 400);
                return;
              }
              await openTarget(
                requestedTarget === "obsidian" ? synced.obsidianUrl : synced.folderPath,
              );
              sendJson(response, {
                ok: true,
                target: requestedTarget,
                folderPath: synced.folderPath,
                contextPath: synced.contextPath,
                obsidianUrl: synced.obsidianUrl,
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

        next();
      });
    },
  };
}
