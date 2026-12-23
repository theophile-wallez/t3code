// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { DotLoad, HeavyJobKind } from "../../../vite/forkDotLoad";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useDevServerJson } from "../sidebar/useSlackPullRequestPosts";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { CanvasLens } from "./dotCanvas.logic";

// Fork-only: the tools around Pip's canvas, kept apart from the canvas itself.

/** A running thread fills its ring over this long, then keeps it full. */
const RING_FULL_MS = 60 * 60_000;
const RING_RADIUS = 11;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** A thin ring around a running node's glyph that fills as the run goes on. */
export function ElapsedRing(props: { readonly since: number; readonly now: number }) {
  const share = Math.min(1, Math.max(0, (props.now - props.since) / RING_FULL_MS));
  return (
    <svg
      aria-hidden
      viewBox="0 0 26 26"
      className="pointer-events-none absolute -inset-1 size-[26px] -rotate-90 overflow-visible"
    >
      <circle
        cx={13}
        cy={13}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={1.5}
        className="stroke-info/15"
      />
      <circle
        cx={13}
        cy={13}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeDasharray={`${share * RING_LENGTH} ${RING_LENGTH}`}
        className="stroke-info/70"
      />
    </svg>
  );
}

const CANVAS_LENSES: ReadonlyArray<{
  readonly lens: CanvasLens;
  readonly label: string;
  readonly description: string;
}> = [
  { lens: "waiting", label: "Waiting on me", description: "Questions and threads stopped on you" },
  { lens: "red", label: "Red", description: "Failed runs and failing CI" },
  { lens: "running", label: "Running", description: "Threads working right now" },
  { lens: "today", label: "Today", description: "Everything that moved today" },
];

/** One lens at a time; pressing the lit one turns it off. */
export function LensBar(props: {
  readonly lens: CanvasLens | null;
  readonly count: number | null;
  readonly onChange: (lens: CanvasLens | null) => void;
}) {
  return (
    <div
      data-canvas-chrome
      className="absolute start-3 top-3 flex items-center gap-1.5 rounded-lg border bg-background/85 p-0.5 shadow-xs backdrop-blur-sm"
    >
      <ToggleGroup
        aria-label="Lens"
        value={props.lens ? [props.lens] : []}
        onValueChange={(next) => props.onChange((next[0] as CanvasLens | undefined) ?? null)}
      >
        {CANVAS_LENSES.map((each) => (
          <Toggle key={each.lens} value={each.lens} title={each.description}>
            {each.label}
          </Toggle>
        ))}
      </ToggleGroup>
      {props.lens !== null && props.count !== null ? (
        <span
          className={cn(
            "pe-2 text-2xs text-muted-foreground tabular-nums",
            props.count === 0 && "text-muted-foreground/60",
          )}
        >
          {props.count === 0 ? "none" : props.count}
        </span>
      ) : null}
    </div>
  );
}

const JOB_LABEL: Record<HeavyJobKind, string> = {
  next: "Next dev server",
  devStack: "T3 dev stack",
  browserTests: "Browser tests",
};

/** Heavy jobs running against Pip's limit, and free memory, polled while the canvas shows. */
export function HeavyJobsBadge() {
  const load = useDevServerJson<DotLoad>("/__fork/dot-load.json", 15_000);
  if (!load) return null;
  const full = load.jobs.length >= load.limit;
  const strained = full || load.memory?.low === true;
  const detail = [
    ...load.jobs.map((job) => `${JOB_LABEL[job.kind]}${job.where ? ` · ${job.where}` : ""}`),
    load.memory
      ? `${load.memory.freePct}% memory free${load.memory.low ? " · low memory" : ""}`
      : "Memory unknown (mem-watchdog isn't reporting)",
  ];
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={
        <span className="flex flex-col gap-0.5">
          {detail.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      }
      render={
        <span
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-2xs tabular-nums",
            strained ? "bg-warning/12 text-warning-foreground" : "text-muted-foreground",
          )}
        />
      }
    >
      <span className="flex gap-0.5" aria-hidden>
        {Array.from({ length: load.limit }, (_, index) => (
          <span
            key={index}
            className={cn(
              "size-1.5 rounded-full",
              index < load.jobs.length
                ? full
                  ? "bg-warning"
                  : "bg-info"
                : "bg-muted-foreground/25",
            )}
          />
        ))}
      </span>
      <span>
        Heavy {load.jobs.length}/{load.limit}
        {load.memory ? ` · ${load.memory.freePct}% free` : ""}
      </span>
    </SharedTooltipTrigger>
  );
}
