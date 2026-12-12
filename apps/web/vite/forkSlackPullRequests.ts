import type { Plugin } from "vite-plus";

import { forkConfigStamp, readForkConfig, type ForkReviewChannel } from "./forkConfig";
import {
  connectorsConfigured,
  openConnectorSession,
  reportIntegration,
} from "./forkConnectorsGateway";
import { parseReactions, parseSearchHits } from "./forkSlackText";

// Fork-only: serves the PR posts of configured review channels to the sidebar and the board,
// read through the configured connectors gateway. Dev server only.
const ROUTE = "/__fork/slack-prs.json";
const INTEGRATION = "Slack review channels";
// Four channel reads a minute, far under Slack's Tier 3 limit (50 a minute per method).
const FRESH_MS = 60_000;
/** A channel read covers about a week; older posts of the viewer's own come from search. */
const OWN_POSTS_DAYS = 45;
const OWN_POSTS_FRESH_MS = 10 * 60_000;

interface SlackReaction {
  readonly name: string;
  readonly count: number;
  /** Display names, filled for the posts the client watches. */
  readonly users?: ReadonlyArray<string>;
}

export interface SlackPost {
  readonly channelId: string;
  readonly channelName: string;
  readonly ts: string;
  readonly url: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly postedAt: string;
  readonly replies: number;
  readonly reactions: ReadonlyArray<SlackReaction>;
  /** Found by search, which carries no reactions: they are read per post instead. */
  readonly fromSearch?: boolean;
  /** Older posts of the same PR in other review channels; their reactions count too. */
  readonly elsewhere?: ReadonlyArray<SlackPost>;
}

interface SlackPostsAnswer {
  /** The first review channel, for clients that predate per-post channels. */
  readonly channel: string;
  readonly readAt: number;
  /** Keyed by lowercased `owner/repo#number`. */
  readonly posts: Record<string, SlackPost>;
  /** Slack user id to the name its messages are signed with. */
  readonly people: Record<string, string>;
  readonly error?: string;
}

const MESSAGE_HEADER = /^=== Message from (.+?) <([^>]*)> \((\w+)\) at (.+?) ===\s*$/;
const PULL_REQUEST_LINK = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;

const postUrl = (workspaceUrl: string, channelId: string, ts: string) =>
  `${workspaceUrl || "https://slack.com"}/archives/${channelId}/p${ts.replace(".", "")}`;

export function parseSlackPosts(
  messages: string,
  into: Map<string, SlackPost>,
  people: Map<string, string>,
  channel: { readonly id: string; readonly name: string } = { id: "C0", name: "reviews" },
  workspaceUrl = "",
) {
  const lines = messages.split("\n");
  let index = 0;
  while (index < lines.length) {
    const header = MESSAGE_HEADER.exec(lines[index]!);
    index += 1;
    if (!header) continue;
    people.set(header[3]!, header[1]!);
    const body: Array<string> = [];
    while (index < lines.length && !MESSAGE_HEADER.test(lines[index]!)) {
      body.push(lines[index]!);
      index += 1;
    }
    const ts = body
      .find((line) => line.startsWith("Message TS: "))
      ?.slice(12)
      .trim();
    if (!ts) continue;
    const text = body.join("\n");
    const replies = Number(/Thread: (\d+) repl/.exec(text)?.[1] ?? 0);
    const reactionLine = /Reactions: (.+)$/m.exec(text)?.[1] ?? "";
    const reactions = [...reactionLine.matchAll(/([\w+-]+) \((\d+)\)/g)].map((match) => ({
      name: match[1]!,
      count: Number(match[2]),
    }));
    const post: SlackPost = {
      channelId: channel.id,
      channelName: channel.name,
      ts,
      url: postUrl(workspaceUrl, channel.id, ts),
      authorName: header[1]!,
      authorEmail: header[2]!,
      postedAt: header[4]!,
      replies,
      reactions,
    };
    const weight = (held: SlackPost) =>
      held.replies + held.reactions.reduce((sum, reaction) => sum + reaction.count, 0);
    for (const match of text.matchAll(PULL_REQUEST_LINK)) {
      const key = `${match[1]!.toLowerCase()}#${match[2]}`;
      const held = into.get(key);
      // Reposts and bumps exist; the post people reacted to is the one worth showing.
      if (!held || weight(post) > weight(held)) into.set(key, post);
    }
  }
}

/**
 * One PR posted in several review channels: the newest post leads, and the others ride along
 * in `elsewhere` so their reactions still count.
 */
export function mergeChannelPosts(
  channels: ReadonlyArray<ReadonlyMap<string, SlackPost>>,
): Map<string, SlackPost> {
  const merged = new Map<string, SlackPost>();
  for (const posts of channels) {
    for (const [key, post] of posts) {
      const held = merged.get(key);
      if (!held) {
        merged.set(key, post);
        continue;
      }
      const [newer, older] = Number(post.ts) > Number(held.ts) ? [post, held] : [held, post];
      const { elsewhere = [], ...rest } = older;
      merged.set(key, { ...newer, elsewhere: [...(newer.elsewhere ?? []), rest, ...elsewhere] });
    }
  }
  return merged;
}

/** The viewer's own posts in the review channels over the last weeks, keyed like the reads. */
async function readOwnPosts(
  call: Awaited<ReturnType<typeof openConnectorSession>>,
  reviewChannels: ReadonlyArray<ForkReviewChannel>,
  workspaceUrl: string,
): Promise<Map<string, SlackPost>> {
  const profile = (await call("slack_read_user_profile", {})) as { result?: string };
  const myId = /^User ID: (\w+)/m.exec(profile.result ?? "")?.[1];
  if (!myId) return new Map();
  const after = new Date(Date.now() - OWN_POSTS_DAYS * 86_400_000).toISOString().slice(0, 10);
  const posts = new Map<string, SlackPost>();
  let cursor: string | undefined;
  for (let page = 0; page < 3; page += 1) {
    // A channel may be private and search can't be scoped to it, so hits are filtered below.
    const answer = (await call("slack_search_public_and_private", {
      filters: `from:<@${myId}>`,
      keywords: ["github"],
      after,
      limit: 20,
      include_bots: false,
      include_context: false,
      response_format: "detailed",
      sort: "timestamp",
      sort_dir: "desc",
      ...(cursor ? { cursor } : {}),
    })) as { results?: string; pagination_info?: string };
    for (const hit of parseSearchHits(answer.results ?? "")) {
      const channel = reviewChannels.find((each) => each.id === hit.channelId);
      if (!channel) continue;
      for (const match of hit.text.matchAll(PULL_REQUEST_LINK)) {
        const key = `${match[1]!.toLowerCase()}#${match[2]}`;
        if (posts.has(key)) continue;
        posts.set(key, {
          channelId: channel.id,
          channelName: channel.name,
          ts: hit.ts,
          url: postUrl(workspaceUrl, channel.id, hit.ts),
          authorName: hit.fromName,
          authorEmail: hit.fromEmail,
          postedAt: "",
          replies: hit.replies,
          reactions: [],
          fromSearch: true,
        });
      }
    }
    cursor = /cursor `([^`]+)`/.exec(answer.pagination_info ?? "")?.[1];
    if (!cursor) break;
  }
  return posts;
}

let ownPosts: { at: number; stamp: string; posts: Map<string, SlackPost> } | null = null;

async function readChannels(): Promise<SlackPostsAnswer> {
  const { reviewChannels, workspaceUrl } = readForkConfig().slack;
  if (!connectorsConfigured() || reviewChannels.length === 0) {
    return { channel: reviewChannels[0]?.name ?? "", readAt: Date.now(), posts: {}, people: {} };
  }
  const stamp = forkConfigStamp();
  const call = await openConnectorSession("slack");
  const people = new Map<string, string>();
  const perChannel = await Promise.all(
    reviewChannels.map(async (channel) => {
      const posts = new Map<string, SlackPost>();
      let cursor: string | undefined;
      for (let page = 0; page < channel.pages; page += 1) {
        const answer = (await call("slack_read_channel", {
          channel_id: channel.id,
          limit: 100,
          response_format: "detailed",
          ...(cursor ? { cursor } : {}),
        })) as { messages: string; pagination_info?: string };
        parseSlackPosts(answer.messages, posts, people, channel, workspaceUrl);
        cursor = /cursor: `([^`]+)`/.exec(answer.pagination_info ?? "")?.[1];
        if (!cursor) break;
      }
      return posts;
    }),
  );
  const posts = mergeChannelPosts(perChannel);
  if (!ownPosts || ownPosts.stamp !== stamp || Date.now() - ownPosts.at > OWN_POSTS_FRESH_MS) {
    ownPosts = {
      at: Date.now(),
      stamp,
      posts: await readOwnPosts(call, reviewChannels, workspaceUrl),
    };
  }
  for (const [key, post] of ownPosts.posts) if (!posts.has(key)) posts.set(key, post);
  return {
    channel: reviewChannels[0]!.name,
    readAt: Date.now(),
    posts: Object.fromEntries(posts),
    people: Object.fromEntries(people),
  };
}

function handleToName(handle: string) {
  return handle
    .split(/[._-]/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

export function forkSlackPullRequestsPlugin(): Plugin {
  let held: { stamp: string; answer: SlackPostsAnswer } | null = null;
  let reading: Promise<SlackPostsAnswer> | null = null;
  // Keyed by channel, message ts and reaction counts, so a post is re-read only when they change.
  const reactors = new Map<string, Promise<ReturnType<typeof parseReactions>>>();
  const read = () => {
    const stamp = forkConfigStamp();
    reading ??= readChannels()
      .then((answer) => {
        reportIntegration(INTEGRATION, null);
        held = { stamp, answer };
        return answer;
      })
      .catch((error: unknown) => {
        reportIntegration(INTEGRATION, error);
        const fallbackChannel = readForkConfig().slack.reviewChannels[0]?.name ?? "";
        return {
          ...(held?.answer ?? { channel: fallbackChannel, readAt: 0, posts: {}, people: {} }),
          error: error instanceof Error ? error.message : String(error),
        };
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
  const withReactors = async (answer: SlackPostsAnswer, watch: ReadonlyArray<string>) => {
    const watched = watch.flatMap((key) => {
      const post = answer.posts[key];
      return post ? [[key, post] as const] : [];
    });
    if (watched.length === 0) return answer;
    let session: ReturnType<typeof openConnectorSession> | null = null;
    const named = async (post: SlackPost): Promise<SlackPost> => {
      if (post.reactions.length === 0 && !post.fromSearch) return post;
      // Searched posts have no counts to compare, so their reactions are re-read every 10 min.
      const signature = post.fromSearch
        ? `${post.channelId} ${post.ts} @${Math.floor(Date.now() / OWN_POSTS_FRESH_MS)}`
        : `${post.channelId} ${post.ts} ${post.reactions.map((r) => `${r.name}:${r.count}`).join()}`;
      let users = reactors.get(signature);
      if (!users) {
        session ??= openConnectorSession("slack");
        users = session
          .then((call) =>
            call("slack_get_reactions", { channel_id: post.channelId, message_ts: post.ts }),
          )
          .then((result) => parseReactions((result as { result?: string }).result ?? ""));
        reactors.set(signature, users);
        users.catch(() => reactors.delete(signature));
      }
      const byReaction = await users.catch(() => null);
      if (!byReaction) return post;
      const nameOf = (user: { id: string; handle: string }) =>
        answer.people[user.id] ?? handleToName(user.handle);
      return {
        ...post,
        reactions: post.fromSearch
          ? [...byReaction].map(([name, reaction]) => ({
              name,
              count: reaction.count,
              users: reaction.users.map(nameOf),
            }))
          : post.reactions.map((reaction) => ({
              ...reaction,
              users: (byReaction.get(reaction.name)?.users ?? []).map(nameOf),
            })),
      };
    };
    const posts = { ...answer.posts };
    await Promise.all(
      watched.map(async ([key, post]) => {
        const [lead, ...elsewhere] = await Promise.all(
          [post, ...(post.elsewhere ?? [])].map(named),
        );
        posts[key] = { ...lead!, ...(elsewhere.length > 0 ? { elsewhere } : {}) };
      }),
    );
    return { ...answer, posts };
  };
  return {
    name: "t3code-fork:slack-pull-requests",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const force = query.has("refresh");
        const watch = (query.get("watch") ?? "").split(",").filter(Boolean);
        const stamp = forkConfigStamp();
        const fresh =
          held !== null &&
          held.stamp === stamp &&
          Date.now() - held.answer.readAt < FRESH_MS &&
          !force;
        void (fresh ? Promise.resolve(held!.answer) : read())
          .then((answer) => withReactors(answer, watch))
          .then((answer) => {
            response.setHeader("content-type", "application/json");
            response.setHeader("cache-control", "no-store");
            response.end(JSON.stringify(answer));
          });
      });
    },
  };
}
