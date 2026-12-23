// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { DotLoad, HeavyJobKind } from "../../../vite/forkDotLoad";
import { PauseIcon, PinIcon, PinOffIcon, PlayIcon, RadioIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useDevServerJson } from "../sidebar/useSlackPullRequestPosts";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { CanvasLens } from "./dotCanvas.logic";
import { MAX_PINS, type replayMarks } from "./dotOverview.logic";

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

/** Pins a thread near Pip, in the Today cluster that keeps the top whatever the layout does. */
export function PinButton(props: {
  readonly pinned: boolean;
  readonly full: boolean;
  readonly onToggle: () => void;
}) {
  const blocked = !props.pinned && props.full;
  const button = (
    <Button
      size="xs"
      variant="ghost"
      aria-pressed={props.pinned}
      disabled={blocked}
      onClick={props.onToggle}
    >
      {props.pinned ? <PinOffIcon /> : <PinIcon />}
      {props.pinned ? "Unpin" : "Pin to today"}
    </Button>
  );
  return blocked ? (
    <SharedTooltipTrigger
      label={`${MAX_PINS} threads are pinned: unpin one first`}
      render={<span className="flex" />}
    >
      {button}
    </SharedTooltipTrigger>
  ) : (
    button
  );
}

interface SpeechResultEvent {
  readonly results: ArrayLike<ArrayLike<{ readonly transcript: string }>>;
}

interface SpeechRecognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

/** The browser's speech recognition, when it has one (Chrome and Safari do, prefixed). */
function speechRecognizer(): (new () => SpeechRecognizer) | null {
  const scope = window as unknown as Record<string, (new () => SpeechRecognizer) | undefined>;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/**
 * Dictates into a note while a key is held: `onText` gets the whole transcript so far, `onDone`
 * fires once it stops, with `failed` when the browser couldn't listen (no recognizer, no network,
 * no microphone). Returns the stop function, or `null` when there is nothing to listen with.
 */
export function startDictation(handlers: {
  readonly onText: (text: string) => void;
  readonly onDone: (failed: boolean) => void;
}): (() => void) | null {
  const Recognizer = speechRecognizer();
  if (!Recognizer) return null;
  const recognizer = new Recognizer();
  recognizer.continuous = true;
  recognizer.interimResults = true;
  recognizer.lang = navigator.language;
  let failed = false;
  recognizer.onresult = (event) => {
    let text = "";
    for (const result of Array.from(event.results)) text += result[0]?.transcript ?? "";
    handlers.onText(text.trim());
  };
  recognizer.onerror = () => {
    failed = true;
  };
  recognizer.onend = () => handlers.onDone(failed);
  try {
    recognizer.start();
  } catch {
    return null;
  }
  return () => recognizer.stop();
}

/** A report travelling to Pip: one edge after another, child to parent. */
export interface EdgePulse {
  readonly key: string;
  readonly edges: ReadonlyArray<string>;
}

const PULSE_EDGE_MS = 650;

/**
 * A dot that runs along a pulse's edges, child to parent, then reports itself done. Inside the
 * edges' group, so it pans and zooms with them; its radius undoes the zoom.
 */
export function PulseDot(props: {
  readonly pulse: EdgePulse;
  readonly group: RefObject<SVGGElement | null>;
  readonly onDone: (key: string) => void;
}) {
  const dot = useRef<SVGGElement>(null);
  const { pulse, group } = props;
  const finish = useEffectEvent(() => props.onDone(pulse.key));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the dot along SVG paths frame by frame, outside React.
  useEffect(() => {
    let frame = 0;
    let start: number | null = null;
    const step = (time: number) => {
      if (start === null) start = time;
      const elapsed = time - start;
      const index = Math.floor(elapsed / PULSE_EDGE_MS);
      const path = group.current?.querySelector<SVGPathElement>(
        `[data-edge="${CSS.escape(pulse.edges[index] ?? "")}"]`,
      );
      if (!path || !dot.current) {
        finish();
        return;
      }
      const length = path.getTotalLength();
      const share = (elapsed % PULSE_EDGE_MS) / PULSE_EDGE_MS;
      const point = path.getPointAtLength(length * (1 - share));
      dot.current.setAttribute("transform", `translate(${point.x} ${point.y})`);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [pulse, group]);
  return (
    <g ref={dot} transform="translate(-1000000 -1000000)">
      <circle style={{ r: "calc(9px / var(--k, 1))" }} className="fill-primary/20" />
      <circle
        style={{ r: "calc(4px / var(--k, 1))" }}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        className="fill-primary stroke-background"
      />
    </g>
  );
}

export type ReplayMark = ReturnType<typeof replayMarks>[number];

const MARK_COLOR: Record<ReplayMark["kind"], string> = {
  started: "bg-info/60",
  finished: "bg-success/70",
  asked: "bg-warning",
};

/** Playing runs the whole day back in about this long. */
const PLAY_MS = 12_000;
const PLAY_TICK_MS = 150;

const clock = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Replays today: drag back to see the canvas as it stood then, play to watch it unfold, Live to
 * come back to now. `time` is `null` while live.
 */
export function ReplayBar(props: {
  readonly dayStart: number;
  readonly now: number;
  readonly time: number | null;
  readonly marks: ReadonlyArray<ReplayMark>;
  readonly onTime: (time: number | null) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const span = Math.max(1, props.now - props.dayStart);
  const shown = props.time ?? props.now;
  const advance = useEffectEvent(() => {
    const next = (props.time ?? props.dayStart) + (span * PLAY_TICK_MS) / PLAY_MS;
    if (next >= props.now) {
      setPlaying(false);
      props.onTime(null);
    } else props.onTime(next);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that moves the replay while it plays.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(advance, PLAY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);
  return (
    <div
      data-canvas-chrome
      className="absolute start-1/2 bottom-3 flex w-[min(34rem,calc(100%-40rem))] min-w-72 -translate-x-1/2 items-center gap-2 rounded-xl border bg-background/85 px-2 py-1.5 shadow-xs backdrop-blur-sm"
    >
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={playing ? "Pause the replay" : "Replay today"}
        onClick={() => {
          if (playing) setPlaying(false);
          else {
            if (props.time === null) props.onTime(props.dayStart);
            setPlaying(true);
          }
        }}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </Button>
      <div className="relative flex h-6 min-w-0 flex-1 items-center">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-1.5">
          {props.marks.map((mark) => (
            <span
              key={`${mark.kind}:${mark.at}`}
              className={cn("absolute top-0 h-1.5 w-px", MARK_COLOR[mark.kind])}
              style={{ left: `${((mark.at - props.dayStart) / span) * 100}%` }}
            />
          ))}
        </div>
        <input
          type="range"
          aria-label="Time of day"
          aria-valuetext={props.time === null ? "Live" : clock(props.time)}
          min={props.dayStart}
          max={props.now}
          step={60_000}
          value={shown}
          onChange={(event) => {
            setPlaying(false);
            const value = Number(event.target.value);
            props.onTime(value >= props.now ? null : value);
          }}
          className="mt-1.5 h-1 w-full cursor-pointer accent-primary"
        />
      </div>
      <span className="shrink-0 px-0.5 text-center text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        {props.time === null ? "Now" : clock(props.time)}
      </span>
      <Button
        size="xs"
        variant={props.time === null ? "ghost" : "default"}
        disabled={props.time === null}
        onClick={() => {
          setPlaying(false);
          props.onTime(null);
        }}
      >
        <RadioIcon />
        Live
      </Button>
    </div>
  );
}
