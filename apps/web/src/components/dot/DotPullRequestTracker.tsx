// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useQuietThreadShells } from "../../state/entities";
import { PullRequestTrackerStrip } from "../references/PullRequestTracker";
import { trackedPullRequests } from "../references/pullRequestTracker.logic";
import { useDotWatches } from "./DotAutonomy";

/** Pinned under the dot's header: every PR a thread or the dot itself is watching, compact. */
export function DotPullRequestTracker() {
  const enabled = useForkFeature("prTracker");
  const shells = useQuietThreadShells();
  const watches = useDotWatches();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (!enabled) return null;
  const pullRequests = trackedPullRequests(
    shells.flatMap((shell) => shell.pullRequests ?? []),
    { now, watchedOnly: true },
    watches.flatMap((watch) =>
      watch.status === "active" && watch.kind === "pr" && watch.repo && watch.number
        ? [{ repo: watch.repo, number: watch.number }]
        : [],
    ),
  );
  return (
    <PullRequestTrackerStrip
      pullRequests={pullRequests}
      variant="compact"
      limit={5}
      label="Pull requests you're waiting on"
      storageKey="t3code:fork:pip-pr-tracker"
    />
  );
}
