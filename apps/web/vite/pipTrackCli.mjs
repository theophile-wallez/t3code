#!/usr/bin/env node
// Fork-only: zero-dependency CLI for the Sidebar Live Task Tracker.
// Installed automatically to ~/.t3-dots/bin/pip-track.mjs by the Vite dev server.
// Calls http://127.0.0.1:5733/__fork/task-tracker/* and falls back to atomic writes
// on ~/.t3/task-tracker.json if the frontend dev server is restarting or offline.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DEFAULT_BASE_URL = (process.env.T3_TASK_TRACKER_URL || "http://127.0.0.1:5733").replace(
  /\/+$/,
  "",
);
const DEFAULT_FILE_PATH = expandHome(
  process.env.T3_TASK_TRACKER_PATH?.trim() ||
    NodePath.join(NodeOS.homedir(), ".t3", "task-tracker.json"),
);
const HTTP_TIMEOUT_MS = 1_500;
const VALID_STATES = new Set(["running", "waiting", "blocked", "done", "error"]);
const VALID_STEP_STATES = new Set(["pending", "active", "done", "blocked", "error"]);
const TASK_ID_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;
const MAX_HISTORY = 20;

const USAGE = `pip-track: update the T3 Code sidebar live task tracker.

Usage:
  pip-track start <id> --title "<title>" [options]
  pip-track upsert <id> --title "<title>" [options]
  pip-track update <id> [options]
  pip-track done <id> [--status "<summary>"] [--link "Label=URL"]... [--by "<who>"] [--keep-steps]
  pip-track fail <id> [--status "<reason>"] [--by "<who>"]
  pip-track block <id> [--status "<reason>"] [--by "<who>"]
  pip-track ack <id>
  pip-track remove <id>
  pip-track list [--all] [--json]

Options:
  --title <text>              Task title (required on start)
  --status <text>             Latest status / advancement line
  --state <state>             running | waiting | blocked | done | error
  --progress <0-100>          Explicit percentage (otherwise auto-computed from steps)
  --steps <spec>              Comma-separated steps: "Fixes:done,Tests:active,Push:pending"
  --steps-json <json>         JSON array of { id?, label, state, detail? }
  --step <spec>               Add a step (repeatable): "Label:state[:detail]"
  --set-step <spec>           Update one existing step in place (repeatable): "Label=state[:detail]"
  --link <spec>               Set links (repeatable): "Label=URL" or bare URL
  --add-link <spec>           Append/update a link without replacing existing ones
  --by <name>                 Who updated this task (e.g. "agent", "ci-script")
  --url <base-url>            Override frontend URL (env: T3_TASK_TRACKER_URL)
  --file <path>               Override JSON file fallback (env: T3_TASK_TRACKER_PATH)
  --json                      Print JSON output

Examples:
  pip-track start pr-123 --title "Fix auth flow" --steps "Fixes:done,Tests:active,Push:pending" \\
    --status "Running unit tests" --link "PR=https://github.com/org/repo/pull/123" --by "agent"
  pip-track update pr-123 --set-step "Tests=done" --set-step "Push=active" --status "Pushing branch"
  pip-track done pr-123 --status "All checks green and ready to review" --by "agent"`;

function expandHome(input) {
  if (input === "~") return NodeOS.homedir();
  if (input.startsWith("~/")) return NodePath.join(NodeOS.homedir(), input.slice(2));
  return input;
}

function fail(message) {
  console.error(`pip-track: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const positionals = [];
  const options = new Map();
  const flags = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      flags.add("help");
      continue;
    }
    if (token === "--all" || token === "--json" || token === "--keep-steps") {
      flags.add(token.slice(2));
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      let key;
      let value;
      if (eq !== -1) {
        key = token.slice(2, eq);
        value = token.slice(eq + 1);
      } else {
        key = token.slice(2);
        value = argv[i + 1];
        if (value === undefined) fail(`--${key} requires a value`);
        i += 1;
      }
      const list = options.get(key) ?? [];
      list.push(value);
      options.set(key, list);
      continue;
    }
    positionals.push(token);
  }
  return { positionals, options, flags };
}

function lastOption(options, ...names) {
  for (const name of names) {
    const values = options.get(name);
    if (values && values.length > 0) return values[values.length - 1];
  }
  return undefined;
}

function allOptions(options, ...names) {
  const out = [];
  for (const name of names) {
    const values = options.get(name);
    if (values) out.push(...values);
  }
  return out;
}

function parseStepToken(raw) {
  const trimmed = raw.trim();
  if (!trimmed) fail("Empty step specification");
  const firstColon = trimmed.indexOf(":");
  if (firstColon === -1) {
    return { label: trimmed, state: "pending" };
  }
  const label = trimmed.slice(0, firstColon).trim();
  const rest = trimmed.slice(firstColon + 1);
  const secondColon = rest.indexOf(":");
  const stateRaw = (secondColon === -1 ? rest : rest.slice(0, secondColon)).trim().toLowerCase();
  const detail = secondColon === -1 ? undefined : rest.slice(secondColon + 1).trim();
  if (!label) fail(`Missing step label in "${raw}"`);
  if (!VALID_STEP_STATES.has(stateRaw)) {
    fail(
      `Invalid step state "${stateRaw}" in "${raw}" (expected: pending|active|done|blocked|error)`,
    );
  }
  return { label, state: stateRaw, ...(detail ? { detail } : {}) };
}

function parseSetStepToken(raw) {
  const eq = raw.indexOf("=");
  if (eq === -1) fail(`--set-step expects "Label=state[:detail]", got "${raw}"`);
  const target = raw.slice(0, eq).trim();
  const rest = raw.slice(eq + 1);
  const colon = rest.indexOf(":");
  const state = (colon === -1 ? rest : rest.slice(0, colon)).trim().toLowerCase();
  const detail = colon === -1 ? undefined : rest.slice(colon + 1).trim();
  if (!target) fail(`Missing step label in "${raw}"`);
  if (!VALID_STEP_STATES.has(state)) {
    fail(`Invalid step state "${state}" in "${raw}"`);
  }
  return { target, state, detail };
}

function parseLinkToken(raw) {
  const trimmed = raw.trim();
  if (!trimmed) fail("Empty link specification");
  const eq = trimmed.indexOf("=");
  if (eq > 0 && !trimmed.slice(0, eq).includes("://")) {
    const label = trimmed.slice(0, eq).trim();
    const url = trimmed.slice(eq + 1).trim();
    if (!url) fail(`Missing URL in --link "${raw}"`);
    return { label: label || url, url };
  }
  return { label: trimmed, url: trimmed };
}

function computeProgress(state, steps, explicit) {
  if (typeof explicit === "number" && Number.isFinite(explicit)) {
    return Math.max(0, Math.min(100, Math.round(explicit)));
  }
  if (state === "done") return 100;
  if (!Array.isArray(steps) || steps.length === 0) return null;
  let score = 0;
  for (const step of steps) {
    if (step.state === "done") score += 1;
    else if (step.state === "active") score += 0.45;
    else if (step.state === "blocked" || step.state === "error") score += 0.5;
  }
  return Math.max(0, Math.min(100, Math.round((score / steps.length) * 100)));
}

function readLocalStore(filePath) {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.tasks)) {
      return {
        version: 1,
        updatedAt:
          typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        tasks: parsed.tasks,
      };
    }
  } catch {
    // missing or unreadable -> empty
  }
  return { version: 1, updatedAt: new Date().toISOString(), tasks: [] };
}

function writeLocalStore(filePath, store) {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(tmp, filePath);
}

async function httpRequest(baseUrl, method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const headers = { "x-fork-action": "1" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    return { reachable: true, ok: response.ok, status: response.status, json };
  } catch {
    return { reachable: false, ok: false, status: 0, json: null };
  } finally {
    clearTimeout(timer);
  }
}

async function loadExistingStore(baseUrl, filePath) {
  const res = await httpRequest(baseUrl, "GET", "/__fork/task-tracker");
  if (res.reachable && res.ok && res.json && Array.isArray(res.json.tasks)) {
    return { tasks: res.json.tasks, updatedAt: res.json.updatedAt };
  }
  return readLocalStore(filePath);
}

function upsertLocally(filePath, payload) {
  const now = new Date().toISOString();
  const store = readLocalStore(filePath);
  const existing = store.tasks.find((item) => item.id === payload.id) ?? null;
  const title = payload.title ?? existing?.title;
  if (!title) fail("Task title is required when creating a new task");
  const state = payload.state ?? existing?.state ?? "running";
  const status = payload.status !== undefined ? payload.status : (existing?.status ?? "");
  const steps = payload.steps !== undefined ? payload.steps : (existing?.steps ?? []);
  const links = payload.links !== undefined ? payload.links : (existing?.links ?? []);
  const updatedBy = payload.updatedBy !== undefined ? payload.updatedBy : existing?.updatedBy;
  const progress = computeProgress(
    state,
    steps,
    payload.progress !== undefined
      ? payload.progress
      : payload.steps !== undefined
        ? null
        : existing?.steps?.length
          ? null
          : (existing?.progress ?? null),
  );
  const history = Array.isArray(existing?.history) ? [...existing.history] : [];
  const last = history[history.length - 1];
  if (
    (!existing || existing.status !== status || existing.state !== state) &&
    (status || existing) &&
    (!last || last.status !== status || last.state !== state)
  ) {
    history.push({
      at: now,
      state,
      status: status || state,
      ...(updatedBy ? { updatedBy } : {}),
    });
  }
  const task = {
    id: payload.id,
    title,
    status,
    state,
    progress,
    steps,
    links,
    ...(updatedBy ? { updatedBy } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    acknowledgedAt: null,
    history: history.slice(-MAX_HISTORY),
  };
  const next = {
    version: 1,
    updatedAt: now,
    tasks: [...store.tasks.filter((item) => item.id !== payload.id), task],
  };
  writeLocalStore(filePath, next);
  return { task, tasks: next.tasks, updatedAt: now };
}

function applySetSteps(existingSteps, patches) {
  const next = existingSteps.map((step) => ({ ...step }));
  for (const patch of patches) {
    const idx = next.findIndex(
      (step) =>
        (step.id && step.id.toLowerCase() === patch.target.toLowerCase()) ||
        step.label.toLowerCase() === patch.target.toLowerCase(),
    );
    if (idx !== -1) {
      next[idx] = {
        ...next[idx],
        state: patch.state,
        ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
      };
    } else {
      next.push({
        label: patch.target,
        state: patch.state,
        ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
      });
    }
  }
  return next;
}

function mergeLinks(existingLinks, additions) {
  const byUrl = new Map(existingLinks.map((link) => [link.url, link]));
  for (const link of additions) {
    byUrl.set(link.url, link);
  }
  return [...byUrl.values()];
}

function formatTaskLine(task) {
  const ack = task.acknowledgedAt ? " [acked]" : "";
  const progress =
    task.steps && task.steps.length > 0
      ? `${task.steps.filter((s) => s.state === "done").length}/${task.steps.length}`
      : task.progress !== null && task.progress !== undefined
        ? `${task.progress}%`
        : "-";
  const status = task.status ? ` — ${task.status}` : "";
  return `${task.id}  [${task.state}${ack}] (${progress})  ${task.title}${status}`;
}

async function main() {
  const { positionals, options, flags } = parseArgs(process.argv.slice(2));
  const command = positionals[0];
  if (flags.has("help") || !command || command === "help") {
    console.log(USAGE);
    return;
  }

  const baseUrl = (lastOption(options, "url") || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const filePath = expandHome(lastOption(options, "file") || DEFAULT_FILE_PATH);
  const asJson = flags.has("json");

  if (command === "list") {
    const store = await loadExistingStore(baseUrl, filePath);
    const items = flags.has("all")
      ? store.tasks
      : store.tasks.filter((task) => !task.acknowledgedAt);
    if (asJson) {
      console.log(JSON.stringify({ tasks: items, updatedAt: store.updatedAt }, null, 2));
      return;
    }
    if (items.length === 0) {
      console.log(flags.has("all") ? "No tracked tasks." : "No active tracked tasks.");
      return;
    }
    console.log(items.map(formatTaskLine).join("\n"));
    return;
  }

  const id = positionals[1]?.trim();
  if (!id || !TASK_ID_PATTERN.test(id)) {
    fail("Pass a valid task <id> (letters, numbers, . _ : @ -)");
  }

  if (command === "ack") {
    const res = await httpRequest(
      baseUrl,
      "POST",
      `/__fork/task-tracker/${encodeURIComponent(id)}/ack`,
      {},
    );
    if (res.reachable) {
      if (!res.ok) fail(res.json?.error || `HTTP ${res.status}`);
      console.log(asJson ? JSON.stringify(res.json.task, null, 2) : `Acknowledged ${id}.`);
      return;
    }
    const store = readLocalStore(filePath);
    const existing = store.tasks.find((item) => item.id === id);
    if (!existing) fail(`No such task: ${id}`);
    const now = new Date().toISOString();
    const task = { ...existing, acknowledgedAt: now, updatedAt: now };
    writeLocalStore(filePath, {
      version: 1,
      updatedAt: now,
      tasks: store.tasks.map((item) => (item.id === id ? task : item)),
    });
    console.log(asJson ? JSON.stringify(task, null, 2) : `Acknowledged ${id} (file fallback).`);
    return;
  }

  if (command === "remove" || command === "rm" || command === "delete") {
    const res = await httpRequest(
      baseUrl,
      "DELETE",
      `/__fork/task-tracker/${encodeURIComponent(id)}`,
    );
    if (res.reachable) {
      if (!res.ok) fail(res.json?.error || `HTTP ${res.status}`);
      console.log(asJson ? JSON.stringify(res.json, null, 2) : `Removed ${id}.`);
      return;
    }
    const store = readLocalStore(filePath);
    const remaining = store.tasks.filter((item) => item.id !== id);
    if (remaining.length === store.tasks.length) fail(`No such task: ${id}`);
    writeLocalStore(filePath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      tasks: remaining,
    });
    console.log(
      asJson ? JSON.stringify({ ok: true, id }, null, 2) : `Removed ${id} (file fallback).`,
    );
    return;
  }

  if (!["start", "upsert", "update", "done", "fail", "block"].includes(command)) {
    fail(`Unknown command "${command}". Run pip-track --help.`);
  }

  const title = lastOption(options, "title");
  const status = lastOption(options, "status");
  const stateOpt = lastOption(options, "state");
  const progressOpt = lastOption(options, "progress");
  const updatedBy = lastOption(options, "by", "updated-by");
  const stepsCsv = lastOption(options, "steps");
  const stepsJson = lastOption(options, "steps-json");
  const stepTokens = allOptions(options, "step");
  const setStepTokens = allOptions(options, "set-step");
  const linkTokens = allOptions(options, "link");
  const addLinkTokens = allOptions(options, "add-link");

  if (stateOpt !== undefined && !VALID_STATES.has(stateOpt.toLowerCase())) {
    fail(`Invalid --state "${stateOpt}" (expected: running|waiting|blocked|done|error)`);
  }

  let state = stateOpt ? stateOpt.toLowerCase() : undefined;
  if (command === "done") state = "done";
  else if (command === "fail") state = "error";
  else if (command === "block") state = "blocked";
  else if (command === "start" && !state) state = "running";

  let progress;
  if (progressOpt !== undefined) {
    const parsed = Number(progressOpt);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      fail(`Invalid --progress "${progressOpt}" (expected 0-100)`);
    }
    progress = parsed;
  } else if (command === "done") {
    progress = 100;
  }

  let steps;
  if (stepsJson !== undefined) {
    try {
      const parsed = JSON.parse(stepsJson);
      if (!Array.isArray(parsed)) fail("--steps-json must be a JSON array");
      steps = parsed;
    } catch (error) {
      fail(`Invalid --steps-json: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (stepsCsv !== undefined || stepTokens.length > 0) {
    steps = [...(stepsCsv ? stepsCsv.split(",").filter((s) => s.trim()) : []), ...stepTokens].map(
      parseStepToken,
    );
  }

  let links;
  if (linkTokens.length > 0) {
    links = linkTokens.map(parseLinkToken);
  }

  const needsExisting =
    setStepTokens.length > 0 ||
    addLinkTokens.length > 0 ||
    ((command === "done" || command === "fail" || command === "block") &&
      steps === undefined &&
      !flags.has("keep-steps"));

  let existing = null;
  if (needsExisting) {
    const current = await loadExistingStore(baseUrl, filePath);
    existing = current.tasks.find((item) => item.id === id) ?? null;
  }

  if (setStepTokens.length > 0) {
    const baseSteps = steps ?? existing?.steps ?? [];
    steps = applySetSteps(baseSteps, setStepTokens.map(parseSetStepToken));
  } else if (
    (command === "done" || command === "fail" || command === "block") &&
    steps === undefined &&
    !flags.has("keep-steps") &&
    existing?.steps?.length
  ) {
    if (command === "done") {
      steps = existing.steps.map((step) => ({ ...step, state: "done" }));
    } else {
      const targetState = command === "fail" ? "error" : "blocked";
      let marked = false;
      steps = existing.steps.map((step) => {
        if (!marked && step.state === "active") {
          marked = true;
          return { ...step, state: targetState };
        }
        return step;
      });
    }
  }

  if (addLinkTokens.length > 0) {
    const baseLinks = links ?? existing?.links ?? [];
    links = mergeLinks(baseLinks, addLinkTokens.map(parseLinkToken));
  }

  const payload = {
    id,
    ...(title !== undefined ? { title } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(links !== undefined ? { links } : {}),
    ...(updatedBy !== undefined ? { updatedBy } : {}),
  };

  const res = await httpRequest(baseUrl, "POST", "/__fork/task-tracker/upsert", payload);
  if (res.reachable) {
    if (!res.ok) fail(res.json?.error || `HTTP ${res.status}`);
    console.log(asJson ? JSON.stringify(res.json.task, null, 2) : formatTaskLine(res.json.task));
    return;
  }

  const local = upsertLocally(filePath, payload);
  console.log(
    asJson ? JSON.stringify(local.task, null, 2) : `${formatTaskLine(local.task)} (file fallback)`,
  );
}

void main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
