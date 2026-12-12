// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { cn } from "../../lib/utils";
import { usePullRequestPhases, type PullRequestPhase } from "./referenceHooks";
import { pullRequestsIn } from "./references.logic";

const MIN_PULL_REQUESTS = 3;

const PHASES: ReadonlyArray<{
  readonly phase: PullRequestPhase;
  readonly label: string;
  readonly tone: string;
}> = [
  { phase: "failing", label: "failing", tone: "bg-destructive" },
  { phase: "running", label: "running", tone: "bg-warning" },
  { phase: "passed", label: "green", tone: "bg-success" },
  { phase: "merged", label: "merged", tone: "bg-violet-600 dark:bg-violet-300/90" },
  { phase: "closed", label: "closed", tone: "bg-muted-foreground" },
];

/** One line under a message that links several PRs: how many are failing, running, green. */
export function PullRequestRollup(props: { readonly text: string; readonly className?: string }) {
  const pullRequests = pullRequestsIn(props.text);
  if (pullRequests.length < MIN_PULL_REQUESTS) return null;
  return <Rollup pullRequests={pullRequests} className={props.className} />;
}

function Rollup(props: {
  readonly pullRequests: ReturnType<typeof pullRequestsIn>;
  readonly className: string | undefined;
}) {
  const phases = usePullRequestPhases(props.pullRequests);
  const counts = PHASES.map((each) => ({
    ...each,
    count: phases.filter((phase) => phase === each.phase).length,
  })).filter((each) => each.count > 0);
  if (counts.length === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground",
        props.className,
      )}
      aria-label={`${props.pullRequests.length} pull requests: ${counts.map((each) => `${each.count} ${each.label}`).join(", ")}`}
    >
      <span>{props.pullRequests.length} PRs</span>
      {counts.map((each) => (
        <span key={each.phase} className="inline-flex items-center gap-1">
          <span aria-hidden className={cn("size-1.5 rounded-full", each.tone)} />
          {each.count} {each.label}
        </span>
      ))}
    </div>
  );
}
