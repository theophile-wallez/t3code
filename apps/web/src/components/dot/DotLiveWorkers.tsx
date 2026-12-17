// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { workingDurationShownMs } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useSyncExternalStore } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useProject, useQuietThreadProjection, useQuietThreadShells } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadChipHoverCard } from "../ThreadChipHoverCard";
import { ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { Spinner } from "../ui/spinner";
import {
  collectDotDelegatedThreadIds,
  formatWorkerElapsed,
  selectLiveWorkers,
  toLiveWorkerCandidate,
  type DotDelegationTurnItem,
  type LiveWorker,
  type LiveWorkerState,
  type ShellLiveWorkerCandidate,
} from "./dotLiveWorkers.logic";
import type { DotIdentity } from "./dotStore";

/** Pinned strip below the dot's header showing its active and queued worker sessions. */
export function DotLiveWorkers(props: { readonly dot: DotIdentity }) {
  const { dot } = props;
  const shells = useQuietThreadShells();
  const home = useQuietThreadProjection(scopeThreadRef(dot.environmentId, dot.threadId));
  const nowMinuteMs = Date.parse(`${useNowMinute()}:00.000Z`);

  const delegatedThreadIds = collectDotDelegatedThreadIds({
    dotThreadId: dot.threadId,
    nowMs: nowMinuteMs,
    turnItems: (home?.projection.turnItems ?? []).map((item): DotDelegationTurnItem => ({
      type: item.type,
      updatedAtMs:
        "updatedAt" in item && item.updatedAt !== undefined
          ? DateTime.toEpochMillis(item.updatedAt)
          : undefined,
      targetThreadId: item.type === "thread_created" ? item.targetThreadId : undefined,
      childThreadId: item.type === "subagent" ? item.childThreadId : undefined,
      remoteChild: item.type === "subagent" ? item.remoteChild : undefined,
      senderThreadId: item.type === "user_message" ? item.senderThreadId : undefined,
      toolName: item.type === "dynamic_tool" ? item.toolName : undefined,
      input: item.type === "dynamic_tool" ? item.input : undefined,
      output: item.type === "dynamic_tool" ? item.output : undefined,
    })),
    messages: (home?.projection.messages ?? []).map((message) => ({
      role: message.role,
      text: message.text,
      senderThreadId: message.senderThreadId,
      createdAtMs: DateTime.toEpochMillis(message.createdAt),
    })),
  });

  const workers = selectLiveWorkers(shells.map(toLiveWorkerCandidate), {
    dotEnvironmentId: dot.environmentId,
    dotThreadId: dot.threadId,
    dotName: dot.name,
    delegatedThreadIds,
  });

  const visible = workers.length > 0;

  return (
    <div
      data-slot="dot-live-workers"
      aria-hidden={!visible}
      inert={!visible}
      className={cn(
        "grid w-full min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        visible ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">
        <div className="min-w-0 overflow-x-hidden border-b border-border/60 bg-background/90 backdrop-blur-xs">
          <div className="chat-composer-lane w-full min-w-0">
            <div className="mx-auto flex min-h-10 w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-2 py-1.5">
              {workers.length >= 2 ? (
                <>
                  <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
                    {workers.length} active
                  </span>
                  <span aria-hidden className="h-3.5 w-px shrink-0 bg-border/80" />
                </>
              ) : null}
              <div
                role="list"
                aria-label="Active worker sessions"
                className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {workers.map((worker) => (
                  <WorkerPill
                    key={`${worker.candidate.environmentId}:${worker.candidate.id}`}
                    worker={worker}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function WorkerPill(props: { readonly worker: LiveWorker<ShellLiveWorkerCandidate> }) {
  const { worker } = props;
  const { shell } = worker.candidate;
  const project = useProject(scopeProjectRef(shell.environmentId, shell.projectId));
  const iconFallbacks = useProjectIconFallbacks(
    project,
    useClientSettings(selectProjectGroupingSettings),
  );
  const ref = scopeThreadRef(shell.environmentId, shell.id);
  const routeParams = buildThreadRouteParams(resolveThreadOpenRoute(ref, shell, false));

  return (
    <div role="listitem" className="shrink-0">
      <ThreadHoverCardTrigger
        side="bottom"
        align="start"
        card={
          <ThreadChipHoverCard
            threadRef={ref}
            title={worker.title}
            project={project}
            iconFallbacks={iconFallbacks}
            unreadable={false}
          />
        }
        render={
          <Link
            to="/$environmentId/$threadId"
            params={routeParams}
            draggable={false}
            aria-label={`${worker.title}, ${stateLabel(worker.state)}`}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none no-underline outline-hidden transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              pillSurfaceClassName(worker.state),
            )}
          />
        }
      >
        <WorkerIndicator state={worker.state} />
        <span className="max-w-56 truncate font-medium">{worker.title}</span>
        {worker.state === "waitingForInput" ? (
          <span className="shrink-0 text-2xs font-medium text-warning-foreground">Needs input</span>
        ) : worker.state === "queued" ? (
          <span className="shrink-0 text-2xs text-muted-foreground/80">Queued</span>
        ) : worker.startedAtMs !== null ? (
          <WorkerElapsed environmentId={shell.environmentId} startedAtMs={worker.startedAtMs} />
        ) : null}
      </ThreadHoverCardTrigger>
    </div>
  );
}

function WorkerIndicator(props: { readonly state: LiveWorkerState }) {
  switch (props.state) {
    case "waitingForInput":
      return (
        <span className="relative flex size-2 shrink-0 items-center justify-center" aria-hidden>
          <span className="size-1.5 rounded-full bg-warning ring-2 ring-warning/25" />
        </span>
      );
    case "queued":
      return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />;
    case "running":
      return (
        <span aria-hidden className="flex shrink-0 text-info">
          <Spinner size="xs" aria-hidden />
        </span>
      );
  }
}

function pillSurfaceClassName(state: LiveWorkerState): string {
  switch (state) {
    case "waitingForInput":
      return "border-warning/30 bg-warning/10 text-foreground hover:border-warning/45 hover:bg-warning/15";
    case "queued":
      return "border-border/60 bg-muted/40 text-muted-foreground hover:border-border hover:bg-muted/70 hover:text-foreground";
    case "running":
      return "border-border/80 bg-card/85 text-foreground hover:border-border hover:bg-accent/70 dark:bg-card/60 dark:hover:bg-accent/60";
  }
}

function stateLabel(state: LiveWorkerState): string {
  switch (state) {
    case "waitingForInput":
      return "needs input";
    case "queued":
      return "queued";
    case "running":
      return "running";
  }
}

/** Ticks on the shared second clock and re-renders only when the formatted label changes. */
function WorkerElapsed(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAtMs: number;
}) {
  const readShownMs = () =>
    workingDurationShownMs(
      toServerClock(props.environmentId, secondTick.getSnapshot()) - props.startedAtMs,
    );
  const shownMs = useSyncExternalStore(secondTick.subscribe, readShownMs, readShownMs);
  return (
    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
      {formatWorkerElapsed(shownMs)}
    </span>
  );
}
