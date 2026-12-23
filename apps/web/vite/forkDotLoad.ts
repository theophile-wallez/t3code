// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Plugin } from "vite-plus";

// Fork-only: the machine's load for Pip's canvas header. The heavy jobs `heavy-guard` guards
// (dev servers, browser test runs) read from the process table, and free memory as
// `mem-watchdog` last measured it. Read-only; dev server only.
const ROUTE = "/__fork/dot-load.json";
/** Pip's rule: at most 2 heavy workers at once (its memory.md under `~/.t3-dots`). */
export const HEAVY_JOB_LIMIT = 2;
const FRESH_MS = 10_000;
const WATCHDOG_STATE = NodePath.join(NodeOS.homedir(), ".cache", "mem-watchdog", "state.json");
/** mem-watchdog ticks every 5 s; an older reading means it isn't running. */
const WATCHDOG_STALE_MS = 60_000;

const run = NodeUtil.promisify(NodeChildProcess.execFile);

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly command: string;
}

export type HeavyJobKind = "next" | "devStack" | "browserTests";

export interface HeavyJob {
  readonly kind: HeavyJobKind;
  readonly pid: number;
}

export interface DotLoad {
  readonly jobs: ReadonlyArray<HeavyJob & { readonly where: string | null }>;
  readonly limit: number;
  /** `null` when mem-watchdog has no fresh reading. */
  readonly memory: { readonly freePct: number; readonly low: boolean } | null;
}

const isNext = (command: string) => {
  const [program, script] = command.split(/\s+/);
  return (
    command.startsWith("next-server") ||
    (NodePath.basename(program ?? "") === "node" && /\/next\/dist\/bin\/next$/.test(script ?? ""))
  );
};
const isDevStack = (command: string) => /\bnode\b.*\bscripts\/dev-runner\.ts\b/.test(command);
const isTestRunner = (command: string) => /\b(vitest|playwright|vp test)\b/.test(command);
/** A headless browser's main process (its helpers carry `--type=`). */
const isHeadlessBrowser = (command: string) =>
  /(chrome-headless-shell|Chromium|Google Chrome for Testing|chrome)\b/i.test(command) &&
  /--headless/.test(command) &&
  !/--type=/.test(command);

/**
 * The heavy jobs in a process table, one per job: the topmost Next process of each dev server,
 * each T3 dev stack except `ownStack` (the one serving this canvas), and each test runner that
 * drives a headless browser.
 */
export function heavyJobs(
  rows: ReadonlyArray<ProcessRow>,
  ownStack: number | null,
): Array<HeavyJob> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const ancestors = function* (pid: number) {
    let current = byPid.get(byPid.get(pid)?.ppid ?? -1);
    const seen = new Set<number>();
    while (current && !seen.has(current.pid)) {
      seen.add(current.pid);
      yield current;
      current = byPid.get(current.ppid);
    }
  };
  const jobs: Array<HeavyJob> = [];
  const runners = new Set<number>();
  for (const row of rows) {
    if (isNext(row.command)) {
      const parentIsNext = byPid.has(row.ppid) && isNext(byPid.get(row.ppid)!.command);
      if (!parentIsNext) jobs.push({ kind: "next", pid: row.pid });
    } else if (isDevStack(row.command) && row.pid !== ownStack) {
      jobs.push({ kind: "devStack", pid: row.pid });
    } else if (isHeadlessBrowser(row.command)) {
      // The outermost runner, so a `vp test` wrapping vitest counts once.
      let runner: ProcessRow | null = null;
      for (const ancestor of ancestors(row.pid))
        if (isTestRunner(ancestor.command)) runner = ancestor;
      if (runner && !runners.has(runner.pid)) {
        runners.add(runner.pid);
        jobs.push({ kind: "browserTests", pid: runner.pid });
      }
    }
  }
  return jobs;
}

async function processRows(): Promise<Array<ProcessRow>> {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,command="], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }] : [];
  });
}

async function workingDirectory(pid: number) {
  try {
    const { stdout } = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      timeout: 3_000,
    });
    const path =
      stdout
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1) ?? null;
    return path?.replace(NodeOS.homedir(), "~") ?? null;
  } catch {
    return null;
  }
}

async function memory(): Promise<DotLoad["memory"]> {
  try {
    const state = JSON.parse(await NodeFSP.readFile(WATCHDOG_STATE, "utf8")) as {
      at?: number;
      free_pct?: number;
      low_memory?: boolean;
    };
    if (typeof state.free_pct !== "number" || typeof state.at !== "number") return null;
    if (Date.now() - state.at * 1000 > WATCHDOG_STALE_MS) return null;
    return { freePct: state.free_pct, low: state.low_memory === true };
  } catch {
    return null;
  }
}

/** The dev stack this server runs in: the dev runner among its own ancestors. */
function ownStackOf(rows: ReadonlyArray<ProcessRow>) {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  let current = byPid.get(process.pid);
  while (current) {
    if (isDevStack(current.command)) return current.pid;
    current = byPid.get(current.ppid);
  }
  return null;
}

async function readLoad(): Promise<DotLoad> {
  const rows = await processRows();
  const jobs = heavyJobs(rows, ownStackOf(rows));
  return {
    jobs: await Promise.all(
      jobs.map(async (job) => ({ ...job, where: await workingDirectory(job.pid) })),
    ),
    limit: HEAVY_JOB_LIMIT,
    memory: await memory(),
  };
}

export function forkDotLoadPlugin(): Plugin {
  let cached: { readonly at: number; readonly load: Promise<DotLoad> } | null = null;
  return {
    name: "t3code-fork-dot-load",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (_request, response) => {
        if (!cached || Date.now() - cached.at > FRESH_MS) {
          cached = { at: Date.now(), load: readLoad() };
        }
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        cached.load
          .then((load) => response.end(JSON.stringify(load)))
          .catch(() => {
            cached = null;
            response.statusCode = 502;
            response.end(JSON.stringify({ error: "Unavailable" }));
          });
      });
    },
  };
}
