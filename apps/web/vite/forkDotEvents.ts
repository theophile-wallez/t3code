// Fork-only: turns two snapshots of the viewer's world into the events a dot should hear about.
// Pure, so the pump stays a thin loop and this stays testable.

export interface PullRequestReviewEvent {
  readonly id: string;
  readonly author: string;
  readonly state: string;
  readonly submittedAt: string;
  readonly bot?: boolean;
}

export interface PullRequestCommentEvent {
  readonly id: string;
  readonly author: string;
  readonly createdAt: string;
  readonly bot?: boolean;
}

export interface PullRequestState {
  readonly url: string;
  readonly title: string;
  readonly repo: string;
  readonly number: number;
  readonly draft: boolean;
  /** GitHub recomputes this whenever the base moves, reading `UNKNOWN` until it settles. */
  readonly mergeable: string;
  readonly headSha?: string;
  readonly checks: string | null;
  /** Reviewer login to their latest review state. */
  readonly reviews: Readonly<Record<string, string>>;
  /** Individual submitted reviews keyed by node id, so repeated reviews fire. */
  readonly reviewEvents?: ReadonlyArray<PullRequestReviewEvent>;
  /** Individual PR conversation comments keyed by node id. */
  readonly comments?: ReadonlyArray<PullRequestCommentEvent>;
  /** Checks failed and haven't passed since, even if they're running again now. */
  readonly wasFailing?: boolean;
  /**
   * Required checks but the approval check (`lgtm`); absent until the repo's required checks are
   * known, null without any. Reviewable means not a draft and this green.
   */
  readonly ci?: "PENDING" | "FAILURE" | "SUCCESS" | null;
  /** Required checks failing on this head; carried while they re-run, so a retry isn't news. */
  readonly ciFailing?: ReadonlyArray<string>;
  /** Was reviewable and hasn't gone back to draft or red since, so a push's re-run isn't news. */
  readonly wasReviewable?: boolean;
}

export interface ReviewRequest {
  readonly updatedAt?: string | undefined;
  readonly url: string;
  readonly title: string;
  readonly author: string;
}

export interface SlackItem {
  readonly id: string;
  readonly kind: string;
  readonly from: string;
  readonly channel: string;
  readonly text: string;
  readonly url: string;
}

export interface Meeting {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly url: string;
}

export interface WorldSnapshot {
  readonly at: number;
  /** Null when that source wasn't read this time, so nothing is inferred from its absence. */
  readonly pullRequests: Readonly<Record<string, PullRequestState>> | null;
  readonly merged: ReadonlyArray<string> | null;
  readonly reviewRequests: ReadonlyArray<ReviewRequest> | null;
  readonly slack: ReadonlyArray<SlackItem> | null;
  /** PR url to reaction name to the people who reacted on its review post. */
  readonly reactions: Readonly<
    Record<string, Readonly<Record<string, ReadonlyArray<string>>>>
  > | null;
  readonly meetings: ReadonlyArray<Meeting> | null;
}

export interface DotEvent {
  readonly id: string;
  readonly at: number;
  readonly source: "github" | "slack" | "calendar" | "watch" | "draft";
  readonly text: string;
}

const REVIEW_WORDS: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "requested changes on",
  COMMENTED: "commented on",
  DISMISSED: "dismissed their review of",
};

const REACTION_WORDS: Record<string, string> = {
  eyes: "started reviewing",
  white_check_mark: "approved on Slack",
  heavy_check_mark: "approved on Slack",
};

const SOON_MS = 10 * 60_000;

const link = (pr: Pick<PullRequestState, "url" | "repo" | "number" | "title">) =>
  `[${pr.repo}#${pr.number}](${pr.url}) "${pr.title}"`;

const clip = (text: string, max = 200) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

function earliestTimestamp(values: ReadonlyArray<string>): number | null {
  let min = Infinity;
  for (const value of values) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed < min) min = parsed;
  }
  return Number.isFinite(min) ? min : null;
}

/** Events between two snapshots. Meetings use `announced` so each is mentioned once. */
export function diffWorld(
  before: WorldSnapshot,
  after: WorldSnapshot,
  me: string,
  announced: ReadonlySet<string>,
): Array<DotEvent> {
  const events: Array<DotEvent> = [];
  const add = (id: string, source: DotEvent["source"], text: string) =>
    events.push({ id, at: after.at, source, text });

  if (before.pullRequests && after.pullRequests) {
    for (const [url, pr] of Object.entries(after.pullRequests)) {
      const old = before.pullRequests[url];
      if (!old) continue;
      if (old.reviewEvents && pr.reviewEvents) {
        const seen = new Set(old.reviewEvents.map((review) => review.id));
        const earliest = earliestTimestamp(old.reviewEvents.map((review) => review.submittedAt));
        for (const review of pr.reviewEvents) {
          if (
            review.author === me ||
            review.bot === true ||
            review.state === "PENDING" ||
            seen.has(review.id)
          ) {
            continue;
          }
          const submitted = Date.parse(review.submittedAt);
          if (earliest !== null && Number.isFinite(submitted) && submitted < earliest) continue;
          const word =
            REVIEW_WORDS[review.state] ?? `left a ${review.state.toLowerCase()} review on`;
          add(`gh:review:${url}:${review.id}`, "github", `${review.author} ${word} ${link(pr)}`);
        }
      } else {
        for (const [login, state] of Object.entries(pr.reviews)) {
          if (login === me || old.reviews[login] === state) continue;
          const word = REVIEW_WORDS[state] ?? `left a ${state.toLowerCase()} review on`;
          add(
            `gh:review:${url}:${login}:${state}:${after.at}`,
            "github",
            `${login} ${word} ${link(pr)}`,
          );
        }
      }
      if (pr.comments) {
        if (old.comments) {
          const seen = new Set(old.comments.map((comment) => comment.id));
          const earliest = earliestTimestamp(old.comments.map((comment) => comment.createdAt));
          for (const comment of pr.comments) {
            if (comment.author === me || comment.bot === true || seen.has(comment.id)) continue;
            const created = Date.parse(comment.createdAt);
            if (earliest !== null && Number.isFinite(created) && created < earliest) continue;
            add(
              `gh:comment:${url}:${comment.id}`,
              "github",
              `${comment.author} commented on ${link(pr)}`,
            );
          }
        } else {
          // Upgrading from a snapshot without comment history: only fire comments newer than it.
          for (const comment of pr.comments) {
            if (comment.author === me || comment.bot === true) continue;
            const created = Date.parse(comment.createdAt);
            if (!Number.isFinite(created) || created <= before.at) continue;
            add(
              `gh:comment:${url}:${comment.id}`,
              "github",
              `${comment.author} commented on ${link(pr)}`,
            );
          }
        }
      }
      const ciKnown = old.ci !== undefined && pr.ci !== undefined;
      const reviewable = ciKnown && !pr.draft && pr.ci === "SUCCESS" && !old.wasReviewable;
      if (reviewable) {
        add(
          `gh:reviewable:${url}:${pr.headSha ?? after.at}`,
          "github",
          `${link(pr)} is reviewable: ready for review and required checks green`,
        );
      }
      if (ciKnown) {
        const known = new Set(old.ciFailing ?? []);
        const failing = pr.ciFailing ?? [];
        if (pr.ci === "FAILURE" && failing.some((name) => !known.has(name))) {
          add(
            `gh:checks:${url}:${after.at}`,
            "github",
            `Required checks failed on ${link(pr)}: ${failing.join(", ")}`,
          );
        }
      } else if (pr.checks === "FAILURE" && old.checks !== "FAILURE") {
        add(`gh:checks:${url}:${after.at}`, "github", `Checks are failing on ${link(pr)}`);
      } else if (pr.checks === "SUCCESS" && (old.checks === "FAILURE" || old.wasFailing)) {
        add(`gh:checks:${url}:${after.at}`, "github", `Checks are green again on ${link(pr)}`);
      }
      if (pr.mergeable === "CONFLICTING" && old.mergeable !== "CONFLICTING") {
        add(
          `gh:conflict:${url}:${pr.headSha ?? after.at}`,
          "github",
          `${link(pr)} has merge conflicts`,
        );
      }
      if (old.draft && !pr.draft && !reviewable) {
        add(`gh:ready:${url}:${after.at}`, "github", `${link(pr)} was marked ready for review`);
      }
    }
    if (after.merged) {
      for (const url of after.merged) {
        const old = before.pullRequests[url];
        if (old && !after.pullRequests[url])
          add(`gh:merged:${url}`, "github", `${link(old)} merged`);
      }
    }
  }

  if (before.reviewRequests && after.reviewRequests) {
    const known = new Set(before.reviewRequests.map((request) => request.url));
    // Dropping team requests can uncover old direct requests beyond the previous search page.
    const wasMixed = before.reviewRequests.some((request) => request.updatedAt === undefined);
    for (const request of after.reviewRequests) {
      if (known.has(request.url)) continue;
      if (wasMixed && request.updatedAt && Date.parse(request.updatedAt) <= before.at) continue;
      add(
        `gh:request:${request.url}:${after.at}`,
        "github",
        `${request.author} asked for your review on [${request.title}](${request.url})`,
      );
    }
  }

  if (before.slack && after.slack) {
    const known = new Set(before.slack.map((item) => item.id));
    for (const item of after.slack) {
      if (known.has(item.id)) continue;
      const where = item.kind === "dm" ? "DM" : `mention in ${item.channel}`;
      add(
        `slack:${item.id}`,
        "slack",
        `Slack ${where} from ${item.from}: "${clip(item.text)}" (${item.url})`,
      );
    }
  }

  const pullRequests = after.pullRequests ?? before.pullRequests;
  if (before.reactions && after.reactions && pullRequests) {
    for (const [url, byName] of Object.entries(after.reactions)) {
      const pr = pullRequests[url];
      if (!pr) continue;
      for (const [name, people] of Object.entries(byName)) {
        const word = REACTION_WORDS[name];
        if (!word) continue;
        const had = new Set(before.reactions[url]?.[name] ?? []);
        for (const person of people) {
          if (had.has(person)) continue;
          add(
            `slack:react:${url}:${name}:${person}:${after.at}`,
            "slack",
            `${person} ${word} ${link(pr)}`,
          );
        }
      }
    }
  }

  if (after.meetings) {
    for (const meeting of after.meetings) {
      const startsIn = Date.parse(meeting.start) - after.at;
      if (startsIn < 0 || startsIn > SOON_MS || announced.has(meeting.id)) continue;
      add(
        `cal:${meeting.id}`,
        "calendar",
        `Meeting in ${Math.max(1, Math.round(startsIn / 60_000))} min: [${meeting.summary}](${meeting.url})`,
      );
    }
  }
  return events;
}

/**
 * An `UNKNOWN` read between two `CONFLICTING` ones must not re-announce the conflict, so the
 * last known value carries through it, but only for the same head: a new push is news again.
 */
function carriedMergeable(previous: PullRequestState | undefined, pr: PullRequestState) {
  if (pr.mergeable !== "UNKNOWN" || !previous || previous.headSha !== pr.headSha) {
    return pr.mergeable;
  }
  return previous.mergeable;
}

/** Failing required checks stay known through their re-run on the same head, until it passes. */
function carriedCiFailing(previous: PullRequestState | undefined, pr: PullRequestState) {
  if (pr.ci === "FAILURE") return pr.ciFailing ?? [];
  if (pr.ci === "SUCCESS" || !previous || previous.headSha !== pr.headSha) return [];
  return previous.ciFailing ?? [];
}

/** A snapshot keeps the last known value of any source that failed this time. */
export function mergeSnapshots(previous: WorldSnapshot | null, next: WorldSnapshot): WorldSnapshot {
  const pullRequests = next.pullRequests
    ? Object.fromEntries(
        Object.entries(next.pullRequests).map(([url, pr]) => [
          url,
          {
            ...pr,
            mergeable: carriedMergeable(previous?.pullRequests?.[url], pr),
            ...(pr.ci === undefined
              ? {}
              : {
                  ciFailing: carriedCiFailing(previous?.pullRequests?.[url], pr),
                  wasReviewable:
                    !pr.draft &&
                    (pr.ci === "SUCCESS" ||
                      (pr.ci !== "FAILURE" &&
                        (previous?.pullRequests?.[url]?.wasReviewable ?? false))),
                }),
            wasFailing:
              pr.checks === "FAILURE" ||
              (pr.checks !== "SUCCESS" && (previous?.pullRequests?.[url]?.wasFailing ?? false)),
          },
        ]),
      )
    : null;
  if (!previous) return { ...next, pullRequests };
  return {
    at: next.at,
    pullRequests: pullRequests ?? previous.pullRequests,
    merged: next.merged ?? previous.merged,
    reviewRequests: next.reviewRequests ?? previous.reviewRequests,
    slack: next.slack ?? previous.slack,
    reactions: next.reactions ?? previous.reactions,
    meetings: next.meetings ?? previous.meetings,
  };
}

export function formatEvents(events: ReadonlyArray<DotEvent>) {
  return events.map((event) => `- ${event.text}`).join("\n");
}
