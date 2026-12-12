// Fork-only: what a draft the dot wrote for me looks like, shared by the dev server and the chat.
// No Node imports: the chat bundles this file.

export const MAX_DRAFT_LENGTH = 40_000;

export type DraftStatus = "draft" | "sending" | "sent" | "failed" | "discarded";

export interface SlackDestination {
  readonly kind: "slack";
  /** A channel id, or a user id for a DM. */
  readonly channel: string;
  readonly channelName: string | null;
  readonly threadTs: string | null;
  readonly link: string | null;
}

export interface GithubDestination {
  readonly kind: "github";
  readonly repo: string;
  readonly number: number;
  readonly type: "pull" | "issues";
  /** A pull request review comment: the reply joins its thread. */
  readonly replyToCommentId: number | null;
  readonly title: string | null;
}

export type DraftDestination = SlackDestination | GithubDestination;

export interface DotDraft {
  readonly id: string;
  readonly destination: DraftDestination;
  readonly body: string;
  /** What the dot last wrote, so the result can say whether I edited it. */
  readonly draftedBody: string;
  readonly status: DraftStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** The T3 thread that drafted it, when its agent said. */
  readonly threadId: string | null;
  readonly sentAt: number | null;
  readonly sentUrl: string | null;
  readonly error: string | null;
}

export const DRAFT_ID = /^d_[a-z0-9]{4,24}$/;
const SLACK_CHANNEL = /^[CDGU][A-Z0-9]{6,}$/;
const SLACK_TS = /^\d{10}\.\d{6}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const STATUSES: ReadonlyArray<DraftStatus> = ["draft", "sending", "sent", "failed", "discarded"];

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const positive = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const webUrl = (value: unknown) => {
  const url = text(value);
  return url && /^https:\/\/\S+$/.test(url) ? url : null;
};

/** A destination as stored, or null when it couldn't be sent anywhere safely. */
function parseDestination(value: unknown): DraftDestination | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (input.kind === "slack") {
    const channel = text(input.channel);
    const threadTs = text(input.threadTs);
    if (!channel || !SLACK_CHANNEL.test(channel)) return null;
    if (threadTs !== null && !SLACK_TS.test(threadTs)) return null;
    return {
      kind: "slack",
      channel,
      channelName: text(input.channelName),
      threadTs,
      link: webUrl(input.link),
    };
  }
  if (input.kind === "github") {
    const repo = text(input.repo);
    const number = positive(input.number);
    if (!repo || !REPO.test(repo) || number === null) return null;
    const replyToCommentId = positive(input.replyToCommentId);
    return {
      kind: "github",
      repo,
      number,
      type: input.type === "issues" && replyToCommentId === null ? "issues" : "pull",
      replyToCommentId,
      title: text(input.title),
    };
  }
  return null;
}

export function parseDraft(value: unknown): DotDraft | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const destination = parseDestination(input.destination);
  const id = typeof input.id === "string" && DRAFT_ID.test(input.id) ? input.id : null;
  const status = STATUSES.find((each) => each === input.status) ?? null;
  const createdAt = time(input.createdAt);
  if (!id || !destination || !status || createdAt === null || typeof input.body !== "string") {
    return null;
  }
  return {
    id,
    destination,
    body: input.body,
    draftedBody: typeof input.draftedBody === "string" ? input.draftedBody : input.body,
    status,
    createdAt,
    updatedAt: time(input.updatedAt) ?? createdAt,
    threadId: text(input.threadId),
    sentAt: time(input.sentAt),
    sentUrl: webUrl(input.sentUrl),
    error: text(input.error),
  };
}

/** Where the draft goes, in a few words. */
export function draftWhere(destination: DraftDestination) {
  if (destination.kind === "slack") {
    const name = destination.channelName ?? destination.channel;
    return destination.threadTs ? `a thread in ${name}` : name;
  }
  const subject = `${destination.repo}#${destination.number}`;
  return destination.replyToCommentId ? `a review thread on ${subject}` : subject;
}

/** The page the draft goes to, for the card's header; Slack's from the fork config's workspace. */
export function draftLink(destination: DraftDestination, slackWorkspaceUrl = "") {
  if (destination.kind === "slack") {
    // The dot's own link only when it points at the channel the message will go to.
    if (destination.link?.includes(`/archives/${destination.channel}`)) return destination.link;
    const workspace = slackWorkspaceUrl || "https://slack.com";
    if (destination.channel.startsWith("U")) return `${workspace}/team/${destination.channel}`;
    const thread = destination.threadTs ? `/p${destination.threadTs.replace(".", "")}` : "";
    return `${workspace}/archives/${destination.channel}${thread}`;
  }
  const page = `https://github.com/${destination.repo}/${destination.type}/${destination.number}`;
  return destination.replyToCommentId
    ? `${page}#discussion_r${destination.replyToCommentId}`
    : page;
}

/** Only drafts still being written can change. */
export function isEditable(draft: Pick<DotDraft, "status">) {
  return draft.status === "draft" || draft.status === "failed";
}
