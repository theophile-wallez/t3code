import { describe, expect, it } from "vite-plus/test";

import { toBoardPullRequest } from "../../../vite/forkBoardPullRequests";
import {
  retrievedIssue,
  teamStatuses,
  toLinearIssue,
  toMineIssue,
} from "../../../vite/forkLinearIssues";
import {
  DEFAULT_FORK_CONFIG,
  sanitizeForkConfig,
  toForkClientConfig,
} from "../../../vite/forkConfig";
import { meetingsFrom } from "../../../vite/forkNextMeetings";
import { parseSlackMessage } from "../../../vite/forkSlackMessages";
import { mergeChannelPosts, parseSlackPosts } from "../../../vite/forkSlackPullRequests";
import {
  parseConversation,
  parseReactions,
  parseSearchHits,
  plainSlackText,
} from "../../../vite/forkSlackText";

// Shapes of the connectors gateway's text answers. If the gateway changes them, these break
// before the sidebar silently empties.

describe("forkConfig", () => {
  it("falls back to clean empty defaults when absent or invalid", () => {
    expect(sanitizeForkConfig(null)).toEqual(DEFAULT_FORK_CONFIG);
    expect(sanitizeForkConfig({ connectors: { gatewayUrl: "not-a-url" } })).toEqual(
      DEFAULT_FORK_CONFIG,
    );
  });

  it("normalizes values and keeps connector paths server-side in the client subset", () => {
    const config = sanitizeForkConfig({
      connectors: {
        gatewayUrl: "https://api.example.com/v1/mcp-gateway/",
        headersHelper: "~/.claude/bin/connectors-headers.sh",
      },
      github: {
        orgs: ["Acme", "acme", "bad org!"],
        ciCheck: " ci/main ",
        lgtmCheck: "lgtm",
        teamAliases: { "engineering-platform": "platform", "": "ignored" },
      },
      slack: {
        workspaceUrl: "https://acme.slack.com/",
        reviewChannels: [
          { id: "C0000000001", name: "#eng-prs", pages: 3 },
          { id: "C0000000001", name: "duplicate", pages: 1 },
          { id: "bad-id", name: "ignored", pages: 1 },
        ],
      },
      linear: {
        workspaceSlug: "acme",
        teamKeys: ["eng-", "ENG", "bad key"],
      },
    });
    expect(config).toEqual({
      connectors: {
        gatewayUrl: "https://api.example.com/v1/mcp-gateway",
        headersHelper: "~/.claude/bin/connectors-headers.sh",
      },
      github: {
        orgs: ["acme"],
        ciCheck: "ci/main",
        lgtmCheck: "lgtm",
        teamAliases: { "engineering-platform": "platform" },
      },
      slack: {
        workspaceUrl: "https://acme.slack.com",
        reviewChannels: [{ id: "C0000000001", name: "eng-prs", pages: 3 }],
      },
      linear: {
        workspaceSlug: "acme",
        teamKeys: ["ENG"],
      },
      groupContext: {
        baseDir: "~/Documents/T3 Groups",
        obsidianVaultName: "",
      },
    });
    const client = toForkClientConfig(config);
    expect(client.connectors).toEqual({ configured: true });
    expect("gatewayUrl" in client.connectors).toBe(false);
    expect("headersHelper" in client.connectors).toBe(false);
  });
});

describe("Slack channel posts", () => {
  it("keys posts by PR and keeps the one people reacted to", () => {
    const messages = [
      "=== Message from Ana Lee <ana@example.com> (U1) at 2026-12-10 09:00:00 CET ===",
      "Message TS: 100.1",
      "> first ask https://github.com/acme/app/pull/42",
      "=== Message from Ana Lee <ana@example.com> (U1) at 2026-12-10 10:00:00 CET ===",
      "Message TS: 200.2",
      "> bump <https://github.com/acme/app/pull/42|#42>",
      "Thread: 2 replies",
      "Reactions: eyes (1), white_check_mark (2)",
    ].join("\n");
    const posts = new Map();
    const people = new Map();
    parseSlackPosts(
      messages,
      posts,
      people,
      { id: "C1", name: "eng-prs" },
      "https://acme.slack.com",
    );
    expect(posts.get("acme/app#42")).toMatchObject({
      ts: "200.2",
      replies: 2,
      reactions: [
        { name: "eyes", count: 1 },
        { name: "white_check_mark", count: 2 },
      ],
    });
    expect(people.get("U1")).toBe("Ana Lee");
  });

  it("keeps the newest post of a PR across review channels and carries the others", () => {
    const read = (channel: { id: string; name: string }, ts: string) => {
      const posts = new Map();
      const message = `=== Message from Ana Lee <ana@example.com> (U1) at x ===\nMessage TS: ${ts}\n> https://github.com/acme/app/pull/7`;
      parseSlackPosts(message, posts, new Map(), channel, "https://acme.slack.com");
      return posts;
    };
    const merged = mergeChannelPosts([
      read({ id: "C1", name: "eng-prs" }, "100.1"),
      read({ id: "C2", name: "design-reviews" }, "200.2"),
    ]);
    expect(merged.get("acme/app#7")).toMatchObject({
      channelId: "C2",
      ts: "200.2",
      url: "https://acme.slack.com/archives/C2/p2002",
      elsewhere: [{ channelId: "C1", ts: "100.1" }],
    });
  });
});

describe("Slack search and conversations", () => {
  it("reads search hits, with the thread from the permalink", () => {
    const results = [
      "## Messages (2 results)",
      "### Result 1 of 2",
      "Channel: DM (ID: D1)",
      "From: Ana Lee <Ana@example.com> (ID: U1) ",
      "Message_ts: 300.3",
      "Permalink: [link](https://acme.slack.com/archives/D1/p3003)",
      "Text: ",
      "> hey <@U9|Me>, see <https://a.b|this>",
      "---",
      "### Result 2 of 2",
      "Channel: #team (ID: C1)",
      "From: Bo Kim <bo@example.com> (ID: U2) ",
      "Message_ts: 400.4",
      "Reply count: 3",
      "Permalink: [link](https://acme.slack.com/archives/C1/p4004?thread_ts=399.9&cid=C1)",
      "Text: ",
      "> ping",
    ].join("\n");
    const [dm, mention] = parseSearchHits(results);
    expect(dm).toMatchObject({
      channelId: "D1",
      isDm: true,
      fromEmail: "ana@example.com",
      threadTs: null,
    });
    expect(plainSlackText(dm!.text)).toBe("hey @Me, see this");
    expect(mention).toMatchObject({ channelId: "C1", isDm: false, threadTs: "399.9", replies: 3 });
  });

  it("reads authors from both thread and channel answers", () => {
    const thread = ["From: Ana Lee <ana@example.com>", "Message TS: 1.1"].join("\n");
    const channel = [
      "=== Message from Me <me@example.com> (U9) at 2026 ===",
      "Message TS: 2.2",
    ].join("\n");
    expect(parseConversation(`${thread}\n${channel}`)).toEqual([
      { email: "ana@example.com", ts: "1.1" },
      { email: "me@example.com", ts: "2.2" },
    ]);
  });

  it("reads who reacted", () => {
    const reactions = parseReactions(
      "Reactions on message:\n\n:eyes: × 2 — alex.kim (U1), pat.lee (U2)\n:+1: × 1 — ana (U3)",
    );
    expect(reactions.get("eyes")).toEqual({
      count: 2,
      users: [
        { handle: "alex.kim", id: "U1" },
        { handle: "pat.lee", id: "U2" },
      ],
    });
    expect(reactions.get("+1")?.count).toBe(1);
  });
});

describe("Google Calendar meetings", () => {
  it("keeps timed meetings and drops all-day, working-location, cancelled and declined ones", () => {
    const timed = (id: string, extra: object = {}) => ({
      id,
      start: { dateTime: "2026-12-10T17:30:00+01:00" },
      end: { dateTime: "2026-12-10T18:00:00+01:00" },
      ...extra,
    });
    const meetings = meetingsFrom([
      timed("keep", { conferenceUrl: "https://meet" }),
      { id: "all-day", start: { dateTime: null }, end: { dateTime: null } },
      timed("location", { eventType: "WORKING_LOCATION" }),
      timed("cancelled", { status: "cancelled" }),
      timed("declined", { attendees: [{ self: true, responseStatus: "declined" }] }),
    ]);
    expect(meetings.map((meeting) => [meeting.id, meeting.meetUrl])).toEqual([
      ["keep", "https://meet"],
    ]);
  });
});

describe("Linear MCP structured answers", () => {
  it("reads a retrieved issue's names, priority, labels and linked GitHub pull requests", () => {
    const issue = retrievedIssue({
      entities: [
        {
          id: "0b0e7a52-0000-4000-8000-000000000001",
          type: "Issue",
          identifier: "ENG-42",
          title: "Fix contrast",
          url: "https://linear.app/acme/issue/ENG-42/fix-contrast",
          status: "In Review",
          statusType: "started",
          priority: "High",
          project: { id: "p1", name: "Design pass", identifier: "P-ENG-3" },
          projectMilestone: { id: "m1", name: "1. Colors" },
          assignee: { id: "u1", name: "First Person" },
          labels: [{ id: "l1", name: "Bug" }],
          description: "  Text is too light.  ",
          gitBranchName: "t/eng-42-fix-contrast",
          pullRequests: [{ id: "r1", url: "https://github.com/acme/app/pull/7" }],
          attachments: {
            page: { offset: 0, count: 2, totalCount: 2, hasMore: false },
            items: [
              { id: "a1", url: "https://www.figma.com/design/abc/Colors" },
              { id: "a2", url: "https://github.com/acme/app/pull/7" },
            ],
          },
        },
      ],
    });
    expect(issue).not.toBeNull();
    expect(toLinearIssue(issue!, "ENG-42", "acme")).toEqual({
      id: "0b0e7a52-0000-4000-8000-000000000001",
      title: "Fix contrast",
      url: "https://linear.app/acme/issue/ENG-42/fix-contrast",
      status: "In Review",
      statusType: "started",
      project: "Design pass",
      milestone: "1. Colors",
      assignee: "First Person",
      priority: "High",
      labels: ["Bug"],
      description: "Text is too light.",
      branch: "t/eng-42-fix-contrast",
      pullRequests: ["https://github.com/acme/app/pull/7"],
    });
  });

  it("treats no entity or a trashed one as no such issue, and hides No priority", () => {
    expect(retrievedIssue({ entities: [] })).toBeNull();
    expect(retrievedIssue({ entities: [{ id: "x", trashed: true }] })).toBeNull();
    const bare = toLinearIssue({ id: "x", priority: "No priority" }, "ENG-1", "acme");
    expect(bare).toMatchObject({
      url: "https://linear.app/acme/issue/ENG-1",
      priority: null,
      project: null,
      assignee: null,
      labels: [],
      pullRequests: [],
    });
  });

  it("orders a team's statuses by workflow type, then position", () => {
    const state = (name: string, stateType: string, position: number) => ({
      id: name,
      name,
      stateType,
      position,
    });
    const statuses = teamStatuses({
      entities: [
        {
          id: "t1",
          type: "Team",
          issueStates: [
            state("Done", "completed", 3),
            state("In Review", "started", 2.5),
            state("Backlog", "backlog", 0),
            state("In Progress", "started", -1941.4),
            state("Triage", "triage", 0),
          ],
        },
      ],
    });
    expect(statuses.map(({ name }) => name)).toEqual([
      "Triage",
      "Backlog",
      "In Progress",
      "In Review",
      "Done",
    ]);
    expect(statuses[0]).toEqual({ name: "Triage", type: "triage" });
    expect(teamStatuses({ entities: [] })).toEqual([]);
  });

  it("keys my listed issues by identifier, with board fields only for the board", () => {
    const listed = {
      id: "0b0e7a52-0000-4000-8000-000000000002",
      identifier: "ENG-43",
      title: "Ship it",
      url: "https://linear.app/acme/issue/ENG-43",
      status: "Done",
      statusType: "completed",
      project: { id: "p1", name: "Design pass" },
      gitBranchName: "t/eng-43-ship-it",
      updatedAt: "2026-12-20T10:00:00.000Z",
      completedAt: "2026-12-20T09:00:00.000Z",
    };
    expect(toMineIssue(listed, false)).toEqual({
      id: "ENG-43",
      title: "Ship it",
      url: "https://linear.app/acme/issue/ENG-43",
      status: "Done",
      statusType: "completed",
    });
    expect(toMineIssue(listed, true)).toMatchObject({
      id: "ENG-43",
      project: "Design pass",
      branch: "t/eng-43-ship-it",
      doneAt: "2026-12-20T09:00:00.000Z",
    });
  });
});

describe("GitHub board pull requests", () => {
  it("carries mergeStateStatus and only populates queue when in the merge queue", () => {
    const base = {
      number: 42,
      url: "https://github.com/acme/app/pull/42",
      title: "fix: contrast",
      isDraft: false,
      state: "OPEN" as const,
      headRefName: "t/eng-42-contrast",
      baseRefName: "main",
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T01:00:00Z",
      mergedAt: null,
      repository: { nameWithOwner: "acme/app" },
      author: { login: "me" },
      mergeCommit: null,
      reviewDecision: "REVIEW_REQUIRED" as const,
      mergeStateStatus: "BLOCKED" as const,
      isInMergeQueue: false,
      mergeQueueEntry: { position: 1, state: "QUEUED" },
      autoMergeRequest: { enabledAt: "2026-12-10T00:30:00Z" },
      reviewRequests: { nodes: [] },
      latestReviews: { nodes: [] },
      commits: { nodes: [] },
    };
    const armed = toBoardPullRequest(base);
    expect(armed).toMatchObject({
      autoMerge: true,
      mergeStateStatus: "BLOCKED",
      queue: null,
    });
    const queued = toBoardPullRequest({ ...base, isInMergeQueue: true });
    expect(queued.queue).toEqual({ position: 1, state: "QUEUED" });
  });
});

describe("Slack single-message parser", () => {
  it("extracts channel, author, timestamp, reply count, and full preview text across gateway formats", () => {
    const longBody =
      "Cancel all stale preview deployments before merging the new auth migration so staging stays clean for QA and reviewers can verify the token rotation flow end to end.";
    const detailed = [
      "Channel: #eng-prs",
      "=== Message from First Person <first@example.com> (U1) at 2026-12-14 09:00:00 CET ===",
      "Message TS: 1700000000.000050",
      "> Earlier thread message",
      "=== Message from Alex Rivera <alex@example.com> (U2) at 2026-12-14 14:22:00 CET ===",
      "Message TS: 1700000000.000100",
      `> ${longBody}`,
      "Thread: 3 replies",
      "> Reactions: eyes (1)",
    ].join("\n");

    expect(parseSlackMessage(detailed, "1700000000.000100")).toEqual({
      channel: "#eng-prs",
      author: "Alex Rivera",
      time: "2026-12-14 14:22:00 CET",
      text: longBody,
      replies: 3,
    });

    const fromFormat = [
      "Channel: #platform",
      "From: Sam Chen <sam@example.com>",
      "Time: 2026-12-14 16:05:00 UTC",
      "Message TS: 1700000000.000200",
      "> Deploying <https://example.com/release|v2.4> now.",
      "> Thread: 1 reply",
    ].join("\n");

    expect(parseSlackMessage(fromFormat, "1700000000.000200")).toEqual({
      channel: "#platform",
      author: "Sam Chen",
      time: "2026-12-14 16:05:00 UTC",
      text: "Deploying v2.4 now.",
      replies: 1,
    });
  });
});
