// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import type * as NodeHttp from "node:http";
import * as NodeUtil from "node:util";

import type { Plugin } from "vite-plus";

import { reportIntegration } from "./forkConnectorsGateway";

// Fork-only: live state of the Buildkite builds that chat links to, read with a REST token kept
// server-side (`BUILDKITE_API_TOKEN`, or the macOS keychain item below). Dev server only.
const ROUTE = "/__fork/buildkite-build.json";
const KEYCHAIN_SERVICE = "t3code-fork-buildkite";
const SLUG = /^[\w.-]{1,100}$/;
/** An active build is read at most this often, however many tabs and rows show it. */
const ACTIVE_FRESH_MS = 5_000;
const SETTLED_FRESH_MS = 10 * 60_000;
const TOKEN_FRESH_MS = 10 * 60_000;
const NO_TOKEN_FRESH_MS = 60_000;
// Sets, not records: these are matched against strings from the API, prototype keys included.
const ACTIVE_STATES = new Set(["creating", "scheduled", "running", "failing", "canceling"]);
const UNCOUNTED_JOB_STATES = new Set(["skipped", "broken", "not_run"]);
const DONE_JOB_STATES = new Set(["passed", "failed", "canceled", "timed_out", "expired"]);
const FAILED_JOB_STATES = new Set(["failed", "timed_out", "expired"]);

const run = NodeUtil.promisify(NodeChildProcess.execFile);

export interface BuildkiteBuildSummary {
  readonly state: string;
  readonly url: string;
  readonly createdAt: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly jobs: { readonly total: number; readonly done: number; readonly failed: number };
  readonly firstFailed: { readonly name: string; readonly url: string | null } | null;
}

export type BuildkiteBuildAnswer =
  | BuildkiteBuildSummary
  | { readonly auth: "missing" | "denied" }
  | { readonly missing: true };

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** Buildkite names carry emoji shortcodes (`:jest: Unit`); the chip has no room for them. */
function buildkiteJobName(value: unknown) {
  return (text(value) ?? "")
    .replace(/:[\w+-]+:/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Keeps what the chip shows from a REST build, which can carry hundreds of full jobs. */
export function summarizeBuildkiteBuild(build: Record<string, unknown>): BuildkiteBuildSummary {
  let total = 0;
  let done = 0;
  let failed = 0;
  let firstFailed: BuildkiteBuildSummary["firstFailed"] = null;
  for (const job of Array.isArray(build.jobs) ? build.jobs : []) {
    if (typeof job !== "object" || job === null) continue;
    const { type, state, soft_failed: softFailed } = job as Record<string, unknown>;
    if ((type !== "script" && type !== "trigger") || typeof state !== "string") continue;
    if (UNCOUNTED_JOB_STATES.has(state)) continue;
    total += 1;
    if (DONE_JOB_STATES.has(state)) done += 1;
    if (!FAILED_JOB_STATES.has(state) || softFailed === true) continue;
    failed += 1;
    const record = job as Record<string, unknown>;
    firstFailed ??= {
      name: buildkiteJobName(record.name) || buildkiteJobName(record.step_key) || "Job",
      url: text(record.web_url),
    };
  }
  return {
    state: text(build.state) ?? "unknown",
    url: text(build.web_url) ?? "",
    createdAt: text(build.created_at),
    startedAt: text(build.started_at),
    finishedAt: text(build.finished_at),
    jobs: { total, done, failed },
    firstFailed,
  };
}

export function forkBuildkitePlugin(): Plugin {
  let token: { at: number; fresh: number; value: Promise<string | null> } | null = null;
  const readToken = () => {
    if (token && Date.now() - token.at < token.fresh) return token.value;
    // `security` only exists on macOS; elsewhere it fails and the env var is the only source.
    const value = process.env.BUILDKITE_API_TOKEN?.trim()
      ? Promise.resolve(process.env.BUILDKITE_API_TOKEN.trim())
      : run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
          timeout: 5_000,
        }).then(
          ({ stdout }) => stdout.trim() || null,
          () => null,
        );
    // Without a token, look again soon so a newly added one is picked up.
    const entry = { at: Date.now(), fresh: NO_TOKEN_FRESH_MS, value };
    void value.then((found) => {
      if (found) entry.fresh = TOKEN_FRESH_MS;
    });
    token = entry;
    return value;
  };

  const held = new Map<string, { at: number; fresh: number; answer: Promise<unknown> }>();
  const readBuild = (org: string, pipeline: string, number: string) => {
    const key = `${org}/${pipeline}/${number}`;
    const cached = held.get(key);
    if (cached && Date.now() - cached.at < cached.fresh) return cached.answer;
    const entry = {
      at: Date.now(),
      fresh: ACTIVE_FRESH_MS,
      answer: Promise.resolve<unknown>(null),
    };
    entry.answer = (async (): Promise<BuildkiteBuildAnswer> => {
      const secret = await readToken();
      if (!secret) return { auth: "missing" };
      const response = await fetch(
        `https://api.buildkite.com/v2/organizations/${org}/pipelines/${pipeline}/builds/${number}`,
        { headers: { authorization: `Bearer ${secret}`, accept: "application/json" } },
      );
      if (response.status === 401 || response.status === 403) {
        token = null;
        reportIntegration("Buildkite", `Buildkite answered ${response.status}`);
        return { auth: "denied" };
      }
      if (response.status === 404) return { missing: true };
      if (!response.ok) throw new Error(`Buildkite answered ${response.status}`);
      const summary = summarizeBuildkiteBuild((await response.json()) as Record<string, unknown>);
      reportIntegration("Buildkite", null);
      if (!ACTIVE_STATES.has(summary.state)) entry.fresh = SETTLED_FRESH_MS;
      return summary;
    })();
    // A failed read is retried on the next poll instead of being served from the cache.
    entry.answer.catch((error: unknown) => {
      if (held.get(key) === entry) held.delete(key);
      reportIntegration("Buildkite", error);
    });
    held.set(key, entry);
    return entry.answer;
  };

  return {
    name: "t3code-fork:buildkite",
    apply: "serve",
    configureServer(server) {
      const send = (response: NodeHttp.ServerResponse, body: unknown, code = 200) => {
        response.statusCode = code;
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify(body));
      };
      server.middlewares.use(ROUTE, (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const org = query.get("org") ?? "";
        const pipeline = query.get("pipeline") ?? "";
        const number = query.get("number") ?? "";
        if (!SLUG.test(org) || !SLUG.test(pipeline) || !/^\d{1,12}$/.test(number)) {
          return send(response, { error: "Expected org, pipeline and number" }, 400);
        }
        void readBuild(org, pipeline, number)
          .then((answer) => send(response, answer))
          .catch(() => send(response, { error: "Unavailable" }, 502));
      });
    },
  };
}
