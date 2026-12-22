// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeDns from "node:dns";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

// Fork-only: macOS's resolver (mDNSResponder) can keep a cached "no such host" for GitHub long
// after the DNS server answers again (seen behind Tailscale MagicDNS). Every `gh` and `curl`
// then fails with "Could not resolve host" for as long as the entry lives, half an hour once,
// and the dot's watches and sweeps go blind. Flushing the cache needs no sudo and fixes it.

const HOST = "api.github.com";
const LOG_FILE = NodePath.join(NodeOS.homedir(), ".t3-dots", "github-dns.log");
/** At most one query to the DNS server and one flush a minute, however many reads fail. */
const FLUSH_GAP_MS = 60_000;
const IPV4_LINE = /^(?:\d{1,3}\.){3}\d{1,3}$/m;

/** What `gh`, `curl` and Node print when the system resolver can't find a host. */
const RESOLVE_FAILURE =
  /could not resolve host|no such host|ENOTFOUND|EAI_AGAIN|nodename nor servname|error connecting to api\.github\.com/i;

export function isResolveFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return RESOLVE_FAILURE.test(String(error));
  const { message, stderr, code } = error as {
    message?: unknown;
    stderr?: unknown;
    code?: unknown;
  };
  return [message, stderr, code].some(
    (part) => typeof part === "string" && RESOLVE_FAILURE.test(part),
  );
}

export interface GithubDnsDeps {
  /** Whether the system resolver (what `gh` and `curl` use) finds the host. */
  readonly systemResolves: (host: string) => Promise<boolean>;
  /** Whether the configured DNS server answers when asked directly, past the system cache. */
  readonly serverAnswers: (host: string) => Promise<boolean>;
  /** Drops the system resolver's cache. */
  readonly flush: () => Promise<void>;
  readonly log: (line: string) => Promise<void>;
  readonly now: () => number;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export const defaultGithubDnsDeps: GithubDnsDeps = {
  systemResolves: async (host) => {
    try {
      await NodeDns.promises.lookup(host);
      return true;
    } catch {
      return false;
    }
  },
  // `dig` reads /etc/resolv.conf (100.100.100.100 under Tailscale) and skips mDNSResponder.
  serverAnswers: async (host) => {
    try {
      const { stdout } = await execFile("/usr/bin/dig", ["+short", "+time=2", "+tries=1", host], {
        timeout: 6_000,
      });
      return IPV4_LINE.test(stdout);
    } catch {
      return false;
    }
  },
  flush: async () => {
    await execFile("/usr/bin/dscacheutil", ["-flushcache"], { timeout: 5_000 });
    // Restarting mDNSResponder's cache needs root on most setups; when it doesn't, it helps.
    await execFile("/usr/bin/killall", ["-HUP", "mDNSResponder"], { timeout: 5_000 }).catch(
      () => undefined,
    );
  },
  log: async (line) => {
    console.warn(`[github-dns] ${line}`);
    await NodeFSP.appendFile(LOG_FILE, `${new Date().toISOString()} ${line}\n`).catch(
      () => undefined,
    );
  },
  now: () => Date.now(),
};

export type GithubDnsOutcome = "ok" | "healed" | "still-failing" | "server-down" | "skipped";

/**
 * Checks that the system resolver finds GitHub, and when it doesn't while the DNS server does
 * answer, flushes the system cache. The cheap lookup runs every call; the DNS query and flush at
 * most once a minute. Concurrent callers share a run.
 */
export function makeGithubDnsHealer(deps: GithubDnsDeps = defaultGithubDnsDeps) {
  let running: Promise<GithubDnsOutcome> | null = null;
  let lastFlushCheckAt = Number.NEGATIVE_INFINITY;
  let serverDownLogged = false;

  const check = async (reason: string): Promise<GithubDnsOutcome> => {
    if (await deps.systemResolves(HOST)) {
      serverDownLogged = false;
      return "ok";
    }
    const at = deps.now();
    if (at - lastFlushCheckAt < FLUSH_GAP_MS) return "skipped";
    lastFlushCheckAt = at;
    if (!(await deps.serverAnswers(HOST))) {
      // A real outage (offline, the DNS server down): flushing can't help, so say it once.
      if (!serverDownLogged) {
        serverDownLogged = true;
        await deps.log(
          `${HOST} doesn't resolve and the DNS server doesn't answer either (${reason})`,
        );
      }
      return "server-down";
    }
    serverDownLogged = false;
    await deps.flush();
    const healed = await deps.systemResolves(HOST);
    await deps.log(
      healed
        ? `flushed a stale negative cache entry for ${HOST}; it resolves again (${reason})`
        : `flushed the DNS cache but ${HOST} still doesn't resolve though the DNS server answers (${reason})`,
    );
    return healed ? "healed" : "still-failing";
  };

  return (reason: string): Promise<GithubDnsOutcome> => {
    if (running) return running;
    running = check(reason)
      .catch(async (error: unknown) => {
        await deps.log(`check failed: ${error instanceof Error ? error.message : String(error)}`);
        return "still-failing" as const;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
}

const healer = makeGithubDnsHealer();

/** The shared check: the pump runs it every tick, and failing GitHub reads run it at once. */
export const healGithubDns = (reason: string): Promise<GithubDnsOutcome> =>
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Dev-server plugin outside the Effect runtime.
  NodeOS.platform() === "darwin" ? healer(reason) : Promise.resolve("skipped");

/** Runs a GitHub read; when it fails to resolve GitHub and a flush fixes that, runs it once more. */
export async function withGithubDns<T>(reason: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isResolveFailure(error) || (await healGithubDns(reason)) !== "healed") throw error;
    return read();
  }
}
