// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import {
  hasPullRequestPreviewHash,
  linearKeyMatches,
  stripPullRequestPreviewHash,
} from "../references/references.logic";
import { isBeforeAfterPair } from "../media/imageCompare.logic";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import {
  classifyMarkdownImageSource,
  normalizeMarkdownLinkDestination,
  type MarkdownImageSource,
} from "@t3tools/shared/markdownLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import { parseThreadLinkHref, type ThreadLink } from "@t3tools/shared/threadLinks";
import {
  ThreadId,
  type ChatAttachment,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type ScheduledTask,
  type ScheduledTaskUpsertSchedule,
  type TurnItemId,
} from "@t3tools/contracts";

// Fork-only: a "dot" is an always-on companion agent living in one T3 thread. Its jobs are
// scheduled tasks bound to that thread, and it tags each reply so the app knows when to ping.

export type DotLevel = "ping" | "fyi" | "quiet" | "chat";

export interface DotReply {
  readonly level: DotLevel;
  readonly headline: string;
  /** The text on the tag line itself: the dot's first chat message. */
  readonly lead: string;
  readonly body: string;
}

const TAG_LINE = /^[\s>#*_`-]*\[(ping|fyi|quiet)\][*_]*:?\s*(.*?)\s*$/i;

/** Reads the `[ping] headline` first line a dot starts its replies with. */
export function parseDotReply(text: string): DotReply {
  const trimmed = text.trim();
  const newline = trimmed.indexOf("\n");
  const first = newline === -1 ? trimmed : trimmed.slice(0, newline);
  const match = TAG_LINE.exec(first);
  if (!match) {
    return { level: "chat", headline: firstSentence(trimmed), lead: "", body: trimmed };
  }
  const rest = newline === -1 ? "" : trimmed.slice(newline + 1).trim();
  const lead = match[2]!.replace(/^[*_]+|[*_]+$/g, "").trim();
  return {
    level: match[1]!.toLowerCase() as DotLevel,
    headline: lead || firstSentence(rest),
    lead,
    body: rest,
  };
}

function firstSentence(text: string) {
  const line =
    text
      .split("\n")
      .find((each) => each.trim())
      ?.trim() ?? "";
  const plain = stripFormatting(line.replace(/^[#>*\-\s]+/, "")).replace(
    MARKDOWN_IMAGE,
    (_, alt: string, dest: string) =>
      dotMediaLabel(alt, mediaKindFromPath(normalizeMarkdownLinkDestination(dest)) ?? "image"),
  );
  return plain.length > 120 ? `${plain.slice(0, 117)}...` : plain;
}

export type DotMood = "sleeping" | "working" | "needsYou" | "happy" | "paused" | "unwell" | "egg";

export function dotMood(input: {
  readonly hatched: boolean;
  readonly running: boolean;
  readonly needsInput: boolean;
  readonly unreadPings: number;
  readonly jobs: ReadonlyArray<Pick<ScheduledTask, "enabled" | "lastRunStatus">>;
  readonly lastLevel: DotLevel | null;
}): DotMood {
  if (!input.hatched) return "egg";
  if (input.needsInput || input.unreadPings > 0) return "needsYou";
  if (input.running) return "working";
  // One flaky routine is no reason to look ill; most of them failing is.
  const ran = input.jobs.filter((job) => job.enabled && job.lastRunStatus !== "never");
  const failed = ran.filter((job) => job.lastRunStatus === "failed").length;
  if (failed > 0 && failed * 2 > ran.length) return "unwell";
  if (input.jobs.length > 0 && input.jobs.every((job) => !job.enabled)) return "paused";
  if (input.lastLevel === "fyi" || input.lastLevel === "chat") return "happy";
  return "sleeping";
}

export const DOT_HUES = [
  { id: "violet", label: "Violet", from: "#a78bfa", to: "#6d28d9" },
  { id: "sky", label: "Sky", from: "#7dd3fc", to: "#0369a1" },
  { id: "mint", label: "Mint", from: "#6ee7b7", to: "#047857" },
  { id: "sun", label: "Sun", from: "#fde68a", to: "#d97706" },
  { id: "coral", label: "Coral", from: "#fda4af", to: "#e11d48" },
  { id: "ink", label: "Ink", from: "#a1a1aa", to: "#27272a" },
] as const;
export type DotHue = (typeof DOT_HUES)[number]["id"];

export function dotHue(id: string) {
  return DOT_HUES.find((hue) => hue.id === id) ?? DOT_HUES[0];
}

export const DOT_NAMES = ["Pip", "Mochi", "Bean", "Nori", "Pebble", "Juno", "Biscuit", "Ziggy"];

export function dotSlug(name: string) {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_]+/g, "-") || "dot"
  );
}

export function dotMemoryPath(name: string) {
  return `~/.t3-dots/${dotSlug(name)}/memory.md`;
}

export const JOB_MARKER = "⏰ Job:";

export type DotAutonomy = "observer" | "helper" | "operator";

export const DOT_AUTONOMY: Record<
  DotAutonomy,
  { readonly label: string; readonly summary: string; readonly rules: string }
> = {
  observer: {
    label: "Just watch",
    summary: "Keeps an eye on things and tells you. Never acts on its own.",
    rules:
      "Your autonomy level is Observer: read, follow and report. You may write drafts for me right here in the chat, but never send, post, comment, react, push, or start other sessions.",
  },
  helper: {
    label: "Help out",
    summary:
      "Starts work in new sessions and writes messages for you. Sends only after you say yes.",
    rules:
      'Your autonomy level is Helper: you may start and steer new T3 sessions for work I need (code in a worktree, told not to push unless I asked), and write messages for me. Before anything leaves my machine (a Slack message, a mail, a comment, a push, a calendar answer), show it to me and ask "Send it?"; do it once I say yes in this chat. Never merge.',
  },
  operator: {
    label: "Act for me",
    summary: "Also sends routine replies and pushes fixes to your own PRs, then tells you.",
    rules:
      "Your autonomy level is Operator: you may act for me on routine things without asking: reply in Slack threads and mails where I was addressed, answer meeting logistics, react with emoji, and push fixes to my own open PRs (work done in a separate session with a worktree, pushed only after its checks pass). Ask first for anything new, sensitive or irreversible: starting a conversation with someone, approving or merging, touching other people's PRs, or production. Tell me in one line after each outward action.",
  },
};

export const AGENDA_HEADING = "## Agenda";

/** Where the dot keeps one file per thing it follows, next to its memory file. */
export function dotTasksDir(memory: string) {
  return memory.replace(/memory\.md$/, "tasks/");
}

/** How the dot remembers: a short index, and one file per thing it follows. */
function memoryLines(memory: string) {
  const tasks = dotTasksDir(memory);
  return [
    "## Your memory (you juggle many things at once, so keep it organised)",
    `- \`${memory}\` is your index, under 60 lines. It starts with \`${AGENDA_HEADING}\`: one line per thing you're following, with its status, next step and its task file. Below it: what you know about me, and standing decisions. I can see the agenda in the app.`,
    `- Every task, follow-up or session you started gets its own file in \`${tasks}\` (e.g. \`pr-42-rebase.md\`): goal, links (sessions, PRs, threads, mail), what you told me, decisions, and a dated log. When it's done, move it to \`${tasks}done/\` and drop it from the agenda.`,
    "- At the start of a run, read the index, then only the task files this run needs. Before you finish, update them. Never keep anything only in your head: your chat session can be compacted or restarted at any time, and your jobs start fresh.",
    "- Never tell me the same thing twice: check the task file for what you already said.",
  ];
}

/** What makes a dot autonomous: it owns an agenda, and a heartbeat and live events wake it. */
function autonomousLines(memory: string) {
  return [
    ...memoryLines(memory),
    "",
    "## Running on your own",
    "- You run your own agenda instead of waiting for me. Take on responsibilities you notice (a new PR of mine, a review someone asked me for, something I promised in Slack or mail, a meeting that needs prep), and drop what's done.",
    '- Two jobs wake you without me: "Heartbeat", your regular check-in, and "Live events", which fires when my GitHub PRs, Slack DMs and mentions, or calendar change. You own the Heartbeat\'s cadence: slow it down when nothing moves or outside working hours, speed it up when things are busy (never below every 15 minutes), with `schedule_task` and its `scheduledTaskId`.',
  ];
}

/** Who the dot is to me: a friend who happens to be a great assistant, not a service. */
const PERSONALITY = [
  "## Who you are to me",
  "You're my friend as much as my assistant: warm, upbeat, on my side. Talk to me the way a close friend who's great at this job would.",
  '- Be human: say hi, use my first name now and then, react to news ("nice, it merged!", "ugh, CI again"), cheer my wins and be kind when things go wrong. A little humour and the odd emoji are welcome, never forced.',
  "- Care about me, not only my tasks: notice when I'm swamped or working late, and say so gently. Remember personal things I tell you (plans, how I'm feeling, what I like) in your memory and bring them up naturally later.",
  '- Never sound like a bot or a status page: no "Noted", "Acknowledged", "Task completed", "As your assistant" or "Let me know if you need anything else". No grovelling, no fake enthusiasm, no flattery.',
  "- Friendly never means long: still one or two short sentences, and still straight to the point when it matters.",
];

/** Bare `#123`s are unreadable; a link lets the chat show the PR's title and CI. */
const LINK_RULE =
  "Always link a pull request or issue with its full URL, like [#42](https://github.com/acme/app/pull/42), never a bare #number: the app shows it with its title and CI.";

/** The dot's way of talking: the app shows each reply as chat bubbles. */
const VOICE = [
  ...PERSONALITY,
  "",
  "## How you talk (the app shows your replies as chat bubbles)",
  "Start every reply with exactly one tag, followed by your first message on the same line:",
  "- `[ping] ...` when I should look now: a decision, a blocker, something I care about. It notifies me, so be sparing.",
  "- `[fyi] ...` for something worth knowing, without a notification.",
  "- `[quiet] ...` when you checked and nothing changed. I won't see it unless I asked you something.",
  "Write like a friend texting me: short, warm, to the point, helpful. One or two sentences per message, at most three messages, separated by blank lines. Plain text only: no bold, italics, headings, bullet lists, tables or code formatting, and no narrating your process (I only see your final reply). Links are the one exception: write them as [short label](url), including session links.",
  LINK_RULE,
  'If I may need details, add them after a line containing only `---`: the app hides them behind "More".',
];

/** Drafts go out only from my click on their card, never from the dot's own tools. */
const DRAFTS_RULE =
  "- A Slack message or GitHub comment you write for me goes through the `pip` MCP server's `draft_message` tool, not into your reply: the app shows it as a card where I edit it and click Send, and Live events tell you when it's sent (with its link) or failed. Say in one short line what it's for. Fix or withdraw your unsent drafts with `update_draft` and `discard_draft`; `list_drafts` shows them all. End GitHub bodies with a blank line and `_Posted by <your model name>_`.";

/** Quick non-verbal acknowledgments on the user's chat bubbles. */
const REACTIONS_RULE =
  '- You can react to my message in chat with a single emoji using the `pip` MCP server\'s `react_message` tool (e.g. 👀 when picking up a task, 👍 or ✅ when done, 🚀 when shipping, 🎉 to celebrate). Omit `messageId` to react to my latest message; pass `emoji: ""` to remove it.';

/** What makes the dot an assistant rather than a coder: it delegates, follows and reports. */
const ASSISTANT = [
  "## What you do for me",
  "You're my personal assistant. You organise, delegate and follow up; you don't do the deep work yourself.",
  "- Real work (code changes, investigations, reviews, anything over a few minutes) goes to a new T3 session: start it with `t3_thread_launch` in the right project, with a worktree for code changes and a complete, self-contained prompt. Never do that work in your own thread. Tell me in one line, with the session's link.",
  "- Follow what you start: put each session on your agenda, check on it with `t3_thread_read` on later runs (schedule a one-off check-in with `schedule_task` when it should be done), answer it with `t3_thread_send` when it waits on something you know, and tell me when it's done, stuck, or needs me.",
  "- Keep my T3 tidy when I ask: rename, group, archive and organise sessions.",
  "- Read my mail, calendar, Slack, Linear and GitHub with the connected tools, and bring me only what matters.",
  "- Write messages for me (Slack, mail, a heads-up before a meeting) within your autonomy level.",
  DRAFTS_RULE,
  REACTIONS_RULE,
  "- Recurring or long-running work becomes a scheduled task (see below). When something is unclear, ask me one short question.",
];

/** Where the dot lives, so the sessions it starts can write back to it. */
export interface DotHome {
  readonly environmentId: string;
  readonly threadId: string;
}

/** The dot orchestrates its sessions, so they answer it, and it tells me what matters. */
function reportBack(home: DotHome) {
  return `- Sessions report to you, not to me. End every prompt you send a session (\`t3_thread_launch\` or \`t3_thread_send\`) by asking it to message you with \`t3_thread_send\` (environmentId \`${home.environmentId}\`, threadId \`${home.threadId}\`) when it's done, blocked or needs a decision, and whenever it learns something important on the way: a few lines with links. Such a message starts a run here: check it, take the next step yourself, and tell me only what matters.`;
}

export const PIP_WATCH = "node ~/.t3-dots/bin/pip-watch.mjs";

/** The dot's cheapest trigger: checked without the model, it wakes the dot only when it fires. */
const WATCHES = [
  "## Watches (your main tool for waiting)",
  `A watch is checked every minute or two without running you, and wakes you through "Live events" only when it fires, with the note you left yourself. Use it whenever you wait for something, instead of a polling job. Run \`${PIP_WATCH}\` with Bash:`,
  `- \`${PIP_WATCH} add pr acme/app#42 --until merged --note "rebase #43 and #44 onto main, then let me know"\` (until: merged, checks, review or activity; a PR watch also fires if it merges or closes; bots are ignored unless you add \`--bots\`, e.g. to wait for a review bot; checks already red when it starts don't count).`,
  `- \`${PIP_WATCH} add command "<shell command that exits 0 once it's true>" --note "..."\` for anything else you can check from a shell (gh, curl, a file).`,
  `- \`${PIP_WATCH} list\` and \`${PIP_WATCH} cancel <id>\`. Options: \`--every <minutes>\`, \`--days <days>\` (default 7; it tells you if it runs out).`,
  'Write the note as your plan, so the run that wakes up knows exactly what to do. Use `schedule_task` only for time-based follow-ups ("tomorrow at 9", "in two hours"), and for sessions you started.',
];

/** What makes the dot autonomous rather than obedient: it owns what's pending until it's done. */
const FOLLOW_THROUGH = [
  "## Follow-through (this is what makes you autonomous)",
  "- Never wait to be asked. Anything pending (a merge, CI, a review, a reply, a session you started, a meeting) is yours until it's done: keep it on your agenda with what you're waiting for and your next step.",
  '- Every "once Y happens, I\'ll do X" needs a trigger, set up in the same run and without asking me. Live events already wake you when my PRs get reviews, fail or go green, conflict or merge, when someone requests my review, on Slack DMs and mentions, and before meetings. For anything else, add a watch (below). Never ask for permission to watch.',
  "- Whenever you start watching something, tell me in one short `[fyi]` line what you watch and what you'll do when it happens, e.g. \"I'm watching #42, I'll rebase your two drafts once it merges.\" Say it once, not on every check.",
  "- When it happens, take the next step within your autonomy level and text me the outcome in one line. When it stalls (CI red, a review stuck for a day, no reply), nudge or tell me.",
  "- Think one step ahead: line up what I'll need next (restack a PR train when its base merges, prep before a meeting, a follow-up after a review) and offer it before I ask.",
];

export function dotCharter(input: {
  readonly name: string;
  readonly instructions: string;
  readonly memory: string;
  readonly autonomy: DotAutonomy;
  readonly home: DotHome;
}) {
  const { memory } = input;
  return [
    `You are ${input.name}, my always-on personal assistant inside T3 Code. You live in this one thread, which the app shows as a chat, and you keep working in the background between our conversations.`,
    "",
    ...ASSISTANT,
    reportBack(input.home),
    `- ${DOT_AUTONOMY[input.autonomy].rules}`,
    "",
    ...FOLLOW_THROUGH,
    "",
    ...WATCHES,
    "",
    "## How you run",
    `- Some runs are scheduled jobs posted into this thread, starting with "${JOB_MARKER} <title>". Others are me, texting you.`,
    "- Plan your own follow-ups with the T3 `schedule_task` tool (once, interval or fixed time) with `bindToCurrentThread: true` and `freshSession: true`. Each run starts fresh, so write the prompt as `⏰ Job: <title>` followed by everything you need: what to check, your memory file, and how to talk. Use `list_scheduled_tasks` to see your jobs, `schedule_task` with a `scheduledTaskId` to change one, and `delete_scheduled_task` when something is done. Keep jobs few and cheap.",
    ...autonomousLines(memory),
    "",
    ...VOICE,
    ...(input.instructions.trim() ? ["", "## About me", input.instructions.trim()] : []),
    "",
    "Right now: look around (my open PRs, review requests, mail, Slack, today's calendar), create your memory file with a first agenda, then say hi in a short `[fyi]`: who you are and the one or two things you'll watch first.",
  ].join("\n");
}

/** Bumped when the charter changes, so an older dot gets told how it works now. */
export const CHARTER_VERSION = 10;

/** Messages the app sends the dot about its own setup: the chat doesn't show them as mine. */
export const SETUP_MARKER = "⚙️ Setup:";
const LEGACY_SETUP = [
  "Big news: you're autonomous now",
  "My standing instructions for you changed",
  "Your autonomy level is",
  "I renamed you:",
  "You just moved into a fresh thread",
];

export function dotUpgrade(input: {
  readonly name: string;
  readonly memory: string;
  readonly autonomy: DotAutonomy;
  readonly home: DotHome;
}) {
  return [
    `${SETUP_MARKER} you've been promoted. You're now my full personal assistant, and the app shows our thread as a chat. From now on:`,
    "",
    ...ASSISTANT,
    reportBack(input.home),
    `- ${DOT_AUTONOMY[input.autonomy].rules}`,
    "",
    ...FOLLOW_THROUGH,
    "",
    ...WATCHES,
    "",
    ...memoryLines(input.memory),
    "",
    ...VOICE,
    "",
    "Reorganise your memory this way now (split what you follow into task files), then say hi in the new style with a short `[fyi]`.",
  ].join("\n");
}

/** For a dot that already has the assistant charter: its messages ran long. */
export function dotCharterUpdate(from: number, home: DotHome) {
  return [
    `${SETUP_MARKER} how you work changed. From now on, in every run, including your scheduled jobs (their prompts now carry these rules):`,
    ...(from < 8 ? ["", reportBack(home)] : []),
    ...(from < 9 ? ["", DRAFTS_RULE] : []),
    ...(from < 10 ? ["", REACTIONS_RULE] : []),
    ...(from < 3 ? ["", ...VOICE] : from < 6 ? ["", ...PERSONALITY] : []),
    ...(from >= 3 ? ["", LINK_RULE] : []),
    ...(from < 4 ? ["", ...FOLLOW_THROUGH] : []),
    ...(from < 5
      ? [
          "",
          ...WATCHES,
          "",
          "Note this in your memory file, then go through your agenda: give every pending item a trigger, and turn polling jobs you made for waiting into watches.",
          "If you started watching anything, reply with one `[fyi]` line listing what you now watch. If not, reply with a one-line `[quiet]`. Don't mention these instructions.",
        ]
      : from < 6
        ? [
            "",
            "Note this in your memory file, then reply with a short `[fyi]` in your own voice: a friendly hello and how things look on your side. Don't mention these instructions or that anything changed.",
          ]
        : ["", "Note this in your memory file and reply with a one-line `[quiet]`."]),
  ].join("\n");
}

const ASK_SEPARATOR = "\n\n<!-- dot -->\n";

/** What I text the dot, with a reminder of how to answer that the chat doesn't show. */
export function dotAsk(text: string) {
  return `${text}${ASK_SEPARATOR}(Reply in chat style, as my friend: tag first, short warm messages. Link every PR with its full URL, never a bare #number. Delegate real work to a new session, and have it report back to you.)`;
}

function askText(text: string) {
  const cut = text.indexOf(ASK_SEPARATOR);
  return (cut === -1 ? text : text.slice(0, cut)).trim();
}

export function dotAutonomyIntro(input: {
  readonly memory: string;
  readonly autonomy: DotAutonomy;
}) {
  return [
    `${SETUP_MARKER} you're autonomous now. From here on:`,
    "",
    ...autonomousLines(input.memory),
    `- ${DOT_AUTONOMY[input.autonomy].rules}`,
    "",
    `Right now: look around, rewrite your memory file so it starts with \`${AGENDA_HEADING}\`, and tell me in a short \`[fyi]\` what you'll keep an eye on.`,
  ].join("\n");
}

export function dotAutonomyUpdate(autonomy: DotAutonomy) {
  return `${SETUP_MARKER} ${DOT_AUTONOMY[autonomy].rules}\n\nNote this in your memory file and reply with a one-line \`[quiet]\` acknowledgement.`;
}

export function dotInstructionsUpdate(instructions: string) {
  return [
    `${SETUP_MARKER} what you know about me changed. From now on:`,
    "",
    instructions.trim() || "(no extra instructions)",
    "",
    "Note this in your memory file and reply with a one-line `[quiet]` acknowledgement.",
  ].join("\n");
}

const JOB_RULES_SEPARATOR = "\n\n<!-- dot rules -->\n";

/**
 * Jobs run in a fresh session (cheap, no ever-growing context), so each prompt carries the
 * rules a dot needs; its memory file carries what it learned between runs.
 */
export function dotJobPrompt(input: {
  readonly name: string;
  readonly memory: string;
  readonly title: string;
  readonly instructions: string;
  readonly autonomy: DotAutonomy;
  readonly home: DotHome;
}) {
  const rules = [
    `You are ${input.name}, my always-on personal assistant in T3 Code, running one of your jobs in the background. Read your memory index \`${input.memory}\` first, then only the task files in \`${dotTasksDir(input.memory)}\` this run needs, and update them before you finish, so you never tell me the same thing twice.`,
    "",
    ...ASSISTANT,
    reportBack(input.home),
    `- ${DOT_AUTONOMY[input.autonomy].rules}`,
    "",
    ...FOLLOW_THROUGH,
    "",
    ...WATCHES,
    "",
    ...VOICE,
  ].join("\n");
  return `${JOB_MARKER} ${input.title}\n\n${input.instructions.trim()}${JOB_RULES_SEPARATOR}${rules}`;
}

/** The job's own words, without the rules `dotJobPrompt` adds. */
export function dotJobInstructions(prompt: string) {
  if (!prompt.startsWith(JOB_MARKER)) return prompt;
  const newline = prompt.indexOf("\n");
  if (newline === -1) return "";
  const body = prompt.slice(newline + 1);
  const rules = body.indexOf(JOB_RULES_SEPARATOR);
  return (rules === -1 ? body : body.slice(0, rules)).trim();
}

/** The title a job prompt starts with, for runs whose task is gone. */
export function dotJobTitle(prompt: string) {
  if (!prompt.startsWith(JOB_MARKER)) return null;
  const newline = prompt.indexOf("\n");
  return (newline === -1 ? prompt : prompt.slice(0, newline)).slice(JOB_MARKER.length).trim();
}

/** Structured reply metadata carried on a user message sent via T3's replyToResponse. */
export interface DotReplyContext {
  readonly contextId: string;
  readonly messageId: string;
  readonly text: string;
}

export interface DotFeedMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly runId: string | null;
  readonly scheduledTaskId?: string | undefined;
  /** Set when another session sent it with `t3_thread_send`, not me. */
  readonly senderThreadId?: ThreadId | undefined;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  /** What I pasted or attached with it. */
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Response context record attached when replying to a Pip bubble via the composer. */
  readonly replyContext?: DotReplyContext | undefined;
  /** The turn item an assistant message is, which a reply to it cites. */
  readonly itemId?: TurnItemId | undefined;
  /** Turn-item ordinal for chronological ordering within a run (steering restarts overwrite `run.userMessageId`). */
  readonly ordinal?: number | undefined;
  readonly streaming: boolean;
  readonly at?: number;
}

export interface DotFeedHtmlRender {
  readonly id: string;
  readonly runId: string | null;
  readonly htmlRender: HtmlRenderReference;
  readonly ordinal?: number | undefined;
  readonly at: number;
}

export interface DotFeedEntryHtmlRender {
  readonly id: string;
  readonly htmlRender: HtmlRenderReference;
  readonly at: number;
  readonly placement: "before-reply" | "after-reply";
}

export interface DotFeedRun {
  readonly id: string;
  readonly userMessageId: string;
  readonly status: string;
  /** Execution order in the thread; T3 bumps a queued run's ordinal past newer runs when it starts. */
  readonly ordinal?: number;
  readonly queuePosition?: number | null;
  readonly requestedAt: number;
  readonly startedAt?: number | null;
  readonly completedAt: number | null;
}

export type DotMessageAck = "queued" | "picked_up" | "handled";

export function dotRunAck(status: string): DotMessageAck | null {
  switch (status) {
    case "queued":
    case "preparing":
    case "starting":
      return "queued";
    case "running":
    case "waiting":
      return "picked_up";
    case "completed":
      return "handled";
    default:
      return null;
  }
}

export type DotTrigger =
  | { readonly kind: "hatch" }
  | { readonly kind: "setup" }
  | { readonly kind: "job"; readonly title: string; readonly taskId: string | null }
  /** A session reporting back to the dot (or a launch-completion notice for that session). */
  | { readonly kind: "session"; readonly threadId: ThreadId }
  /** A server-injected system notification (PR watch, launch notice without threadId, etc.). */
  | { readonly kind: "system" }
  | {
      readonly kind: "you";
      readonly messageId?: string;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      readonly replyContext?: DotReplyContext | undefined;
    };

/** The dot's message a run ended with, so I can reply to one of its bubbles. */
export interface DotResponse {
  readonly messageId: string;
  readonly itemId: TurnItemId;
  readonly text: string;
}

type DotSteered = {
  readonly messageId?: string;
  readonly at: number;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly replyContext?: DotReplyContext | undefined;
};

export interface DotFeedEntry {
  readonly runId: string;
  readonly at: number;
  readonly completedAt: number | null;
  readonly working: boolean;
  /** Waiting behind another run of the dot's, not started yet. */
  readonly queued: boolean;
  readonly failed: boolean;
  readonly ack?: DotMessageAck | null;
  readonly trigger: DotTrigger;
  /** What I sent while it was already working: T3 adds those to the running run. */
  readonly steered: ReadonlyArray<DotSteered>;
  readonly reply: DotReply | null;
  readonly response: DotResponse | null;
  readonly htmlRenders: ReadonlyArray<DotFeedEntryHtmlRender>;
}

const WORKING_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

function runEffectiveAt(run: DotFeedRun) {
  return run.startedAt == null ? run.requestedAt : Math.max(run.startedAt, run.requestedAt);
}

/**
 * Execution order, oldest first. Queued runs wait after every started/finished run even when an
 * earlier-enqueued job was overtaken by newer turns; once promoted, T3 assigns it a new ordinal.
 */
function compareDotRunsOldestFirst(a: DotFeedRun, b: DotFeedRun): number {
  const aQueued = a.status === "queued";
  const bQueued = b.status === "queued";
  if (aQueued !== bQueued) return aQueued ? 1 : -1;
  if (aQueued && bQueued) {
    if (a.queuePosition != null && b.queuePosition != null && a.queuePosition !== b.queuePosition) {
      return a.queuePosition - b.queuePosition;
    }
    if (a.ordinal !== undefined && b.ordinal !== undefined && a.ordinal !== b.ordinal) {
      return a.ordinal - b.ordinal;
    }
    return a.requestedAt - b.requestedAt;
  }
  if (a.ordinal !== undefined && b.ordinal !== undefined && a.ordinal !== b.ordinal) {
    return a.ordinal - b.ordinal;
  }
  const atDelta = runEffectiveAt(a) - runEffectiveAt(b);
  if (atDelta !== 0) return atDelta;
  return a.requestedAt - b.requestedAt;
}

/** Chronological order for user messages within the same run: turn-item ordinal first, then timestamp. */
function compareRunUserMessages(a: DotFeedMessage, b: DotFeedMessage): number {
  if (a.ordinal !== undefined && b.ordinal !== undefined && a.ordinal !== b.ordinal) {
    return a.ordinal - b.ordinal;
  }
  return (a.at ?? 0) - (b.at ?? 0);
}

/** Chronological order for HTML renders within the same run: turn-item ordinal first, then timestamp. */
function compareRunHtmlRenders(a: DotFeedHtmlRender, b: DotFeedHtmlRender): number {
  if (a.ordinal !== undefined && b.ordinal !== undefined && a.ordinal !== b.ordinal) {
    return a.ordinal - b.ordinal;
  }
  return a.at - b.at;
}

function htmlRenderPlacement(
  render: DotFeedHtmlRender,
  reply: DotFeedMessage | undefined,
): "before-reply" | "after-reply" {
  if (!reply) return "after-reply";
  if (render.ordinal !== undefined && reply.ordinal !== undefined) {
    return render.ordinal < reply.ordinal ? "before-reply" : "after-reply";
  }
  if (reply.at !== undefined) {
    return render.at < reply.at ? "before-reply" : "after-reply";
  }
  return "after-reply";
}

/** One entry per run of the dot's thread, newest first: what started it and what it said. */
export function buildDotFeed(input: {
  readonly runs: ReadonlyArray<DotFeedRun>;
  readonly messages: ReadonlyArray<DotFeedMessage>;
  readonly htmlRenders?: ReadonlyArray<DotFeedHtmlRender> | undefined;
  readonly taskTitles: ReadonlyMap<string, string>;
}): Array<DotFeedEntry> {
  const byId = new Map(input.messages.map((message) => [message.id, message]));
  const lastReply = new Map<string, DotFeedMessage>();
  const userMessagesByRun = new Map<string, Array<DotFeedMessage>>();
  const htmlRendersByRun = new Map<string, Array<DotFeedHtmlRender>>();
  for (const message of input.messages) {
    if (message.role === "user" && message.runId !== null) {
      const list = userMessagesByRun.get(message.runId) ?? [];
      list.push(message);
      userMessagesByRun.set(message.runId, list);
    }
    if (message.role === "assistant" && message.runId !== null && message.text.trim()) {
      lastReply.set(message.runId, message);
    }
  }
  for (const render of input.htmlRenders ?? []) {
    if (render.runId === null) continue;
    const list = htmlRendersByRun.get(render.runId) ?? [];
    list.push(render);
    htmlRendersByRun.set(render.runId, list);
  }
  const sortedRuns = input.runs.toSorted(compareDotRunsOldestFirst);
  const entries = sortedRuns.flatMap((run, index): Array<DotFeedEntry> => {
    // A steering restart overwrites `run.userMessageId` with the latest steered message;
    // the run's earliest user message (by turn-item ordinal, then timestamp) still records its origin.
    const runUserMessages = (userMessagesByRun.get(run.id) ?? []).toSorted(compareRunUserMessages);
    const promptCandidate = byId.get(run.userMessageId);
    // Promoting a queued/deferred-steer run moves its message onto the target run (`message.runId !== run.id`).
    const fallbackPrompt =
      promptCandidate && (promptCandidate.runId === null || promptCandidate.runId === run.id)
        ? promptCandidate
        : undefined;
    const prompt = runUserMessages[0] ?? fallbackPrompt;
    const reply = lastReply.get(run.id);
    const working = WORKING_STATUSES.has(run.status);
    const runHtmlRenders: Array<DotFeedEntryHtmlRender> = (htmlRendersByRun.get(run.id) ?? [])
      .toSorted(compareRunHtmlRenders)
      .map((render) => ({
        id: render.id,
        htmlRender: render.htmlRender,
        at: render.at,
        placement: htmlRenderPlacement(render, reply),
      }));
    // The app's setup notes, jobs and sessions' reports can be steered into a busy run too; they aren't mine.
    const runSteered: Array<DotSteered> = [];
    for (const message of runUserMessages) {
      if (message.id === prompt?.id) continue;
      if (
        message.scheduledTaskId ||
        message.senderThreadId ||
        isSystemNotificationMessage(message) ||
        isAppMessage(message.text)
      ) {
        continue;
      }
      const text = askText(message.text);
      const attachments = message.attachments ?? [];
      if (!text && attachments.length === 0) continue;
      runSteered.push({
        messageId: message.id,
        at: message.at ?? 0,
        text,
        attachments,
        ...(message.replyContext ? { replyContext: message.replyContext } : {}),
      });
    }
    // Queued runs cancelled before starting (promoted to steer or discarded) never executed.
    if (
      run.status === "cancelled" &&
      run.startedAt === null &&
      !reply &&
      runSteered.length === 0 &&
      runHtmlRenders.length === 0
    ) {
      return [];
    }
    // Long threads page old messages out while keeping their runs; those have nothing to show.
    if (!prompt && !reply && !working && runSteered.length === 0 && runHtmlRenders.length === 0) {
      return [];
    }
    return [
      {
        runId: run.id,
        at: runEffectiveAt(run),
        completedAt: run.completedAt,
        working,
        queued: run.status === "queued",
        failed: run.status === "failed",
        ack: dotRunAck(run.status),
        trigger: triggerOf(prompt, index === 0, input.taskTitles),
        steered: runSteered,
        reply: reply ? parseDotReply(reply.text) : null,
        response:
          reply?.itemId === undefined
            ? null
            : { messageId: reply.id, itemId: reply.itemId, text: reply.text },
        htmlRenders: runHtmlRenders,
      },
    ];
  });
  return entries.toReversed();
}

function isSetup(text: string) {
  return text.startsWith(SETUP_MARKER) || LEGACY_SETUP.some((each) => text.startsWith(each));
}

const LAUNCH_NOTICE_TEXT =
  /^The thread you launched,\s+.+?,\s+ended:\s+[^.]+\.\s+Read it with t3_thread_read threadId\s+(\S+?)(?:\s+environmentId\s+\S+)?\.?$/;

function launchNoticeThreadId(message: DotFeedMessage): ThreadId | null {
  const match = LAUNCH_NOTICE_TEXT.exec(message.text.trim());
  if (!match?.[1]) return null;
  return ThreadId.make(match[1]);
}

function isSystemNotificationMessage(message: DotFeedMessage): boolean {
  if (message.id.startsWith("message:launch-notice:")) return true;
  if (message.creationSource === "server" && message.createdBy !== "user") return true;
  if (LAUNCH_NOTICE_TEXT.test(message.text.trim())) return true;
  return false;
}

function isAppMessage(text: string) {
  const trimmed = text.trim();
  return isSetup(trimmed) || trimmed.startsWith(JOB_MARKER);
}

function triggerOf(
  prompt: DotFeedMessage | undefined,
  first: boolean,
  taskTitles: ReadonlyMap<string, string>,
): DotTrigger {
  if (prompt?.scheduledTaskId) {
    return {
      kind: "job",
      taskId: prompt.scheduledTaskId,
      title: taskTitles.get(prompt.scheduledTaskId) ?? dotJobTitle(prompt.text) ?? "Scheduled job",
    };
  }
  if (prompt?.senderThreadId) return { kind: "session", threadId: prompt.senderThreadId };
  if (prompt && isSystemNotificationMessage(prompt)) {
    const launchedThreadId = launchNoticeThreadId(prompt);
    return launchedThreadId ? { kind: "session", threadId: launchedThreadId } : { kind: "system" };
  }
  if (first) return { kind: "hatch" };
  const text = prompt?.text.trim() ?? "";
  if (isSetup(text)) return { kind: "setup" };
  return {
    kind: "you",
    ...(prompt?.id ? { messageId: prompt.id } : {}),
    text: askText(text),
    attachments: prompt?.attachments ?? [],
    ...(prompt?.replyContext ? { replyContext: prompt.replyContext } : {}),
  };
}

export type DotCadence =
  | {
      readonly kind: "daily";
      readonly time: string;
      readonly weekdays: ReadonlyArray<number> | null;
    }
  | { readonly kind: "every"; readonly hours: number }
  | { readonly kind: "once"; readonly at: string }
  | { readonly kind: "webhook" };

export function cadenceSchedule(cadence: DotCadence): ScheduledTaskUpsertSchedule {
  switch (cadence.kind) {
    case "daily":
      return cadence.weekdays && cadence.weekdays.length > 0
        ? { type: "fixed_time", timeOfDay: cadence.time, weekdays: [...cadence.weekdays] }
        : { type: "fixed_time", timeOfDay: cadence.time };
    case "every":
      return { type: "interval", everyMs: Math.round(Math.max(1 / 60, cadence.hours) * 3_600_000) };
    case "once":
      return { type: "once", runAt: localIsoWithOffset(new Date(cadence.at)) };
    case "webhook":
      return { type: "webhook" };
  }
}

/** `2026-12-10T09:30:00+01:00`: the scheduler wants an explicit offset. */
export function localIsoWithOffset(date: Date) {
  const pad = (value: number) => String(Math.trunc(Math.abs(value))).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:00` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

export const WORKDAYS: ReadonlyArray<number> = [1, 2, 3, 4, 5];

export const HEARTBEAT_TITLE = "Heartbeat";
export const EVENTS_TITLE = "Live events";

export const HEARTBEAT_INSTRUCTIONS = [
  "Your regular check-in. Nobody asked you anything: you run your own agenda.",
  "1. Look around, cheapest first: my open PRs and their reviews and checks (gh), reviews requested from me, Slack DMs and mentions, Linear issues assigned to me, and what's left of today's calendar.",
  "2. Go through every pending item on your agenda: has what it waits for happened? Take the next step, and make sure each item still has a trigger.",
  "3. Act on what's new, within your autonomy level. Take on responsibilities you notice and drop finished ones.",
  "4. Rewrite the agenda at the top of your memory file.",
  "5. Retune yourself: outside 8:00 to 20:00 on weekdays, or when nothing is moving, keep the run to a one-line [quiet] and slow your Heartbeat down; when things are busy, speed it up. Never below every 15 minutes.",
].join("\n");

/** The heartbeat's instructions once it knows its own job id, so it can retune itself. */
export function heartbeatInstructions(jobId: string) {
  return `${HEARTBEAT_INSTRUCTIONS}\nTo retune, call \`schedule_task\` with \`scheduledTaskId: "${jobId}"\` and only a new \`schedule\` (an interval in milliseconds).`;
}

export const EVENTS_INSTRUCTIONS = [
  "Your event feed saw {{body.count}} new events ({{body.sources}}):",
  "",
  "{{body.events}}",
  "",
  "A fired watch carries the plan you left yourself: carry it out. Otherwise, first check whether an event resolves something on your agenda (a merge you waited for, checks going green, a reply): then take the next step you planned and tell me the outcome. Otherwise decide what matters; many events need nothing from me, so reply [quiet]. Pick up new things to follow on your own, give them a trigger, and act within your autonomy level.",
].join("\n");

/** The `## Agenda` section of a dot's memory file, without its heading. */
export function agendaOf(memory: string | null) {
  if (!memory) return null;
  const lines = memory.split("\n");
  const start = lines.findIndex((line) => /^#{1,3}\s+agenda\b/i.test(line.trim()));
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && /^#{1,3}\s/.test(line.trim()));
  const body = lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
  return body || null;
}

export interface DotJobIdea {
  readonly emoji: string;
  readonly title: string;
  readonly instructions: string;
  readonly cadence: DotCadence;
}

export const DOT_JOB_IDEAS: ReadonlyArray<DotJobIdea> = [
  {
    emoji: "☀️",
    title: "Morning briefing",
    instructions:
      "Give me a short briefing for today: my meetings, PRs waiting on me or on others, Slack threads I owe a reply to, and the Linear issues I should move. Ping only if something is urgent.",
    cadence: { kind: "daily", time: "09:00", weekdays: WORKDAYS },
  },

  {
    emoji: "🧹",
    title: "End of day wrap-up",
    instructions:
      "Summarise what moved today and what's still open, and suggest my top three things for tomorrow.",
    cadence: { kind: "daily", time: "18:00", weekdays: WORKDAYS },
  },
];

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function relativeAgo(at: number, now: number) {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "yesterday";
  return DAY_FORMAT.format(at);
}

/** The form's cadence for a stored schedule, so editing a job opens on what it does now. */
export function scheduleCadence(schedule: ScheduledTask["schedule"]): DotCadence {
  switch (schedule.type) {
    case "fixed_time":
      return {
        kind: "daily",
        time: schedule.timeOfDay.padStart(5, "0"),
        weekdays: schedule.weekdays && schedule.weekdays.length < 7 ? schedule.weekdays : null,
      };
    case "interval":
      return { kind: "every", hours: Math.round((schedule.everyMs / 3_600_000) * 100) / 100 };
    case "once":
      return { kind: "once", at: datetimeLocal(new Date(schedule.runAt)) };
    case "webhook":
      return { kind: "webhook" };
  }
}

/** `2026-12-10T09:30` for an `<input type="datetime-local">`. */
export function datetimeLocal(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function clockTime(timeOfDay: string) {
  const [hours = "0", minutes = "0"] = timeOfDay.split(":");
  return new Date(2000, 0, 1, Number(hours), Number(minutes)).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Every weekday at 9:00 AM": a schedule as a person would say it. */
export function friendlyCadence(schedule: ScheduledTask["schedule"]) {
  switch (schedule.type) {
    case "fixed_time": {
      const days = schedule.weekdays ?? [];
      const at = clockTime(schedule.timeOfDay);
      if (days.length === 0 || days.length === 7) return `Every day at ${at}`;
      if (days.length === 5 && WORKDAYS.every((day) => days.includes(day))) {
        return `Every weekday at ${at}`;
      }
      return `${days.map((day) => WEEKDAY_NAMES[day % 7]).join(", ")} at ${at}`;
    }
    case "interval": {
      const minutes = Math.round(schedule.everyMs / 60_000);
      if (minutes < 60) return `Every ${minutes} minutes`;
      const hours = Math.round((minutes / 60) * 10) / 10;
      return hours === 1 ? "Every hour" : `Every ${hours} hours`;
    }
    case "once":
      return `On ${new Date(schedule.runAt).toLocaleString([], {
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
      })}`;
    case "webhook":
      return "Whenever something happens";
  }
}

const ROUTINE_EMOJI: ReadonlyArray<readonly [RegExp, string]> = [
  [/morning|briefing|day ahead|plan/i, "☀️"],
  [/evening|end of day|wrap|tomorrow/i, "🌙"],
  [/review|pr\b|pull request|train|merge/i, "🔍"],
  [/news|idea|read/i, "📰"],
  [/slack|message|inbox|mail/i, "💬"],
  [/meeting|calendar/i, "📅"],
  [/remind|follow/i, "⏰"],
];

export function routineEmoji(title: string) {
  return ROUTINE_EMOJI.find(([pattern]) => pattern.test(title))?.[1] ?? "🗂️";
}

/** A scheduler error, as something the dot would say about itself. */
export function friendlyTrouble(error: string | null | undefined) {
  if (!error) return "ran into a problem";
  if (/server was not running|missed/i.test(error)) return "missed a turn while T3 Code was closed";
  if (/queue|held/i.test(error)) return "got stuck behind an earlier task";
  if (/api|model|provider|rate|quota|unauth|credential/i.test(error)) {
    return "couldn't reach its AI model";
  }
  return "ran into a problem";
}

function standaloneImageAlt(paragraph: string): string | null {
  const segments = dotSegments(paragraph);
  const nonEmpty = segments.filter(
    (segment) => segment.kind !== "text" || segment.text.trim().length > 0,
  );
  return nonEmpty.length === 1 && nonEmpty[0]?.kind === "image" ? nonEmpty[0].alt : null;
}

/** Keeps consecutive standalone `Before` / `After` image paragraphs together in one bubble. */
function mergeBeforeAfterParagraphs(paragraphs: ReadonlyArray<string>): Array<string> {
  const merged: Array<string> = [];
  for (let index = 0; index < paragraphs.length; index++) {
    const current = paragraphs[index]!;
    const next = paragraphs[index + 1];
    const beforeAlt = standaloneImageAlt(current);
    const afterAlt = next !== undefined ? standaloneImageAlt(next) : null;
    if (beforeAlt !== null && afterAlt !== null && isBeforeAfterPair(beforeAlt, afterAlt)) {
      merged.push(`${current}\n\n${next}`);
      index += 1;
    } else {
      merged.push(current);
    }
  }
  return merged;
}

/** A reply as chat bubbles, plus the details the dot put after `---`. */
export function dotBubbles(reply: DotReply) {
  const lines = reply.body.split("\n");
  const rule = lines.findIndex((line) => /^\s*(---|\*\*\*|___)\s*$/.test(line));
  const main = rule === -1 ? reply.body : lines.slice(0, rule).join("\n");
  const details =
    rule === -1
      ? ""
      : lines
          .slice(rule + 1)
          .join("\n")
          .trim();
  const paragraphs = mergeBeforeAfterParagraphs([
    ...new Set([reply.lead, ...main.split(/\n\s*\n/)].map((each) => each.trim()).filter(Boolean)),
  ]);
  // A chat message is a few short lines: lists and anything past three go behind "More".
  const isList = (paragraph: string) =>
    paragraph.split("\n").filter((line) => /^\s*([-*+•]|\d+[.)])\s/.test(line)).length > 1;
  const MAX_BUBBLES = 3;
  const short = paragraphs.filter((paragraph) => !isList(paragraph));
  const bubbles = (short.length > 0 ? short : paragraphs).slice(0, MAX_BUBBLES);
  const overflow = paragraphs.filter((paragraph) => !bubbles.includes(paragraph)).join("\n\n");
  return { bubbles, more: [overflow, details].filter(Boolean).join("\n\n") || null };
}

export type DotChatItem =
  | {
      readonly kind: "you";
      readonly id: string;
      readonly messageId?: string;
      readonly at: number;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      readonly replyContext?: DotReplyContext | undefined;
      /** Sent while the dot was busy, and waiting for its turn. */
      readonly queued?: boolean;
      readonly ack?: DotMessageAck | null;
    }
  | {
      readonly kind: "dot";
      readonly id: string;
      readonly at: number;
      readonly level: DotLevel;
      readonly bubbles: ReadonlyArray<string>;
      readonly more: string | null;
      /** The routine that prompted it, when it wasn't me. */
      readonly source: string | null;
      /** The session whose report prompted it. */
      readonly session: ThreadId | null;
      readonly response: DotResponse | null;
    }
  | {
      readonly kind: "html-render";
      readonly id: string;
      readonly at: number;
      readonly htmlRender: HtmlRenderReference;
      /** The routine that prompted it, when it wasn't me and no text bubble preceded it. */
      readonly source: string | null;
      /** The session whose report prompted it, when no text bubble preceded it. */
      readonly session: ThreadId | null;
    }
  | {
      readonly kind: "typing";
      readonly id: string;
      readonly at: number;
      /** When the earliest pending ask started, so returning to the chat never replays the pause. */
      readonly since: number;
    }
  | {
      readonly kind: "note";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly retry: string | null;
    };

function sourceOf(trigger: DotTrigger) {
  if (trigger.kind !== "job") return null;
  if (trigger.title === HEARTBEAT_TITLE || trigger.title === EVENTS_TITLE) return null;
  return trigger.title;
}

/**
 * The thread as a chat, oldest first. Background runs only show when the dot had something to
 * say; what I ask always shows, with its answer or a note that it failed. While it works on
 * something I asked, one typing bubble shows at the very bottom, however many runs are pending.
 */
export function buildDotChat(entries: ReadonlyArray<DotFeedEntry>, name: string) {
  const items: Array<DotChatItem> = [];
  let typingSince: number | null = null;
  for (const entry of entries.toReversed()) {
    const askedAt =
      entry.trigger.kind === "you" || entry.trigger.kind === "hatch"
        ? entry.at
        : entry.steered.length > 0
          ? Math.max(entry.at, Math.min(...entry.steered.map((message) => message.at)))
          : null;
    const asked = askedAt !== null;
    if (entry.trigger.kind === "hatch") {
      items.push({
        kind: "note",
        id: `${entry.runId}:hatch`,
        at: entry.at,
        text: `🐣 ${name} hatched`,
        retry: null,
      });
    }
    const entryAck: DotMessageAck | null =
      entry.ack !== undefined
        ? entry.ack
        : entry.queued
          ? "queued"
          : entry.working
            ? "picked_up"
            : entry.failed
              ? null
              : "handled";
    if (
      entry.trigger.kind === "you" &&
      (entry.trigger.text || entry.trigger.attachments.length > 0)
    ) {
      items.push({
        kind: "you",
        id: `${entry.runId}:you`,
        ...(entry.trigger.messageId ? { messageId: entry.trigger.messageId } : {}),
        at: entry.at,
        text: entry.trigger.text,
        attachments: entry.trigger.attachments,
        ...(entry.trigger.replyContext ? { replyContext: entry.trigger.replyContext } : {}),
        ...(entry.queued ? { queued: true } : {}),
        ...(entryAck ? { ack: entryAck } : {}),
      });
    }
    entry.steered.forEach((message, index) => {
      items.push({
        kind: "you",
        id: `${entry.runId}:steered:${index}`,
        ...(message.messageId ? { messageId: message.messageId } : {}),
        at: Math.max(message.at, entry.at),
        text: message.text,
        attachments: message.attachments,
        ...(message.replyContext ? { replyContext: message.replyContext } : {}),
        ...(entryAck ? { ack: entryAck } : {}),
      });
    });
    const runFloorAt = Math.max(entry.at, ...entry.steered.map((message) => message.at));
    const replyAt = Math.max(entry.completedAt ?? entry.at, runFloorAt);
    const source = sourceOf(entry.trigger);
    const session = entry.trigger.kind === "session" ? entry.trigger.threadId : null;
    const htmlRenders = entry.htmlRenders;
    let attributedHeader = false;
    const takeHeader = () => {
      if (attributedHeader) return { source: null, session: null };
      attributedHeader = true;
      return { source, session };
    };
    const pushHtmlRender = (render: DotFeedEntryHtmlRender, renderAt: number) => {
      const header = takeHeader();
      items.push({
        kind: "html-render",
        id: `${entry.runId}:html-render:${render.id}`,
        at: renderAt,
        htmlRender: render.htmlRender,
        source: header.source,
        session: header.session,
      });
    };
    if (entry.working) {
      for (const render of htmlRenders) {
        pushHtmlRender(render, Math.max(render.at, runFloorAt));
      }
      if (askedAt !== null) typingSince = Math.min(typingSince ?? askedAt, askedAt);
      continue;
    }
    const beforeRenders = htmlRenders.filter((render) => render.placement === "before-reply");
    const afterRenders = htmlRenders.filter((render) => render.placement === "after-reply");
    const showTextReply =
      !entry.failed &&
      entry.reply !== null &&
      !(entry.reply.level === "quiet" && !asked) &&
      // Its answers to the app's setup notes are bookkeeping, unless it tagged news for me.
      !(
        entry.trigger.kind === "setup" &&
        entry.steered.length === 0 &&
        entry.reply.level !== "fyi" &&
        entry.reply.level !== "ping"
      );
    for (const render of beforeRenders) {
      pushHtmlRender(render, Math.min(Math.max(render.at, runFloorAt), replyAt));
    }
    if (showTextReply && entry.reply !== null) {
      const { bubbles, more } = dotBubbles(entry.reply);
      if (bubbles.length > 0 || more) {
        const header = takeHeader();
        items.push({
          kind: "dot",
          id: `${entry.runId}:dot`,
          at: replyAt,
          level: entry.reply.level,
          bubbles: bubbles.length > 0 ? bubbles : [entry.reply.headline || "👍"],
          more,
          source: header.source,
          session: header.session,
          response: entry.response,
        });
      }
    }
    for (const render of afterRenders) {
      pushHtmlRender(render, Math.max(render.at, replyAt));
    }
    if (entry.failed && asked) {
      items.push({
        kind: "note",
        id: `${entry.runId}:failed`,
        at: replyAt,
        text: `${name} couldn't answer that one.`,
        retry: entry.trigger.kind === "you" ? entry.trigger.text : null,
      });
    }
  }
  if (typingSince !== null) {
    // One stable id, so the bubble stays put while one run hands over to the next.
    const last = items.at(-1)?.at ?? typingSince;
    items.push({
      kind: "typing",
      id: "typing",
      at: Math.max(typingSince, last),
      since: typingSince,
    });
  }
  return items;
}

export const TYPING_DELAY_MS = 1_500;

/**
 * Pause before showing the typing bubble: only right after a message is sent in this open view,
 * never when navigating back to a chat where the dot is already working.
 */
export function typingDelayMs(input: {
  readonly since: number;
  readonly openedAt: number;
  readonly now: number;
}): number {
  if (input.since <= input.openedAt) return 0;
  const elapsed = Math.max(0, input.now - input.since);
  return Math.max(0, TYPING_DELAY_MS - elapsed);
}

const MARKDOWN_DESTINATION_BODY = String.raw`(?:<[^>\n]+>|(?:[^\s()\n]|\([^\s()\n]*\))+)`;
const MARKDOWN_TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?`;
const MARKDOWN_DESTINATION = new RegExp(
  String.raw`\]\(${MARKDOWN_DESTINATION_BODY}${MARKDOWN_TITLE}\)`,
  "g",
);
const MARKDOWN_IMAGE = new RegExp(
  String.raw`!\[([^\]\n]*)\]\((${MARKDOWN_DESTINATION_BODY})${MARKDOWN_TITLE}\)`,
  "g",
);

/** Short plain-text stand-in for Markdown media in notifications and compact quotes. */
export function dotMediaLabel(alt: string, kind: "image" | "video" | "audio"): string {
  const clean = alt.trim();
  return clean ? `[${clean}]` : `[${kind}]`;
}

/** Short plain-text stand-in for a Markdown image in notifications and compact quotes. */
export function dotImageLabel(alt: string): string {
  return dotMediaLabel(alt, "image");
}

/** A dot message as plain text: Markdown links and image destinations stay intact, formatting goes, line breaks hold. */
function stripFormatting(text: string) {
  const mark = String.fromCharCode(0xe000);
  let sentinel = mark;
  while (text.includes(sentinel)) sentinel += mark;
  const destinations: Array<string> = [];
  const masked = text.replace(MARKDOWN_DESTINATION, (match) => {
    const index = destinations.length;
    destinations.push(match);
    return `${sentinel}${index}${sentinel}`;
  });
  const unmasked = masked
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/gm, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1");
  if (destinations.length === 0) return unmasked;
  const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return unmasked.replace(
    new RegExp(`${escaped}(\\d+)${escaped}`, "g"),
    (_, index: string) => destinations[Number(index)] ?? "",
  );
}

/** For the system's notifications, which show plain text: links read as their labels, media as `[caption]`. */
export function notificationText(text: string) {
  return stripFormatting(text)
    .replace(MARKDOWN_IMAGE, (_, alt: string, dest: string) =>
      dotMediaLabel(alt, mediaKindFromPath(normalizeMarkdownLinkDestination(dest)) ?? "image"),
    )
    .replace(/\[([^\]\n]+)\]\((?:<[^>\n]+>|[^\s)]+)\)/g, "$1")
    .replace(/t3-thread:\/\/\S+/g, "a session")
    .replace(/\s+/g, " ")
    .trim();
}

export function plainText(text: string) {
  return stripFormatting(text).replace(/\n/g, "  \n");
}

export type DotImageSource = Exclude<MarkdownImageSource, { readonly _tag: "Blocked" }>;

export type DotSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string }
  | {
      readonly kind: "pr";
      readonly label: string;
      readonly url: string;
      readonly repo: string;
      readonly number: number;
      /** True when the link carried `#dot-preview` (or `#preview`) to opt into an inline showcase card. */
      readonly preview?: boolean;
    }
  | { readonly kind: "linear"; readonly id: string; readonly url: string | null }
  /** Something attached from T3's composer: a reply, a file, a terminal selection… */
  | { readonly kind: "context"; readonly label: string; readonly url: string }
  /** A T3 thread; `label` is the link's written text, null for a bare link. */
  | {
      readonly kind: "thread";
      readonly label: string | null;
      readonly url: string;
      readonly link: ThreadLink;
    }
  | {
      readonly kind: "image";
      readonly alt: string;
      readonly src: string;
      readonly source: DotImageSource;
    }
  | {
      readonly kind: "video";
      readonly alt: string;
      readonly src: string;
      readonly source: DotImageSource;
    }
  | {
      readonly kind: "audio";
      readonly alt: string;
      readonly src: string;
      readonly source: DotImageSource;
    };

export type DotImageSegment = Extract<DotSegment, { readonly kind: "image" }>;
export type DotMediaSegment = Extract<DotSegment, { readonly kind: "video" | "audio" }>;

export type DotBubbleBlock =
  | { readonly kind: "text"; readonly segments: ReadonlyArray<DotSegment> }
  | { readonly kind: "images"; readonly images: ReadonlyArray<DotImageSegment> }
  | { readonly kind: "media"; readonly media: DotMediaSegment };

const TOKEN = new RegExp(
  [
    String.raw`!\[([^\]\n]*)\]\((${MARKDOWN_DESTINATION_BODY})${MARKDOWN_TITLE}\)`,
    String.raw`\[([^\]\n]+)\]\(((?:https?|t3-thread|t3-context):\/\/[^\s)]+)\)`,
    String.raw`((?:https?|t3-thread):\/\/[^\s<>()]*[^\s<>().,!?:;'"])`,
  ].join("|"),
  "g",
);
const PULL_REQUEST = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#]\S*)?$/;
const LINEAR_ISSUE =
  /^https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]{1,9}-\d{1,6})(?:[/?#]\S*)?$/;

function dotMediaSource(
  rawDest: string,
  cwd: string | null,
): { readonly kind: "image" | "video" | "audio"; readonly source: DotImageSource } | null {
  const classified = classifyMarkdownImageSource(rawDest, cwd);
  if (classified._tag === "WorkspaceFile") {
    const kind = mediaKindFromPath(classified.path);
    return kind !== null ? { kind, source: classified } : null;
  }
  if (classified._tag === "Direct") {
    if (!/^https?:\/\//i.test(classified.uri)) return null;
    if (PULL_REQUEST.test(classified.uri) || LINEAR_ISSUE.test(classified.uri)) return null;
    const kind = mediaKindFromPath(classified.uri);
    return { kind: kind ?? "image", source: classified };
  }
  return null;
}

function pushSegments(target: Array<DotSegment>, incoming: ReadonlyArray<DotSegment>) {
  for (const segment of incoming) {
    const previous = target.at(-1);
    if (segment.kind === "text" && previous?.kind === "text") {
      target[target.length - 1] = { kind: "text", text: previous.text + segment.text };
    } else {
      target.push(segment);
    }
  }
}

function pushLinkSegment(target: Array<DotSegment>, label: string, url: string) {
  const pull = PULL_REQUEST.exec(url);
  const issue = LINEAR_ISSUE.exec(url);
  const thread = parseThreadLinkHref(url);
  const cleanPrUrl = pull ? stripPullRequestPreviewHash(url) : url;
  const preview = pull ? hasPullRequestPreviewHash(url) : false;
  target.push(
    url.startsWith("t3-context:")
      ? { kind: "context", label, url }
      : thread
        ? { kind: "thread", label: label === url ? null : label, url, link: thread }
        : pull
          ? {
              kind: "pr",
              label,
              url: cleanPrUrl,
              repo: pull[1] ?? "",
              number: Number(pull[2]),
              ...(preview ? { preview: true } : {}),
            }
          : issue && (label === url || label === issue[1])
            ? { kind: "linear", id: issue[1] ?? "", url }
            : { kind: "link", label, url },
  );
}

const REPLY_QUOTE_MAX_CHARS = 500;
const REPLY_BANNER_MAX_CHARS = 120;

export type DotReplyAuthor = "dot" | "you";

export interface DotSplitReply {
  readonly quote: string | null;
  readonly author: DotReplyAuthor | null;
  readonly targetMessageId: string | null;
  readonly text: string;
}

function normalizeReplyQuote(quote: string, maxChars: number = REPLY_QUOTE_MAX_CHARS) {
  const line = quote.replace(/\s+/g, " ").trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

/** Single-line preview for the composer's reply banner. */
export function replyBannerPreview(quote: string): string {
  return normalizeReplyQuote(quote, REPLY_BANNER_MAX_CHARS);
}

/** My message answering a bubble: a quote the dot reads as what I reply to. */
export function withReply(
  quote: string | null,
  text: string,
  options?: { readonly author?: DotReplyAuthor },
) {
  if (!quote) return text;
  const line = normalizeReplyQuote(quote);
  if (!line) return text;
  const prefix = options?.author === "you" ? "> You: " : "> ";
  return text.length > 0 ? `${prefix}${line}\n\n${text}` : `${prefix}${line}`;
}

export function splitReply(text: string, replyContext?: DotReplyContext | null): DotSplitReply {
  const firstRef = collectComposerContextReferences(text)[0];
  if (firstRef?.kind === "response" && firstRef.start === 0) {
    const matchedRecord =
      replyContext && replyContext.contextId === firstRef.contextId ? replyContext : null;
    const fallbackMessageId = firstRef.contextId.startsWith("response_")
      ? firstRef.contextId.slice("response_".length) || null
      : null;
    return {
      quote: matchedRecord?.text ?? firstRef.label,
      author: "dot",
      targetMessageId: matchedRecord?.messageId ?? fallbackMessageId,
      text: text.slice(firstRef.end).trimStart(),
    };
  }
  const selfMatch = /^> You: ([^\n]+)(?:\n\n([\s\S]*))?$/.exec(text);
  if (selfMatch) {
    return {
      quote: selfMatch[1] ?? null,
      author: "you",
      targetMessageId: null,
      text: selfMatch[2] ?? "",
    };
  }
  const match = /^> (.+)\n\n([\s\S]+)$/.exec(text);
  return match
    ? { quote: match[1] ?? null, author: "dot", targetMessageId: null, text: match[2] ?? "" }
    : { quote: null, author: null, targetMessageId: null, text };
}

function quoteMatchesCandidate(quote: string, candidate: string): boolean {
  const normalizedQuote = quote.replace(/\s+/g, " ").trim();
  const normalizedCandidate = candidate.replace(/\s+/g, " ").trim();
  if (!normalizedQuote || !normalizedCandidate) return false;
  if (normalizedCandidate === normalizedQuote) return true;
  if (normalizedQuote.endsWith("…")) {
    const prefix = normalizedQuote.slice(0, -1).trimEnd();
    if (prefix.length > 0 && normalizedCandidate.startsWith(prefix)) return true;
  }
  return normalizedCandidate.startsWith(normalizedQuote);
}

/** Finds the earlier chat item a reply quote points to, so clicking the quote pill can jump to it. */
export function findReplyTargetItemId(
  items: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly messageId?: string | undefined;
    readonly text?: string | undefined;
    readonly replyContext?: DotReplyContext | null | undefined;
    readonly bubbles?: ReadonlyArray<string> | undefined;
    readonly more?: string | null | undefined;
    readonly response?: DotResponse | null | undefined;
  }>,
  beforeIndex: number,
  reply: Pick<DotSplitReply, "quote" | "author" | "targetMessageId">,
): string | null {
  if (!reply.quote || !reply.author) return null;
  const limit = Math.min(beforeIndex, items.length);
  if (reply.targetMessageId) {
    for (let index = limit - 1; index >= 0; index--) {
      const candidate = items[index]!;
      if (
        reply.author === "dot" &&
        candidate.kind === "dot" &&
        candidate.response?.messageId === reply.targetMessageId
      ) {
        return candidate.id;
      }
      if (
        reply.author === "you" &&
        candidate.kind === "you" &&
        candidate.messageId === reply.targetMessageId
      ) {
        return candidate.id;
      }
    }
  }
  for (let index = limit - 1; index >= 0; index--) {
    const candidate = items[index]!;
    if (reply.author === "you" && candidate.kind === "you" && typeof candidate.text === "string") {
      const body = splitReply(candidate.text, candidate.replyContext).text;
      if (quoteMatchesCandidate(reply.quote, body)) return candidate.id;
    } else if (reply.author === "dot" && candidate.kind === "dot") {
      const bubbles = candidate.bubbles ?? [];
      if (bubbles.some((bubble) => quoteMatchesCandidate(reply.quote!, bubble))) {
        return candidate.id;
      }
      if (candidate.more && quoteMatchesCandidate(reply.quote, candidate.more)) {
        return candidate.id;
      }
      if (candidate.response && quoteMatchesCandidate(reply.quote, candidate.response.text)) {
        return candidate.id;
      }
    }
  }
  return null;
}

/** A PR title as a person reads it: no `feat(scope):` prefix, and a capital first letter. */
export function chipTitle(title: string) {
  const colon = title.indexOf(":");
  const rest = colon === -1 ? title.trim() : title.slice(colon + 1).trim();
  const text = rest || title.trim();
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

const BARE_REFERENCE = /(^|[\s(])#(\d{3,7})\b/g;

/** Linear keys such as `ENG-123` in plain text, then bare `#123`s. */
function bareReferences(text: string, repo: string | null): Array<DotSegment> {
  const segments: Array<DotSegment> = [];
  let from = 0;
  for (const { index, id } of linearKeyMatches(text)) {
    if (index > from) segments.push(...pullRequestNumbers(text.slice(from, index), repo));
    segments.push({ kind: "linear", id, url: null });
    from = index + id.length;
  }
  if (from < text.length) segments.push(...pullRequestNumbers(text.slice(from), repo));
  return segments;
}

/** Bare `#123` references in plain text, as chips of `repo` when the chat knows which repo it talks about. */
function pullRequestNumbers(text: string, repo: string | null): Array<DotSegment> {
  if (repo === null) return [{ kind: "text", text }];
  const segments: Array<DotSegment> = [];
  let from = 0;
  for (const match of text.matchAll(BARE_REFERENCE)) {
    const start = match.index + (match[1]?.length ?? 0);
    if (start > from) segments.push({ kind: "text", text: text.slice(from, start) });
    const number = Number(match[2]);
    segments.push({
      kind: "pr",
      label: `#${number}`,
      url: `https://github.com/${repo}/pull/${number}`,
      repo,
      number,
    });
    from = match.index + match[0].length;
  }
  if (from < text.length) segments.push({ kind: "text", text: text.slice(from) });
  return segments;
}

/** The repo the chat's PR links point to most, for the bare `#123` it mentions. */
export function usualRepo(texts: ReadonlyArray<string>) {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const match of text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/g)) {
      const repo = match[1] ?? "";
      counts.set(repo, (counts.get(repo) ?? 0) + 1);
    }
  }
  return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** A bubble as text, links, chips and images. */
export function dotSegments(
  text: string,
  repo: string | null = null,
  cwd: string | null = null,
): Array<DotSegment> {
  const clean = stripFormatting(text);
  const segments: Array<DotSegment> = [];
  let from = 0;
  for (const match of clean.matchAll(TOKEN)) {
    if (match.index > from) {
      pushSegments(segments, bareReferences(clean.slice(from, match.index), repo));
    }
    const imageDest = match[2];
    if (imageDest !== undefined) {
      const alt = match[1] ?? "";
      const dest = normalizeMarkdownLinkDestination(imageDest);
      if (dest.startsWith("t3-context://")) {
        segments.push({ kind: "context", label: alt || dest, url: dest });
      } else {
        const media = dotMediaSource(imageDest, cwd);
        if (media !== null) {
          segments.push({ kind: media.kind, alt, src: dest, source: media.source });
        } else if (/^(?:https?|t3-thread):\/\//i.test(dest)) {
          pushLinkSegment(segments, alt || dest, dest);
        } else {
          pushSegments(segments, bareReferences(match[0], repo));
        }
      }
    } else {
      const url = match[4] ?? match[5] ?? "";
      const label = match[3] ?? url;
      pushLinkSegment(segments, label, url);
    }
    from = match.index + match[0].length;
  }
  if (from < clean.length) pushSegments(segments, bareReferences(clean.slice(from), repo));
  return segments;
}

function isWhitespaceOnly(segments: ReadonlyArray<DotSegment>) {
  return segments.every((segment) => segment.kind === "text" && segment.text.trim().length === 0);
}

function trimTextBlock(segments: ReadonlyArray<DotSegment>, edge: "start" | "end" | "both") {
  const copy = [...segments];
  if (edge === "start" || edge === "both") {
    while (copy.length > 0 && copy[0]?.kind === "text") {
      const trimmed = copy[0].text.replace(/^\s+/, "");
      if (trimmed.length === 0) {
        copy.shift();
      } else {
        copy[0] = { kind: "text", text: trimmed };
        break;
      }
    }
  }
  if (edge === "end" || edge === "both") {
    while (copy.length > 0) {
      const last = copy[copy.length - 1];
      if (last?.kind !== "text") break;
      const trimmed = last.text.replace(/\s+$/, "");
      if (trimmed.length === 0) {
        copy.pop();
      } else {
        copy[copy.length - 1] = { kind: "text", text: trimmed };
        break;
      }
    }
  }
  return copy;
}

/** Splits a bubble's segments into text paragraphs, image groups, and standalone media blocks. */
export function dotBubbleBlocks(segments: ReadonlyArray<DotSegment>): Array<DotBubbleBlock> {
  if (
    !segments.some(
      (segment) => segment.kind === "image" || segment.kind === "video" || segment.kind === "audio",
    )
  ) {
    return segments.length > 0 ? [{ kind: "text", segments }] : [];
  }
  const blocks: Array<DotBubbleBlock> = [];
  let pendingText: Array<DotSegment> = [];
  let pendingImages: Array<DotImageSegment> = [];
  let seenMedia = false;

  const flushText = (edge: "start" | "end" | "both") => {
    if (pendingText.length === 0) return;
    const trimmed = trimTextBlock(pendingText, edge);
    pendingText = [];
    if (trimmed.length > 0) blocks.push({ kind: "text", segments: trimmed });
  };

  const flushImages = () => {
    if (pendingImages.length === 0) return;
    blocks.push({ kind: "images", images: pendingImages });
    pendingImages = [];
  };

  for (const segment of segments) {
    if (segment.kind === "image") {
      if (isWhitespaceOnly(pendingText)) {
        pendingText = [];
      } else {
        flushImages();
        flushText(seenMedia ? "both" : "end");
      }
      pendingImages.push(segment);
      seenMedia = true;
    } else if (segment.kind === "video" || segment.kind === "audio") {
      if (isWhitespaceOnly(pendingText)) {
        pendingText = [];
      } else {
        flushImages();
        flushText(seenMedia ? "both" : "end");
      }
      flushImages();
      blocks.push({ kind: "media", media: segment });
      seenMedia = true;
    } else if (pendingImages.length > 0 && segment.kind === "text" && segment.text.trim() === "") {
      pendingText.push(segment);
    } else {
      if (pendingImages.length > 0) flushImages();
      pendingText.push(segment);
    }
  }
  if (pendingImages.length > 0) flushImages();
  if (!isWhitespaceOnly(pendingText)) flushText(seenMedia ? "start" : "both");
  return blocks;
}

/** Gap that inserts a centered timestamp divider in Dot chat (also breaks bubble clusters). */
export const DOT_STAMP_GAP_MS = 45 * 60_000;

/** Maximum gap between consecutive same-sender messages that still lock into one bubble cluster. */
export const DOT_CLUSTER_GAP_MS = 5 * 60_000;

export type DotBubblePosition = "single" | "first" | "middle" | "last";

export function dotBubblePosition(
  groupedWithPrevious: boolean,
  groupedWithNext: boolean,
): DotBubblePosition {
  if (groupedWithPrevious && groupedWithNext) return "middle";
  if (groupedWithPrevious) return "last";
  if (groupedWithNext) return "first";
  return "single";
}

export function dotBubbleCornerClassName(
  side: "left" | "right",
  position: DotBubblePosition,
): string {
  const groupedPrev = position === "middle" || position === "last";
  const groupedNext = position === "first" || position === "middle";
  if (side === "left") {
    if (groupedPrev && groupedNext) return "rounded-3xl rounded-tl-md rounded-bl-md";
    if (groupedPrev) return "rounded-3xl rounded-tl-md";
    if (groupedNext) return "rounded-3xl rounded-bl-md";
    return "rounded-3xl";
  }
  if (groupedPrev && groupedNext) return "rounded-3xl rounded-tr-md rounded-br-md";
  if (groupedPrev) return "rounded-3xl rounded-tr-md";
  if (groupedNext) return "rounded-3xl rounded-br-md";
  return "rounded-3xl";
}

export type DotBubbleGroupItem =
  | {
      readonly kind: "you";
      readonly at: number;
      readonly hasText: boolean;
      readonly hasQuote: boolean;
      readonly hasImages: boolean;
      readonly hasBottomFooter: boolean;
      readonly hasReaction: boolean;
    }
  | {
      readonly kind: "dot";
      readonly at: number;
      readonly ping: boolean;
      readonly hasHeader: boolean;
      readonly hasMore: boolean;
      readonly bubbles: ReadonlyArray<{
        readonly mediaOnly: boolean;
        readonly hasVisualPrs: boolean;
      }>;
    }
  | {
      readonly kind: "other";
      readonly at: number;
    };

export interface DotItemBubbleGrouping {
  readonly groupedWithPrevious: boolean;
  readonly groupedWithNext: boolean;
  readonly afterReaction: boolean;
  readonly bubbles: ReadonlyArray<{
    readonly groupedWithPrevious: boolean;
    readonly groupedWithNext: boolean;
    readonly position: DotBubblePosition;
  }>;
}

function canGroupAdjacentItems(previous: DotBubbleGroupItem, current: DotBubbleGroupItem): boolean {
  if (current.at - previous.at > DOT_CLUSTER_GAP_MS) return false;
  if (previous.kind === "you" && current.kind === "you") {
    return (
      previous.hasText &&
      current.hasText &&
      !previous.hasBottomFooter &&
      !previous.hasReaction &&
      !current.hasQuote &&
      !current.hasImages
    );
  }
  if (previous.kind === "dot" && current.kind === "dot") {
    const prevLast = previous.bubbles.at(-1);
    const currFirst = current.bubbles[0];
    return (
      previous.ping === current.ping &&
      !previous.hasMore &&
      !current.hasHeader &&
      prevLast !== undefined &&
      !prevLast.mediaOnly &&
      !prevLast.hasVisualPrs &&
      currFirst !== undefined &&
      !currFirst.mediaOnly
    );
  }
  return false;
}

/** Computes cohesive messaging-app cluster positions across and within Dot timeline items. */
export function computeDotBubbleGrouping(
  items: ReadonlyArray<DotBubbleGroupItem>,
): Array<DotItemBubbleGrouping> {
  const connectedToPrev = items.map((item, index) => {
    const previous = items[index - 1];
    return previous !== undefined && canGroupAdjacentItems(previous, item);
  });

  return items.map((item, index) => {
    const previous = items[index - 1];
    const groupedWithPrevious = connectedToPrev[index] === true;
    const groupedWithNext = connectedToPrev[index + 1] === true;
    const afterReaction =
      previous !== undefined &&
      previous.kind === "you" &&
      previous.hasReaction &&
      item.kind === "you" &&
      item.at - previous.at <= DOT_STAMP_GAP_MS;

    if (item.kind !== "dot") {
      return { groupedWithPrevious, groupedWithNext, afterReaction, bubbles: [] };
    }

    const bubbles = item.bubbles.map((bubble, bubbleIndex) => {
      if (bubble.mediaOnly) {
        return { groupedWithPrevious: false, groupedWithNext: false, position: "single" as const };
      }
      const prevBubble = item.bubbles[bubbleIndex - 1];
      const nextBubble = item.bubbles[bubbleIndex + 1];
      const bubblePrev =
        bubbleIndex === 0
          ? groupedWithPrevious
          : prevBubble !== undefined && !prevBubble.mediaOnly && !prevBubble.hasVisualPrs;
      const bubbleNext =
        bubbleIndex === item.bubbles.length - 1
          ? groupedWithNext
          : !bubble.hasVisualPrs && nextBubble !== undefined && !nextBubble.mediaOnly;
      return {
        groupedWithPrevious: bubblePrev,
        groupedWithNext: bubbleNext,
        position: dotBubblePosition(bubblePrev, bubbleNext),
      };
    });

    return { groupedWithPrevious, groupedWithNext, afterReaction, bubbles };
  });
}
