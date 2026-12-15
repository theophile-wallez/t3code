// oxlint-disable t3code/no-untranslated-copy -- Fork-only live task tracker, English only.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleDashedIcon,
  ClockIcon,
  ExternalLinkIcon,
  HistoryIcon,
  MessagesSquareIcon,
  PauseCircleIcon,
  PinIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openExternal } from "./SidebarMyPullRequests";
import {
  acknowledgeAllDoneTasks,
  acknowledgeTrackedTask,
  removeTrackedTask,
  useLiveTaskTracker,
} from "./taskTrackerClient";
import {
  formatRelativeTaskTime,
  formatTaskCompactCounter,
  partitionTrackedTasks,
  stateLabel,
  type TaskTrackerLink,
  type TaskTrackerState,
  type TaskTrackerStep,
  type TaskTrackerStepState,
  type TrackedTask,
} from "../../../vite/forkTaskTrackerModel";

const HOVER_OPEN_DELAY_MS = 110;
const HOVER_CLOSE_DELAY_MS = 180;
const MAX_VISIBLE_SEGMENTS = 12;

function useTrackerClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relative timestamps in the open popover track wall-clock time
  useEffect(() => {
    if (!active) return;
    const interval = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(interval);
  }, [active]);
  return now;
}

function badgeVariantForState(
  state: TaskTrackerState,
): "success" | "warning" | "error" | "info" | "secondary" {
  switch (state) {
    case "done":
      return "success";
    case "blocked":
      return "warning";
    case "error":
      return "error";
    case "running":
      return "info";
    case "waiting":
      return "secondary";
  }
}

function barFillClassForState(state: TaskTrackerState): string {
  switch (state) {
    case "done":
      return "bg-success";
    case "error":
      return "bg-destructive";
    case "blocked":
      return "bg-warning";
    case "waiting":
      return "bg-info/70";
    case "running":
      return "bg-info";
  }
}

function segmentFillClass(stepState: TaskTrackerStepState, taskState: TaskTrackerState): string {
  switch (stepState) {
    case "done":
      return "bg-success";
    case "active":
      if (taskState === "error") return "bg-destructive";
      if (taskState === "blocked") return "bg-warning";
      return "bg-info";
    case "blocked":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    case "pending":
      return "bg-transparent";
  }
}

function TriggerStateGlyph({ state }: { readonly state: TaskTrackerState }) {
  switch (state) {
    case "done":
      return <CheckCircle2Icon aria-hidden className="size-3 shrink-0 text-success" />;
    case "error":
      return <AlertCircleIcon aria-hidden className="size-3 shrink-0 text-destructive" />;
    case "blocked":
      return <PauseCircleIcon aria-hidden className="size-3 shrink-0 text-warning" />;
    case "waiting":
      return <ClockIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />;
    case "running":
      return (
        <span aria-hidden className="relative flex size-2 shrink-0 items-center justify-center">
          <span className="size-1.5 rounded-full bg-info" />
        </span>
      );
  }
}

function StepStateGlyph({ state }: { readonly state: TaskTrackerStepState }) {
  switch (state) {
    case "done":
      return <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />;
    case "active":
      return (
        <span aria-hidden className="relative flex size-3 shrink-0 items-center justify-center">
          <span className="size-1.5 rounded-full bg-info ring-2 ring-info/25" />
        </span>
      );
    case "blocked":
      return <PauseCircleIcon aria-hidden className="size-3 shrink-0 text-warning" />;
    case "error":
      return <AlertCircleIcon aria-hidden className="size-3 shrink-0 text-destructive" />;
    case "pending":
      return <CircleDashedIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />;
  }
}

function HorizontalProgressTrack({
  task,
  compact = false,
}: {
  readonly task: TrackedTask;
  readonly compact?: boolean;
}) {
  const heightClass = compact ? "h-[3.5px]" : "h-1.5";
  const showSteps = task.steps.length > 0 && task.steps.length <= MAX_VISIBLE_SEGMENTS;
  const isRunning = task.state === "running";

  if (showSteps) {
    return (
      <div
        aria-hidden
        className={cn("flex w-full items-center gap-0.5", heightClass)}
        data-task-progress-mode="steps"
      >
        {task.steps.map((step, index) => {
          const isActiveSegment = step.state === "active" && isRunning;
          return (
            <div
              key={step.id ?? `${step.label}-${index}`}
              className="relative h-full flex-1 overflow-hidden rounded-full bg-foreground/10 dark:bg-white/12"
            >
              <div
                className={cn(
                  "h-full w-full rounded-full transition-colors duration-200 motion-reduce:transition-none",
                  segmentFillClass(step.state, task.state),
                )}
              />
              {isActiveSegment ? (
                <div className="pointer-events-none absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-white/55 to-transparent animate-task-tracker-sheen motion-reduce:animate-none motion-reduce:hidden" />
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  const ratio = task.progress === null ? null : Math.max(0, Math.min(1, task.progress / 100));

  return (
    <div
      aria-hidden
      className={cn(
        "relative w-full overflow-hidden rounded-full bg-foreground/10 dark:bg-white/12",
        heightClass,
      )}
      data-task-progress-mode="continuous"
    >
      {ratio !== null ? (
        <div
          className={cn(
            "relative h-full w-full origin-left overflow-hidden rounded-full transition-transform duration-300 ease-out motion-reduce:transition-none",
            barFillClassForState(task.state),
          )}
          style={{
            transform: `scaleX(${Math.max(ratio, isRunning && ratio === 0 ? 0.06 : ratio)})`,
          }}
        >
          {isRunning && ratio < 1 ? (
            <div className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent animate-task-tracker-sheen motion-reduce:animate-none motion-reduce:hidden" />
          ) : null}
        </div>
      ) : isRunning ? (
        <div className="h-full w-2/5 rounded-full bg-info animate-task-tracker-indeterminate motion-reduce:animate-none motion-reduce:translate-x-[75%]" />
      ) : (
        <div className={cn("h-full w-1/4 rounded-full", barFillClassForState(task.state))} />
      )}
    </div>
  );
}

function TaskLinkChip({
  link,
  primaryEnvironmentId,
  onNavigateThread,
}: {
  readonly link: TaskTrackerLink;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly onNavigateThread: () => void;
}) {
  const navigate = useNavigate();
  const threadLink = parseThreadLinkHref(link.url);
  const isThread = threadLink !== null;

  const handleClick = () => {
    if (threadLink) {
      const environmentId = threadLink.environmentId ?? primaryEnvironmentId;
      if (!environmentId) return;
      onNavigateThread();
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(environmentId, threadLink.threadId as ThreadId),
        ),
      });
      return;
    }
    openExternal(link.url);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background/70 px-1.5 py-0.5 text-2xs font-medium text-foreground/90 transition-colors hover:border-border hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {isThread ? (
        <MessagesSquareIcon aria-hidden className="size-3 shrink-0 text-info" />
      ) : (
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{link.label}</span>
    </button>
  );
}

function TaskCard({
  task,
  nowMs,
  pending,
  primaryEnvironmentId,
  onAcknowledge,
  onRemove,
  onNavigateThread,
}: {
  readonly task: TrackedTask;
  readonly nowMs: number;
  readonly pending: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly onAcknowledge: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onNavigateThread: () => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const isAcked = task.acknowledgedAt !== null;
  const isDoneUnacked = task.state === "done" && !isAcked;
  const relativeTime = formatRelativeTaskTime(task.updatedAt, nowMs);
  const recentHistory = task.history.slice().reverse();
  const hasExtraHistory = recentHistory.length > 1;

  return (
    <div
      data-task-card={task.id}
      data-task-state={task.state}
      className={cn(
        "overflow-hidden rounded-lg border transition-colors",
        isDoneUnacked
          ? "border-success/35 bg-success/[0.05] dark:bg-success/[0.08]"
          : task.state === "error" && !isAcked
            ? "border-destructive/35 bg-destructive/[0.04] dark:bg-destructive/[0.08]"
            : task.state === "blocked" && !isAcked
              ? "border-warning/35 bg-warning/[0.05] dark:bg-warning/[0.08]"
              : "border-border/75 bg-card/70",
      )}
    >
      <div className="space-y-2.5 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-foreground">{task.title}</span>
              <Badge size="sm" variant={badgeVariantForState(task.state)}>
                {stateLabel(task.state)}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-muted-foreground">
              {task.updatedBy ? (
                <span className="font-medium text-foreground/75">{task.updatedBy}</span>
              ) : null}
              {task.updatedBy && relativeTime ? <span aria-hidden>·</span> : null}
              {relativeTime ? <span className="tabular-nums">{relativeTime}</span> : null}
              {task.progress !== null && task.steps.length === 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="tabular-nums font-medium">{task.progress}%</span>
                </>
              ) : null}
            </div>
          </div>
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={`Dismiss ${task.title}`}
                disabled={pending}
                onClick={() => onRemove(task.id)}
                size="icon-micro"
                variant="ghost-muted"
              />
            }
            label="Dismiss task"
            side="left"
          >
            <XIcon />
          </SharedTooltipTrigger>
        </div>

        <HorizontalProgressTrack task={task} />

        {task.steps.length > 0 ? (
          <ol className="space-y-1" data-task-steps="">
            {task.steps.map((step: TaskTrackerStep, index: number) => (
              <li
                key={step.id ?? `${step.label}-${index}`}
                className="flex items-start gap-2 text-2xs leading-snug"
              >
                <span className="mt-[1px] shrink-0">
                  <StepStateGlyph state={step.state} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "font-medium",
                      step.state === "done"
                        ? "text-muted-foreground"
                        : step.state === "pending"
                          ? "text-muted-foreground/70"
                          : step.state === "error"
                            ? "text-destructive-foreground"
                            : step.state === "blocked"
                              ? "text-warning-foreground"
                              : "text-foreground",
                    )}
                  >
                    {step.label}
                  </span>
                  {step.detail ? (
                    <span className="ml-1.5 text-muted-foreground">{step.detail}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        ) : null}

        {task.status ? (
          <div className="rounded-md bg-muted/55 px-2.5 py-1.5 text-2xs leading-relaxed text-foreground/90">
            {task.status}
          </div>
        ) : null}

        {task.links.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5" data-task-links="">
            {task.links.map((link) => (
              <TaskLinkChip
                key={link.url}
                link={link}
                primaryEnvironmentId={primaryEnvironmentId}
                onNavigateThread={onNavigateThread}
              />
            ))}
          </div>
        ) : null}

        {hasExtraHistory ? (
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowHistory((current) => !current)}
              className="inline-flex cursor-pointer items-center gap-1 text-3xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {showHistory ? (
                <ChevronUpIcon aria-hidden className="size-3" />
              ) : (
                <ChevronDownIcon aria-hidden className="size-3" />
              )}
              <span>
                {showHistory ? "Hide updates" : `Recent updates (${recentHistory.length})`}
              </span>
            </button>
            {showHistory ? (
              <ul className="mt-1.5 space-y-1 border-l border-border/70 pl-2.5">
                {recentHistory.slice(0, 6).map((entry) => (
                  <li
                    key={`${entry.at}-${entry.state}-${entry.status}`}
                    className="flex items-baseline justify-between gap-2 text-3xs leading-snug"
                  >
                    <span className="min-w-0 flex-1 text-muted-foreground">
                      <span className="font-medium text-foreground/80">{entry.status}</span>
                      {entry.updatedBy ? (
                        <span className="ml-1 text-muted-foreground/75">({entry.updatedBy})</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground/70">
                      {formatRelativeTaskTime(entry.at, nowMs)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      {isDoneUnacked ? (
        <div className="flex items-center justify-between gap-2 border-t border-success/20 bg-success/[0.08] px-3 py-2">
          <span className="text-2xs font-medium text-success-foreground">
            Completed · awaiting acknowledgement
          </span>
          <Button
            disabled={pending}
            onClick={() => onAcknowledge(task.id)}
            size="xs"
            variant="default"
          >
            <CheckIcon />
            <span>Acknowledge</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function SidebarTaskTracker() {
  const { tasks, pendingIds } = useLiveTaskTracker(true);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = environments[0]?.environmentId ?? null;

  const { active, acknowledged } = partitionTrackedTasks(tasks);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [viewingHistory, setViewingHistory] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);

  const open = pinned || hovered;
  const nowMs = useTrackerClock(open);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clean up hover intent timer on unmount
  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const handlePointerEnter = () => {
    clearHoverTimer();
    if (hovered || pinned) return;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setHovered(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const handlePopupEnter = () => {
    clearHoverTimer();
    setHovered(true);
  };

  const handlePointerLeave = () => {
    clearHoverTimer();
    if (pinned) return;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setHovered(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const handleTriggerClick = () => {
    clearHoverTimer();
    if (pinned) {
      setPinned(false);
      setHovered(false);
    } else {
      setPinned(true);
      setHovered(false);
    }
  };

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails?: { readonly reason?: string | undefined },
  ) => {
    // Clicking the trigger is handled explicitly by handleTriggerClick so hover -> click pins
    // instead of Base UI toggling an already hover-opened popover closed.
    if (eventDetails?.reason === "trigger-press") return;
    if (!nextOpen) {
      clearHoverTimer();
      setPinned(false);
      setHovered(false);
      setViewingHistory(false);
    }
  };

  const closePopover = () => {
    clearHoverTimer();
    setPinned(false);
    setHovered(false);
  };

  const handleAcknowledge = (id: string) => {
    const isLastActive = active.length === 1 && active[0]?.id === id;
    void acknowledgeTrackedTask(id);
    if (isLastActive) {
      closePopover();
    }
  };

  const handleRemove = (id: string) => {
    const isLastVisible = showHistoryList
      ? acknowledged.length === 1 && acknowledged[0]?.id === id
      : active.length === 1 && active[0]?.id === id;
    void removeTrackedTask(id);
    if (isLastVisible && acknowledged.length <= (showHistoryList ? 1 : 0)) {
      closePopover();
    }
  };

  // Pure calm whitespace when nothing is active and no recent history exists.
  if (active.length === 0 && acknowledged.length === 0) {
    return null;
  }

  const primary = active[0] ?? null;
  const extraCount = active.length > 1 ? active.length - 1 : 0;
  const extraHasUrgent = active
    .slice(1)
    .some((task) => task.state === "error" || task.state === "blocked" || task.state === "done");
  const doneCount = active.filter((task) => task.state === "done").length;
  const showHistoryList = primary === null || viewingHistory;

  const triggerAriaLabel = primary
    ? `${primary.title}, ${formatTaskCompactCounter(primary)}${extraCount > 0 ? `, plus ${extraCount} more` : ""}`
    : `Recent acknowledged tasks (${acknowledged.length})`;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center",
          primary === null ? "justify-end" : "justify-start",
        )}
        data-sidebar-task-tracker=""
      >
        <PopoverTrigger
          render={
            primary !== null ? (
              <button
                type="button"
                aria-label={triggerAriaLabel}
                data-task-tracker-trigger=""
                data-task-state={primary.state}
                onClick={handleTriggerClick}
                onMouseEnter={handlePointerEnter}
                onMouseLeave={handlePointerLeave}
                className={cn(
                  "group relative flex h-8 w-full min-w-0 cursor-pointer flex-col justify-center rounded-md border px-2 py-1 text-left outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
                  primary.state === "done"
                    ? "border-success/35 bg-success/[0.09] hover:bg-success/[0.15] animate-task-tracker-done motion-reduce:animate-none"
                    : primary.state === "error"
                      ? "border-destructive/35 bg-destructive/[0.08] hover:bg-destructive/[0.14]"
                      : primary.state === "blocked"
                        ? "border-warning/35 bg-warning/[0.09] hover:bg-warning/[0.15]"
                        : "border-border/65 bg-background/55 hover:border-border hover:bg-accent/55 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]",
                  pinned && "ring-1 ring-ring/45",
                )}
              >
                <div className="flex min-w-0 items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <TriggerStateGlyph state={primary.state} />
                    <span className="truncate text-2xs font-medium leading-none text-foreground">
                      {primary.title}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span
                      className={cn(
                        "text-3xs font-medium leading-none tabular-nums",
                        primary.state === "done"
                          ? "text-success-foreground"
                          : primary.state === "error"
                            ? "text-destructive-foreground"
                            : primary.state === "blocked"
                              ? "text-warning-foreground"
                              : "text-muted-foreground",
                      )}
                    >
                      {formatTaskCompactCounter(primary)}
                    </span>
                    {extraCount > 0 ? (
                      <span
                        data-task-tracker-extra-count=""
                        className="inline-flex h-3.5 items-center gap-0.5 rounded-full bg-foreground/10 px-1 text-3xs font-semibold leading-none tabular-nums text-foreground/80 dark:bg-white/12"
                      >
                        {extraHasUrgent ? (
                          <span aria-hidden className="size-1 rounded-full bg-success" />
                        ) : null}
                        +{extraCount}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="mt-1.5 w-full">
                  <HorizontalProgressTrack task={primary} compact />
                </div>
              </button>
            ) : (
              <button
                type="button"
                aria-label={triggerAriaLabel}
                data-task-tracker-history-trigger=""
                onClick={handleTriggerClick}
                onMouseEnter={handlePointerEnter}
                onMouseLeave={handlePointerLeave}
                className={cn(
                  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-40 outline-hidden transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
                  pinned && "bg-accent text-foreground opacity-100",
                )}
              >
                <HistoryIcon aria-hidden className="size-3.5" />
              </button>
            )
          }
        />
      </div>

      <PopoverPopup
        align="start"
        className="w-[344px] max-w-[calc(100vw-1.5rem)]"
        onMouseEnter={handlePopupEnter}
        onMouseLeave={handlePointerLeave}
        padding="none"
        side="bottom"
        sideOffset={8}
      >
        <div className="flex flex-col" data-task-tracker-popover="">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-foreground">
                {showHistoryList ? "Recent tasks" : "Live tasks"}
              </span>
              {!showHistoryList && active.length > 0 ? (
                <Badge size="sm" variant="secondary">
                  {active.length}
                </Badge>
              ) : null}
              {pinned ? (
                <span
                  aria-label="Pinned open"
                  className="inline-flex items-center gap-0.5 text-3xs font-medium text-muted-foreground"
                >
                  <PinIcon aria-hidden className="size-2.5" />
                  Pinned
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              {!showHistoryList && doneCount > 1 ? (
                <Button
                  onClick={() => void acknowledgeAllDoneTasks(active)}
                  size="micro"
                  variant="ghost-muted"
                >
                  <CheckIcon />
                  <span>Ack all</span>
                </Button>
              ) : null}
              {primary !== null && acknowledged.length > 0 ? (
                <Button
                  onClick={() => setViewingHistory((current) => !current)}
                  size="micro"
                  variant="ghost-muted"
                >
                  <HistoryIcon />
                  <span>
                    {viewingHistory
                      ? `Active (${active.length})`
                      : `Recent (${acknowledged.length})`}
                  </span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="max-h-[min(70vh,28rem)] space-y-2 overflow-y-auto p-2.5">
            {showHistoryList ? (
              acknowledged.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No recent acknowledged tasks.
                </p>
              ) : (
                acknowledged.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    nowMs={nowMs}
                    pending={Boolean(pendingIds[task.id])}
                    primaryEnvironmentId={primaryEnvironmentId}
                    onAcknowledge={handleAcknowledge}
                    onRemove={handleRemove}
                    onNavigateThread={closePopover}
                  />
                ))
              )
            ) : (
              active.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  nowMs={nowMs}
                  pending={Boolean(pendingIds[task.id])}
                  primaryEnvironmentId={primaryEnvironmentId}
                  onAcknowledge={handleAcknowledge}
                  onRemove={handleRemove}
                  onNavigateThread={closePopover}
                />
              ))
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
