#!/usr/bin/env node
// Fork-only: the dot's `pip-watch` command. The dev server copies it to ~/.t3-dots/bin and checks
// the watches it writes, waking the dot only when one fires.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DIR = NodePath.join(NodeOS.homedir(), ".t3-dots");
const WATCH_DIR = NodePath.join(DIR, "watches");
const MAX_ACTIVE = 40;
const USAGE = `pip-watch: cheap, exact triggers. Nothing runs the AI until a watch fires.

  pip-watch add pr <owner/repo>#<number> --until merged|checks|review|activity --note "<what you'll do>"
  pip-watch add command "<shell command>" --note "<what you'll do>"
      Fires when the command exits 0 (its output is passed along).
  Options: --every <minutes> (default 1 for PRs, 2 for commands), --days <days> (default 7),
  --bots to count reviews and comments from bots (ignored by default).
  Checks already failing when the watch starts don't fire it; new failures do.
  pip-watch list
  pip-watch cancel <id>

All due PR watches are read together in one GitHub query a minute, and reading slows down on
its own when the GitHub budget runs low, so a 1-minute PR watch costs next to nothing.
A PR watch also fires when the PR merges or closes. When a watch fires or runs out of time,
your "Live events" job wakes you with its note.`;

function fail(message) {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
}

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) fail(`--${name} needs a value`);
  args.splice(index, 2);
  return value;
}

function readAll() {
  if (!NodeFS.existsSync(WATCH_DIR)) return [];
  return NodeFS.readdirSync(WATCH_DIR)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [JSON.parse(NodeFS.readFileSync(NodePath.join(WATCH_DIR, name), "utf8"))];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function write(watch) {
  NodeFS.mkdirSync(WATCH_DIR, { recursive: true, mode: 0o700 });
  const file = NodePath.join(WATCH_DIR, `${watch.id}.json`);
  NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(watch, null, 2), { mode: 0o600 });
  NodeFS.renameSync(`${file}.tmp`, file);
}

function describe(watch) {
  const what =
    watch.kind === "pr" ? `${watch.repo}#${watch.number} until ${watch.until}` : watch.command;
  const outcome = watch.result
    ? ` -> ${watch.result}`
    : watch.error
      ? ` (error: ${watch.error})`
      : "";
  return `${watch.id}  ${watch.status}  ${what}${outcome}\n    plan: ${watch.note}`;
}

function pumpEnabled() {
  try {
    return (
      JSON.parse(NodeFS.readFileSync(NodePath.join(DIR, "pump.json"), "utf8")).enabled === true
    );
  } catch {
    return false;
  }
}

const [command, ...rest] = process.argv.slice(2);
const args = [...rest];

if (command === "list") {
  const watches = readAll();
  console.log(watches.length === 0 ? "No watches." : watches.map(describe).join("\n"));
} else if (command === "cancel") {
  const id = args[0] ?? fail("Which watch? Pass its id.");
  const watch = readAll().find((each) => each.id === id) ?? fail(`No watch ${id}.`);
  write({ ...watch, status: "cancelled", firedAt: Date.now() });
  console.log(`Cancelled ${id}.`);
} else if (command === "add") {
  const kind = args.shift();
  const note = option(args, "note") ?? fail("--note is required: what you'll do when it fires.");
  const every = option(args, "every");
  const days = Number(option(args, "days") ?? 7);
  const until = option(args, "until");
  const bots = args.includes("--bots");
  if (bots) args.splice(args.indexOf("--bots"), 1);
  const now = Date.now();
  const active = readAll().filter((watch) => watch.status === "active");
  if (active.length >= MAX_ACTIVE) fail(`Already ${MAX_ACTIVE} active watches: cancel some first.`);
  const base = {
    id: `w_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    note,
    createdAt: now,
    expiresAt: now + Math.min(30, Math.max(0.01, days || 7)) * 86_400_000,
    status: "active",
    lastCheckedAt: null,
    firedAt: null,
    result: null,
    error: null,
  };
  let watch;
  if (kind === "pr") {
    const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(args[0] ?? "");
    if (!match) fail("Name the PR as owner/repo#number.");
    if (!["merged", "checks", "review", "activity"].includes(until ?? "")) {
      fail("--until must be merged, checks, review or activity.");
    }
    const duplicate = active.find(
      (each) =>
        each.kind === "pr" &&
        each.repo === match[1] &&
        each.number === Number(match[2]) &&
        each.until === until,
    );
    if (duplicate) {
      console.log(`Already watching it:\n${describe(duplicate)}`);
      process.exit(0);
    }
    watch = {
      ...base,
      kind: "pr",
      repo: match[1],
      number: Number(match[2]),
      until,
      ...(bots ? { bots: true } : {}),
      everyMinutes: Number(every ?? 1),
    };
  } else if (kind === "command") {
    if (!args[0]) fail("Pass the shell command to check, in quotes.");
    watch = { ...base, kind: "command", command: args[0], everyMinutes: Number(every ?? 2) };
  } else {
    fail("add what? pr or command.");
  }
  write(watch);
  console.log(`Watching.\n${describe(watch)}`);
  if (!pumpEnabled()) {
    console.log(
      "Note: live events are off, so watches aren't checked until they're turned back on in the dot's settings.",
    );
  }
} else {
  console.log(USAGE);
}
