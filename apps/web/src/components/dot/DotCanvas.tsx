// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  GitBranchPlusIcon,
  MicIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  StickyNoteIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { usePullRequestChipState, usePullRequestChips } from "../references/referenceHooks";
import type { TrackedTask } from "../../../vite/forkTaskTrackerModel";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { DotAvatar } from "./DotAvatar";
import { CanvasPalette, type PaletteGroup, type PaletteItem } from "./DotCanvasPalette";
import {
  ElapsedRing,
  LensBar,
  PinButton,
  PulseDot,
  ReplayBar,
  startDictation,
  type EdgePulse,
  type ReplayMark,
} from "./DotCanvasTools";
import type { DotMood } from "./dot.logic";
import {
  TIER_1_ZOOM,
  TIER_2_ZOOM,
  WRAPPED_KEY,
  canvasBounds,
  growsRight,
  layoutCanvas,
  lensFocus,
  messageNeedsExpanding,
  messagePreview,
  placeLabels,
  pullRequestKey,
  recentEvents,
  shortTitle,
  tierOf,
  topicAttention,
  type CanvasLens,
  type CanvasNode,
  type CanvasNodeState,
  type CanvasTier,
  type LabelItem,
  type RecentEvent,
} from "./dotCanvas.logic";
import {
  MAX_PINS,
  PULL_REQUEST_STEPS,
  pullRequestProgress,
  type Overview,
  type OverviewAsk,
  type OverviewNode,
  type OverviewPullRequest,
  type OverviewThread,
  type OverviewTopic,
  type PullRequestTone,
} from "./dotOverview.logic";

// Fork-only: Pip's canvas. Pip at the centre, a branch per topic, threads and workers growing
// outward. Calm by default: details only on the node I zoom into, hover or focus.

export interface CanvasMessage {
  readonly id: string;
  readonly who: "you" | "agent";
  readonly text: string;
  readonly at: number;
}

export interface DotCanvasProps {
  readonly overview: Overview;
  readonly pipName: string;
  readonly pipHue: string;
  readonly pipMood: DotMood;
  readonly now: number;
  readonly tasks: ReadonlyArray<TrackedTask>;
  /** Threads I branched off a node, by new thread id: they hang under that node. */
  readonly branchParents: ReadonlyMap<string, string>;
  /** The last few messages of a thread, a topic (with Pip about it) or Pip. */
  readonly renderMessages: (node: CanvasNode) => ReactNode;
  readonly onOpenThread: (thread: OverviewThread) => void;
  readonly onSettle: (thread: OverviewThread) => void;
  readonly onAnswer: (ask: OverviewAsk, answer: string) => Promise<boolean>;
  /** Opens Pip's thread, where its question form waits. */
  readonly onOpenForm: () => void;
  readonly onDismiss: (ask: OverviewAsk) => void;
  readonly onSendToThread: (thread: OverviewThread, text: string) => Promise<boolean>;
  readonly onSendToPip: (topic: OverviewTopic | null, text: string) => Promise<boolean>;
  /** Starts a thread off a node with its context; resolves to the new thread's id. */
  readonly onBranch: (source: CanvasNode, text: string) => Promise<string | null>;
  /** Opens focused on this node, for previews. */
  readonly initialFocus?: string | undefined;
  readonly initialZoom?: number | undefined;
  /** Local midnight, where "today" starts. */
  readonly dayStart: number;
  /** Today as it stood at any time, for the replay bar; without it there is no replay. */
  readonly replay?:
    | {
        readonly at: (time: number) => Overview;
        readonly marks: ReadonlyArray<ReplayMark>;
      }
    | undefined;
  /** Threads pinned near Pip, in pin order. */
  readonly pins: ReadonlyArray<string>;
  readonly onTogglePin: (thread: OverviewThread) => void;
}

interface Camera {
  x: number;
  y: number;
  k: number;
}

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2.2;
const FOCUS_ZOOM = 1.15;
const INITIAL_ZOOM = 0.6;
const MOVE_MS = 420;
const RECENT_LIMIT = 6;
const HOVER_DELAY_MS = 150;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `--ease-drawer` (cubic-bezier(0.32, 0.72, 0, 1)), so the camera and moving nodes travel together. */
function easeDrawer(t: number) {
  const bezier = (a: number, b: number, u: number) =>
    3 * a * u * (1 - u) ** 2 + 3 * b * u ** 2 * (1 - u) + u ** 3;
  let lo = 0;
  let hi = 1;
  for (let index = 0; index < 24; index += 1) {
    const mid = (lo + hi) / 2;
    if (bezier(0.32, 0, mid) < t) lo = mid;
    else hi = mid;
  }
  return bezier(0.72, 1, (lo + hi) / 2);
}

function ago(at: number, now: number) {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

const ANSWERS = { yesNo: ["Yes", "No"], ship: ["Ship", "Not yet"] } as const;

const EDGE_STROKE: Record<CanvasNodeState, string> = {
  needsYou: "stroke-warning",
  ask: "stroke-warning",
  running: "stroke-info",
  queued: "stroke-info/50",
  failed: "stroke-destructive/80",
  fresh: "stroke-success/80",
  idle: "stroke-muted-foreground/45",
  done: "stroke-muted-foreground/20",
};

function statusLine(node: CanvasNode, now: number): string {
  if (node.kind === "ask")
    return `${node.ask.answers === "ship" ? "Waits for your call" : "Asks you"} · ${ago(node.ask.at, now)}`;
  if (node.kind !== "thread") return "";
  const { thread } = node;
  switch (node.state) {
    case "needsYou":
      return thread.needsInput === "approval" ? "Waiting on your approval" : "Waiting on you";
    case "running":
      return thread.runningSince ? `Running · ${ago(thread.runningSince, now)}` : "Running";
    case "queued":
      return "Queued";
    case "fresh":
      return `New result · ${ago(thread.completedAt ?? thread.activityAt, now)}`;
    case "failed":
      return `Failed · ${ago(thread.completedAt ?? thread.activityAt, now)}`;
    case "done":
      return `Done · ${ago(thread.settledAt ?? thread.activityAt, now)}`;
    default:
      return `Idle · ${ago(thread.activityAt, now)}`;
  }
}

function topicLine(topic: OverviewTopic) {
  const { counts } = topic;
  const parts = [
    topic.asks.length + counts.needsYou > 0
      ? `${topic.asks.length + counts.needsYou} waiting on you`
      : null,
    counts.running > 0 ? `${counts.running} running` : null,
    counts.fresh > 0 ? `${counts.fresh} new` : null,
    counts.failed > 0 ? `${counts.failed} failed` : null,
    counts.done > 0 ? `${counts.done} done today` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Quiet";
}

/** The task Pip tracks for a thread, found through the thread link in its links. */
function taskOf(tasks: ReadonlyArray<TrackedTask>, threadIds: ReadonlyArray<string>) {
  return tasks.find(
    (task) =>
      task.state !== "done" &&
      task.links.some((link) => threadIds.some((id) => link.url.endsWith(`/${id}`))),
  );
}

function StateGlyph(props: {
  readonly state: CanvasNodeState;
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
}) {
  const size = props.size ?? "sm";
  const urgent = props.state === "needsYou" || props.state === "ask";
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full transition-[background-color,box-shadow] duration-500 motion-reduce:transition-none",
        size === "sm" && "size-2.5",
        size === "md" && "size-3.5",
        size === "lg" && "size-4.5",
        urgent && "bg-warning shadow-md ring-4 shadow-warning/60 ring-warning/25",
        props.state === "running" && "bg-info ring-4 ring-info/20",
        props.state === "queued" && "border border-info/70 bg-background",
        props.state === "failed" && "bg-destructive ring-4 ring-destructive/20",
        props.state === "fresh" && "border-2 border-success bg-background",
        props.state === "idle" && "bg-muted-foreground/45",
        props.state === "done" && "border border-muted-foreground/35 bg-background",
        props.className,
      )}
    >
      {urgent ? (
        <span className="absolute inset-0 animate-status-ping rounded-full bg-warning/60 motion-reduce:hidden" />
      ) : null}
      {props.state === "fresh" ? <span className="size-1 rounded-full bg-success" /> : null}
    </span>
  );
}

const PR_TONE: Record<PullRequestTone, string> = {
  idle: "bg-muted-foreground/45",
  running: "bg-info",
  failed: "bg-destructive",
  waiting: "bg-warning",
  done: "bg-success",
};

function PullRequestChip(props: { readonly pullRequest: OverviewPullRequest }) {
  const { repo, number, url } = props.pullRequest;
  const { chip } = usePullRequestChipState(repo, number);
  const progress = chip ? pullRequestProgress(chip) : null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={
        chip
          ? `#${number} ${chip.title}: ${progress!.label}, step ${progress!.step} of ${PULL_REQUEST_STEPS}`
          : `${repo}#${number}`
      }
      onClick={(event) => event.stopPropagation()}
      className="inline-flex h-5 min-w-0 items-center gap-1 rounded-md bg-muted/70 px-1.5 text-2xs text-muted-foreground hover:text-foreground"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          progress ? PR_TONE[progress.tone] : "bg-muted-foreground/30",
        )}
      />
      <span className="font-medium text-foreground/85 tabular-nums">#{number}</span>
      {progress ? <span className="tabular-nums">{progress.label}</span> : null}
    </a>
  );
}

/** Steps Pip tracks for this work, as a thin segmented bar and a count. */
function TaskProgress(props: { readonly task: TrackedTask }) {
  const { steps } = props.task;
  const done = steps.filter((step) => step.state === "done").length;
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      role="img"
      aria-label={`${props.task.title}: ${props.task.steps.filter((step) => step.state === "done").length} of ${props.task.steps.length} steps done`}
    >
      <span className="flex h-1 w-16 shrink-0 gap-px overflow-hidden rounded-full">
        {steps.map((step, index) => (
          <span
            key={step.id ?? index}
            className={cn(
              "h-full flex-1",
              step.state === "done" && "bg-success/80",
              step.state === "active" && "bg-info",
              (step.state === "blocked" || step.state === "error") && "bg-warning",
              step.state === "pending" && "bg-muted-foreground/20",
            )}
          />
        ))}
      </span>
      <span className="text-2xs text-muted-foreground tabular-nums">
        {done}/{steps.length}
      </span>
    </span>
  );
}

/** Messages on a focused card: the last few, one or two lines each until clicked. */
/**
 * A message in a card: its first lines with a fade, and a toggle to its whole Markdown, which
 * scrolls inside the card past a height.
 */
function ExpandableMessage(props: { readonly text: string; readonly className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const long = messageNeedsExpanding(props.text);
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-0.5", props.className)}>
      <div
        id={id}
        // The canvas leaves wheel events here alone, so the open message scrolls.
        data-canvas-scroll={open ? "" : undefined}
        className={cn(
          "w-full min-w-0 text-xs leading-4.5 text-foreground/90 [&_.chat-markdown]:text-xs [&_.chat-markdown]:leading-4.5",
          open
            ? "max-h-72 overflow-y-auto overscroll-contain"
            : long &&
                "max-h-[3lh] overflow-hidden [mask-image:linear-gradient(to_bottom,black_45%,transparent)]",
        )}
      >
        <ChatMarkdown
          text={open ? props.text : messagePreview(props.text)}
          cwd={undefined}
          parseRawHtml={false}
        />
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="flex items-center gap-0.5 rounded-sm text-2xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {open ? "Show less" : "Show full message"}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      ) : null}
    </div>
  );
}

export function CanvasMessages(props: {
  readonly messages: ReadonlyArray<CanvasMessage>;
  readonly now: number;
  readonly agentName: string;
}) {
  if (props.messages.length === 0) return null;
  return (
    <ol className="flex flex-col gap-1.5">
      {props.messages.map((message) => (
        <li
          key={message.id}
          className={cn(
            "flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5",
            message.who === "you" ? "bg-primary/8" : "bg-muted/60",
          )}
        >
          <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="font-medium text-foreground/75">
              {message.who === "you" ? "You" : props.agentName}
            </span>
            <span className="tabular-nums">{ago(message.at, props.now)}</span>
          </span>
          <ExpandableMessage text={message.text} />
        </li>
      ))}
    </ol>
  );
}

function CardComposer(props: {
  readonly placeholder: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: (text: string) => Promise<boolean>;
  /** Escape: the composer swallows keys, so it closes what it belongs to itself. */
  readonly onCancel: () => void;
  readonly autoFocus?: boolean;
  readonly inputId?: string;
}) {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const text = props.value.trim();
    if (!text || busy) return;
    setBusy(true);
    const sent = await props.onSend(text);
    setBusy(false);
    if (sent) props.onChange("");
  };
  return (
    <div className="flex items-end gap-1.5">
      <Textarea
        size="sm"
        rows={1}
        value={props.value}
        id={props.inputId}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        className="[&_textarea]:resize-none"
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") props.onCancel();
          else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <Button
        size="icon-xs"
        aria-label="Send"
        disabled={busy || props.value.trim() === ""}
        className="mb-0.5 shrink-0"
        onClick={() => void send()}
      >
        <ArrowUpIcon />
      </Button>
    </div>
  );
}

function nodeTitle(node: CanvasNode, pipName: string) {
  switch (node.kind) {
    case "pip":
      return pipName;
    case "topic":
      return node.topic.name;
    case "thread":
      return node.thread.title;
    case "ask":
      return node.ask.headline;
    case "fold":
      return node.open ? `Fold ${node.count} done` : `Show ${node.count} done`;
  }
}

const NO_GROUPS: ReadonlyArray<PaletteGroup> = [];
/** Reports land in bursts (a replay step, a batch of runs ending): show a handful. */
const MAX_PULSES = 6;

const LENS_COMMANDS: ReadonlyArray<{ readonly lens: CanvasLens; readonly label: string }> = [
  { lens: "waiting", label: "Show what's waiting on me" },
  { lens: "red", label: "Show everything red" },
  { lens: "running", label: "Show what's running" },
  { lens: "today", label: "Show what moved today" },
];

const STATE_WORD: Record<CanvasNodeState, string> = {
  ask: "asks you",
  needsYou: "needs you",
  failed: "failed",
  fresh: "new result",
  running: "running",
  queued: "queued",
  idle: "idle",
  done: "done",
};

/** Threads that finished today and wait on nothing: what "settle everything" folds away. */
function settleableToday(overview: Overview, dayStart: number) {
  const found: Array<OverviewThread> = [];
  const visit = (node: OverviewNode) => {
    const { thread } = node;
    if (
      (node.state === "fresh" || node.state === "idle") &&
      thread.completedAt !== null &&
      thread.completedAt >= dayStart
    ) {
      found.push(thread);
    }
    node.children.forEach(visit);
  };
  for (const topic of [...overview.topics, ...overview.wrapped]) topic.roots.forEach(visit);
  return found;
}

const LABEL_PRIORITY: Record<CanvasNodeState, number> = {
  ask: 70,
  needsYou: 70,
  failed: 45,
  fresh: 45,
  running: 40,
  queued: 30,
  idle: 30,
  done: 10,
};

const FOLD_TOOLTIP_TITLES = 8;

/** What a fold node holds, one title a line. */
function foldTooltip(node: Extract<CanvasNode, { kind: "fold" }>) {
  const shown = node.titles.slice(0, FOLD_TOOLTIP_TITLES).map((title) => shortTitle(title, 60));
  const more = node.titles.length - shown.length;
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
}

/** Whose label keeps its room first: what I point at, then what needs me, topics, live work. */
function labelPriority(node: CanvasNode, pointed: boolean) {
  if (pointed) return 100;
  if (node.kind === "topic") return LABEL_PRIORITY[node.state] >= 70 ? 75 : 60;
  if (node.kind === "fold") return 20;
  return LABEL_PRIORITY[node.state];
}

/** The labels to place: sizes come from the DOM, which only changes when the canvas renders. */
interface LabelScene {
  readonly items: ReadonlyArray<LabelItem>;
  readonly edges: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  readonly elements: ReadonlyMap<string, HTMLElement>;
}

/**
 * One node on the canvas: a glyph and a few words, a small card at the card zoom, the full card when
 * focused. Its world position comes from CSS variables, so panning never re-renders it.
 */
function CanvasNodeView(props: {
  readonly node: CanvasNode;
  readonly tier: CanvasTier;
  readonly focused: boolean;
  readonly hovered: boolean;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
  readonly pipName: string;
  readonly pipHue: string;
  readonly pipMood: DotMood;
  readonly now: number;
  readonly task: TrackedTask | undefined;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onClick: () => void;
  readonly onKeyboardFocus: () => void;
  readonly children?: ReactNode;
}) {
  const { node, tier } = props;
  const right = growsRight(node.angle);
  const visible = node.tier <= tier || props.focused || props.highlighted;
  const style = {
    "--x": node.x,
    "--y": node.y,
    translate: "calc(var(--x) * var(--k) * 1px) calc(var(--y) * var(--k) * 1px)",
  } as CSSProperties;
  const urgent = node.state === "needsYou" || node.state === "ask";
  const card =
    props.focused ||
    props.hovered ||
    (tier === 2 && ((node.kind === "thread" && node.state !== "done") || node.kind === "ask"));
  const title = nodeTitle(node, props.pipName);

  let label: ReactNode = null;
  if (node.kind === "pip") {
    label = null;
  } else if (node.kind === "topic") {
    const attention = topicAttention(node.topic);
    label = (
      <span
        className={cn(
          "flex items-center gap-1.5 text-sm font-medium",
          node.topic.wrapped ? "text-muted-foreground/60" : "text-foreground",
        )}
      >
        {shortTitle(node.topic.name, 24)}
        {attention > 0 ? (
          <span
            className={cn(
              "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-semibold text-black tabular-nums",
              node.topic.asks.length + node.topic.counts.needsYou > 0 ? "bg-warning" : "bg-success",
            )}
          >
            {attention}
          </span>
        ) : null}
      </span>
    );
  } else if (node.kind === "fold") {
    label = (
      <span className="rounded-full bg-muted/80 px-1.5 py-px text-2xs text-muted-foreground">
        {node.open
          ? `Fold ${node.count} done`
          : node.topicKey === WRAPPED_KEY
            ? `${node.count} topics done today`
            : `+${node.count} done`}
      </span>
    );
  } else if (tier >= 1 || urgent) {
    label = (
      <span
        className={cn(
          "text-xs",
          urgent
            ? "font-medium text-warning-foreground"
            : node.state === "done"
              ? "text-muted-foreground/55"
              : "text-muted-foreground",
        )}
      >
        {node.kind === "ask" ? shortTitle(node.ask.headline, 34) : shortTitle(node.thread.title)}
      </span>
    );
  }

  return (
    <div
      data-canvas-node={node.id}
      style={style}
      // The card can appear over the glyph between press and release; listening here catches both.
      onClick={props.focused ? undefined : props.onClick}
      className={cn(
        "group/node pointer-events-none absolute top-0 left-0",
        "transition-[translate,opacity] duration-420 ease-drawer group-data-[moving=true]/canvas:transition-none motion-reduce:transition-opacity",
        "starting:opacity-0",
        visible ? "opacity-100" : "opacity-0",
        props.dimmed && visible && "opacity-35",
        (props.focused || props.hovered) && "z-30",
        urgent && "z-10",
      )}
    >
      {node.kind === "pip" ? (
        <button
          type="button"
          aria-label={props.pipName}
          onFocus={(event) =>
            event.currentTarget.matches(":focus-visible") && props.onKeyboardFocus()
          }
          onPointerEnter={props.onPointerEnter}
          onPointerLeave={props.onPointerLeave}
          className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <DotAvatar
            hue={props.pipHue}
            mood={props.pipMood}
            size={tier === 0 ? 52 : 60}
            title={props.pipName}
          />
        </button>
      ) : (
        <SharedTooltipTrigger
          disabled={node.kind !== "fold"}
          label={node.kind === "fold" ? foldTooltip(node) : ""}
          className="whitespace-pre-line"
          render={
            <button
              type="button"
              aria-label={title}
              aria-expanded={node.kind === "fold" ? node.open : undefined}
              tabIndex={visible ? 0 : -1}
              onFocus={(event) =>
                event.currentTarget.matches(":focus-visible") && props.onKeyboardFocus()
              }
              onPointerEnter={props.onPointerEnter}
              onPointerLeave={props.onPointerLeave}
              className={cn(
                "absolute flex size-[18px] -translate-1/2 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                visible && "pointer-events-auto",
                card && node.kind !== "topic" && node.kind !== "fold" && "opacity-0",
              )}
            />
          }
        >
          {node.kind === "thread" && node.state === "running" && node.thread.runningSince ? (
            <ElapsedRing since={node.thread.runningSince} now={props.now} />
          ) : null}
          <StateGlyph state={node.state} size={node.kind === "topic" ? "lg" : "sm"} />
          {label ? (
            // The canvas puts it on a free spot around the glyph (`--label-x`/`--label-y` from its
            // centre, set on the node); the halo keeps an edge from running through the words.
            <span
              data-canvas-label
              className={cn(
                "absolute top-[calc(var(--label-y,-10px)+9px)] left-[calc(var(--label-x,15px)+9px)] rounded-md bg-background/85 px-1 whitespace-nowrap transition-opacity duration-200",
                "group-data-[label=hidden]/node:pointer-events-none group-data-[label=hidden]/node:opacity-0",
              )}
            >
              {label}
            </span>
          ) : null}
        </SharedTooltipTrigger>
      )}
      {props.highlighted ? (
        <span
          aria-hidden
          className="absolute size-9 -translate-1/2 rounded-full ring-2 ring-primary/60"
        />
      ) : null}
      {card && node.kind !== "pip" && node.kind !== "fold" ? (
        <div
          className={cn(
            "absolute top-0 flex -translate-y-[22px] flex-col",
            right ? "-left-[13px]" : "-right-[13px] items-end",
          )}
        >
          <div
            role="group"
            data-canvas-card
            aria-label={title}
            onPointerEnter={props.onPointerEnter}
            onPointerLeave={props.onPointerLeave}
            className={cn(
              "pointer-events-auto flex flex-col gap-2 rounded-xl border p-2.5 text-popover-foreground shadow-lg/5",
              props.focused ? "bg-popover/95 backdrop-blur-sm select-text" : "bg-popover",
              "transition-[opacity,scale] duration-200 ease-out starting:scale-95 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:starting:scale-100",
              right ? "origin-top-left" : "origin-top-right",
              props.focused ? "w-80 cursor-auto" : "w-56 cursor-pointer",
              urgent ? "border-warning/50" : "border-border",
            )}
          >
            <div className="flex min-w-0 items-start gap-2">
              <span className="flex h-[18px] items-center">
                <StateGlyph state={node.state} size={node.kind === "topic" ? "md" : "sm"} />
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "text-sm leading-4.5 font-medium wrap-anywhere",
                    props.focused ? "line-clamp-3" : "line-clamp-2",
                  )}
                >
                  {title}
                </div>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
                  <span className={cn(urgent && "font-medium text-warning-foreground")}>
                    {node.kind === "topic" ? topicLine(node.topic) : statusLine(node, props.now)}
                  </span>
                </div>
              </div>
            </div>
            {props.task || (node.kind === "thread" && node.thread.pullRequests.length > 0) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 ps-4.5">
                {props.task ? <TaskProgress task={props.task} /> : null}
                {node.kind === "thread"
                  ? node.thread.pullRequests
                      .slice(0, props.focused ? 6 : 2)
                      .map((pr) => (
                        <PullRequestChip key={`${pr.repo}#${pr.number}`} pullRequest={pr} />
                      ))
                  : null}
                {node.kind === "thread" && !props.focused && node.thread.pullRequests.length > 2 ? (
                  <span className="text-2xs text-muted-foreground">
                    +{node.thread.pullRequests.length - 2}
                  </span>
                ) : null}
              </div>
            ) : null}
            {props.focused ? props.children : null}
          </div>
        </div>
      ) : null}
      {node.kind === "pip" && props.focused ? (
        <div className="absolute top-10 left-0 -translate-x-1/2">
          <div className="pointer-events-auto flex w-80 origin-top flex-col gap-2 rounded-xl border bg-popover/95 p-2.5 shadow-lg/5 backdrop-blur-sm transition-[opacity,scale] duration-200 ease-out select-text starting:scale-95 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:starting:scale-100">
            <div className="text-sm font-medium">{props.pipName}</div>
            {props.children}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A quick note to a node, typed or dictated while N is held. */
interface NoteState {
  readonly nodeId: string;
  readonly listening: boolean;
  readonly voiceFailed: boolean;
}

/** Holding N this long over a node starts dictation; a tap just opens the note. */
const NOTE_HOLD_MS = 350;

interface BranchDraft {
  readonly sourceId: string;
  /** Where the new branch grows, in world units like the nodes. */
  readonly x: number;
  readonly y: number;
  readonly dragging: boolean;
  /** Where the drag started: a release close to it is a click, which places the branch for me. */
  readonly fromX: number;
  readonly fromY: number;
}

/** Pip's canvas: pan, zoom, focus a node to talk to it, drag out of one to start a branch. */
export function DotCanvas(props: DotCanvasProps) {
  const { overview, now } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [replayTime, setReplayTime] = useState<number | null>(null);
  const shown = replayTime !== null && props.replay ? props.replay.at(replayTime) : overview;
  /** The time the canvas shows: now, or the replay's moment. */
  const shownAt = replayTime ?? now;
  const layout = layoutCanvas({ overview: shown, expanded, branchParents: props.branchParents });
  const viewport = useRef<HTMLDivElement>(null);
  const worldLayer = useRef<HTMLDivElement>(null);
  const edgesGroup = useRef<SVGGElement>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, k: props.initialZoom ?? INITIAL_ZOOM });
  const appliedZoom = useRef<number | null>(null);
  const flight = useRef<number | null>(null);
  const settle = useRef<number | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const anchor = useRef<{ readonly id: string; readonly x: number; readonly y: number } | null>(
    null,
  );
  const [tier, setTier] = useState<CanvasTier>(tierOf(props.initialZoom ?? INITIAL_ZOOM));
  const [focusedId, setFocusedId] = useState<string | null>(props.initialFocus ?? null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [branchDraft, setBranch] = useState<BranchDraft | null>(null);
  const placed = useRef(false);
  const [pulses, setPulses] = useState<ReadonlyArray<EdgePulse>>([]);
  /** Each node's last activity, to tell when one reports. `null` until the first layout. */
  const lastActivity = useRef<Map<string, number> | null>(null);
  /** The node under the pointer right now, before the hover delay shows its card. */
  const pointerOver = useRef<string | null>(null);
  const [note, setNote] = useState<NoteState | null>(null);
  const noteKey = useRef<{ held: boolean; timer: number | null; stop: (() => void) | null }>({
    held: false,
    timer: null,
    stop: null,
  });
  const labelScene = useRef<LabelScene | null>(null);

  // A node that left the layout (settled, folded, archived elsewhere) takes its focus and branch with it.
  const focused = focusedId ? (layout.byId.get(focusedId) ?? null) : null;
  const activeFocusId = focused?.id ?? null;
  const branchSource = branchDraft ? (layout.byId.get(branchDraft.sourceId) ?? null) : null;
  const branch = branchSource ? branchDraft : null;
  const recent = recentEvents(layout, RECENT_LIMIT);

  const [lens, setLens] = useState<CanvasLens | null>(null);
  // Built when the palette opens: a list that changed under it every render would loop Base UI.
  const [palette, setPalette] = useState<ReadonlyArray<PaletteGroup> | null>(null);
  const [confirmSettle, setConfirmSettle] = useState(false);
  // Live CI is only read while the red lens asks for it.
  const lensPullRequests =
    lens === "red"
      ? layout.nodes.flatMap((node) => (node.kind === "thread" ? node.thread.pullRequests : []))
      : [];
  const ciChips = usePullRequestChips(lensPullRequests);
  const failingCi = new Set(
    lensPullRequests.flatMap((pr, index) =>
      (ciChips[index]?.chip?.checks.failed ?? 0) > 0 ? [pullRequestKey(pr)] : [],
    ),
  );
  const lensed = lens ? lensFocus(layout, lens, { dayStart: props.dayStart, failingCi }) : null;

  /** Puts each label on a free side for the current zoom, writing only the nodes that change. */
  const placeAllLabels = () => {
    const scene = labelScene.current;
    if (!scene) return;
    const spots = placeLabels(scene.items, scene.edges, camera.current.k);
    for (const [id, element] of scene.elements) {
      const spot = spots.get(id) ?? null;
      const label = spot ? "shown" : "hidden";
      if (element.dataset.label !== label) element.dataset.label = label;
      if (!spot) continue;
      const x = `${spot.dx}px`;
      const y = `${spot.dy}px`;
      if (element.style.getPropertyValue("--label-x") !== x)
        element.style.setProperty("--label-x", x);
      if (element.style.getPropertyValue("--label-y") !== y)
        element.style.setProperty("--label-y", y);
    }
  };

  /** Moves the world under the camera. Panning only translates two layers; zoom restyles the nodes. */
  const apply = (moving: boolean) => {
    const element = viewport.current;
    if (!element) return;
    const { x, y, k } = camera.current;
    if (appliedZoom.current !== k) {
      element.style.setProperty("--k", String(k));
      appliedZoom.current = k;
      if (zoomLabel.current) zoomLabel.current.textContent = `${Math.round(k * 100)}%`;
      setTier(tierOf(k));
      placeAllLabels();
    }
    if (worldLayer.current) worldLayer.current.style.translate = `${x}px ${y}px`;
    edgesGroup.current?.setAttribute("transform", `translate(${x} ${y}) scale(${k})`);
    if (moving) {
      element.dataset.moving = "true";
      if (settle.current !== null) window.clearTimeout(settle.current);
      settle.current = window.setTimeout(() => {
        element.dataset.moving = "false";
        settle.current = null;
      }, 140);
    }
  };

  const stopFlight = () => {
    if (flight.current !== null) cancelAnimationFrame(flight.current);
    flight.current = null;
  };

  /**
   * Glides the camera. `moving` freezes node transitions for a user move; a follow keeps them on,
   * so the camera and the nodes travel together.
   */
  const flyTo = (target: Camera, moving = true) => {
    stopFlight();
    if (reducedMotion()) {
      camera.current = target;
      apply(moving);
      return;
    }
    const from = { ...camera.current };
    let start: number | null = null;
    const step = (time: number) => {
      if (start === null) start = time;
      const t = Math.min(1, (time - start) / MOVE_MS);
      const e = easeDrawer(t);
      camera.current = {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        k: from.k + (target.k - from.k) * e,
      };
      apply(moving);
      flight.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    flight.current = requestAnimationFrame(step);
  };

  const size = () => {
    const rect = viewport.current?.getBoundingClientRect();
    return { w: rect?.width ?? 1200, h: rect?.height ?? 800 };
  };

  const fit = (fly: boolean) => {
    const { w, h } = size();
    const bounds = canvasBounds(layout, 0);
    const pad = 160;
    // Fitting lands zoomed out on purpose: topics and what waits on me, nothing else.
    const k = Math.min(
      TIER_1_ZOOM - 0.02,
      Math.max(
        MIN_ZOOM,
        Math.min(
          w / (bounds.maxX - bounds.minX + pad * 2),
          h / (bounds.maxY - bounds.minY + pad * 2),
        ),
      ),
    );
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const target = { x: w / 2 - cx * k, y: h / 2 - cy * k, k };
    if (fly) flyTo(target);
    else {
      camera.current = target;
      apply(true);
    }
  };

  /** Where the camera sits to show a node in the middle, with room for its card on its far side. */
  const cameraFor = (node: CanvasNode, k: number): Camera => {
    const { w, h } = size();
    const right = growsRight(node.angle);
    const shiftX = node.kind === "pip" ? 0 : right ? 150 : -150;
    const shiftY = node.kind === "pip" ? 130 : 90;
    return { x: w / 2 - node.x * k - shiftX, y: h / 2 - node.y * k - shiftY, k };
  };

  const zoomFor = (node: CanvasNode) =>
    Math.max(camera.current.k, node.kind === "pip" || node.kind === "topic" ? 0.95 : FOCUS_ZOOM);

  const focus = (id: string | null) => {
    setFocusedId(id);
    setBranch(null);
    const node = id ? layout.byId.get(id) : null;
    if (node) flyTo(cameraFor(node, zoomFor(node)));
  };

  const zoomBy = (factor: number, cx?: number, cy?: number) => {
    stopFlight();
    const { w, h } = size();
    const px = cx ?? w / 2;
    const py = cy ?? h / 2;
    const { x, y, k } = camera.current;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k * factor));
    camera.current = { k: next, x: px - ((px - x) / k) * next, y: py - ((py - y) / k) * next };
    apply(true);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the DOM camera: places it once the viewport has a size, then follows the focused node when live data moves it.
  useLayoutEffect(() => {
    if (!placed.current) {
      placed.current = true;
      const node = props.initialFocus ? layout.byId.get(props.initialFocus) : null;
      if (node) {
        camera.current = cameraFor(node, Math.max(props.initialZoom ?? 0, zoomFor(node)));
        apply(true);
      } else if (props.initialZoom) {
        const { w, h } = size();
        camera.current = { k: props.initialZoom, x: w / 2, y: h / 2 };
        apply(true);
      } else fit(false);
    }
    // The focused card is where I type: when a re-layout moves its node, the camera follows it.
    const previous = anchor.current;
    anchor.current = focused ? { id: focused.id, x: focused.x, y: focused.y } : null;
    if (!focused || previous?.id !== focused.id) return;
    const dx = focused.x - previous.x;
    const dy = focused.y - previous.y;
    if (dx === 0 && dy === 0) return;
    const { x, y, k } = camera.current;
    flyTo({ x: x - dx * k, y: y - dy * k, k }, false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the rendered labels and cards so zooming can place labels without reading the DOM.
  useLayoutEffect(() => {
    const layer = worldLayer.current;
    if (!layer) return;
    const elements = new Map<string, HTMLElement>();
    for (const element of layer.querySelectorAll<HTMLElement>("[data-canvas-node]")) {
      elements.set(element.dataset.canvasNode!, element);
    }
    const items: Array<LabelItem> = [];
    for (const node of layout.nodes) {
      const element = elements.get(node.id);
      const pointed = node.id === activeFocusId || node.id === hoveredId || node.id === highlightId;
      if (!element || !(node.tier <= tier || pointed)) continue;
      const label = element.querySelector<HTMLElement>("[data-canvas-label]");
      const card = element.querySelector<HTMLElement>("[data-canvas-card]");
      // A card in place of the glyph hides its label.
      const labelShown = label !== null && (card === null || node.kind === "topic");
      items.push({
        id: node.id,
        x: node.x,
        y: node.y,
        angle: node.angle,
        label: labelShown ? { w: label.offsetWidth, h: label.offsetHeight } : null,
        card: card ? { w: card.offsetWidth, h: card.offsetHeight } : null,
        radius: node.kind === "pip" ? (tier === 0 ? 26 : 30) : 9,
        priority: labelPriority(node, pointed),
      });
    }
    const edges = layout.edges
      .filter((edge) => edge.tier <= tier || edge.to === activeFocusId || edge.to === highlightId)
      .map((edge) => edge.points);
    labelScene.current = { items, edges, elements };
    placeAllLabels();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- live data arrives as new props: a node whose activity moved sends a pulse up its branch to Pip.
  useEffect(() => {
    const previous = lastActivity.current;
    const next = new Map<string, number>();
    const reported: Array<CanvasNode> = [];
    for (const node of layout.nodes) {
      const at =
        node.kind === "thread" ? node.thread.activityAt : node.kind === "ask" ? node.ask.at : null;
      if (at === null) continue;
      next.set(node.id, at);
      if (previous && at > (previous.get(node.id) ?? 0)) reported.push(node);
    }
    lastActivity.current = next;
    if (reported.length === 0) return;
    const edgesUp = (node: CanvasNode) => {
      const edges: Array<string> = [];
      let current: CanvasNode | undefined = node;
      while (current && current.kind !== "pip") {
        const edge = layout.edges.find((each) => each.to === current!.id);
        // From the first edge this zoom shows: a pulse on a hidden branch would be invisible.
        if (edge && (edge.tier <= tier || edges.length > 0)) edges.push(edge.id);
        current = "parentId" in current ? layout.byId.get(current.parentId) : undefined;
      }
      return edges;
    };
    const fresh = reported.slice(0, MAX_PULSES).map((node) => ({
      key: `${node.id}:${Date.now()}`,
      edges: edgesUp(node),
    }));
    if (reducedMotion()) {
      // No travelling dot: the branch lights up for a moment instead.
      const paths = fresh.flatMap((pulse) =>
        pulse.edges.flatMap((id) => {
          const path = edgesGroup.current?.querySelector<SVGPathElement>(
            `[data-edge="${CSS.escape(id)}"]`,
          );
          return path ? [path] : [];
        }),
      );
      for (const path of paths) path.dataset.flash = "true";
      const timer = window.setTimeout(() => {
        for (const path of paths) delete path.dataset.flash;
      }, 1_200);
      return () => window.clearTimeout(timer);
    }
    // Next frame: the dots start where the edges just landed, and no render cascades from here.
    requestAnimationFrame(() => setPulses((list) => [...list, ...fresh].slice(-MAX_PULSES)));
  }, [layout, tier]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a hidden tab pauses the branches' flow (`data-hidden` on the canvas).
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const sync = () => {
      element.dataset.hidden = String(document.visibilityState === "hidden");
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a non-passive DOM wheel listener, so the page neither scrolls nor zooms.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest("[data-canvas-scroll]")) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        zoomBy(Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top);
        return;
      }
      stopFlight();
      camera.current = {
        ...camera.current,
        x: camera.current.x - event.deltaX,
        y: camera.current.y - event.deltaY,
      };
      apply(true);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  });

  const hoverOn = (id: string) => {
    pointerOver.current = id;
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    // Sweeping across a dense canvas shouldn't pop a card per glyph; once one is open, the next is instant.
    if (hoveredId !== null) {
      setHoveredId(id);
      return;
    }
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null;
      setHoveredId(id);
    }, HOVER_DELAY_MS);
  };
  const hoverOff = (id: string) => {
    if (pointerOver.current === id) pointerOver.current = null;
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setHoveredId((current) => (current === id ? null : current));
  };

  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("button, a, textarea, input, [role=group], [data-canvas-chrome]")) return;
    stopFlight();
    drag.current = { x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (branch?.dragging) {
      setBranch({ ...branch, ...worldOf(event) });
      return;
    }
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) < 3) return;
    state.moved = true;
    state.x = event.clientX;
    state.y = event.clientY;
    camera.current = { ...camera.current, x: camera.current.x + dx, y: camera.current.y + dy };
    apply(true);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (branch?.dragging && branchSource) {
      const clicked =
        Math.hypot(branch.x - branch.fromX, branch.y - branch.fromY) * camera.current.k < 8;
      setBranch(clicked ? placedBranch(branchSource) : { ...branch, dragging: false });
      return;
    }
    const state = drag.current;
    drag.current = null;
    if (state && !state.moved && state.id === event.pointerId) {
      setFocusedId(null);
      setBranch(null);
    }
  };
  const onPointerCancel = () => {
    drag.current = null;
    if (branch?.dragging) setBranch(null);
  };

  const worldOf = (event: { readonly clientX: number; readonly clientY: number }) => {
    const rect = viewport.current!.getBoundingClientRect();
    const { x, y, k } = camera.current;
    return { x: (event.clientX - rect.left - x) / k, y: (event.clientY - rect.top - y) / k };
  };

  /** A branch placed for me: beside the focused card, inside the canvas. */
  const placedBranch = (node: CanvasNode): BranchDraft => {
    const { x: cx, y: cy, k } = camera.current;
    const at = { x: node.x * k + cx, y: node.y * k + cy };
    const { w, h } = size();
    const right = growsRight(node.angle);
    // Beside the card on its far side, or on the near side when that runs off the canvas.
    const far = right ? at.x + 360 : at.x - 660;
    const near = right ? at.x - 330 : at.x + 30;
    const x = node.kind === "pip" ? at.x - 150 : far < 24 || far > w - 320 ? near : far;
    const y = node.kind === "pip" ? at.y - 170 : at.y;
    const worldX = (Math.min(Math.max(x, 24), w - 320) - cx) / k;
    const worldY = (Math.min(Math.max(y, 24), h - 150) - cy) / k;
    return {
      sourceId: node.id,
      x: worldX,
      y: worldY,
      dragging: false,
      fromX: worldX,
      fromY: worldY,
    };
  };

  const startBranch = (node: CanvasNode, event?: ReactPointerEvent) => {
    if (!event) {
      setBranch(placedBranch(node));
      return;
    }
    // Captured so a release outside the canvas still ends the drag.
    viewport.current?.setPointerCapture(event.pointerId);
    const { x, y } = worldOf(event);
    setBranch({ sourceId: node.id, x, y, dragging: true, fromX: x, fromY: y });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("textarea, input")) return;
    // ⌘K on the canvas opens its own palette instead of the app's.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      setPalette(paletteGroups());
      return;
    }
    // Cmd+B, Cmd+= and friends belong to the app and the browser.
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") {
      if (branch) setBranch(null);
      else setFocusedId(null);
    } else if (event.key === "b" && focused && focused.kind !== "ask" && focused.kind !== "fold") {
      event.preventDefault();
      startBranch(focused);
    } else if (event.key === "n" && !event.repeat) {
      const id = pointerOver.current ?? focused?.id ?? null;
      const node = id ? layout.byId.get(id) : undefined;
      if (!node || node.kind === "fold") return;
      event.preventDefault();
      openNote(node);
    } else if (event.key === "+" || event.key === "=") zoomBy(1.25);
    else if (event.key === "-") zoomBy(0.8);
    else if (event.key === "0") fit(true);
  };

  const noteInputId = (nodeId: string) => `canvas-note-${nodeId}`;
  const stopListening = () => {
    const key = noteKey.current;
    key.held = false;
    if (key.timer !== null) window.clearTimeout(key.timer);
    key.timer = null;
    key.stop?.();
    key.stop = null;
  };
  const openNote = (node: CanvasNode) => {
    stopListening();
    // The note takes the hover card's place.
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setHoveredId(null);
    setNote({ nodeId: node.id, listening: false, voiceFailed: false });
    const key = noteKey.current;
    key.held = true;
    key.timer = window.setTimeout(() => {
      key.timer = null;
      if (!key.held) return;
      const before = draftOf(`note:${node.id}`);
      const stop = startDictation({
        onText: (text) => setDraft(`note:${node.id}`, before ? `${before} ${text}` : text),
        onDone: (failed) =>
          setNote((current) =>
            current?.nodeId === node.id
              ? { ...current, listening: false, voiceFailed: failed }
              : current,
          ),
      });
      key.stop = stop;
      setNote((current) =>
        current?.nodeId === node.id
          ? { ...current, listening: stop !== null, voiceFailed: stop === null }
          : current,
      );
    }, NOTE_HOLD_MS);
  };
  const onKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "n" || !noteKey.current.held) return;
    stopListening();
    // Focused only now, so the held key's repeats never type into it.
    if (note) document.getElementById(noteInputId(note.nodeId))?.focus();
  };
  const closeNote = () => {
    stopListening();
    setNote(null);
  };
  const sendNote = async (node: CanvasNode, text: string) => {
    const sent =
      node.kind === "thread"
        ? await props.onSendToThread(node.thread, text)
        : node.kind === "topic"
          ? await props.onSendToPip(node.topic, text)
          : node.kind === "ask"
            ? await props.onAnswer(node.ask, text)
            : await props.onSendToPip(null, text);
    if (sent) closeNote();
    return sent;
  };
  const noteNode = note ? (layout.byId.get(note.nodeId) ?? null) : null;

  const doneToday = settleableToday(overview, props.dayStart);
  const paletteGroups = (): ReadonlyArray<PaletteGroup> => {
    const jump = (id: string) => () => focus(id);
    const commands: Array<PaletteItem> = [
      ...LENS_COMMANDS.filter((each) => each.lens !== lens).map((each) => ({
        id: `lens:${each.lens}`,
        label: each.label,
        run: () => setLens(each.lens),
      })),
      ...(lens ? [{ id: "lens:none", label: "Clear the lens", run: () => setLens(null) }] : []),
      ...(doneToday.length > 0
        ? [
            {
              id: "settle-today",
              label: "Settle everything done today…",
              detail: `${doneToday.length} thread${doneToday.length === 1 ? "" : "s"}`,
              run: () => setConfirmSettle(true),
            },
          ]
        : []),
      { id: "fit", label: "Fit everything", run: () => fit(true) },
    ];
    if (focused?.kind === "thread") {
      const { thread } = focused;
      commands.unshift(
        {
          id: "open-focused",
          label: `Open ${shortTitle(thread.title, 40)}`,
          run: () => props.onOpenThread(thread),
        },
        {
          id: "pin-focused",
          label: props.pins.includes(thread.id)
            ? `Unpin ${shortTitle(thread.title, 40)}`
            : `Pin ${shortTitle(thread.title, 40)} to today`,
          run: () => props.onTogglePin(thread),
        },
      );
    }
    const topics: Array<PaletteItem> = [];
    const threads: Array<PaletteItem> = [];
    const pullRequests: Array<PaletteItem> = [];
    for (const node of layout.nodes) {
      if (node.kind !== "fold") continue;
      const parent = layout.byId.get(node.parentId);
      const under = parent && parent.kind !== "pip" ? nodeTitle(parent, props.pipName) : null;
      commands.push({
        id: node.id,
        label:
          node.topicKey === WRAPPED_KEY
            ? `Show the ${node.count} topics done today`
            : `${node.open ? "Fold" : "Show"} ${node.count} done under ${shortTitle(under ?? "", 40)}`,
        detail: shortTitle(node.titles.join(", "), 50),
        run: () => toggleExpanded(node.foldKey),
      });
    }
    for (const node of layout.nodes) {
      if (node.kind === "topic") {
        topics.push({ id: node.id, label: node.topic.name, run: jump(node.id) });
      } else if (node.kind === "thread") {
        const { thread } = node;
        const open = () => props.onOpenThread(thread);
        threads.push({
          id: node.id,
          label: thread.title,
          detail: STATE_WORD[node.state],
          run: jump(node.id),
          open,
        });
        for (const pr of thread.pullRequests) {
          pullRequests.push({
            id: `${node.id}:${pullRequestKey(pr)}`,
            label: `#${pr.number}`,
            detail: `${pr.repo} · ${shortTitle(thread.title, 36)}`,
            run: jump(node.id),
            open,
          });
        }
      }
    }
    return [
      { value: "Commands", items: commands },
      { value: "Topics", items: topics },
      { value: "Threads", items: threads },
      { value: "Pull requests", items: pullRequests },
    ].filter((group) => group.items.length > 0);
  };

  const draftOf = (id: string) => drafts.get(id) ?? "";
  const setDraft = (id: string, value: string) =>
    setDrafts((map) => {
      const next = new Map(map);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });

  const toggleExpanded = (key: string) =>
    setExpanded((set) => {
      const next = new Set(set);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const unfocus = () => setFocusedId(null);

  const focusedBody = (node: CanvasNode): ReactNode => {
    const messages = props.renderMessages(node);
    const branchButton =
      node.kind !== "ask" ? (
        <Button
          size="xs"
          variant="ghost"
          aria-keyshortcuts="B"
          onPointerDown={(event) => {
            event.stopPropagation();
            startBranch(node, event);
          }}
          onClick={(event) => {
            // A pointer press already started the drag; Enter and Space arrive as a click with no detail.
            if (event.detail === 0) startBranch(node);
          }}
        >
          <GitBranchPlusIcon />
          Branch
        </Button>
      ) : null;
    if (node.kind === "ask") {
      const { answers } = node.ask;
      if (answers === "form") {
        return (
          <div className="flex ps-4.5">
            <Button size="xs" onClick={props.onOpenForm}>
              <ExternalLinkIcon />
              Answer
            </Button>
          </div>
        );
      }
      const [yes, no] = ANSWERS[answers];
      // Once answered the node leaves: step back out to everything.
      const answer = async (text: string) => {
        const sent = await props.onAnswer(node.ask, text);
        if (sent) {
          setFocusedId(null);
          fit(true);
        }
        return sent;
      };
      return (
        <>
          {node.ask.body && node.ask.body !== node.ask.headline ? (
            <ExpandableMessage text={node.ask.body} className="ps-4.5" />
          ) : null}
          <div className="flex flex-wrap gap-1.5 ps-4.5">
            <Button size="xs" onClick={() => void answer(yes)}>
              {yes}
            </Button>
            <Button size="xs" variant="outline" onClick={() => void answer(no)}>
              {no}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              className="ms-auto"
              onClick={() => {
                props.onDismiss(node.ask);
                setFocusedId(null);
                fit(true);
              }}
            >
              <CheckIcon />
              Handled
            </Button>
          </div>
          <CardComposer
            placeholder={`Reply to ${props.pipName}…`}
            value={draftOf(node.id)}
            onChange={(value) => setDraft(node.id, value)}
            onSend={answer}
            onCancel={unfocus}
          />
        </>
      );
    }
    if (node.kind === "thread") {
      const { thread } = node;
      return (
        <>
          {messages}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant={node.state === "needsYou" ? "default" : "outline"}
              onClick={() => props.onOpenThread(thread)}
            >
              <ExternalLinkIcon />
              {node.state === "needsYou" ? "Answer" : "Open"}
            </Button>
            {!thread.settled && !thread.running && !thread.queued && node.state !== "needsYou" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  props.onSettle(thread);
                  // Settled work folds away: step back out rather than stare at where it was.
                  setFocusedId(null);
                  fit(true);
                }}
              >
                <CheckIcon />
                Settle
              </Button>
            ) : null}
            <PinButton
              pinned={props.pins.includes(thread.id)}
              full={props.pins.length >= MAX_PINS}
              onToggle={() => props.onTogglePin(thread)}
            />
            <span className="ms-auto">{branchButton}</span>
          </div>
          <CardComposer
            placeholder="Message this thread…"
            value={draftOf(node.id)}
            onChange={(value) => setDraft(node.id, value)}
            onSend={(text) => props.onSendToThread(thread, text)}
            onCancel={unfocus}
          />
        </>
      );
    }
    if (node.kind === "topic") {
      const doneRoots = node.topic.roots.filter((root) => root.state === "done").length;
      const foldable = node.topic.wrapped ? expanded.has(WRAPPED_KEY) : doneRoots > 0;
      return (
        <>
          {node.topic.asks.map((ask) => (
            <div key={ask.id} className="flex flex-col gap-1.5 rounded-lg bg-warning/8 p-2">
              <p className="text-xs font-medium wrap-anywhere">{ask.headline}</p>
              <div className="flex gap-1.5">
                {ask.answers === "form" ? (
                  <Button size="xs" onClick={props.onOpenForm}>
                    Answer
                  </Button>
                ) : (
                  ANSWERS[ask.answers].map((answer, index) => (
                    <Button
                      key={answer}
                      size="xs"
                      variant={index === 0 ? "default" : "outline"}
                      onClick={() => void props.onAnswer(ask, answer)}
                    >
                      {answer}
                    </Button>
                  ))
                )}
              </div>
            </div>
          ))}
          {messages}
          <div className="flex items-center gap-1.5">
            {foldable ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  if (node.topic.wrapped) {
                    toggleExpanded(WRAPPED_KEY);
                    setFocusedId(null);
                  } else toggleExpanded(node.topicKey);
                }}
              >
                {node.topic.wrapped
                  ? "Fold finished topics"
                  : expanded.has(node.topicKey)
                    ? "Fold done"
                    : `Show done (${doneRoots})`}
              </Button>
            ) : null}
            <span className="ms-auto">{branchButton}</span>
          </div>
          <CardComposer
            placeholder={`Ask ${props.pipName} about ${node.topic.name}…`}
            value={draftOf(node.id)}
            onChange={(value) => setDraft(node.id, value)}
            onSend={(text) => props.onSendToPip(node.topic, text)}
            onCancel={unfocus}
          />
        </>
      );
    }
    if (node.kind === "pip") {
      return (
        <>
          {messages}
          <div className="flex justify-end">{branchButton}</div>
          <CardComposer
            placeholder={`Message ${props.pipName}…`}
            value={draftOf(node.id)}
            onChange={(value) => setDraft(node.id, value)}
            onSend={(text) => props.onSendToPip(null, text)}
            onCancel={unfocus}
          />
        </>
      );
    }
    return null;
  };

  return (
    <div
      ref={viewport}
      role="application"
      tabIndex={0}
      aria-label={`${props.pipName}'s canvas`}
      aria-roledescription="canvas"
      // Starts frozen so the nodes don't glide in from the origin before the camera is placed.
      data-moving="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onDoubleClick={(event) => {
        if (
          (event.target as HTMLElement).closest(
            "button, a, textarea, [role=group], [data-canvas-chrome]",
          )
        )
          return;
        const rect = event.currentTarget.getBoundingClientRect();
        zoomBy(1.6, event.clientX - rect.left, event.clientY - rect.top);
      }}
      className="group/canvas relative min-h-0 flex-1 touch-none overflow-clip outline-none select-none [background-image:radial-gradient(circle,color-mix(in_srgb,var(--color-muted-foreground)_16%,transparent)_1px,transparent_1px)] [background-size:22px_22px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
        <g ref={edgesGroup}>
          {layout.edges.map((edge) => {
            const visible =
              edge.tier <= tier || edge.to === activeFocusId || edge.to === highlightId;
            return (
              <path
                key={edge.id}
                data-edge={edge.id}
                d={edge.d}
                style={{ d: `path("${edge.d}")` } as CSSProperties}
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
                strokeWidth={
                  edge.state === "needsYou" || edge.state === "ask" || edge.state === "running"
                    ? 1.75
                    : 1.25
                }
                className={cn(
                  "transition-[d,opacity,stroke] duration-420 ease-drawer motion-reduce:transition-opacity",
                  EDGE_STROKE[edge.state],
                  "data-[flash=true]:stroke-primary data-[flash=true]:opacity-100!",
                  visible ? "opacity-100" : "opacity-0",
                  activeFocusId !== null &&
                    edge.to !== activeFocusId &&
                    edge.from !== activeFocusId &&
                    "opacity-40",
                  lensed !== null && !lensed.lit.has(edge.to) && "opacity-15",
                )}
              />
            );
          })}
          {layout.edges.map((edge) =>
            edge.live &&
            (edge.tier <= tier || edge.to === activeFocusId || edge.to === highlightId) ? (
              // Work under way flows up the branch toward Pip; reduced motion gets a brighter line.
              <path
                key={`${edge.id}:flow`}
                d={edge.d}
                style={{ d: `path("${edge.d}")` } as CSSProperties}
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
                strokeWidth={3.5}
                strokeDasharray="5 19"
                className={cn(
                  // Beads wider than the line, so they read on a running branch's own blue too.
                  "animate-canvas-flow stroke-info/55 transition-[d,opacity] duration-420 ease-drawer group-data-[hidden=true]/canvas:animate-none motion-reduce:animate-none motion-reduce:stroke-info/40 motion-reduce:transition-opacity motion-reduce:[stroke-dasharray:none] motion-reduce:[stroke-width:3]",
                  activeFocusId !== null &&
                    edge.to !== activeFocusId &&
                    edge.from !== activeFocusId &&
                    "opacity-40",
                  lensed !== null && !lensed.lit.has(edge.to) && "opacity-15",
                )}
              />
            ) : null,
          )}
          {pulses.map((pulse) => (
            <PulseDot
              key={pulse.key}
              pulse={pulse}
              group={edgesGroup}
              onDone={(key) => setPulses((list) => list.filter((each) => each.key !== key))}
            />
          ))}
          {branch && branchSource ? (
            <path
              d={`M${branchSource.x},${branchSource.y} Q${(branchSource.x + branch.x) / 2},${Math.min(branchSource.y, branch.y) - 40} ${branch.x},${branch.y}`}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeWidth={1.5}
              strokeDasharray="5 5"
              className="stroke-primary"
            />
          ) : null}
        </g>
      </svg>
      <div ref={worldLayer} className="pointer-events-none absolute inset-0">
        {layout.nodes.map((node) => (
          <CanvasNodeView
            key={node.id}
            node={node}
            tier={tier}
            focused={node.id === activeFocusId}
            hovered={node.id === hoveredId && node.id !== activeFocusId}
            highlighted={node.id === highlightId}
            dimmed={
              (focused !== null &&
                node.id !== focused.id &&
                node.kind !== "pip" &&
                node.topicKey !== focused.topicKey) ||
              (lensed !== null && !lensed.lit.has(node.id) && node.id !== activeFocusId)
            }
            pipName={props.pipName}
            pipHue={props.pipHue}
            pipMood={props.pipMood}
            now={shownAt}
            task={
              node.kind === "thread"
                ? taskOf(props.tasks, [node.thread.id])
                : node.kind === "topic"
                  ? taskOf(
                      props.tasks,
                      node.topic.roots.map((root) => root.thread.id),
                    )
                  : undefined
            }
            onPointerEnter={() => hoverOn(node.id)}
            onPointerLeave={() => hoverOff(node.id)}
            onKeyboardFocus={() => flyTo(cameraFor(node, camera.current.k))}
            onClick={() => {
              if (node.kind === "fold") {
                toggleExpanded(node.foldKey);
                return;
              }
              focus(node.id === activeFocusId ? null : node.id);
            }}
          >
            {node.id === activeFocusId ? focusedBody(node) : null}
          </CanvasNodeView>
        ))}
        {note && noteNode ? (
          <div
            data-canvas-chrome
            className="absolute top-0 left-0 z-40"
            style={
              {
                "--x": noteNode.x,
                "--y": noteNode.y,
                translate: "calc(var(--x) * var(--k) * 1px) calc(var(--y) * var(--k) * 1px)",
              } as CSSProperties
            }
          >
            <div className="pointer-events-auto absolute top-3 left-3 w-72 origin-top-left transition-[opacity,scale] duration-200 ease-out starting:scale-95 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:starting:scale-100">
              <div className="flex flex-col gap-2 rounded-xl border bg-popover/95 p-2.5 shadow-lg/5 backdrop-blur-sm">
                <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                  {note.listening ? (
                    <MicIcon className="size-3.5 text-destructive motion-safe:animate-pulse" />
                  ) : (
                    <StickyNoteIcon className="size-3.5" />
                  )}
                  <span className="min-w-0 truncate">
                    {note.listening
                      ? "Listening… let go of N to stop"
                      : note.voiceFailed
                        ? "Voice isn't available here: type instead"
                        : `Note to ${shortTitle(nodeTitle(noteNode, props.pipName), 30)} · hold N to talk`}
                  </span>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Close note"
                    className="ms-auto"
                    onClick={closeNote}
                  >
                    <XIcon />
                  </Button>
                </div>
                <CardComposer
                  inputId={noteInputId(noteNode.id)}
                  placeholder={
                    noteNode.kind === "thread"
                      ? "Note to this thread…"
                      : `Note to ${props.pipName}…`
                  }
                  value={draftOf(`note:${noteNode.id}`)}
                  onChange={(value) => setDraft(`note:${noteNode.id}`, value)}
                  onSend={(text) => sendNote(noteNode, text)}
                  onCancel={closeNote}
                />
              </div>
            </div>
          </div>
        ) : null}
        {branch && branchSource ? (
          <div
            data-canvas-chrome
            className="absolute top-0 left-0"
            style={
              {
                "--x": branch.x,
                "--y": branch.y,
                translate: "calc(var(--x) * var(--k) * 1px) calc(var(--y) * var(--k) * 1px)",
              } as CSSProperties
            }
          >
            <span
              aria-hidden
              className="absolute size-4 -translate-1/2 rounded-full border border-dashed border-primary bg-background"
            />
            {branch.dragging ? null : (
              <div className="pointer-events-auto absolute top-0 left-3.5 w-72 origin-top-left -translate-y-4.5 transition-[opacity,scale] duration-200 ease-out starting:scale-95 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:starting:scale-100">
                <div className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-popover/95 p-2.5 shadow-lg/5 backdrop-blur-sm">
                  <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <GitBranchPlusIcon className="size-3.5" />
                    <span className="min-w-0 truncate">
                      {branchSource.kind === "pip"
                        ? "New topic"
                        : `New branch from ${shortTitle(nodeTitle(branchSource, props.pipName), 30)}`}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Cancel"
                      className="ms-auto"
                      onClick={() => setBranch(null)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  <CardComposer
                    autoFocus
                    placeholder="What should this branch do?"
                    value={draftOf(`branch:${branch.sourceId}`)}
                    onChange={(value) => setDraft(`branch:${branch.sourceId}`, value)}
                    onSend={async (text) => {
                      const id = await props.onBranch(branchSource, text);
                      if (id !== null) setBranch(null);
                      return id !== null;
                    }}
                    onCancel={() => setBranch(null)}
                  />
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      <RecentFeed
        events={recent}
        now={shownAt}
        onHover={setHighlightId}
        onPick={(event) => {
          setHighlightId(null);
          focus(event.nodeId);
        }}
      />

      <div
        data-canvas-chrome
        className="absolute end-3 bottom-3 flex items-center gap-0.5 rounded-lg border bg-background/85 p-0.5 shadow-xs backdrop-blur-sm"
      >
        <Button size="icon-xs" variant="ghost" aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
          <MinusIcon />
        </Button>
        <span
          ref={zoomLabel}
          className="w-10 text-center text-xs text-muted-foreground tabular-nums"
        />
        <Button size="icon-xs" variant="ghost" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          <PlusIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Fit everything"
          onClick={() => fit(true)}
        >
          <MaximizeIcon />
        </Button>
      </div>
      <TierHint tier={tier} />
      {props.replay ? (
        <ReplayBar
          dayStart={props.dayStart}
          now={now}
          time={replayTime}
          marks={props.replay.marks}
          onTime={setReplayTime}
        />
      ) : null}
      <LensBar lens={lens} count={lensed?.count ?? null} onChange={setLens} />
      <CanvasPalette
        open={palette !== null}
        onOpenChange={(open) => {
          if (!open) setPalette(null);
        }}
        groups={palette ?? NO_GROUPS}
      />
      <AlertDialog open={confirmSettle} onOpenChange={setConfirmSettle}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Settle {doneToday.length} thread{doneToday.length === 1 ? "" : "s"} done today?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {doneToday
                .slice(0, 6)
                .map((thread) => shortTitle(thread.title, 60))
                .join(" · ")}
              {doneToday.length > 6 ? ` · and ${doneToday.length - 6} more` : ""}. They fold away
              from the canvas and the sidebar; reopening one brings it back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              onClick={() => {
                for (const thread of doneToday) props.onSettle(thread);
                setConfirmSettle(false);
              }}
            >
              Settle {doneToday.length}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function TierHint(props: { readonly tier: CanvasTier }) {
  return (
    <div className="pointer-events-none absolute start-1/2 top-3 -translate-x-1/2 text-2xs text-muted-foreground/70">
      {props.tier === 0
        ? "Topics and what needs you · zoom in for threads"
        : props.tier === 1
          ? `Threads · zoom past ${Math.round(TIER_2_ZOOM * 100)}% for details`
          : `Details · zoom under ${Math.round(TIER_1_ZOOM * 100)}% for topics`}
    </div>
  );
}

const RECENT_VERB: Record<RecentEvent["kind"], string> = {
  asks: "Pip asks",
  needsYou: "Needs you",
  finished: "Finished",
  failed: "Failed",
  started: "Started",
};

const RECENT_STATE: Record<RecentEvent["kind"], CanvasNodeState> = {
  asks: "ask",
  needsYou: "needsYou",
  finished: "fresh",
  failed: "failed",
  started: "running",
};

function RecentFeed(props: {
  readonly events: ReadonlyArray<RecentEvent>;
  readonly now: number;
  readonly onHover: (nodeId: string | null) => void;
  readonly onPick: (event: RecentEvent) => void;
}) {
  if (props.events.length === 0) return null;
  return (
    <div
      data-canvas-chrome
      data-canvas-scroll
      className="absolute start-3 bottom-3 w-64 rounded-xl border bg-background/85 p-1 shadow-xs backdrop-blur-sm"
    >
      <div className="px-2 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">Recent</div>
      <ol>
        {props.events.map((event) => (
          <li key={event.id}>
            <button
              type="button"
              onPointerEnter={() => props.onHover(event.nodeId)}
              onPointerLeave={() => props.onHover(null)}
              onClick={() => props.onPick(event)}
              className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-accent"
            >
              <StateGlyph state={RECENT_STATE[event.kind]} className="scale-80" />
              <span className="min-w-0 flex-1 truncate">
                <span className="text-muted-foreground">{RECENT_VERB[event.kind]} · </span>
                {shortTitle(event.title, 40)}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {ago(event.at, props.now)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
