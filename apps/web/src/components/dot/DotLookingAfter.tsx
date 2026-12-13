// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ScheduledTask } from "@t3tools/contracts";
import { EllipsisIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { useDotAgenda, useDotWatches, type DotWatchView } from "./DotAutonomy";
import { DOT_JOB_IDEAS, friendlyCadence, routineEmoji, type DotJobIdea } from "./dot.logic";

/** What the dot looks after, in plain words: its own agenda, then the routines you gave it. */
export function DotLookingAfter(props: {
  readonly name: string;
  readonly memory: string;
  readonly autonomous: boolean;
  readonly routines: ReadonlyArray<ScheduledTask>;
  readonly onAdd: (idea: DotJobIdea | null) => void;
  readonly onEdit: (routine: ScheduledTask) => void;
  readonly onToggle: (routine: ScheduledTask, enabled: boolean) => void;
  readonly onRun: (routine: ScheduledTask) => void;
  readonly onRemove: (routine: ScheduledTask) => void;
}) {
  const { loaded, agenda } = useDotAgenda(props.memory);
  const watches = useDotWatches().filter((watch) => watch.status === "active");
  const ideas = DOT_JOB_IDEAS.filter(
    (idea) => !props.routines.some((job) => job.title.toLowerCase() === idea.title.toLowerCase()),
  );
  const empty = !agenda && props.routines.length === 0 && watches.length === 0;
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3">
      <h2 className="text-sm font-semibold">{props.name} is looking after</h2>
      {empty ? (
        <p className="rounded-2xl border border-dashed px-6 py-6 text-center text-sm text-muted-foreground">
          {!loaded
            ? "…"
            : props.autonomous
              ? `${props.name} is still getting to know your day. Its list shows up after its first look around.`
              : `Nothing yet. Give ${props.name} a routine below, or just tell it what to keep an eye on.`}
        </p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 divide-y overflow-hidden rounded-2xl border bg-card">
          {agenda ? (
            <div className="min-w-0 px-4 py-3 text-sm">
              <ChatMarkdown text={agenda} cwd={undefined} />
            </div>
          ) : null}
          {watches.map((watch) => (
            <div key={watch.id} className="flex min-w-0 items-start gap-3 px-4 py-2.5">
              <span aria-hidden className="shrink-0 pt-0.5 text-base leading-none">
                👀
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm wrap-anywhere">{watchSubject(watch)}</span>
                <span className="block text-xs text-muted-foreground wrap-anywhere">
                  Then: {watch.note}
                </span>
              </span>
            </div>
          ))}
          {props.routines.map((routine) => (
            <RoutineRow
              key={routine.id}
              routine={routine}
              onEdit={() => props.onEdit(routine)}
              onToggle={() => props.onToggle(routine, !routine.enabled)}
              onRun={() => props.onRun(routine)}
              onRemove={() => props.onRemove(routine)}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {ideas.map((idea) => (
          <button
            key={idea.title}
            type="button"
            onClick={() => props.onAdd(idea)}
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-dashed px-3 py-1 text-xs outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span aria-hidden>{idea.emoji}</span>
            {idea.title}
          </button>
        ))}
        <button
          type="button"
          onClick={() => props.onAdd(null)}
          className="flex cursor-pointer items-center gap-1 rounded-full border border-dashed px-3 py-1 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <PlusIcon className="size-3" />
          New routine
        </button>
      </div>
    </section>
  );
}

function RoutineRow(props: {
  readonly routine: ScheduledTask;
  readonly onEdit: () => void;
  readonly onToggle: () => void;
  readonly onRun: () => void;
  readonly onRemove: () => void;
}) {
  const { routine } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-3 px-4 py-2.5",
        !routine.enabled && "opacity-60",
      )}
    >
      <button
        type="button"
        onClick={props.onEdit}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left outline-hidden focus-visible:underline"
      >
        <span aria-hidden className="shrink-0 pt-0.5 text-base leading-none">
          {routineEmoji(routine.title)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm wrap-anywhere">{routine.title}</span>
          <span className="block text-xs text-muted-foreground wrap-anywhere">
            {routine.enabled ? friendlyCadence(routine.schedule) : "Paused"}
          </span>
        </span>
      </button>
      <Menu>
        <MenuTrigger
          render={
            <Button size="icon-xs" variant="ghost-muted" aria-label={`${routine.title} options`} />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {routine.schedule.type === "webhook" ? null : (
            <MenuItem disabled={routine.lastRunStatus === "running"} onClick={props.onRun}>
              <PlayIcon />
              Do it now
            </MenuItem>
          )}
          <MenuItem onClick={props.onToggle}>
            {routine.enabled ? <PauseIcon /> : <PlayIcon />}
            {routine.enabled ? "Pause" : "Resume"}
          </MenuItem>
          <MenuItem onClick={props.onEdit}>
            <PencilIcon />
            Edit
          </MenuItem>
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={props.onRemove}>
            <Trash2Icon />
            Remove
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function watchSubject(watch: DotWatchView) {
  if (watch.kind !== "pr") return "Waiting for something to happen";
  const pr = `#${watch.number}`;
  switch (watch.until) {
    case "merged":
      return `Waiting for ${pr} to merge`;
    case "checks":
      return `Waiting for ${pr}'s checks`;
    case "review":
      return `Waiting for a review on ${pr}`;
    default:
      return `Watching ${pr} for activity`;
  }
}
