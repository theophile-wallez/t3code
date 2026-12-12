import { useDevServerJson } from "./useSlackPullRequestPosts";

// Served by the fork's Vite plugin (apps/web/vite/forkLinearIssues.ts); absent from builds.
const ENDPOINT = "/__fork/linear-issues.json";
const POLL_MS = 5 * 60_000;

export interface LinearIssue {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  /** Linear's workflow category: backlog, unstarted, started, completed, canceled, triage. */
  readonly statusType: string;
  readonly project: string | null;
  readonly milestone: string | null;
}

/** `ids` is a sorted, comma-separated list of issue keys such as `ENG-123`. */
export function useLinearIssues(ids: string): Readonly<Record<string, LinearIssue>> | null {
  const answer = useDevServerJson<{ issues: Record<string, LinearIssue> }>(
    `${ENDPOINT}?${new URLSearchParams({ ids })}`,
    POLL_MS,
  );
  return answer?.issues ?? null;
}
