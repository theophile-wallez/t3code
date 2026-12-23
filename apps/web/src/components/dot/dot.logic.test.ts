import { MessageId, RunId, ScheduledTaskId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { dotAskId, nextDotQueueMove } from "./dotQueue.logic";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDotFeed,
  chipTitle,
  cadenceSchedule,
  computeDotBubbleGrouping,
  dotQuestionAnswerText,
  DOT_CLUSTER_GAP_MS,
  DOT_STAMP_GAP_MS,
  dotBubbleCornerClassName,
  dotBubblePosition,
  dotJobInstructions,
  dotJobPrompt,
  dotJobRoute,
  rehomeDotJob,
  dotJobTitle,
  dotMood,
  dotRunAck,
  findReplyTargetItemId,
  friendlyCadence,
  buildDotChat,
  notificationText,
  dotAsk,
  dotMidRunAsk,
  dotBubbles,
  dotImageLabel,
  dotMoreHint,
  parseDotReply,
  replyBannerPreview,
  splitReply,
  TYPING_DELAY_MS,
  typingDelayMs,
  usualRepo,
  withReply,
  SETUP_MARKER,
  scheduleCadence,
  WORKDAYS,
  type DotBubbleGroupItem,
} from "./dot.logic";

describe("dotMoreHint", () => {
  it("says how much Show more opens, in words, reading time and media", () => {
    expect(dotMoreHint("Merged.")).toBe("1 word");
    expect(dotMoreHint("See [the PR](https://github.com/acme/app/pull/1) for **details**.")).toBe(
      "5 words",
    );
    expect(dotMoreHint("word ".repeat(600))).toBe("3 min read");
    expect(dotMoreHint("Before and after\n\n![Before](/tmp/a.png)\n![After](/tmp/b.png)")).toBe(
      "3 words · 2 images",
    );
    expect(dotMoreHint("![](/tmp/demo.mp4)")).toBe("1 video");
  });
});

describe("parseDotReply", () => {
  it("reads the tag line, tolerating Markdown around it", () => {
    expect(parseDotReply("[ping] PR #12 needs you\n\nAlex asked for changes.")).toEqual({
      level: "ping",
      headline: "PR #12 needs you",
      lead: "PR #12 needs you",
      body: "PR #12 needs you\n\nAlex asked for changes.",
    });
    expect(parseDotReply("**[FYI]** Two PRs merged").level).toBe("fyi");
    expect(parseDotReply("[quiet]\nNothing changed since 9:00.").headline).toBe(
      "Nothing changed since 9:00.",
    );
  });

  it("reads tags behind a heading or bullet and keeps code in the headline", () => {
    expect(parseDotReply("## [ping] Fix `foo`")).toMatchObject({
      level: "ping",
      headline: "Fix `foo`",
    });
    expect(parseDotReply("- **[fyi] Two merged**")).toMatchObject({
      level: "fyi",
      headline: "Two merged",
    });
  });

  it("reads a tag next to a reply header, on its line, the next one or before it", () => {
    for (const text of [
      "[keep it, au pire](t3-reply:)\n[fyi] Noted, the rename stays.",
      "[keep it, au pire](t3-reply:)\n\n[fyi] Noted, the rename stays.",
      "[keep it, au pire](t3-reply:) [fyi] Noted, the rename stays.",
      "[fyi] [keep it, au pire](t3-reply:) Noted, the rename stays.",
      "[fyi]\n[keep it, au pire](t3-reply:) Noted, the rename stays.",
    ]) {
      expect(parseDotReply(text)).toMatchObject({
        level: "fyi",
        headline: "Noted, the rename stays.",
        body: expect.stringMatching(
          /^\[keep it, au pire\]\(t3-reply:\)\s+Noted, the rename stays\.$/,
        ),
      });
    }
    expect(parseDotReply("[keep it](t3-reply:)\n[fyi]\nNoted.").body).toBe(
      "[keep it](t3-reply:)\nNoted.",
    );
  });

  it("strips each reply block's tag and routes on the loudest", () => {
    const reply = parseDotReply(
      "[why is admin slow](t3-reply:)\n[fyi] Cold compile.\n\n[ping] [rebase the stack](t3-reply:pip-ask:aaa) Conflict, I need you.",
    );
    expect(reply.level).toBe("ping");
    expect(reply.body).toBe(
      "[why is admin slow](t3-reply:) Cold compile.\n\n[rebase the stack](t3-reply:pip-ask:aaa) Conflict, I need you.",
    );
    // A tag elsewhere in the text, and a quote link, stay as written.
    expect(parseDotReply("[quiet] ok\n\n[slow](t3-quote:) [ping] is literal").body).toBe(
      "ok\n\n[slow](t3-quote:) [ping] is literal",
    );
  });

  it("treats an untagged reply as chat, headlined by its first line", () => {
    expect(parseDotReply("## Sure!\nI'll watch it.")).toEqual({
      level: "chat",
      headline: "Sure!",
      lead: "",
      body: "## Sure!\nI'll watch it.",
    });
  });
});

describe("job prompts", () => {
  it("keeps a routed webhook in Pip settings without moving it back into interactive chat", () => {
    const dot = {
      environmentId: "env",
      threadId: "home",
      projectId: "project",
      eventsJobId: "live",
    };
    const job = {
      id: "live",
      projectId: "project",
      threadId: ThreadId.make("dispatcher"),
      schedule: { type: "webhook" as const },
      prompt: "Send results to environmentId env threadId home, keep {{body.events}}",
    };
    const next = ThreadId.make("new");
    expect(dotJobRoute(dot, job)).toBe("dispatcher");
    expect(rehomeDotJob(dot, job, next)).toEqual({
      threadId: "dispatcher",
      prompt: "Send results to environmentId env threadId new, keep {{body.events}}",
    });
    expect(dotJobRoute(dot, { ...job, id: "unrelated" })).toBeNull();
    expect(dotJobRoute(dot, { ...job, projectId: "other" })).toBeNull();
    const routine = { ...job, id: "other", threadId: ThreadId.make("home") };
    expect(dotJobRoute(dot, routine)).toBe("home");
    expect(rehomeDotJob(dot, routine, next)).toEqual({ threadId: next });
  });

  it("round-trips the title and the user's words through the rules", () => {
    const prompt = dotJobPrompt({
      name: "Pip",
      memory: "~/.t3-dots/pip/memory.md",
      autonomy: "helper",
      home: { environmentId: "env-1", threadId: "pip-thread" },
      title: "Watch my PRs",
      instructions: "Check reviews.\n\n---\nKeep this line.",
    });
    expect(dotJobTitle(prompt)).toBe("Watch my PRs");
    expect(dotJobInstructions(prompt)).toBe("Check reviews.\n\n---\nKeep this line.");
    expect(prompt).toContain("~/.t3-dots/pip/memory.md");
    expect(prompt).toContain("threadId `pip-thread`");
    expect(dotJobInstructions("A prompt the dot wrote itself")).toBe(
      "A prompt the dot wrote itself",
    );
  });
});

describe("cadence", () => {
  it("keeps custom weekdays and round-trips the presets", () => {
    expect(scheduleCadence({ type: "fixed_time", timeOfDay: "8:05", weekdays: [1, 3] })).toEqual({
      kind: "daily",
      time: "08:05",
      weekdays: [1, 3],
    });
    expect(cadenceSchedule({ kind: "daily", time: "09:00", weekdays: WORKDAYS })).toEqual({
      type: "fixed_time",
      timeOfDay: "09:00",
      weekdays: [1, 2, 3, 4, 5],
    });
    expect(scheduleCadence({ type: "interval", everyMs: 15 * 60_000 })).toEqual({
      kind: "every",
      hours: 0.25,
    });
    expect(cadenceSchedule({ kind: "every", hours: 3 })).toEqual({
      type: "interval",
      everyMs: 3 * 3_600_000,
    });
    const once = cadenceSchedule({ kind: "once", at: "2026-12-24T09:30" });
    expect(once.type === "once" && /^2026-12-24T09:30:00[+-]\d{2}:\d{2}$/.test(once.runAt)).toBe(
      true,
    );
  });
});

describe("Pip queue priority", () => {
  const entry = (id: string, ask = false) => {
    const runId = RunId.make(id);
    const messageId = MessageId.make(`message:${id}`);
    return {
      run: { id: runId, userMessageId: ask ? dotAskId(messageId) : messageId },
      message: { runId, role: "user", createdBy: "user", creationSource: "web" } as const,
    };
  };

  it("keeps user order through interleaved scheduled jobs, callbacks and racing updates", () => {
    const first = entry("first", true);
    const second = entry("second", true);
    const timer = entry("timer");
    const job = {
      ...timer,
      message: { ...timer.message, scheduledTaskId: ScheduledTaskId.make("task") },
    };
    const agent = entry("agent");
    const callback = {
      ...agent,
      message: { ...agent.message, senderThreadId: ThreadId.make("worker") },
    };
    const move = nextDotQueueMove([job, first, callback, second]);
    expect(move).toMatchObject({ runId: first.run.id, beforeRunId: job.run.id });
    expect(nextDotQueueMove([job, first, callback])).toEqual(move);
    expect(nextDotQueueMove([first, job, callback, second])).toMatchObject({
      runId: second.run.id,
      beforeRunId: job.run.id,
    });
    expect(nextDotQueueMove([first, second, job, callback])).toBeNull();
    expect(nextDotQueueMove([first, callback, second])?.beforeRunId).toBe(callback.run.id);
    expect(nextDotQueueMove([job, entry("untagged"), second])).toBeNull();
    expect(nextDotQueueMove([job, { run: first.run }, second])).toBeNull();
    expect(
      nextDotQueueMove([job, { ...first, message: { ...first.message, createdBy: "agent" } }]),
    ).toBeNull();
  });
});

describe("buildDotFeed", () => {
  const run = (id: string, at: number, status = "completed") => ({
    id,
    userMessageId: `u-${id}`,
    status,
    requestedAt: at,
    completedAt: status === "completed" ? at + 1 : null,
  });

  it("pairs each run with its trigger and its last reply, newest first", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["task-1", "Morning briefing"]]),
      runs: [run("a", 1), run("b", 2), run("c", 3, "running")],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        { id: "m1", role: "assistant", text: "thinking", runId: "a", streaming: false },
        { id: "m2", role: "assistant", text: "[fyi] Hi!", runId: "a", streaming: false },
        {
          id: "u-b",
          role: "user",
          text: "⏰ Job: Old title\n\nDo it",
          runId: "b",
          scheduledTaskId: "task-1",
          streaming: false,
        },
        { id: "m3", role: "assistant", text: "[quiet] Nothing new", runId: "b", streaming: false },
        { id: "u-c", role: "user", text: "Check my PRs now", runId: "c", streaming: false },
      ],
    });
    expect(feed.map((entry) => entry.runId)).toEqual(["c", "b", "a"]);
    expect(feed[0]).toMatchObject({ working: true, reply: null, trigger: { kind: "you" } });
    expect(feed[1]).toMatchObject({
      trigger: { kind: "job", title: "Morning briefing" },
      reply: { level: "quiet" },
    });
    expect(feed[2]).toMatchObject({ trigger: { kind: "hatch" }, reply: { headline: "Hi!" } });
  });

  it("streams a routed answer but not commentary, partial tags or a quiet background turn", () => {
    const preview = (text: string, options: { commentary?: boolean; background?: boolean } = {}) =>
      buildDotChat(
        buildDotFeed({
          taskTitles: new Map(),
          runs: [run("a", 1), run("b", 2, "running")],
          messages: [
            {
              id: "u-b",
              role: "user",
              runId: "b",
              streaming: false,
              text: "Check",
              ...(options.background ? { scheduledTaskId: "routine" } : {}),
            },
            {
              id: "answer",
              role: "assistant",
              runId: "b",
              streaming: true,
              text,
              commentary: options.commentary ?? false,
            },
          ],
        }),
        "Pip",
      );
    expect(preview("[fy").at(-1)?.kind).toBe("typing");
    expect(preview("Working", { commentary: true }).at(-1)?.kind).toBe("typing");
    expect(preview("[quiet] Nothing", { background: true })).toEqual([]);
    expect(preview("[fyi] **Ready**").at(-1)).toMatchObject({
      kind: "dot",
      streaming: true,
      bubbles: ["**Ready**"],
    });
  });

  it("shows one typing bubble, at the bottom, however many of my messages are pending", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [run("a", 1), run("b", 2, "running"), run("c", 3, "queued")],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        { id: "m", role: "assistant", text: "[fyi] Hi!", runId: "a", streaming: false },
        {
          id: "u-b",
          role: "user",
          text: "Make threads look the same",
          runId: "b",
          streaming: false,
        },
        { id: "s", role: "user", text: "And one more thing", runId: "b", streaming: false },
        {
          id: "u-c",
          role: "user",
          text: "btw, suggest this yourself",
          runId: "c",
          streaming: false,
        },
      ],
    });
    const chat = buildDotChat(feed, "Pip");
    expect(chat.filter((item) => item.kind === "typing")).toHaveLength(1);
    expect(chat.map((item) => (item.kind === "you" ? item.text : item.kind))).toEqual([
      "note",
      "dot",
      "Make threads look the same",
      "And one more thing",
      "btw, suggest this yourself",
      "typing",
    ]);
    expect(chat.at(-1)).toMatchObject({ kind: "typing", since: 2 });
    expect(chat.at(-2)).toMatchObject({
      kind: "you",
      messageId: "u-c",
      queued: true,
      ack: "queued",
    });
    expect(chat.at(-3)).toMatchObject({
      kind: "you",
      messageId: "s",
      ack: "picked_up",
    });
    expect(chat.at(-3)).not.toHaveProperty("queued");
    expect(chat.at(-4)).toMatchObject({
      kind: "you",
      messageId: "u-b",
      ack: "picked_up",
    });
  });

  it("routes and shows a reply whose tag follows its reply header", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [run("a", 1), run("b", 2)],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        { id: "m", role: "assistant", text: "[fyi] Hi!", runId: "a", streaming: false },
        { id: "u-b", role: "user", text: "keep it, au pire", runId: "b", streaming: false },
        {
          id: "r",
          role: "assistant",
          text: "[keep it, au pire](t3-reply:)\n[fyi] Noted, the rename stays.",
          runId: "b",
          streaming: false,
        },
      ],
    });
    expect(buildDotChat(feed, "Pip").at(-1)).toMatchObject({
      kind: "dot",
      level: "fyi",
      bubbles: ["[keep it, au pire](t3-reply:) Noted, the rename stays."],
    });
  });

  it("does not show typing for a queued skill behind a running background task", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [run("job", 1, "running"), run("ask", 2, "queued")],
      messages: [
        {
          id: "u-job",
          role: "user",
          text: "Check",
          scheduledTaskId: "job",
          runId: "job",
          streaming: false,
        },
        { id: "u-ask", role: "user", text: "$sample-review", runId: "ask", streaming: false },
      ],
    });
    expect(buildDotChat(feed, "Pip")).toMatchObject([
      { kind: "you", text: "$sample-review", queued: true, ack: "queued" },
    ]);
  });

  it("maps run statuses to user message ack states (queued, picked_up, handled, none)", () => {
    expect(dotRunAck("queued")).toBe("queued");
    expect(dotRunAck("preparing")).toBe("queued");
    expect(dotRunAck("starting")).toBe("queued");
    expect(dotRunAck("running")).toBe("picked_up");
    expect(dotRunAck("waiting")).toBe("picked_up");
    expect(dotRunAck("completed")).toBe("handled");
    expect(dotRunAck("failed")).toBeNull();
    expect(dotRunAck("cancelled")).toBeNull();
    expect(dotRunAck("interrupted")).toBeNull();

    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        run("a", 1, "completed"),
        run("b", 2, "completed"),
        run("c", 3, "preparing"),
        run("d", 4, "failed"),
      ],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        { id: "m-a", role: "assistant", text: "[fyi] Hi!", runId: "a", streaming: false },
        { id: "u-b", role: "user", text: "First task", runId: "b", streaming: false },
        { id: "m-b", role: "assistant", text: "[fyi] Done!", runId: "b", streaming: false },
        { id: "u-c", role: "user", text: "Starting task", runId: "c", streaming: false },
        { id: "u-d", role: "user", text: "Broken task", runId: "d", streaming: false },
      ],
    });
    const chat = buildDotChat(feed, "Pip");
    const youItems = chat.filter((item) => item.kind === "you");
    expect(youItems).toEqual([
      expect.objectContaining({ messageId: "u-b", text: "First task", ack: "handled" }),
      expect.objectContaining({ messageId: "u-c", text: "Starting task", ack: "queued" }),
      expect.objectContaining({ messageId: "u-d", text: "Broken task" }),
    ]);
    expect(youItems[2]).not.toHaveProperty("ack");
  });

  it("tracks typing start from the steered message when the user interrupts a background job", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job-1", "Heartbeat"]]),
      runs: [run("a", 1_000), run("b", 2_000, "running")],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false, at: 1_000 },
        {
          id: "m-a",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "a",
          streaming: false,
          at: 1_001,
        },
        {
          id: "u-b",
          role: "user",
          text: "⏰ Job: Heartbeat\n\nCheck in",
          runId: "b",
          scheduledTaskId: "job-1",
          streaming: false,
          at: 2_000,
        },
        {
          id: "s-1",
          role: "user",
          text: "Check the build",
          runId: "b",
          streaming: false,
          at: 9_000,
        },
        {
          id: "s-2",
          role: "user",
          text: "And the tests",
          runId: "b",
          streaming: false,
          at: 11_000,
        },
      ],
    });
    expect(buildDotChat(feed, "Pip").at(-1)).toMatchObject({
      kind: "typing",
      at: 11_000,
      since: 9_000,
    });
  });

  it("keeps a message steered into a promoted queued job after earlier turns", () => {
    const taskTitles = new Map([["news-job", "News ideas"]]);
    const baseMessages = [
      {
        id: "u-hatch",
        role: "user" as const,
        text: "You are Pip…",
        runId: "r-1",
        streaming: false,
        at: 1_000,
      },
      {
        id: "m-hatch",
        role: "assistant" as const,
        text: "[fyi] Hi!",
        runId: "r-1",
        streaming: false,
        at: 1_100,
      },
      {
        id: "u-job",
        role: "user" as const,
        text: "⏰ Job: News ideas\n\nFind ideas",
        runId: "r-189",
        scheduledTaskId: "news-job",
        streaming: false,
        at: 2_000,
      },
      {
        id: "u-sleep-1",
        role: "user" as const,
        text: "Man every time I come back to t3 code",
        runId: "r-194",
        streaming: false,
        at: 50_000,
      },
      {
        id: "u-sleep-2",
        role: "user" as const,
        text: "whenever the mac sleep and I unlock",
        runId: "r-194",
        streaming: false,
        at: 50_100,
      },
      {
        id: "m-sleep",
        role: "assistant" as const,
        text: "[fyi] Ugh, that's super annoying.",
        runId: "r-194",
        streaming: false,
        at: 51_000,
      },
      {
        id: "u-steered-2",
        role: "user" as const,
        text: "second steered follow-up",
        runId: "r-189",
        streaming: false,
        at: 52_500,
      },
      {
        id: "u-steered-1",
        role: "user" as const,
        text: "Can you brief me on what's missing?",
        runId: "r-189",
        streaming: false,
        at: 52_000,
      },
    ];

    for (const promoted of [
      { status: "running", startedAt: 51_500 },
      { status: "starting", startedAt: null },
    ]) {
      const feed = buildDotFeed({
        taskTitles,
        runs: [
          {
            id: "r-1",
            userMessageId: "u-hatch",
            status: "completed",
            ordinal: 1,
            requestedAt: 1_000,
            startedAt: 1_010,
            completedAt: 1_100,
          },
          {
            id: "r-194",
            userMessageId: "u-sleep-1",
            status: "completed",
            ordinal: 194,
            requestedAt: 50_000,
            startedAt: 50_010,
            completedAt: 51_000,
          },
          {
            id: "r-189",
            userMessageId: "u-job",
            status: promoted.status,
            ordinal: 195,
            requestedAt: 2_000,
            startedAt: promoted.startedAt,
            completedAt: null,
          },
        ],
        messages: baseMessages,
      });
      const chat = buildDotChat(feed, "Pip");
      expect(chat.map((item) => (item.kind === "you" ? item.text : item.kind))).toEqual([
        "note",
        "dot",
        "Man every time I come back to t3 code",
        "whenever the mac sleep and I unlock",
        "dot",
        "Can you brief me on what's missing?",
        "second steered follow-up",
        "typing",
      ]);
      expect(chat.map((item) => item.at)).toEqual([
        1_010, 1_100, 50_010, 50_100, 51_000, 52_000, 52_500, 52_500,
      ]);
      expect(chat.at(-1)).toMatchObject({ kind: "typing", since: 52_000 });
    }
  });

  it("keeps overtaken queued runs at the bottom and orders promoted replies by execution", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job-1", "News ideas"]]),
      runs: [
        {
          id: "r-1",
          userMessageId: "u-1",
          status: "completed",
          ordinal: 1,
          requestedAt: 1_000,
          startedAt: 1_000,
          completedAt: 1_100,
        },
        {
          id: "r-queued-old",
          userMessageId: "u-q1",
          status: "queued",
          ordinal: 2,
          queuePosition: 1,
          requestedAt: 2_000,
          startedAt: null,
          completedAt: null,
        },
        {
          id: "r-3",
          userMessageId: "u-3",
          status: "completed",
          ordinal: 3,
          requestedAt: 5_000,
          startedAt: 5_000,
          completedAt: 5_500,
        },
        {
          id: "r-job",
          userMessageId: "u-job",
          status: "completed",
          ordinal: 4,
          requestedAt: 1_500,
          startedAt: 5_600,
          completedAt: 6_000,
        },
        {
          id: "r-queued-new",
          userMessageId: "u-q2",
          status: "queued",
          ordinal: 5,
          queuePosition: 2,
          requestedAt: 6_100,
          startedAt: null,
          completedAt: null,
        },
      ],
      messages: [
        {
          id: "u-1",
          role: "user",
          text: "You are Pip…",
          runId: "r-1",
          streaming: false,
          at: 1_000,
        },
        {
          id: "m-1",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r-1",
          streaming: false,
          at: 1_100,
        },
        {
          id: "u-3",
          role: "user",
          text: "First question",
          runId: "r-3",
          streaming: false,
          at: 5_000,
        },
        {
          id: "m-3",
          role: "assistant",
          text: "[fyi] First answer",
          runId: "r-3",
          streaming: false,
          at: 5_500,
        },
        {
          id: "u-job",
          role: "user",
          text: "⏰ Job: News ideas",
          runId: "r-job",
          scheduledTaskId: "job-1",
          streaming: false,
          at: 1_500,
        },
        {
          id: "m-job",
          role: "assistant",
          text: "[fyi] Fresh idea",
          runId: "r-job",
          streaming: false,
          at: 6_000,
        },
        {
          id: "u-q1",
          role: "user",
          text: "Older queued ask",
          runId: "r-queued-old",
          streaming: false,
          at: 2_000,
        },
        {
          id: "u-q2",
          role: "user",
          text: "Newer queued ask",
          runId: "r-queued-new",
          streaming: false,
          at: 6_100,
        },
      ],
    });
    const chat = buildDotChat(feed, "Pip");
    expect(
      chat.map((item) =>
        item.kind === "you" ? item.text : item.kind === "dot" ? item.bubbles[0] : item.kind,
      ),
    ).toEqual([
      "note",
      "Hi!",
      "First question",
      "First answer",
      "Fresh idea",
      "Older queued ask",
      "Newer queued ask",
    ]);
    expect(chat.slice(-2).map((item) => item.kind === "you" && item.ack)).toEqual([
      "queued",
      "queued",
    ]);
  });

  it("reads a session's report as the session, never as me, even steered into a busy run", () => {
    const session = ThreadId.make("session-1");
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [run("a", 1), run("b", 2)],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        {
          id: "u-b",
          role: "user",
          text: "Done: PR is up",
          runId: "b",
          senderThreadId: session,
          streaming: false,
        },
        {
          id: "s",
          role: "user",
          text: "Also: CI is green",
          runId: "b",
          senderThreadId: session,
          streaming: false,
        },
        {
          id: "m",
          role: "assistant",
          text: "[fyi] Your PR is up and green",
          runId: "b",
          streaming: false,
        },
      ],
    });
    expect(feed[0]).toMatchObject({ trigger: { kind: "session", threadId: session }, steered: [] });
    expect(buildDotChat(feed, "Pip").at(-1)).toMatchObject({ kind: "dot", session });
  });

  it("hides T3 launch-completion and server system notifications from user bubbles while handling quiet/fyi replies cleanly", () => {
    const launchedId = ThreadId.make("mcp:launch:abc123");
    const noticeText = `The thread you launched, [Fix #42 merge conflicts](t3-thread://v2/env-1/${launchedId}), ended: completed. Read it with t3_thread_read threadId ${launchedId}.`;
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [run("a", 1), run("b", 2), run("c", 3), run("d", 4), run("e", 5)],
      messages: [
        { id: "u-a", role: "user", text: "You are Pip…", runId: "a", streaming: false },
        { id: "m-a", role: "assistant", text: "[fyi] Hi!", runId: "a", streaming: false },
        // Run b: launch-notice with [fyi] reply -> no blue user bubble, shows Pip's [fyi] linked to launched thread.
        {
          id: `message:launch-notice:here:${launchedId}:run-1`,
          role: "user",
          text: noticeText,
          runId: "b",
          createdBy: "agent",
          creationSource: "server",
          streaming: false,
        },
        {
          id: "m-b",
          role: "assistant",
          text: "[fyi] Rebased #42 and checks are running.",
          runId: "b",
          streaming: false,
        },
        // Run c: launch-notice matched by text alone (no server metadata) with [quiet] reply -> both prompt and reply hidden.
        {
          id: "u-c",
          role: "user",
          text: `The thread you launched, [Fix #42 merge conflicts](t3-thread://v2/env-1/${launchedId}), ended: completed. Read it with t3_thread_read threadId ${launchedId} environmentId env-2.`,
          runId: "c",
          streaming: false,
        },
        {
          id: "m-c",
          role: "assistant",
          text: "[quiet] Already noted.",
          runId: "c",
          streaming: false,
        },
        // Run d: other server-injected system notice steered into a real user run -> real user message stays, system notice hidden.
        {
          id: "u-d",
          role: "user",
          text: "What's the status of #42?",
          runId: "d",
          createdBy: "user",
          creationSource: "web",
          streaming: false,
        },
        {
          id: "sys-steered",
          role: "user",
          text: noticeText,
          runId: "d",
          createdBy: "agent",
          creationSource: "server",
          streaming: false,
        },
        {
          id: "m-d",
          role: "assistant",
          text: "[fyi] All green now!",
          runId: "d",
          streaming: false,
        },
        // Run e: generic server notification (not a launch notice) with [ping] reply -> no user bubble, [ping] shown.
        {
          id: "u-e",
          role: "user",
          text: "Pull request #42 checks failed.",
          runId: "e",
          createdBy: "system",
          creationSource: "server",
          streaming: false,
        },
        {
          id: "m-e",
          role: "assistant",
          text: "[ping] CI broke on #42.",
          runId: "e",
          streaming: false,
        },
      ],
    });

    const chat = buildDotChat(feed, "Pip");
    const youTexts = chat.filter((item) => item.kind === "you").map((item) => item.text);
    expect(youTexts).toEqual(["What's the status of #42?"]);

    const dotItems = chat.filter((item) => item.kind === "dot");
    expect(dotItems).toEqual([
      expect.objectContaining({ bubbles: ["Hi!"], session: null }),
      expect.objectContaining({
        bubbles: ["Rebased #42 and checks are running."],
        session: launchedId,
      }),
      expect.objectContaining({ bubbles: ["All green now!"], session: null }),
      expect.objectContaining({ bubbles: ["CI broke on #42."], level: "ping", session: null }),
    ]);
  });

  it("does not duplicate a mid-turn attachment message promoted from a deferred-steer run", () => {
    const image = {
      type: "image" as const,
      id: "att-1",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 1024,
    };
    const feed = buildDotFeed({
      taskTitles: new Map([["job-events", "Live events"]]),
      runs: [
        {
          id: "r-1",
          userMessageId: "u-hatch",
          status: "completed",
          ordinal: 1,
          requestedAt: 1_000,
          startedAt: 1_010,
          completedAt: 1_100,
        },
        {
          id: "r-10",
          userMessageId: "u-events",
          status: "running",
          ordinal: 10,
          requestedAt: 10_000,
          startedAt: 10_500,
          completedAt: null,
        },
        // T3 parks a steer sent while the active run is still starting, then cancels this run
        // and moves the message onto `r-10` once the provider turn is ready.
        {
          id: "r-11",
          userMessageId: "u-msg-a",
          status: "cancelled",
          ordinal: 11,
          requestedAt: 10_700,
          startedAt: null,
          completedAt: 11_400,
        },
      ],
      messages: [
        {
          id: "u-hatch",
          role: "user",
          text: "You are Pip…",
          runId: "r-1",
          streaming: false,
          at: 1_000,
        },
        {
          id: "m-hatch",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r-1",
          streaming: false,
          at: 1_100,
        },
        {
          id: "u-events",
          role: "user",
          text: "⏰ Job: Live events",
          runId: "r-10",
          scheduledTaskId: "job-events",
          streaming: false,
          at: 10_000,
        },
        {
          id: "u-msg-a",
          role: "user",
          text: "Please check this screenshot ![image.png](t3-context://v1/image/img-1)",
          runId: "r-10",
          attachments: [image],
          streaming: false,
          at: 11_410,
        },
        {
          id: "u-msg-b",
          role: "user",
          text: "Any update?",
          runId: "r-10",
          streaming: false,
          at: 20_000,
        },
      ],
    });
    expect(feed.map((entry) => entry.runId)).toEqual(["r-10", "r-1"]);
    const chat = buildDotChat(feed, "Pip");
    const userBubbles = chat.filter((item) => item.kind === "you");
    expect(userBubbles).toEqual([
      {
        kind: "you",
        id: "r-10:steered:0",
        messageId: "u-msg-a",
        at: 11_410,
        text: "Please check this screenshot ![image.png](t3-context://v1/image/img-1)",
        attachments: [image],
        ack: "picked_up",
      },
      {
        kind: "you",
        id: "r-10:steered:1",
        messageId: "u-msg-b",
        at: 20_000,
        text: "Any update?",
        attachments: [],
        ack: "picked_up",
      },
    ]);
  });

  it("drops queued runs cancelled before starting while keeping runs cancelled mid-execution", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        {
          id: "r-1",
          userMessageId: "u-1",
          status: "completed",
          ordinal: 1,
          requestedAt: 1_000,
          startedAt: 1_010,
          completedAt: 1_100,
        },
        {
          id: "r-started-cancelled",
          userMessageId: "u-2",
          status: "cancelled",
          ordinal: 2,
          requestedAt: 2_000,
          startedAt: 2_050,
          completedAt: 3_000,
        },
        {
          id: "r-discarded-queued",
          userMessageId: "u-3",
          status: "cancelled",
          ordinal: 3,
          requestedAt: 4_000,
          startedAt: null,
          completedAt: 4_100,
        },
      ],
      messages: [
        {
          id: "u-1",
          role: "user",
          text: "You are Pip…",
          runId: "r-1",
          streaming: false,
          at: 1_000,
        },
        {
          id: "m-1",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r-1",
          streaming: false,
          at: 1_100,
        },
        {
          id: "u-2",
          role: "user",
          text: "Stopped after starting",
          runId: "r-started-cancelled",
          streaming: false,
          at: 2_000,
        },
        {
          id: "u-3",
          role: "user",
          text: "Cancelled while queued",
          runId: "r-discarded-queued",
          streaming: false,
          at: 4_000,
        },
      ],
    });
    expect(feed.map((entry) => entry.runId)).toEqual(["r-started-cancelled", "r-1"]);
    expect(
      buildDotChat(feed, "Pip")
        .filter((item) => item.kind === "you")
        .map((item) => item.text),
    ).toEqual(["Stopped after starting"]);
  });

  it("keeps chronological message order when a steering restart overwrites run.userMessageId", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        {
          id: "r-1",
          userMessageId: "u-hatch",
          status: "completed",
          ordinal: 1,
          requestedAt: 1_000,
          startedAt: 1_010,
          completedAt: 1_100,
        },
        // Steering restarts replace run.userMessageId with the latest steered message (u-3).
        {
          id: "r-2",
          userMessageId: "u-3",
          status: "completed",
          ordinal: 2,
          requestedAt: 10_000,
          startedAt: 10_500,
          completedAt: 15_000,
        },
      ],
      messages: [
        {
          id: "u-hatch",
          role: "user",
          text: "You are Pip…",
          runId: "r-1",
          ordinal: 1_000_001,
          streaming: false,
          at: 1_000,
        },
        {
          id: "m-hatch",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r-1",
          streaming: false,
          at: 1_100,
        },
        // Deliberately unsorted input order and tied timestamps between u-2 and u-3 to verify ordinal wins.
        {
          id: "u-3",
          role: "user",
          text: "Third follow-up",
          runId: "r-2",
          ordinal: 2_000_020,
          streaming: false,
          at: 12_000,
        },
        {
          id: "u-2",
          role: "user",
          text: "Second clarification",
          runId: "r-2",
          ordinal: 2_000_010,
          streaming: false,
          at: 12_000,
        },
        {
          id: "u-1",
          role: "user",
          text: "First question",
          runId: "r-2",
          ordinal: 2_000_002,
          streaming: false,
          at: 10_000,
        },
        {
          id: "m-2",
          role: "assistant",
          text: "[fyi] All three answered.",
          runId: "r-2",
          streaming: false,
          at: 15_000,
        },
      ],
    });
    expect(feed[0]).toMatchObject({
      runId: "r-2",
      trigger: { kind: "you", messageId: "u-1", text: "First question" },
    });
    expect(feed[0]?.steered.map((message) => [message.messageId, message.text])).toEqual([
      ["u-2", "Second clarification"],
      ["u-3", "Third follow-up"],
    ]);
    const chat = buildDotChat(feed, "Pip");
    expect(
      chat.map((item) =>
        item.kind === "you" ? item.text : item.kind === "dot" ? item.bubbles[0] : item.kind,
      ),
    ).toEqual([
      "note",
      "Hi!",
      "First question",
      "Second clarification",
      "Third follow-up",
      "All three answered.",
    ]);
  });

  it("preserves a scheduled job trigger and follow-up order after steering restarts", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job-ideas", "News ideas"]]),
      runs: [
        {
          id: "r-1",
          userMessageId: "u-hatch",
          status: "completed",
          ordinal: 1,
          requestedAt: 1_000,
          startedAt: 1_010,
          completedAt: 1_100,
        },
        // Two user steers restarted a scheduled job run; run.userMessageId now points to the second steer.
        {
          id: "r-job",
          userMessageId: "u-steer-2",
          status: "running",
          ordinal: 2,
          requestedAt: 20_000,
          startedAt: 20_500,
          completedAt: null,
        },
      ],
      messages: [
        {
          id: "u-hatch",
          role: "user",
          text: "You are Pip…",
          runId: "r-1",
          ordinal: 1_000_001,
          streaming: false,
          at: 1_000,
        },
        {
          id: "m-hatch",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r-1",
          streaming: false,
          at: 1_100,
        },
        {
          id: "u-job",
          role: "user",
          text: "⏰ Job: News ideas\n\nFind ideas",
          runId: "r-job",
          scheduledTaskId: "job-ideas",
          ordinal: 2_000_001,
          streaming: false,
          at: 20_000,
        },
        {
          id: "u-steer-1",
          role: "user",
          text: "Start a new session for this",
          runId: "r-job",
          ordinal: 2_000_040,
          streaming: false,
          at: 25_000,
        },
        {
          id: "u-steer-2",
          role: "user",
          text: "Explain what each PR does",
          runId: "r-job",
          ordinal: 2_000_052,
          streaming: false,
          at: 30_000,
        },
      ],
    });
    expect(feed[0]).toMatchObject({
      runId: "r-job",
      trigger: { kind: "job", taskId: "job-ideas", title: "News ideas" },
    });
    const chat = buildDotChat(feed, "Pip");
    expect(chat.map((item) => (item.kind === "you" ? item.text : item.kind))).toEqual([
      "note",
      "dot",
      "Start a new session for this",
      "Explain what each PR does",
      "typing",
    ]);
    expect(chat.at(-1)).toMatchObject({ kind: "typing", since: 25_000, at: 30_000 });
  });
});

describe("buildDotFeed paging", () => {
  it("drops finished runs whose messages were paged out of a long thread", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        { id: "old", userMessageId: "gone", status: "completed", requestedAt: 0, completedAt: 1 },
      ],
      messages: [],
    });
    expect(feed).toEqual([]);
  });
});

describe("dotMood", () => {
  const base = {
    hatched: true,
    running: false,
    needsInput: false,
    unreadPings: 0,
    jobs: [],
    lastLevel: null,
  } as const;

  it("puts what needs the user before what the dot is doing", () => {
    expect(dotMood({ ...base, running: true, unreadPings: 1 })).toBe("needsYou");
    expect(dotMood({ ...base, running: true })).toBe("working");
    expect(dotMood({ ...base, jobs: [{ enabled: true, lastRunStatus: "failed" }] })).toBe("unwell");
    expect(dotMood({ ...base, jobs: [{ enabled: false, lastRunStatus: "succeeded" }] })).toBe(
      "paused",
    );
    expect(dotMood({ ...base, lastLevel: "fyi" })).toBe("happy");
    expect(dotMood(base)).toBe("sleeping");
    expect(dotMood({ ...base, hatched: false })).toBe("egg");
  });

  it("shrugs off one flaky routine among healthy ones", () => {
    const jobs = [
      { enabled: true, lastRunStatus: "failed" },
      { enabled: true, lastRunStatus: "succeeded" },
      { enabled: true, lastRunStatus: "succeeded" },
    ] as const;
    expect(dotMood({ ...base, jobs })).toBe("sleeping");
  });
});

describe("friendlyCadence", () => {
  it("says schedules the way a person would", () => {
    expect(
      friendlyCadence({ type: "fixed_time", timeOfDay: "09:00", weekdays: [...WORKDAYS] }),
    ).toMatch(/^Every weekday at 9[:.]00/);
    expect(friendlyCadence({ type: "interval", everyMs: 3_600_000 })).toBe("Every hour");
    expect(friendlyCadence({ type: "interval", everyMs: 2 * 3_600_000 })).toBe("Every 2 hours");
    expect(friendlyCadence({ type: "interval", everyMs: 30 * 60_000 })).toBe("Every 30 minutes");
  });
});

describe("the chat", () => {
  const run = (id: string, at: number, status = "completed") => ({
    id,
    userMessageId: `${id}-u`,
    status,
    requestedAt: at,
    completedAt: status === "completed" ? at + 1 : null,
  });
  const say = (id: string, text: string, role: "user" | "assistant" = "user") => ({
    id: role === "user" ? `${id}-u` : `${id}-a`,
    role,
    text,
    runId: id,
    streaming: false,
  });

  it("shows my texts and answers, hides quiet background checks and setup notes", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job", "Heartbeat"]]),
      runs: [
        run("hatch", 1),
        run("ask", 2),
        run("beat", 3),
        run("setup", 4),
        run("watch", 4.5),
        run("typing", 5, "running"),
      ],
      messages: [
        say("hatch", "charter"),
        say("hatch", "[fyi] Hi! I'm Pip.", "assistant"),
        say("ask", dotAsk("Catch me up")),
        say("ask", "[fyi] Two PRs merged.\n\nOne needs a rebase.", "assistant"),
        { ...say("beat", "⏰ Job: Heartbeat"), scheduledTaskId: "job" },
        say("beat", "[quiet] Nothing new", "assistant"),
        say("setup", `${SETUP_MARKER} you've been promoted.`),
        say("setup", "Noted, I'll keep replies short and plain from now on.", "assistant"),
        say("watch", `${SETUP_MARKER} how you work changed.`),
        say(
          "watch",
          "[fyi] I'm watching #42 and will rebase your drafts once it merges.",
          "assistant",
        ),
        say("typing", dotAsk("And Slack?")),
        { ...say("beat", dotAsk("Is the train green?")), id: "beat-steered" },
        { ...say("ask", `${SETUP_MARKER} be friendlier.`), id: "ask-steered-setup" },
      ],
    });
    const chat = buildDotChat(feed, "Pip");
    expect(
      chat.map((item) => [
        item.kind,
        "text" in item ? item.text : "bubbles" in item ? item.bubbles : null,
      ]),
    ).toEqual([
      ["note", "🐣 Pip hatched"],
      ["dot", ["Hi! I'm Pip."]],
      ["you", "Catch me up"],
      ["dot", ["Two PRs merged.", "One needs a rebase."]],
      ["you", "Is the train green?"],
      ["dot", ["Nothing new"]],
      ["dot", ["I'm watching #42 and will rebase your drafts once it merges."]],
      ["you", "And Slack?"],
      ["typing", null],
    ]);
  });

  it("keeps untagged replies to sessions, jobs and linked agents quiet, but never to my own texts", () => {
    const session = ThreadId.make("groups");
    const feed = buildDotFeed({
      taskTitles: new Map([["job", "Live events"]]),
      runs: [
        run("hatch", 1),
        run("callback", 2),
        run("callback-fyi", 3),
        run("linked", 4),
        run("event", 5),
        run("mine", 6),
        run("mine-quiet", 7),
      ],
      messages: [
        say("hatch", "charter"),
        say("hatch", "[fyi] Hi! I'm Pip.", "assistant"),
        { ...say("callback", "Preview recovered."), senderThreadId: session, createdBy: "agent" },
        say("callback", "Recorded. The earlier 502 cleared.", "assistant"),
        { ...say("callback-fyi", "Build passed."), senderThreadId: session, createdBy: "agent" },
        say("callback-fyi", "[fyi] #42 is green.", "assistant"),
        { ...say("linked", "Done on the laptop."), createdBy: "agent", creationSource: "mcp" },
        say("linked", "Acknowledged.", "assistant"),
        { ...say("event", "⚡ Job: Live events"), scheduledTaskId: "job" },
        say("event", "Nothing to do.", "assistant"),
        say("mine", dotAsk("Is #42 green?")),
        say("mine", "Yes, only lgtm is left.", "assistant"),
        say("mine-quiet", dotAsk("Anything new?")),
        say("mine-quiet", "[quiet] Nothing new.", "assistant"),
      ],
    });
    // Newest first.
    expect(feed.map((entry) => [entry.trigger.kind, entry.reply?.level])).toEqual([
      ["you", "quiet"],
      ["you", "chat"],
      ["job", "quiet"],
      ["system", "quiet"],
      ["session", "fyi"],
      ["session", "quiet"],
      ["hatch", "fyi"],
    ]);
    expect(
      buildDotChat(feed, "Pip").flatMap((item): ReadonlyArray<string | ReadonlyArray<string>> =>
        item.kind === "dot" ? [item.bubbles] : item.kind === "you" ? [item.text] : [],
      ),
    ).toEqual([
      ["Hi! I'm Pip."],
      ["#42 is green."],
      "Is #42 green?",
      ["Yes, only lgtm is left."],
      "Anything new?",
      ["Nothing new."],
    ]);
  });

  it("shows what I text mid-run without the answer-me-first note", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job", "Heartbeat"]]),
      runs: [run("beat", 1)],
      messages: [
        { ...say("beat", "⏰ Job: Heartbeat"), scheduledTaskId: "job" },
        { ...say("beat", dotMidRunAsk("why pause?")), id: "beat-steered" },
        say("beat", "[fyi] I paused the remote env because its TTL ran out.", "assistant"),
      ],
    });
    expect(
      buildDotChat(feed, "Pip").map((item) => [
        item.kind,
        "text" in item ? item.text : "bubbles" in item ? item.bubbles : null,
      ]),
    ).toEqual([
      ["you", "why pause?"],
      ["dot", ["I paused the remote env because its TTL ran out."]],
    ]);
  });

  it("shows every reply a run sent me, not only the one it ended with", () => {
    // Pip's thread, Dec 23 ~20:50: the ideas answered a follow-up, then a background job and a
    // second follow-up joined the same run, which ended on "Noted".
    const ordinal = <T extends object>(message: T, value: number) => ({
      ...message,
      ordinal: value,
    });
    const feed = buildDotFeed({
      taskTitles: new Map([["job", "Heartbeat"]]),
      runs: [run("beat", 1)],
      messages: [
        ordinal({ ...say("beat", "⏰ Job: Heartbeat"), scheduledTaskId: "job" }, 1),
        ordinal(say("beat", "[quiet] Nothing new on the trains.", "assistant"), 2),
        ordinal(
          { ...say("beat", dotMidRunAsk("t'as des idées d'autres superfans ?")), id: "fans" },
          3,
        ),
        ordinal(
          {
            ...say(
              "beat",
              "[fyi] 8 idées de superfans\n\nPierre, il review tout.\n\nCamille aussi.",
              "assistant",
            ),
            id: "ideas",
          },
          4,
        ),
        ordinal(
          {
            ...say("beat", "Background job ci-watch completed."),
            id: "notice",
            creationSource: "server" as const,
            createdBy: "system" as const,
          },
          5,
        ),
        ordinal({ ...say("beat", "Checking the job output.", "assistant"), id: "narration" }, 6),
        ordinal({ ...say("beat", dotMidRunAsk("pas besoin de me le dire chef")), id: "chef" }, 7),
        ordinal({ ...say("beat", "[fyi] Noted, chef 👍", "assistant"), id: "noted" }, 8),
      ],
    });
    expect(
      buildDotChat(feed, "Pip").map((item) => [
        item.kind,
        "text" in item ? item.text : "bubbles" in item ? item.bubbles : null,
      ]),
    ).toEqual([
      ["you", "t'as des idées d'autres superfans ?"],
      ["dot", ["8 idées de superfans", "Pierre, il review tout.", "Camille aussi."]],
      ["you", "pas besoin de me le dire chef"],
      ["dot", ["Noted, chef 👍"]],
    ]);
  });

  it("shows an untagged answer to my follow-up, and keeps other untagged and quiet ones hidden", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job", "Heartbeat"]]),
      runs: [run("beat", 1)],
      messages: [
        { ...say("beat", "⏰ Job: Heartbeat"), scheduledTaskId: "job", ordinal: 1 },
        { ...say("beat", "Looking at the PRs first.", "assistant"), id: "narration", ordinal: 2 },
        { ...say("beat", "why pause?"), id: "ask", ordinal: 3 },
        {
          ...say("beat", "Its TTL ran out, so I paused it.", "assistant"),
          id: "answer",
          ordinal: 4,
        },
        { ...say("beat", "[quiet] Checked the trains.", "assistant"), id: "quiet", ordinal: 5 },
        { ...say("beat", "[quiet] Nothing new.", "assistant"), id: "end", ordinal: 6 },
      ],
    });
    expect(
      buildDotChat(feed, "Pip").map((item) => [
        item.kind,
        "text" in item ? item.text : "bubbles" in item ? item.bubbles : null,
      ]),
    ).toEqual([
      ["you", "why pause?"],
      ["dot", ["Its TTL ran out, so I paused it."]],
      ["dot", ["Nothing new."]],
    ]);
  });

  it("quotes the bubble I reply to, and reads it back for both dot and user replies", () => {
    const sent = withReply("Hitting Re-run\nshould start it.", "Done, thanks!");
    expect(sent).toBe("> Hitting Re-run should start it.\n\nDone, thanks!");
    expect(splitReply(sent)).toEqual({
      quote: "Hitting Re-run should start it.",
      author: "dot",
      targetMessageId: null,
      text: "Done, thanks!",
    });
    expect(withReply(null, "hi")).toBe("hi");
    expect(splitReply("> no answer")).toEqual({
      quote: null,
      author: null,
      targetMessageId: null,
      text: "> no answer",
    });

    // Replying to my own message prefixes `> You: ` so the agent knows I quoted myself.
    const selfSent = withReply("Check PR #42\nwhen CI finishes", "Any update?", { author: "you" });
    expect(selfSent).toBe("> You: Check PR #42 when CI finishes\n\nAny update?");
    expect(splitReply(selfSent)).toEqual({
      quote: "Check PR #42 when CI finishes",
      author: "you",
      targetMessageId: null,
      text: "Any update?",
    });

    // Image-only reply to own message keeps the quote line intact after askText().trim().
    const imageOnlySelf = withReply("Check PR #42", "", { author: "you" });
    expect(imageOnlySelf).toBe("> You: Check PR #42");
    expect(splitReply(imageOnlySelf)).toEqual({
      quote: "Check PR #42",
      author: "you",
      targetMessageId: null,
      text: "",
    });

    // Composer replyToResponse sends a leading t3-context://v1/response/ link.
    const responseRef = "[All checks are green.](t3-context://v1/response/response_m9) Ship it!";
    expect(splitReply(responseRef)).toEqual({
      quote: "All checks are green.",
      author: "dot",
      targetMessageId: "m9",
      text: "Ship it!",
    });
    expect(
      splitReply(responseRef, {
        contextId: "response_m9",
        messageId: "m9",
        text: "All checks are green on PR #42 and ready to merge.",
      }),
    ).toEqual({
      quote: "All checks are green on PR #42 and ready to merge.",
      author: "dot",
      targetMessageId: "m9",
      text: "Ship it!",
    });

    expect(replyBannerPreview("  line one\n\nline   two  ")).toBe("line one line two");
    expect(replyBannerPreview("a".repeat(150))).toBe(`${"a".repeat(119)}…`);
  });

  it("resolves jump targets for replies to own messages and assistant messages", () => {
    const selfReplyText = withReply("Can you rebase PR #42?", "Also check #43 please", {
      author: "you",
    });
    const nestedSelfReplyText = withReply("Also check #43 please", "Still waiting on #43", {
      author: "you",
    });
    const assistantReplyText = "[Rebased #42](t3-context://v1/response/response_a1) Thanks!";
    const items = [
      {
        kind: "you" as const,
        id: "r1:you",
        messageId: "u1",
        at: 1,
        text: "Can you rebase PR #42?",
        attachments: [],
      },
      {
        kind: "dot" as const,
        id: "r1:dot",
        at: 2,
        level: "fyi" as const,
        bubbles: ["Rebased #42 and pushed."],
        more: null,
        source: null,
        session: null,
        response: {
          messageId: "a1",
          itemId: TurnItemId.make("item-a1"),
          text: "[fyi] Rebased #42 and pushed.",
        },
      },
      {
        kind: "you" as const,
        id: "r2:you",
        messageId: "u2",
        at: 3,
        text: selfReplyText,
        attachments: [],
      },
      {
        kind: "you" as const,
        id: "r3:you",
        messageId: "u3",
        at: 4,
        text: nestedSelfReplyText,
        attachments: [],
      },
      {
        kind: "you" as const,
        id: "r4:you",
        messageId: "u4",
        at: 5,
        text: assistantReplyText,
        attachments: [],
      },
    ];

    expect(findReplyTargetItemId(items, 2, splitReply(selfReplyText))).toBe("r1:you");
    expect(findReplyTargetItemId(items, 3, splitReply(nestedSelfReplyText))).toBe("r2:you");
    expect(findReplyTargetItemId(items, 4, splitReply(assistantReplyText))).toBe("r1:dot");
    expect(
      findReplyTargetItemId(items, 2, {
        quote: "Paged out message",
        author: "you",
        targetMessageId: null,
      }),
    ).toBeNull();
  });

  it("preserves replyContext on user messages through buildDotFeed and buildDotChat", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        { id: "r0", userMessageId: "u0", status: "completed", requestedAt: 1, completedAt: 2 },
        { id: "r1", userMessageId: "u1", status: "completed", requestedAt: 10, completedAt: 12 },
      ],
      messages: [
        { id: "u0", role: "user", text: "hatch", runId: "r0", streaming: false, at: 1 },
        { id: "a0", role: "assistant", text: "[fyi] Hi!", runId: "r0", streaming: false, at: 2 },
        {
          id: "u1",
          role: "user",
          text: "[Hi!](t3-context://v1/response/response_a0) Hey there",
          runId: "r1",
          replyContext: {
            contextId: "response_a0",
            messageId: "a0",
            text: "Hi! Watching your PRs.",
          },
          streaming: false,
          at: 10,
        },
      ],
    });
    const chat = buildDotChat(feed, "Pip");
    const youItem = chat.find((item) => item.kind === "you");
    expect(youItem?.kind === "you" && youItem.replyContext).toEqual({
      contextId: "response_a0",
      messageId: "a0",
      text: "Hi! Watching your PRs.",
    });
  });

  it("uses the most frequently linked repo for PR rollups", () => {
    const repo = usualRepo([
      "[#1](https://github.com/o/a/pull/1) and [#2](https://github.com/o/b/pull/2)",
      "see https://github.com/o/a/pull/3",
    ]);
    expect(repo).toBe("o/a");
  });

  it("writes links as their labels and images as short labels for notifications", () => {
    expect(
      notificationText(
        "I'm on it with [Build](t3-thread://v2/env-1/thread-1) ✨\n\nsee **t3-thread://v2/env-1/t2** and [#12](https://github.com/a/b/pull/12)",
      ),
    ).toBe("I'm on it with Build ✨ see a session and #12");
    expect(
      notificationText(
        "Here you go: ![Dark mode](/tmp/a__b/dark.png) and ![](/tmp/light.png) plus ![Shot](</tmp/my folder/shot (1).png>)",
      ),
    ).toBe("Here you go: [Dark mode] and [image] plus [Shot]");
    expect(dotImageLabel("  Preview  ")).toBe("[Preview]");
    expect(dotImageLabel("   ")).toBe("[image]");
    expect(
      parseDotReply("[ping]\n![Dark mode](/tmp/very/long/path/a__b/dark_mode.png)").headline,
    ).toBe("[Dark mode]");
  });

  it("titles PR chips without their conventional-commit prefix", () => {
    expect(chipTitle("feat(web-app): share a skill (ENG-104)")).toBe("Share a skill (ENG-104)");
    expect(chipTitle("chore: Bump deps")).toBe("Bump deps");
    expect(chipTitle("fix(web): note: keep this")).toBe("Note: keep this");
    expect(chipTitle("update the README")).toBe("Update the README");
    expect(chipTitle("WIP:")).toBe("WIP:");
  });

  it("keeps More separate without altering Markdown blocks", () => {
    expect(dotBubbles(parseDotReply("[fyi] Done.\n---\nLong log"))).toEqual({
      bubbles: ["Done."],
      more: "Long log",
    });
    expect(
      dotBubbles(
        parseDotReply(
          "[fyi] Nothing on fire.\n\n- #1 is green\n- #2 conflicts\n\nYour turn: rebase #2.",
        ),
      ),
    ).toEqual({
      bubbles: ["Nothing on fire.\n\n- #1 is green\n- #2 conflicts", "Your turn: rebase #2."],
      more: null,
    });
    expect(
      dotBubbles(
        parseDotReply(
          "[fyi] Fixed contrast!\n\n![Before: dark mode](/tmp/before-dark.png)\n\n![After: dark mode](/tmp/after-dark.png)\n\n![Before: light mode](/tmp/before-light.png)\n\n![After: light mode](/tmp/after-light.png)",
        ),
      ),
    ).toEqual({
      bubbles: [
        "Fixed contrast!",
        "![Before: dark mode](/tmp/before-dark.png)\n\n![After: dark mode](/tmp/after-dark.png)",
        "![Before: light mode](/tmp/before-light.png)\n\n![After: light mode](/tmp/after-light.png)",
      ],
      more: null,
    });
    expect(
      dotBubbles(
        parseDotReply("[fyi] Two shots:\n\n![Dark](/tmp/dark.png)\n\n![Light](/tmp/light.png)"),
      ),
    ).toEqual({
      bubbles: ["Two shots:", "![Dark](/tmp/dark.png)", "![Light](/tmp/light.png)"],
      more: null,
    });
    expect(dotBubbles(parseDotReply("[ping](/tmp/output.md)")).bubbles).toEqual([
      "[ping](/tmp/output.md)",
    ]);
    const fence = "```md\n# Example\n\n---\n\n**not bold**\n```";
    expect(dotBubbles(parseDotReply(`[fyi] **Summary**\n\n${fence}\n\n---\n**Details**`))).toEqual({
      bubbles: ["**Summary**", fence],
      more: "**Details**",
    });
    const references = "Read [the guide][g].\n\n[g]: /tmp/guide.md";
    expect(dotBubbles(parseDotReply(references)).bubbles).toEqual([references]);
  });

  it("delays the typing bubble only for a message sent after the chat opened", () => {
    // Freshly sent while viewing the chat: full pause, or whatever remains of it.
    expect(typingDelayMs({ since: 5_000, openedAt: 1_000, now: 5_000 })).toBe(TYPING_DELAY_MS);
    expect(typingDelayMs({ since: 5_000, openedAt: 1_000, now: 5_400 })).toBe(
      TYPING_DELAY_MS - 400,
    );
    // Clock slightly behind server stamp never stretches the pause past the full delay.
    expect(typingDelayMs({ since: 5_050, openedAt: 1_000, now: 5_000 })).toBe(TYPING_DELAY_MS);
    // Returning to the chat while a run is already working: show immediately, even within the window.
    expect(typingDelayMs({ since: 5_000, openedAt: 5_300, now: 5_300 })).toBe(0);
    expect(typingDelayMs({ since: 5_000, openedAt: 15_000, now: 15_000 })).toBe(0);
    expect(typingDelayMs({ since: 5_000, openedAt: 5_000, now: 5_000 })).toBe(0);
    // Already past the pause (for example after reconnecting in an open view): no delay.
    expect(typingDelayMs({ since: 5_000, openedAt: 1_000, now: 5_000 + TYPING_DELAY_MS })).toBe(0);
    expect(typingDelayMs({ since: 5_000, openedAt: 1_000, now: 10_000 })).toBe(0);
  });
});

describe("bubble corner grouping", () => {
  const dot = (
    at: number,
    bubbleCount: number,
    overrides: Partial<Extract<DotBubbleGroupItem, { kind: "dot" }>> = {},
  ): Extract<DotBubbleGroupItem, { kind: "dot" }> => ({
    kind: "dot",
    at,
    ping: false,
    hasHeader: false,
    hasMore: false,
    bubbles: Array.from({ length: bubbleCount }, () => ({
      mediaOnly: false,
      hasVisualPrs: false,
    })),
    ...overrides,
  });

  const you = (
    at: number,
    overrides: Partial<Extract<DotBubbleGroupItem, { kind: "you" }>> = {},
  ): Extract<DotBubbleGroupItem, { kind: "you" }> => ({
    kind: "you",
    at,
    hasText: true,
    hasQuote: false,
    hasImages: false,
    hasBottomFooter: false,
    hasReaction: false,
    ...overrides,
  });

  it("maps positions to coherent outer and inner sender-edge corner classes", () => {
    expect(dotBubblePosition(false, false)).toBe("single");
    expect(dotBubblePosition(false, true)).toBe("first");
    expect(dotBubblePosition(true, true)).toBe("middle");
    expect(dotBubblePosition(true, false)).toBe("last");

    expect(dotBubbleCornerClassName("left", "single")).toBe("rounded-3xl");
    expect(dotBubbleCornerClassName("left", "first")).toBe("rounded-3xl rounded-bl-md");
    expect(dotBubbleCornerClassName("left", "middle")).toBe(
      "rounded-3xl rounded-tl-md rounded-bl-md",
    );
    expect(dotBubbleCornerClassName("left", "last")).toBe("rounded-3xl rounded-tl-md");

    expect(dotBubbleCornerClassName("right", "single")).toBe("rounded-3xl");
    expect(dotBubbleCornerClassName("right", "first")).toBe("rounded-3xl rounded-br-md");
    expect(dotBubbleCornerClassName("right", "middle")).toBe(
      "rounded-3xl rounded-tr-md rounded-br-md",
    );
    expect(dotBubbleCornerClassName("right", "last")).toBe("rounded-3xl rounded-tr-md");
  });

  it("groups single, 2-bubble, and 3-bubble assistant replies", () => {
    const [single] = computeDotBubbleGrouping([dot(1_000, 1)]);
    expect(single?.bubbles.map((b) => b.position)).toEqual(["single"]);

    const [pair] = computeDotBubbleGrouping([dot(1_000, 2)]);
    expect(pair?.bubbles.map((b) => b.position)).toEqual(["first", "last"]);

    const [triple] = computeDotBubbleGrouping([dot(1_000, 3)]);
    expect(triple?.bubbles.map((b) => b.position)).toEqual(["first", "middle", "last"]);
  });

  it("merges consecutive same-sender turns into one continuous cluster within the cluster window", () => {
    const grouped = computeDotBubbleGrouping([
      you(1_000),
      you(2_000),
      you(3_000),
      dot(4_000, 1),
      dot(5_000, 2),
      dot(6_000, 1),
    ]);

    expect(
      grouped.slice(0, 3).map((g) => dotBubblePosition(g.groupedWithPrevious, g.groupedWithNext)),
    ).toEqual(["first", "middle", "last"]);

    expect(grouped[3]).toMatchObject({
      groupedWithPrevious: false,
      groupedWithNext: true,
    });
    expect(grouped[3]?.bubbles.map((b) => b.position)).toEqual(["first"]);
    expect(grouped[4]?.bubbles.map((b) => b.position)).toEqual(["middle", "middle"]);
    expect(grouped[5]).toMatchObject({
      groupedWithPrevious: true,
      groupedWithNext: false,
    });
    expect(grouped[5]?.bubbles.map((b) => b.position)).toEqual(["last"]);
  });

  it("breaks assistant clusters on time gaps, headers, More folds, ping tone switches, frameless media, visual PR cards, and non-bubble items", () => {
    // Cluster gap (>5 min) and timestamp gap (>45 min).
    const timeBroken = computeDotBubbleGrouping([
      dot(0, 1),
      dot(DOT_CLUSTER_GAP_MS + 1, 1),
      dot(DOT_CLUSTER_GAP_MS + 1 + DOT_STAMP_GAP_MS + 1, 1),
    ]);
    expect(timeBroken.map((g) => g.bubbles[0]?.position)).toEqual(["single", "single", "single"]);

    // Header on next item, More on previous item, ping tone mismatch, and intervening draft/note/typing.
    const boundaryBroken = computeDotBubbleGrouping([
      dot(1_000, 1),
      dot(2_000, 1, { hasHeader: true }),
      dot(3_000, 1, { hasMore: true }),
      dot(4_000, 1),
      dot(5_000, 1, { ping: true }),
      dot(6_000, 1, { ping: true }),
      { kind: "other", at: 7_000 },
      dot(8_000, 1, { ping: true }),
    ]);
    expect(boundaryBroken.map((g) => g.bubbles[0]?.position ?? null)).toEqual([
      "single",
      "first",
      "last",
      "single",
      "first",
      "last",
      null,
      "single",
    ]);

    // Frameless media and visual PR cards inside a multi-bubble item and across items.
    const mediaAndPrBroken = computeDotBubbleGrouping([
      dot(1_000, 3, {
        bubbles: [
          { mediaOnly: false, hasVisualPrs: false },
          { mediaOnly: true, hasVisualPrs: false },
          { mediaOnly: false, hasVisualPrs: true },
        ],
      }),
      dot(2_000, 2, {
        bubbles: [
          { mediaOnly: false, hasVisualPrs: false },
          { mediaOnly: false, hasVisualPrs: false },
        ],
      }),
    ]);
    expect(mediaAndPrBroken[0]?.bubbles.map((b) => b.position)).toEqual([
      "single",
      "single",
      "single",
    ]);
    expect(mediaAndPrBroken[0]?.groupedWithNext).toBe(false);
    expect(mediaAndPrBroken[1]?.groupedWithPrevious).toBe(false);
    expect(mediaAndPrBroken[1]?.bubbles.map((b) => b.position)).toEqual(["first", "last"]);
  });

  it("breaks outgoing user clusters on ack footers, reactions, reply quotes, leading images, image-only messages, and time gaps", () => {
    const grouped = computeDotBubbleGrouping([
      you(1_000),
      you(2_000, { hasReaction: true }),
      you(3_000),
      you(4_000, { hasQuote: true }),
      you(5_000),
      you(6_000, { hasBottomFooter: true }),
      you(7_000),
      you(8_000, { hasImages: true }),
      you(9_000, { hasText: false, hasImages: true }),
      you(10_000),
      you(10_000 + DOT_CLUSTER_GAP_MS + 1),
    ]);

    expect(
      grouped.map((g) => ({
        pos: dotBubblePosition(g.groupedWithPrevious, g.groupedWithNext),
        afterReaction: g.afterReaction,
      })),
    ).toEqual([
      // 0 + 1 group together (reaction is at bottom of 1, so 0 -> 1 still locks)
      { pos: "first", afterReaction: false },
      { pos: "last", afterReaction: false },
      // 2 sits after reaction on 1 -> breaks cluster and flags afterReaction; 3 has quote so breaks after 2 too
      { pos: "single", afterReaction: true },
      // 3 (quote above text) connects to 4 below it
      { pos: "first", afterReaction: false },
      { pos: "middle", afterReaction: false },
      // 5 has bottom footer -> ends cluster (3, 4, 5)
      { pos: "last", afterReaction: false },
      // 6 cannot connect to 7 because 7 has leading images above its text
      { pos: "single", afterReaction: false },
      // 7 cannot connect to 8 because 8 is image-only (no text)
      { pos: "single", afterReaction: false },
      // 8 image-only never groups
      { pos: "single", afterReaction: false },
      // 9 and 10 are separated by >5 min cluster gap
      { pos: "single", afterReaction: false },
      { pos: "single", afterReaction: false },
    ]);
  });
});

describe("buildDotFeed and buildDotChat HTML renders", () => {
  const sidebarDiagram = {
    attachmentId: "render-sidebar-logic.html",
    title: "Sidebar Logic",
    height: 420,
  };
  const metricsChart = {
    attachmentId: "render-metrics-chart.html",
    title: "Metrics Chart",
    height: 300,
  };

  it("places html_render items in chronological order before and after multi-bubble replies", () => {
    const feed = buildDotFeed({
      taskTitles: new Map([["job-1", "Morning briefing"]]),
      runs: [
        { id: "r0", userMessageId: "u0", status: "completed", requestedAt: 1, completedAt: 2 },
        { id: "r1", userMessageId: "u1", status: "completed", requestedAt: 100, completedAt: 150 },
        { id: "r2", userMessageId: "u2", status: "completed", requestedAt: 200, completedAt: 240 },
      ],
      messages: [
        { id: "u0", role: "user", text: "hatch", runId: "r0", ordinal: 1, streaming: false, at: 1 },
        {
          id: "a0",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r0",
          ordinal: 2,
          streaming: false,
          at: 2,
        },
        {
          id: "u1",
          role: "user",
          text: "Show me the sidebar logic",
          runId: "r1",
          ordinal: 10,
          streaming: false,
          at: 100,
        },
        {
          id: "a1",
          role: "assistant",
          text: "[fyi] Here is how the sidebar resolves sections.\n\nNotice how fallback items sort last.",
          runId: "r1",
          ordinal: 12,
          streaming: false,
          at: 140,
        },
        {
          id: "u2",
          role: "user",
          text: "⏰ Job: Morning briefing",
          runId: "r2",
          scheduledTaskId: "job-1",
          ordinal: 20,
          streaming: false,
          at: 200,
        },
        {
          id: "a2",
          role: "assistant",
          text: "[fyi] Morning metrics look steady.",
          runId: "r2",
          ordinal: 22,
          streaming: false,
          at: 235,
        },
      ],
      renders: [
        {
          id: "ti-sidebar",
          runId: "r1",
          htmlRender: sidebarDiagram,
          ordinal: 11,
          at: 120,
        },
        {
          id: "ti-metrics",
          runId: "r1",
          htmlRender: metricsChart,
          ordinal: 13,
          at: 148,
        },
        {
          id: "ti-job-chart",
          runId: "r2",
          htmlRender: metricsChart,
          ordinal: 21,
          at: 220,
        },
      ],
    });

    const chat = buildDotChat(feed, "Pip");
    const r1Items = chat.filter((item) => item.id.startsWith("r1:"));
    expect(r1Items.map((item) => item.kind)).toEqual(["you", "html-render", "dot", "html-render"]);
    expect(r1Items[1]).toMatchObject({
      kind: "html-render",
      id: "r1:html-render:ti-sidebar",
      at: 120,
      htmlRender: sidebarDiagram,
      source: null,
      session: null,
    });
    expect(r1Items[2]).toMatchObject({
      kind: "dot",
      bubbles: [
        "Here is how the sidebar resolves sections.",
        "Notice how fallback items sort last.",
      ],
    });
    expect(r1Items[3]).toMatchObject({
      kind: "html-render",
      id: "r1:html-render:ti-metrics",
      at: 150,
      htmlRender: metricsChart,
    });

    // Job header attaches only to the first assistant output of the run (the embed), not duplicated on text.
    const r2Items = chat.filter((item) => item.id.startsWith("r2:"));
    expect(r2Items.map((item) => item.kind)).toEqual(["html-render", "dot"]);
    expect(r2Items[0]).toMatchObject({
      kind: "html-render",
      source: "Morning briefing",
      session: null,
    });
    expect(r2Items[1]).toMatchObject({
      kind: "dot",
      source: null,
      session: null,
    });
  });

  it("keeps standalone and historical paged-prompt html_render runs visible", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        // Historical run whose prompt and text were paged out or omitted, leaving only its html_render
        {
          id: "r-old",
          userMessageId: "u-missing",
          status: "completed",
          requestedAt: 50,
          completedAt: 60,
        },
        {
          id: "r-standalone",
          userMessageId: "u1",
          status: "completed",
          requestedAt: 100,
          completedAt: 110,
        },
      ],
      messages: [
        {
          id: "u1",
          role: "user",
          text: "Render the diagram only",
          runId: "r-standalone",
          ordinal: 10,
          streaming: false,
          at: 100,
        },
      ],
      renders: [
        { id: "ti-old", runId: "r-old", htmlRender: sidebarDiagram, ordinal: 2, at: 55 },
        { id: "ti-only", runId: "r-standalone", htmlRender: metricsChart, ordinal: 11, at: 105 },
      ],
    });

    expect(feed.map((entry) => entry.runId)).toEqual(["r-standalone", "r-old"]);
    const chat = buildDotChat(feed, "Pip");
    expect(chat.map((item) => [item.id, item.kind])).toEqual([
      ["r-old:hatch", "note"],
      ["r-old:html-render:ti-old", "html-render"],
      ["r-standalone:you", "you"],
      ["r-standalone:html-render:ti-only", "html-render"],
    ]);
  });

  it("streams completed html_render embeds during an active run with a stable id", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        { id: "r0", userMessageId: "u0", status: "completed", requestedAt: 1, completedAt: 2 },
        { id: "r1", userMessageId: "u1", status: "running", requestedAt: 100, completedAt: null },
      ],
      messages: [
        { id: "u0", role: "user", text: "hatch", runId: "r0", streaming: false, at: 1 },
        { id: "a0", role: "assistant", text: "[fyi] Hi!", runId: "r0", streaming: false, at: 2 },
        { id: "u1", role: "user", text: "Draw it", runId: "r1", streaming: false, at: 100 },
      ],
      renders: [{ id: "ti-live", runId: "r1", htmlRender: sidebarDiagram, ordinal: 5, at: 104 }],
    });

    const chat = buildDotChat(feed, "Pip");
    expect(chat.slice(-3).map((item) => [item.id, item.kind])).toEqual([
      ["r1:you", "you"],
      ["r1:html-render:ti-live", "html-render"],
      ["typing", "typing"],
    ]);
  });

  it("keeps build summaries with the ask or visible reply, never a silent background run", () => {
    const build = {
      id: TurnItemId.make("ci"),
      runId: "r1",
      buildRevision: "v1",
      ordinal: 2,
      at: 110,
    };
    const chat = (prompt: "ask" | "job" | "paged", text?: string) =>
      buildDotChat(
        buildDotFeed({
          taskTitles: new Map(),
          runs: [
            {
              id: "init",
              userMessageId: "init",
              status: "completed",
              requestedAt: 1,
              completedAt: 2,
            },
            {
              id: "r1",
              userMessageId: "u",
              status: text ? "completed" : "running",
              requestedAt: 100,
              completedAt: text ? 130 : null,
            },
          ],
          messages: [
            ...(prompt === "paged"
              ? []
              : [
                  {
                    id: "u",
                    runId: "r1",
                    role: "user" as const,
                    text: "Check CI",
                    streaming: false,
                    scheduledTaskId: prompt === "job" ? "job" : undefined,
                  },
                ]),
            ...(text
              ? [
                  {
                    id: "a",
                    runId: "r1",
                    role: "assistant" as const,
                    text,
                    streaming: false,
                    ordinal: 3,
                  },
                ]
              : []),
          ],
          renders: [build],
        }),
        "Pip",
      ).map((item) => item.kind);
    expect(chat("ask")).toEqual(["you", "build-summary", "typing"]);
    expect(chat("ask", "CI failed")).toEqual(["you", "build-summary", "dot"]);
    expect(chat("job")).toEqual([]);
    expect(chat("job", "[quiet] No news")).toEqual([]);
    expect(chat("paged", "[quiet] No news")).not.toContain("build-summary");
    expect(chat("job", "CI failed")).toEqual([]);
    expect(chat("job", "[fyi] CI failed")).toEqual(["build-summary", "dot"]);
  });

  it("falls back to timestamps when ordinals are absent", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        { id: "r0", userMessageId: "u0", status: "completed", requestedAt: 1, completedAt: 2 },
        { id: "r1", userMessageId: "u1", status: "completed", requestedAt: 100, completedAt: 130 },
      ],
      messages: [
        { id: "u0", role: "user", text: "hatch", runId: "r0", streaming: false, at: 1 },
        { id: "a0", role: "assistant", text: "[fyi] Hi!", runId: "r0", streaming: false, at: 2 },
        { id: "u1", role: "user", text: "Chart please", runId: "r1", streaming: false, at: 100 },
        {
          id: "a1",
          role: "assistant",
          text: "[fyi] Here you go.",
          runId: "r1",
          streaming: false,
          at: 120,
        },
      ],
      renders: [
        { id: "ti-before", runId: "r1", htmlRender: sidebarDiagram, at: 110 },
        { id: "ti-after", runId: "r1", htmlRender: metricsChart, at: 125 },
      ],
    });

    const r1 = buildDotChat(feed, "Pip").filter((item) => item.id.startsWith("r1:"));
    expect(r1.map((item) => item.id)).toEqual([
      "r1:you",
      "r1:html-render:ti-before",
      "r1:dot",
      "r1:html-render:ti-after",
    ]);
  });

  it("keeps html-render and typing timestamps monotonic when steered messages arrive mid-run", () => {
    const feed = buildDotFeed({
      taskTitles: new Map(),
      runs: [
        { id: "r0", userMessageId: "u0", status: "completed", requestedAt: 1, completedAt: 2 },
        { id: "r1", userMessageId: "u2", status: "running", requestedAt: 100, completedAt: null },
      ],
      messages: [
        { id: "u0", role: "user", text: "hatch", runId: "r0", ordinal: 1, streaming: false, at: 1 },
        {
          id: "a0",
          role: "assistant",
          text: "[fyi] Hi!",
          runId: "r0",
          ordinal: 2,
          streaming: false,
          at: 2,
        },
        {
          id: "u1",
          role: "user",
          text: "First",
          runId: "r1",
          ordinal: 10,
          streaming: false,
          at: 100,
        },
        {
          id: "u2",
          role: "user",
          text: "Steered",
          runId: "r1",
          ordinal: 12,
          streaming: false,
          at: 150,
        },
      ],
      renders: [{ id: "ti-early", runId: "r1", htmlRender: sidebarDiagram, ordinal: 11, at: 120 }],
    });

    const tail = buildDotChat(feed, "Pip").slice(-4);
    expect(tail.map((item) => [item.id, item.at])).toEqual([
      ["r1:you", 100],
      ["r1:steered:0", 150],
      ["r1:html-render:ti-early", 150],
      ["typing", 150],
    ]);
  });
});

describe("markdown video and audio segments in Dot bubbles", () => {
  it("labels untitled video and audio markdown properly in headlines and notifications", () => {
    expect(notificationText("See ![](/tmp/demo.mp4) and ![](/tmp/voice.mp3)")).toBe(
      "See [video] and [audio]",
    );
    expect(parseDotReply("[fyi]\n![](/tmp/demo.mp4)").headline).toBe("[video]");
    expect(parseDotReply("[fyi]\n![](/tmp/voice.mp3)").headline).toBe("[audio]");
  });
});

describe("my answers to the dot's questions", () => {
  const line = (text: string) => ({ label: text, description: text, value: text });
  const question = {
    id: "q",
    header: "Question",
    question:
      "[Endpoint name] Which endpoint?\n\n--- 1. Mirror members preview ---\nDELETE /groups/{id}/workspaces",
    options: [line("1. Mirror members — `DELETE` with a body."), line("2. Type something.")],
  };
  const answer = (value: string) => ({
    requestId: "request",
    answers: { q: value },
    attachmentsByQuestionId: {},
    questionTextById: { q: question.question },
  });

  it("shows only what I typed, quoting the question's header", () => {
    const text = dotQuestionAnswerText([question], answer("who made the members one?"))!;
    expect(text).toBe("> Endpoint name\n\nwho made the members one?");
    expect(splitReply(text)).toMatchObject({
      quote: "Endpoint name",
      text: "who made the members one?",
    });
  });

  it("names a picked option by its label, not the extension's whole line", () => {
    expect(dotQuestionAnswerText([question], answer(question.options[0]!.value))).toBe(
      "> Endpoint name\n\nMirror members",
    );
  });
});
