import { useEffect, useState, useSyncExternalStore } from "react";

import type { BoardPullRequestsAnswer } from "../../../vite/forkBoardPullRequests";
import { useAllEnvironmentShellsBootstrapped, useQuietThreadShells } from "../../state/entities";
import { useForkConfig } from "../forkConfig";
import type { SlackPullRequestPosts } from "../sidebar/useSlackPullRequestPosts";
import {
  buildCards,
  referencedIssueKeys,
  selfSlackNames,
  type BoardCard,
  type BoardIssue,
  type BoardThread,
} from "./board.logic";
import { boardCache, type BoardResourceState } from "./boardCache";
import { useBoardStore } from "./boardStore";

// Fork-only: the board's reads, all from the fork's dev-server routes (absent from builds).
const PRS_POLL_MS = 60_000;
const SLACK_POLL_MS = 90_000;
const LINEAR_POLL_MS = 2 * 60_000;
const ISSUES_POLL_MS = 5 * 60_000;

/**
 * One board read: the cached answer at once, then a refresh on mount, on focus and every
 * `pollMs` while the window is visible. `nonce` forces a refresh past the route's cache.
 */
function useBoardResource<T>(
  resource: string,
  url: string | null,
  pollMs: number,
  read: { readonly nonce?: number; readonly shape?: (value: T, url: string) => T } = {},
): BoardResourceState<T> {
  const state = useSyncExternalStore(boardCache.subscribe, () => boardCache.get<T>(resource));
  const { nonce = 0, shape } = read;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- GitHub, Slack and Linear are external systems polled through the dev server.
  useEffect(() => {
    if (url === null) return;
    const refresh = (force = false) => void boardCache.revalidate(resource, url, { force, shape });
    refresh(nonce > 0);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, pollMs);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [resource, url, pollMs, nonce, shape]);
  return state;
}

/** Only the posts of the PRs the board watches are worth keeping. */
function keepWatchedPosts(answer: SlackPullRequestPosts, url: string): SlackPullRequestPosts {
  const watched = new URL(url, "http://local").searchParams.get("watch")?.split(",") ?? [];
  const posts = Object.fromEntries(
    watched.flatMap((key) => (answer.posts[key] ? [[key, answer.posts[key]] as const] : [])),
  );
  return { ...answer, posts };
}

function useBoardThreads(): ReadonlyArray<BoardThread> {
  const shells = useQuietThreadShells();
  return shells.flatMap((shell) =>
    shell.archivedAt !== null || shell.deletedAt !== null
      ? []
      : [
          {
            key: `${shell.environmentId}/${shell.id}`,
            environmentId: shell.environmentId,
            threadId: shell.id,
            title: shell.title,
            branch: shell.worktreePath ? shell.branch : null,
            issueKeys: (shell.issues ?? []).map((issue) => issue.displayKey),
            pullRequestUrls: shell.pullRequests.map((pr) => pr.url),
            updatedAt: shell.updatedAt,
          },
        ],
  );
}

export interface BoardData {
  readonly cards: ReadonlyArray<BoardCard>;
  readonly threads: ReadonlyArray<BoardThread>;
  readonly hiddenCount: number;
  readonly readAt: number | null;
  /** A refresh is under way; what shows is the last good answer meanwhile. */
  readonly fetching: boolean;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly errors: ReadonlyArray<string>;
  readonly refresh: () => void;
}

export function useBoardData(now: number): BoardData {
  const { config: forkConfig } = useForkConfig();
  const [nonce, setNonce] = useState(0);
  const prs = useBoardResource<BoardPullRequestsAnswer>(
    "board-prs",
    "/__fork/board-prs.json",
    PRS_POLL_MS,
    { nonce },
  );
  const pullRequests = prs.entry?.value.pullRequests ?? [];
  const watch = pullRequests
    .filter((pr) => pr.state === "OPEN")
    .map((pr) => pr.key)
    .toSorted()
    .join(",");
  const slack = useBoardResource<SlackPullRequestPosts>(
    "slack-prs",
    prs.entry ? `/__fork/slack-prs.json?${new URLSearchParams({ watch })}` : null,
    SLACK_POLL_MS,
    { shape: keepWatchedPosts },
  );
  const mine = useBoardResource<{ issues: ReadonlyArray<BoardIssue> }>(
    "linear-mine",
    "/__fork/linear-mine.json?board=1",
    LINEAR_POLL_MS,
    { nonce },
  );
  const teamKeys = forkConfig.linear.teamKeys;
  const assigned = (mine.entry?.value.issues ?? []).filter(
    (issue) => teamKeys.length === 0 || teamKeys.some((key) => issue.id.startsWith(`${key}-`)),
  );
  const { tasks, links, hidden } = useBoardStore();
  // Issues PRs name, plus the assigned ones under way, whose Linear attachments link PRs.
  const ids = [
    ...new Set([
      ...referencedIssueKeys(pullRequests, assigned, links),
      ...assigned.filter((issue) => issue.statusType === "started").map((issue) => issue.id),
    ]),
  ]
    .toSorted()
    .join(",");
  const referenced = useBoardResource<{ issues: Record<string, BoardIssue> }>(
    "linear-issues",
    ids ? `/__fork/linear-issues.json?${new URLSearchParams({ ids })}` : null,
    ISSUES_POLL_MS,
  );
  // Until every environment has sent its threads, the threads the board last showed stand in.
  const liveThreads = useBoardThreads();
  const threadsReady = useAllEnvironmentShellsBootstrapped();
  const [cachedThreads] = useState(
    () => boardCache.get<ReadonlyArray<BoardThread>>("threads").entry?.value ?? null,
  );
  const threads = threadsReady || cachedThreads === null ? liveThreads : cachedThreads;

  const details = referenced.entry?.value.issues ?? {};
  const posts = slack.entry?.value.posts ?? {};
  const cards = buildCards({
    assigned: assigned.map((issue) => ({
      ...issue,
      pullRequests: details[issue.id]?.pullRequests ?? [],
    })),
    referenced: details,
    tasks,
    prs: pullRequests,
    posts,
    threads,
    links,
    selfNames: selfSlackNames(pullRequests, posts),
    now,
  });
  // Serialized, so the effect below runs only when the threads it keeps really change.
  const threadsToKeep = threadsReady ? JSON.stringify(cards.flatMap((card) => card.threads)) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the threads the board shows in localStorage, so a reload can show them before the server sends threads.
  useEffect(() => {
    if (threadsToKeep !== null) boardCache.remember("threads", JSON.parse(threadsToKeep));
  }, [threadsToKeep]);
  const hiddenSet = new Set(hidden);
  const shown = cards.filter((card) => !hiddenSet.has(card.key));
  const resources = [prs, slack, mine, referenced];
  return {
    cards: shown,
    threads,
    hiddenCount: cards.length - shown.length,
    readAt: prs.entry?.at ?? null,
    fetching: resources.some((resource) => resource.fetching),
    // Only a board that has never loaded waits; a cached one shows at once and refreshes.
    loading: prs.entry === null && !prs.unavailable && prs.error === null,
    unavailable: prs.unavailable && prs.entry === null,
    errors: [
      prs.error ? `GitHub: ${prs.error}` : null,
      slack.error ? `Slack: ${slack.error}` : null,
      mine.error ? `Linear: ${mine.error}` : null,
      referenced.error ? `Linear issues: ${referenced.error}` : null,
    ].filter((error) => error !== null),
    refresh: () => setNonce((value) => value + 1),
  };
}
