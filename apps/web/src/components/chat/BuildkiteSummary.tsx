import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { isObject } from "effect/Predicate";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { useTurnItemDetail, type TurnItemDetailSource } from "~/state/queries";
import { openOutside } from "../references/ReferenceCards";
import { BuildkiteBuildStatus } from "../references/BuildkiteBuildStatus";
import { BuildkiteGlyph } from "../references/ReferenceIcons";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { buildkiteInputTarget, readBuildkiteSummary } from "./buildkiteSummary.logic";

const PROVIDER = "Buildkite";

interface BuildkiteSummaryProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
  readonly source?: TurnItemDetailSource | undefined;
  readonly children?: ReactNode;
}

export function BuildkiteSummary(props: BuildkiteSummaryProps) {
  // Pip mounts every loaded page. Fetch the logs only when a row approaches the viewport.
  const [active, setActive] = useState(() => typeof IntersectionObserver === "undefined");
  if (active) return <BuildkiteResult {...props} />;
  return (
    <div
      className="h-8"
      ref={(node) => {
        if (!node) return;
        return observeIntersection(
          node,
          (entry) => {
            if (entry.isIntersecting) setActive(true);
          },
          { root: node.closest(".messages-timeline-scroll"), rootMargin: "240px" },
        );
      }}
    />
  );
}

function BuildkiteResult(props: BuildkiteSummaryProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const detail = useTurnItemDetail(props, props.source);
  const item = detail.data?.item;
  const tool = item?.type === "dynamic_tool" ? item : null;
  const result = tool?.status === "completed" && isObject(tool.output) ? tool.output.result : null;
  const summary = readBuildkiteSummary(result);
  const running =
    tool?.status === "idle" ||
    tool?.status === "pending" ||
    tool?.status === "running" ||
    tool?.status === "waiting";
  const pending = !summary && (running || detail.isPending || (!detail.isSuccess && !detail.error));
  const key = `${props.itemId}:${props.revision}:${attempt}`;
  const showPlaceholder = useDelayedStatus(key, pending ? true : null, 180);
  const timedOut = useDelayedStatus(key, pending ? true : null, 12_000);

  if (pending && (running || !timedOut)) {
    return (
      <div role="status" className="flex h-8 items-center gap-2 px-2">
        <span className="sr-only">
          {PROVIDER} <T>Loading…</T>
        </span>
        {showPlaceholder && (
          <>
            <BuildkiteGlyph />
            <span className="h-2.5 w-24 rounded-sm bg-muted-foreground/15" />
            <span className="h-2.5 w-12 rounded-sm bg-muted-foreground/10" />
            <span className="h-2.5 w-32 rounded-sm bg-muted-foreground/10" />
          </>
        )}
      </div>
    );
  }
  const target = summary ?? buildkiteInputTarget(tool?.input);
  const href = target?.href;
  const label = target ? (
    <>
      <span className="sr-only">{PROVIDER}</span>
      <SharedTooltipTrigger
        label={target.pipeline}
        render={<span className="truncate">{target.pipeline}</span>}
      />
      <span className="shrink-0">#{target.number}</span>
    </>
  ) : (
    PROVIDER
  );
  const state = summary?.state;
  const failures = summary?.failures;
  const frame = result == null ? null : props.children;
  const live =
    href && target?.org
      ? { org: target.org, pipeline: target.pipeline, number: target.number }
      : null;
  const snapshot = (
    <>
      <span role="status" className="flex max-w-[50%] items-center gap-2">
        <span
          className={cn(
            "max-w-24 truncate capitalize",
            state === "failed" && "text-destructive-foreground",
            state === "passed" && "text-success-foreground",
            failures && state === "failed" && "@xs/build:hidden",
          )}
        >
          {state ?? gt`Unavailable`}
        </span>
        {failures && (
          <span className="hidden truncate text-destructive-foreground @xs/build:block">{gt`${{ failed: failures.failed }} of ${{ total: failures.total }} failed`}</span>
        )}
      </span>
      {summary?.job && (
        <SharedTooltipTrigger
          label={summary.job}
          render={
            <span className="hidden max-w-52 truncate border-l border-border pl-2 @md/build:block">
              {summary.job}
            </span>
          }
        />
      )}
    </>
  );
  return (
    <div className="@container/build min-w-0">
      <div
        data-thread-find-text="true"
        className="flex h-8 w-fit max-w-full items-center gap-2 rounded-lg bg-muted/45 px-2 text-xs text-muted-foreground"
      >
        <BuildkiteGlyph />
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-w-0 items-center gap-1 font-medium text-foreground hover:underline"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              openOutside(href);
            }}
          >
            {label}
            <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          </a>
        ) : (
          <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
            {label}
          </span>
        )}
        {live ? (
          <BuildkiteBuildStatus target={live} className="ms-0" fallback={snapshot} />
        ) : (
          snapshot
        )}
        {!tool && (
          <InlineButton
            onClick={() => {
              setAttempt(attempt + 1);
              detail.refresh();
            }}
          >
            <T>Retry</T>
          </InlineButton>
        )}
        {frame && (
          <Button
            size="icon-micro"
            variant="ghost"
            aria-label={expanded ? gt`Hide details` : gt`Show details`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
          </Button>
        )}
      </div>
      {expanded ? frame : null}
    </div>
  );
}
