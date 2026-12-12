import { isForkFeatureOn, useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { getForkConfig, useForkConfig } from "../forkConfig";
import { useReference, type StoreOptions } from "./referenceStore";

// Fork-only: the composer's Linear issue-key autocomplete (e.g. `ENG-`). Only team keys
// configured in fork-config.json or seen among my open issues open the menu, so typing `UTF-8`
// or `GPT-4` stays quiet.

export interface ComposerLinearIssue {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly status: string;
  readonly statusType: string;
}

const MINE_URL = "/__fork/linear-mine.json";
const MINE_OPTIONS: StoreOptions = { delay: () => 2 * 60_000 };
const knownTeams = new Set<string>();
const RESULT_LIMIT = 8;

export function useMyLinearIssues() {
  const enabled = useForkFeature("composerLinearAutocomplete");
  useForkConfig();
  const { value, loaded } = useReference<{ issues: ReadonlyArray<ComposerLinearIssue> }>(
    enabled ? MINE_URL : null,
    MINE_OPTIONS,
  );
  for (const issue of value?.issues ?? []) knownTeams.add(issue.id.slice(0, issue.id.indexOf("-")));
  return { issues: value?.issues ?? [], loaded };
}

/** `ENG-` or `ENG-42` before the cursor, for a configured team key or one I have issues in. */
export function detectLinearTrigger(token: string, cursor: number) {
  if (!isForkFeatureOn("composerLinearAutocomplete")) return null;
  const match = /^([A-Z][A-Z0-9]{1,9})-(\d*)$/.exec(token);
  const team = match?.[1] ?? "";
  if (!match || (!knownTeams.has(team) && !getForkConfig().linear.teamKeys.includes(team))) {
    return null;
  }
  return {
    kind: "linear-issue" as const,
    query: token,
    rangeStart: cursor - token.length,
    rangeEnd: cursor,
  };
}

/** My issues whose key starts with `query`, most recently updated first. */
export function matchLinearIssues(issues: ReadonlyArray<ComposerLinearIssue>, query: string) {
  return issues.filter((issue) => issue.id.startsWith(query)).slice(0, RESULT_LIMIT);
}
