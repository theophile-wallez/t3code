import { useState, useSyncExternalStore, type ReactNode } from "react";

import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { useNowMinute } from "~/hooks/useNowMinute";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import {
  buildkiteBuildEndpoint,
  buildkitePollDelay,
  describeBuildkiteBuild,
  isBuildkiteBuildData,
  type BuildkiteBuildTarget,
  type BuildkiteTone,
} from "./buildkiteBuild.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openOutside } from "./ReferenceCards";
import { referenceSnapshot, subscribeReference, type StoreOptions } from "./referenceStore";

const OPTIONS: StoreOptions = { delay: buildkitePollDelay, keep: isBuildkiteBuildData };

const TONE_DOT: Record<BuildkiteTone, string> = {
  running: "bg-warning",
  passed: "bg-success",
  failed: "bg-destructive",
  neutral: "bg-muted-foreground/50",
};

const TONE_TEXT: Record<BuildkiteTone, string> = {
  running: "text-warning-foreground",
  passed: "text-success-foreground",
  failed: "text-destructive-foreground",
  neutral: "text-muted-foreground",
};

/**
 * One build's live state, shared with every other render of the same build. Polls only while
 * `active`; the last answer stays readable after that.
 */
export function useBuildkiteBuild(target: BuildkiteBuildTarget | null, active: boolean) {
  const url = target ? buildkiteBuildEndpoint(target) : null;
  const snapshot = useSyncExternalStore(
    (listener) => (url && active ? subscribeReference(url, OPTIONS, listener) : () => undefined),
    () => (url ? referenceSnapshot(url) : undefined),
  );
  const value = snapshot?.value;
  return { data: isBuildkiteBuildData(value) ? value : null, loaded: snapshot?.loaded ?? false };
}

/** Live state beside a build link: one line, polled only while on screen. */
export function BuildkiteBuildStatus(props: {
  readonly target: BuildkiteBuildTarget;
  readonly className?: string | undefined;
  /** False inside another link, where a nested anchor would be invalid. */
  readonly linkJob?: boolean | undefined;
  /** Shown instead of the placeholder until live data arrives, and whenever none can be read. */
  readonly fallback?: ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  const { data, loaded } = useBuildkiteBuild(props.target, visible);
  const minute = useNowMinute();
  const key = buildkiteBuildEndpoint(props.target);
  const placeholder = useDelayedStatus(key, loaded ? null : true, 180);
  const observe = (node: HTMLSpanElement | null) => {
    if (!node) return;
    return observeIntersection(node, (entry) => setVisible(entry.isIntersecting), {
      rootMargin: "200px",
    });
  };
  const className = cn(
    "ms-1.5 inline-flex max-w-full min-w-0 items-center gap-1 align-middle text-xs leading-none whitespace-nowrap text-muted-foreground select-none empty:ms-0",
    props.className,
  );
  if (!data) {
    return (
      <span ref={observe} data-buildkite-status="" className={className}>
        {props.fallback ??
          (placeholder ? (
            <span aria-hidden className="h-2.5 w-16 rounded-sm bg-muted-foreground/15" />
          ) : null)}
      </span>
    );
  }
  const status = describeBuildkiteBuild(data, Date.parse(`${minute}:00Z`));
  const job = status.job;
  const jobUrl = props.linkJob === false ? null : (job?.url ?? null);
  return (
    <span ref={observe} data-buildkite-status={data.state} className={className}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[status.tone])} />
      <span className={cn("shrink-0 font-medium", TONE_TEXT[status.tone])}>{status.label}</span>
      {status.detail ? <span className="shrink-0 tabular-nums">{status.detail}</span> : null}
      {job ? (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/60">
            ·
          </span>
          <SharedTooltipTrigger
            label={job.name}
            render={
              jobUrl ? (
                <a
                  href={jobUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="max-w-48 min-w-0 truncate text-foreground/80 hover:underline"
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    event.stopPropagation();
                    openOutside(jobUrl);
                  }}
                >
                  {job.name}
                </a>
              ) : (
                <span className="max-w-48 min-w-0 truncate">{job.name}</span>
              )
            }
          />
        </>
      ) : null}
    </span>
  );
}
