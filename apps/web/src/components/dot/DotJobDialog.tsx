// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ScheduledTask, ScheduledTaskUpsertSchedule } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  cadenceSchedule,
  datetimeLocal,
  dotJobInstructions,
  scheduleCadence,
  WORKDAYS,
  type DotCadence,
  type DotJobIdea,
} from "./dot.logic";

const CADENCE_LABELS: Record<DotCadence["kind"], string> = {
  daily: "Every day at",
  every: "Every few hours",
  once: "Just once, on",
  webhook: "When a webhook fires",
};

export type DotJobDraft =
  | { readonly mode: "new"; readonly idea: DotJobIdea | null }
  | { readonly mode: "edit"; readonly task: ScheduledTask };

function initialCadence(draft: DotJobDraft): DotCadence {
  if (draft.mode === "edit") return scheduleCadence(draft.task.schedule);
  return draft.idea?.cadence ?? { kind: "daily", time: "09:00", weekdays: WORKDAYS };
}

export function DotJobDialog(props: {
  readonly dotName: string;
  readonly draft: DotJobDraft;
  readonly onClose: () => void;
  readonly onSave: (job: {
    readonly existing: ScheduledTask | null;
    readonly title: string;
    readonly instructions: string;
    readonly schedule: ScheduledTaskUpsertSchedule;
  }) => Promise<boolean>;
}) {
  const { draft } = props;
  const [title, setTitle] = useState(
    draft.mode === "edit" ? draft.task.title : (draft.idea?.title ?? ""),
  );
  const [instructions, setInstructions] = useState(
    draft.mode === "edit"
      ? dotJobInstructions(draft.task.prompt)
      : (draft.idea?.instructions ?? ""),
  );
  const [cadence, setCadence] = useState<DotCadence>(() => initialCadence(draft));
  const [saving, setSaving] = useState(false);
  const valid =
    title.trim() !== "" &&
    instructions.trim() !== "" &&
    (cadence.kind !== "once" || cadence.at !== "");
  const [pastTime, setPastTime] = useState(false);

  const save = async () => {
    if (!valid || saving) return;
    if (cadence.kind === "once" && Date.parse(cadence.at) <= Date.now()) {
      setPastTime(true);
      return;
    }
    setPastTime(false);
    setSaving(true);
    const saved = await props.onSave({
      existing: draft.mode === "edit" ? draft.task : null,
      title: title.trim(),
      instructions: instructions.trim(),
      schedule: cadenceSchedule(cadence),
    });
    setSaving(false);
    if (saved) props.onClose();
  };

  const switchCadence = (kind: DotCadence["kind"]) => {
    if (kind === cadence.kind) return;
    setCadence(
      kind === "daily"
        ? { kind, time: "09:00", weekdays: WORKDAYS }
        : kind === "every"
          ? { kind, hours: 2 }
          : kind === "once"
            ? { kind, at: datetimeLocal(new Date(Date.now() + 60 * 60_000)) }
            : { kind },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {draft.mode === "edit" ? "Edit routine" : `A new routine for ${props.dotName}`}
          </DialogTitle>
          <DialogDescription>
            {props.dotName} does this on its own, and only taps you on the shoulder when it matters.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Name</span>
              <Input
                value={title}
                placeholder="Morning briefing"
                onChange={(event) => setTitle(event.currentTarget.value)}
              />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">What should {props.dotName} do?</span>
              <Textarea
                value={instructions}
                rows={5}
                placeholder="Tell me what's on my calendar and what's waiting for me, in a few lines."
                onChange={(event) => setInstructions(event.currentTarget.value)}
              />
            </label>
            <div className="grid gap-1.5">
              <span className="text-xs font-medium">When</span>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={cadence.kind}
                  onValueChange={(kind) => switchCadence(kind as DotCadence["kind"])}
                >
                  <SelectTrigger size="sm" aria-label="Schedule">
                    <SelectValue>{CADENCE_LABELS[cadence.kind]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {(Object.keys(CADENCE_LABELS) as Array<DotCadence["kind"]>)
                      .filter((kind) => kind !== "webhook" || cadence.kind === "webhook")
                      .map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {CADENCE_LABELS[kind]}
                        </SelectItem>
                      ))}
                  </SelectPopup>
                </Select>
                <CadenceFields cadence={cadence} onChange={setCadence} />
              </div>
              {pastTime && cadence.kind === "once" ? (
                <p className="text-xs text-destructive-foreground">Pick a time in the future.</p>
              ) : null}
              {cadence.kind === "webhook" ? (
                <p className="text-xs text-muted-foreground">
                  After saving, copy the job's webhook URL from Settings › Scheduled tasks. The
                  request body is available to the job as {"{{body}}"}.
                </p>
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button disabled={!valid || saving} onClick={() => void save()}>
            {draft.mode === "edit" ? "Save" : "Add routine"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function CadenceFields(props: {
  readonly cadence: DotCadence;
  readonly onChange: (cadence: DotCadence) => void;
}) {
  const { cadence } = props;
  switch (cadence.kind) {
    case "daily":
      return (
        <>
          <Input
            type="time"
            size="sm"
            aria-label="Time"
            value={cadence.time}
            onChange={(event) =>
              props.onChange({ ...cadence, time: event.currentTarget.value || cadence.time })
            }
          />
          <label className="flex items-center gap-1.5 text-xs">
            <Checkbox
              checked={cadence.weekdays !== null}
              onCheckedChange={(checked) =>
                props.onChange({ ...cadence, weekdays: checked ? WORKDAYS : null })
              }
            />
            {cadence.weekdays !== null &&
            cadence.weekdays !== WORKDAYS &&
            !sameDays(cadence.weekdays)
              ? "On its days"
              : "Weekdays only"}
          </label>
        </>
      );
    case "every":
      return (
        <label className="flex items-center gap-1.5 text-xs">
          <Input
            type="number"
            size="sm"
            min={0.25}
            step={0.25}
            max={168}
            aria-label="Hours"
            value={String(cadence.hours)}
            onChange={(event) =>
              props.onChange({
                kind: "every",
                hours: Math.min(168, Math.max(0.25, Number(event.currentTarget.value) || 1)),
              })
            }
          />
          hours
        </label>
      );
    case "once":
      return (
        <Input
          type="datetime-local"
          size="sm"
          aria-label="Date and time"
          value={cadence.at}
          onChange={(event) => props.onChange({ kind: "once", at: event.currentTarget.value })}
        />
      );
    case "webhook":
      return null;
  }
}

function sameDays(days: ReadonlyArray<number>) {
  return days.length === WORKDAYS.length && WORKDAYS.every((day) => days.includes(day));
}
