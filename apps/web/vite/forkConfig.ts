// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

// Fork-only: local machine configuration kept outside the repository in ~/.t3-dots/fork-config.json
// so org names, Slack channels, Linear workspace slugs and gateway helpers stay out of git.

export interface ForkReviewChannel {
  readonly id: string;
  readonly name: string;
  readonly pages: number;
}

export interface ForkConfig {
  readonly connectors: {
    readonly gatewayUrl: string;
    readonly headersHelper: string;
  };
  readonly github: {
    readonly orgs: ReadonlyArray<string>;
    readonly ciCheck: string;
    readonly lgtmCheck: string;
    readonly teamAliases: Readonly<Record<string, string>>;
  };
  readonly slack: {
    readonly workspaceUrl: string;
    readonly reviewChannels: ReadonlyArray<ForkReviewChannel>;
  };
  readonly linear: {
    readonly workspaceSlug: string;
    readonly teamKeys: ReadonlyArray<string>;
  };
  readonly groupContext: {
    readonly baseDir: string;
    readonly obsidianVaultName: string;
  };
}

/** Browser-safe subset served on `/__fork/config.json`; gateway paths stay server-side. */
export interface ForkClientConfig {
  readonly connectors: {
    readonly configured: boolean;
  };
  readonly github: ForkConfig["github"];
  readonly slack: ForkConfig["slack"];
  readonly linear: ForkConfig["linear"];
  readonly groupContext: ForkConfig["groupContext"];
}

export const DEFAULT_GROUP_CONTEXT_DIR = "~/Documents/T3 Groups";

export const DEFAULT_FORK_CONFIG: ForkConfig = {
  connectors: {
    gatewayUrl: "",
    headersHelper: "",
  },
  github: {
    orgs: [],
    ciCheck: "",
    lgtmCheck: "",
    teamAliases: {},
  },
  slack: {
    workspaceUrl: "",
    reviewChannels: [],
  },
  linear: {
    workspaceSlug: "",
    teamKeys: [],
  },
  groupContext: {
    baseDir: DEFAULT_GROUP_CONTEXT_DIR,
    obsidianVaultName: "",
  },
};

const ROUTE = "/__fork/config.json";
const DIR = NodePath.join(NodeOS.homedir(), ".t3-dots");
export const FORK_CONFIG_FILE = NodePath.join(DIR, "fork-config.json");

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const cleanUrl = (value: unknown): string => {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\/+$/, "");
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : "";
};

const cleanString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function expandHome(filePath: string): string {
  if (filePath === "~") return NodeOS.homedir();
  return filePath.startsWith("~/") ? NodePath.join(NodeOS.homedir(), filePath.slice(2)) : filePath;
}

/**
 * Puts `~/.local/bin/<name>` on PATH as a symlink to an installed CLI, so agents can run the
 * command its own `--help` prints. Leaves a real file of that name alone.
 */
export async function linkCommandOnPath(name: string, target: string): Promise<void> {
  const binDir = NodePath.join(NodeOS.homedir(), ".local", "bin");
  const link = NodePath.join(binDir, name);
  const existing = await NodeFSP.lstat(link).catch(() => null);
  if (existing && !existing.isSymbolicLink()) return;
  if (existing) {
    if ((await NodeFSP.readlink(link)) === target) return;
    await NodeFSP.unlink(link);
  }
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.symlink(target, link).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}

export function sanitizeForkConfig(raw: unknown): ForkConfig {
  const root = asRecord(raw);
  const connectors = asRecord(root.connectors);
  const github = asRecord(root.github);
  const slack = asRecord(root.slack);
  const linear = asRecord(root.linear);
  const groupContext = asRecord(root.groupContext);

  const orgs = Array.isArray(github.orgs)
    ? [
        ...new Set(
          github.orgs
            .map((entry) => cleanString(entry).toLowerCase())
            .filter((entry) => /^[\w.-]+$/.test(entry)),
        ),
      ]
    : [];

  const rawAliases = asRecord(github.teamAliases);
  const teamAliases: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawAliases)) {
    const slug = key.trim();
    const label = cleanString(value);
    if (slug && label) teamAliases[slug] = label;
  }

  const reviewChannels: Array<ForkReviewChannel> = [];
  if (Array.isArray(slack.reviewChannels)) {
    const seen = new Set<string>();
    for (const entry of slack.reviewChannels) {
      const record = asRecord(entry);
      const id = cleanString(record.id);
      if (!/^[CG][A-Z0-9]+$/i.test(id) || seen.has(id)) continue;
      seen.add(id);
      const name = cleanString(record.name).replace(/^#/, "") || id;
      const pagesRaw = Number(record.pages);
      const pages = Number.isFinite(pagesRaw) ? Math.min(10, Math.max(1, Math.round(pagesRaw))) : 1;
      reviewChannels.push({ id, name, pages });
    }
  }

  const workspaceSlugRaw = cleanString(linear.workspaceSlug);
  const workspaceSlug = /^[\w-]+$/.test(workspaceSlugRaw) ? workspaceSlugRaw : "";

  const teamKeys = Array.isArray(linear.teamKeys)
    ? [
        ...new Set(
          linear.teamKeys
            .map((entry) => cleanString(entry).toUpperCase().replace(/-$/, ""))
            .filter((entry) => /^[A-Z][A-Z0-9]{1,9}$/.test(entry)),
        ),
      ]
    : [];

  const groupContextBaseDirRaw = cleanString(groupContext.baseDir);
  const groupContextBaseDir =
    groupContextBaseDirRaw.length > 0 && !groupContextBaseDirRaw.includes("\0")
      ? groupContextBaseDirRaw
      : DEFAULT_GROUP_CONTEXT_DIR;
  const obsidianVaultName = cleanString(groupContext.obsidianVaultName).replaceAll("\0", "");

  return {
    connectors: {
      gatewayUrl: cleanUrl(connectors.gatewayUrl),
      headersHelper: cleanString(connectors.headersHelper),
    },
    github: {
      orgs,
      ciCheck: cleanString(github.ciCheck),
      lgtmCheck: cleanString(github.lgtmCheck),
      teamAliases,
    },
    slack: {
      workspaceUrl: cleanUrl(slack.workspaceUrl),
      reviewChannels,
    },
    linear: {
      workspaceSlug,
      teamKeys,
    },
    groupContext: {
      baseDir: groupContextBaseDir,
      obsidianVaultName,
    },
  };
}

export function toForkClientConfig(config: ForkConfig): ForkClientConfig {
  return {
    connectors: {
      configured: config.connectors.gatewayUrl.length > 0,
    },
    github: config.github,
    slack: config.slack,
    linear: config.linear,
    groupContext: config.groupContext,
  };
}

let cached: { readonly file: string; readonly stamp: string; readonly config: ForkConfig } | null =
  null;

export function forkConfigStamp(file = FORK_CONFIG_FILE): string {
  try {
    const stat = NodeFS.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "none";
  }
}

export function readForkConfig(file = FORK_CONFIG_FILE): ForkConfig {
  const stamp = forkConfigStamp(file);
  if (stamp === "none") {
    cached = { file, stamp, config: DEFAULT_FORK_CONFIG };
    return DEFAULT_FORK_CONFIG;
  }
  if (cached && cached.file === file && cached.stamp === stamp) return cached.config;
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
    const config = sanitizeForkConfig(parsed);
    cached = { file, stamp, config };
    return config;
  } catch {
    return DEFAULT_FORK_CONFIG;
  }
}

async function writeForkConfig(config: ForkConfig, file = FORK_CONFIG_FILE): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await NodeFSP.rename(temp, file);
  cached = null;
}

export function forkConfigPlugin(): Plugin {
  const send = (response: import("node:http").ServerResponse, body: unknown, code = 200) => {
    response.statusCode = code;
    response.setHeader("content-type", "application/json");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(body));
  };

  return {
    name: "t3code-fork:config",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (request, response) => {
        if (request.method === "GET" || request.method === "HEAD") {
          return send(response, toForkClientConfig(readForkConfig()));
        }
        if (request.method !== "POST") {
          return send(response, { error: "GET or POST only" }, 405);
        }
        // Custom header + JSON content-type force a CORS preflight so other sites can't edit config.
        if (
          request.headers["x-fork-action"] !== "1" ||
          !request.headers["content-type"]?.startsWith("application/json")
        ) {
          return send(response, { error: "JSON POST with x-fork-action only" }, 405);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          void (async () => {
            try {
              const patch = asRecord(JSON.parse(raw || "{}"));
              const current = readForkConfig();
              // Browser requests can update workspace preferences, never shell-executed connector helpers.
              const next = sanitizeForkConfig({
                connectors: current.connectors,
                github: patch.github !== undefined ? patch.github : current.github,
                slack: patch.slack !== undefined ? patch.slack : current.slack,
                linear: patch.linear !== undefined ? patch.linear : current.linear,
                groupContext:
                  patch.groupContext !== undefined ? patch.groupContext : current.groupContext,
              });
              await writeForkConfig(next);
              send(response, toForkClientConfig(next));
            } catch (error) {
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                400,
              );
            }
          })();
        });
      });
    },
  };
}
