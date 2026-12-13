// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ScheduledTask } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { EllipsisIcon, PlayIcon, PlusIcon } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { DOT_JOB_IDEAS, type DotJobIdea } from "./dot.logic";

const STATUS_DOT: Record<ScheduledTask["lastRunStatus"], string> = {
  never: "bg-muted-foreground/40",
  running: "bg-sky-500",
  succeeded: "bg-emerald-500",
  failed: "bg-destructive",
};

export function DotJobs(props: {
  readonly dotName: string;
  readonly jobs: ReadonlyArray<ScheduledTask>;
  readonly timeZone: string | undefined;
  readonly error: string | null;
  readonly onAdd: (idea: DotJobIdea | null) => void;
  readonly onEdit: (job: ScheduledTask) => void;
  readonly onToggle: (job: ScheduledTask, enabled: boolean) => void;
  readonly onRun: (job: ScheduledTask) => void;
  readonly onDelete: (job: ScheduledTask) => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const ideas = DOT_JOB_IDEAS.filter(
    (idea) => !props.jobs.some((job) => job.title.toLowerCase() === idea.title.toLowerCase()),
  );
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold">Jobs</h2>
        <Button size="xs" variant="outline" onClick={() => props.onAdd(null)}>
          <PlusIcon />
          New job
        </Button>
      </div>
      {props.error ? (
        <p className="text-xs wrap-anywhere text-destructive-foreground">{props.error}</p>
      ) : null}
      {props.jobs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No jobs yet. Add one, or just ask {props.dotName} to keep an eye on something: it
          schedules its own check-ins.
        </p>
      ) : (
        <ul className="m-0 grid min-w-0 list-none grid-cols-1 gap-1.5 p-0">
          {props.jobs.map((job) => (
            <li
              key={job.id}
              className={cn(
                "group flex min-w-0 items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5",
                !job.enabled && "opacity-65",
              )}
            >
              <span
                aria-label={job.lastRunStatus}
                className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[job.lastRunStatus])}
              />
              <button
                type="button"
                onClick={() => props.onEdit(job)}
                className="min-w-0 flex-1 cursor-pointer text-left outline-hidden focus-visible:underline"
              >
                <span className="block text-sm font-medium wrap-anywhere">{job.title}</span>
                <span className="block text-xs text-muted-foreground wrap-anywhere">
                  {scheduleLabel(
                    job.schedule,
                    timestampFormat,
                    props.timeZone,
                    job.nextRunAt,
                    messages,
                  )}
                  {job.enabled && job.nextRunAt ? (
                    <>
                      {" · next "}
                      <ScheduledRelativeLabel value={job.nextRunAt} />
                    </>
                  ) : job.enabled ? null : (
                    " · paused"
                  )}
                </span>
                {job.lastRunStatus === "failed" && job.lastRunError ? (
                  <span className="block text-xs text-destructive-foreground wrap-anywhere">
                    {job.lastRunError}
                  </span>
                ) : null}
              </button>
              <Switch
                checked={job.enabled}
                aria-label={job.enabled ? `Pause ${job.title}` : `Resume ${job.title}`}
                onCheckedChange={(enabled) => props.onToggle(job, enabled)}
              />
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`${job.title} actions`}
                    />
                  }
                >
                  <EllipsisIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  {job.schedule.type === "webhook" ? null : (
                    <MenuItem
                      disabled={job.lastRunStatus === "running"}
                      onClick={() => props.onRun(job)}
                    >
                      <PlayIcon />
                      Run now
                    </MenuItem>
                  )}
                  <MenuItem onClick={() => props.onEdit(job)}>Edit</MenuItem>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => props.onDelete(job)}>
                    Delete
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </li>
          ))}
        </ul>
      )}
      {ideas.length > 0 ? (
        <div className="grid min-w-0 grid-cols-1 gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Ideas</span>
          {ideas.map((idea) => (
            <button
              key={idea.title}
              type="button"
              onClick={() => props.onAdd(idea)}
              className="flex min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-left text-sm outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span aria-hidden className="shrink-0">
                {idea.emoji}
              </span>
              <span className="min-w-0 flex-1 wrap-anywhere">{idea.title}</span>
              <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
