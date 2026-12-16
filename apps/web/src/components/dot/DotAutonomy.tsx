// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ScheduledTask, ScopedThreadRef } from "@t3tools/contracts";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarIcon,
  GithubIcon,
  HeartPulseIcon,
  RadioIcon,
  SlackIcon,
} from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Switch } from "../ui/switch";
import { useDevServerJson } from "../sidebar/useSlackPullRequestPosts";
import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { agendaOf, DOT_AUTONOMY, relativeAgo, type DotAutonomy } from "./dot.logic";

const LEVELS = Object.keys(DOT_AUTONOMY) as Array<DotAutonomy>;

export function DotAutonomyPicker(props: {
  readonly value: DotAutonomy;
  readonly onChange: (value: DotAutonomy) => void;
  readonly disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Autonomy" className="grid min-w-0 grid-cols-1 gap-1.5">
      {LEVELS.map((level) => (
        <button
          key={level}
          type="button"
          role="radio"
          aria-checked={props.value === level}
          disabled={props.disabled}
          onClick={() => props.onChange(level)}
          className={cn(
            "grid min-w-0 grid-cols-1 cursor-pointer gap-0.5 rounded-lg border px-3 py-2 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
            props.value === level && "border-primary bg-primary/6",
          )}
        >
          <span className="text-sm font-medium wrap-anywhere">{DOT_AUTONOMY[level].label}</span>
          <span className="text-xs text-muted-foreground wrap-anywhere">
            {DOT_AUTONOMY[level].summary}
          </span>
        </button>
      ))}
    </div>
  );
}

const MEMORY_POLL_MS = 60_000;

/** What the dot says it's responsible for, read from the top of its memory file. */
export function useDotAgenda(memory: string) {
  const answer = useDevServerJson<{ text: string | null; updatedAt: number | null }>(
    `/__fork/dot-memory.json?path=${encodeURIComponent(memory)}`,
    MEMORY_POLL_MS,
  );
  return { loaded: answer !== null, agenda: agendaOf(answer?.text ?? null) };
}

export interface DotWatchView {
  readonly id: string;
  readonly kind: "pr" | "command";
  readonly repo?: string;
  readonly number?: number;
  readonly until?: "merged" | "checks" | "review" | "activity";
  readonly note: string;
  readonly status: "active" | "fired" | "expired" | "cancelled";
  readonly firedAt: number | null;
  readonly result: string | null;
}

const WATCH_POLL_MS = 30_000;
const NO_WATCHES: ReadonlyArray<DotWatchView> = [];

/** The watches the dot set itself, as the pump sees them. */
export function useDotWatches() {
  const liveEvents = useForkFeature("pipLiveEvents");
  const answer = useDevServerJson<{ watches: ReadonlyArray<DotWatchView> }>(
    liveEvents ? "/__fork/dot-watches.json" : null,
    WATCH_POLL_MS,
  );
  return answer?.watches ?? NO_WATCHES;
}

interface PumpStatus {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly owner: boolean;
  readonly sources: {
    readonly github: boolean;
    readonly slack: boolean;
    readonly calendar: boolean;
  };
  readonly lastPollAt: number | null;
  readonly lastSentAt: number | null;
  readonly lastError: string | null;
  readonly pending: number;
  readonly recent: ReadonlyArray<{
    readonly id: string;
    readonly at: number;
    readonly source: string;
    readonly text: string;
    readonly delivered: boolean;
  }>;
}

const STATUS_POLL_MS = 20_000;
const SOURCES = [
  { id: "github", label: "GitHub", icon: GithubIcon },
  { id: "slack", label: "Slack", icon: SlackIcon },
  { id: "calendar", label: "Calendar", icon: CalendarIcon },
] as const;

function DispatcherLink({ thread }: { readonly thread: ScopedThreadRef }) {
  const shell = useQuietThreadShell(thread);
  const status = !shell
    ? "Unavailable"
    : shell.runtime?.status === "queued"
      ? "Queued"
      : shell.runtime?.status === "waiting"
        ? "Waiting"
        : threadRuntimeIsActive(shell.runtime)
          ? "Running"
          : "Idle";
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-xs">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(thread)}
        className="flex min-w-0 items-center gap-1 font-medium underline-offset-2 hover:underline"
      >
        <span className="truncate">{shell?.title || "Live event dispatcher"}</span>
        <ArrowUpRightIcon className="size-3.5 shrink-0" />
      </Link>
      <span className="ml-auto shrink-0 text-muted-foreground">{status}</span>
    </div>
  );
}

export function DotAutonomyPanel(props: {
  readonly name: string;
  readonly heartbeat: ScheduledTask | null;
  readonly events: ScheduledTask | null;
  readonly dispatcher: ScopedThreadRef | null;
  readonly timeZone: string | undefined;
  readonly onToggleJob: (job: ScheduledTask, enabled: boolean) => Promise<boolean>;
  readonly onPump: (patch: {
    readonly enabled?: boolean;
    readonly sources?: Partial<PumpStatus["sources"]>;
  }) => Promise<boolean>;
}) {
  const liveEvents = useForkFeature("pipLiveEvents");
  const fetched = useDevServerJson<PumpStatus>(
    liveEvents ? "/__fork/dot-pump/status.json" : null,
    STATUS_POLL_MS,
  );
  // An optimistic copy after a toggle, until the next poll brings a fresh answer.
  const [override, setOverride] = useState<{ basis: PumpStatus | null; value: PumpStatus } | null>(
    null,
  );
  const pump = override && override.basis === fetched ? override.value : fetched;
  const [busy, setBusy] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);

  const withBusy = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };

  const applyPumpPatch = async (patch: Parameters<typeof props.onPump>[0]) => {
    if (pump) {
      setOverride({
        basis: fetched,
        value: {
          ...pump,
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          ...(patch.enabled && props.events?.webhook ? { configured: true } : {}),
          sources: { ...pump.sources, ...patch.sources },
        },
      });
    }
    if (!(await props.onPump(patch))) setOverride(null);
  };

  const pumpPatch = (patch: Parameters<typeof props.onPump>[0]) =>
    withBusy(() => applyPumpPatch(patch));

  const pumpOn = Boolean(pump?.enabled && pump.configured);
  const jobEnabled = props.events?.enabled ?? false;
  const live = pumpOn && jobEnabled;
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3">
      <h2 className="text-sm font-semibold">How {props.name} stays awake</h2>
      {props.heartbeat ? (
        <div className="flex min-w-0 items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5">
          <HeartPulseIcon className="size-4 shrink-0 text-destructive-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Heartbeat</span>
            <span className="block text-xs text-muted-foreground wrap-anywhere">
              {scheduleLabel(
                props.heartbeat.schedule,
                timestampFormat,
                props.timeZone,
                props.heartbeat.nextRunAt,
                messages,
              )}
              {props.heartbeat.enabled && props.heartbeat.nextRunAt ? (
                <>
                  {" · next "}
                  <ScheduledRelativeLabel value={props.heartbeat.nextRunAt} />
                </>
              ) : null}
              {" · "}
              {props.name} tunes it
            </span>
          </span>
          <Switch
            checked={props.heartbeat.enabled}
            aria-label="Heartbeat"
            onCheckedChange={(enabled) => void props.onToggleJob(props.heartbeat!, enabled)}
          />
        </div>
      ) : null}
      <div className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border bg-card px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <RadioIcon
            className={cn(
              "size-4 shrink-0",
              live ? "text-success-foreground" : "text-muted-foreground",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Live events</span>
            <span className="block text-xs text-muted-foreground wrap-anywhere">
              {!liveEvents
                ? "Turned off in Settings → Fork features"
                : pump === null
                  ? "Event pump unreachable (needs the fork's dev server)"
                  : pumpOn && props.events && !jobEnabled
                    ? "Paused (Live events job is off)"
                    : !live
                      ? "Off"
                      : !pump.owner
                        ? "Waiting for another dev server's pump"
                        : [
                            pump.lastPollAt
                              ? `checked ${relativeAgo(pump.lastPollAt, now)}`
                              : "starting",
                            pump.lastSentAt
                              ? `last wake ${relativeAgo(pump.lastSentAt, now)}`
                              : null,
                            pump.pending > 0 ? `${pump.pending} queued` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
            </span>
          </span>
          <Switch
            checked={live}
            disabled={busy || pump === null}
            aria-label="Live events"
            onCheckedChange={(enabled) => {
              void withBusy(async () => {
                if (enabled) {
                  if (props.events && !props.events.enabled) {
                    if (!(await props.onToggleJob(props.events, true))) return;
                  }
                  await applyPumpPatch({ enabled: true });
                } else {
                  await applyPumpPatch({ enabled: false });
                  if (props.events && props.events.enabled) {
                    await props.onToggleJob(props.events, false);
                  }
                }
              });
            }}
          />
        </div>
        {props.dispatcher ? <DispatcherLink thread={props.dispatcher} /> : null}
        {pump ? (
          <div className="flex flex-wrap gap-1.5">
            {SOURCES.map((source) => {
              const on = pump.sources[source.id];
              return (
                <button
                  key={source.id}
                  type="button"
                  aria-pressed={on}
                  disabled={busy}
                  onClick={() => void pumpPatch({ sources: { [source.id]: !on } })}
                  className={cn(
                    "flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    on
                      ? "border-primary/40 bg-primary/8 text-foreground"
                      : "text-muted-foreground line-through",
                  )}
                >
                  <source.icon className="size-3" />
                  {source.label}
                </button>
              );
            })}
          </div>
        ) : null}
        {pump?.lastError ? (
          <p className="text-xs wrap-anywhere text-warning-foreground">{pump.lastError}</p>
        ) : null}
        {pump && pump.recent.length > 0 ? (
          <ul className="m-0 grid min-w-0 list-none grid-cols-1 gap-1 border-t p-0 pt-2">
            {pump.recent.slice(0, 5).map((event) => (
              <li key={event.id} className="flex min-w-0 gap-2 text-xs">
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {relativeAgo(event.at, now)}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 wrap-anywhere",
                    event.delivered ? "" : "text-muted-foreground",
                  )}
                >
                  <ChatMarkdown text={event.text} cwd={undefined} inline />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
