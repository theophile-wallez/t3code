// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LightbulbIcon,
  RepeatIcon,
  ScrollTextIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

import type { DotIdea, DotIdeaKind } from "../../../vite/dotIdeasModel";
import { DOT_IDEA_NOTE_MAX_CHARS } from "../../../vite/dotIdeasModel";
import { forkPost } from "../../forkFeatures/forkPost";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { useMinuteClock } from "../sidebar/SidebarMyPullRequests";
import { formatWaitDuration } from "../sidebar/sidebarMyPullRequests.logic";
import { useDevServerJson } from "../sidebar/useSlackPullRequestPosts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { acceptedIdeaMessage } from "./dotIdeaContext";
import type { DotIdentity } from "./dotStore";
import { useDotActions } from "./useDotActions";

const POLL_MS = 60_000;
/** Space kept between the pill and the composer that floats over the conversation. */
const COMPOSER_GAP_PX = 12;

const KIND: Record<DotIdeaKind, { readonly label: string; readonly Icon: typeof RepeatIcon }> = {
  repetition: { label: "Repetition", Icon: RepeatIcon },
  automation: { label: "Automation", Icon: BotIcon },
  rule: { label: "Rule", Icon: ScrollTextIcon },
  tooling: { label: "Tooling", Icon: WrenchIcon },
};
const EFFORT = { S: "Small", M: "Medium", L: "Large" } as const;

export interface DotIdeasController {
  /** Every idea, my decisions here applied before the next poll confirms them. */
  readonly ideas: ReadonlyArray<DotIdea>;
  readonly pending: ReadonlyArray<DotIdea>;
  readonly busyId: string | null;
  readonly decide: (idea: DotIdea, status: "accepted" | "declined", note: string) => void;
  /** The floating panel: closed, its list, or one idea. */
  readonly panel: { readonly open: boolean; readonly shownId: string | null };
  readonly showPanel: (open: boolean, shownId?: string | null) => void;
}

/**
 * One source for both places Pip's ideas show, the floating panel and the cards in the chat, so
 * deciding in one updates the other at once. Reads `ideas.jsonl` beside Pip's memory;
 * `enabled: false` reads nothing.
 */
export function useDotIdeas(dot: DotIdentity, enabled: boolean): DotIdeasController {
  const answer = useDevServerJson<{ ideas: ReadonlyArray<DotIdea> }>(
    enabled ? `/__fork/dot-ideas.json?${new URLSearchParams({ memory: dot.memory })}` : null,
    POLL_MS,
  );
  const actions = useDotActions();
  const [decided, setDecided] = useState<ReadonlyMap<string, DotIdea>>(() => new Map());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [panel, setPanel] = useState<DotIdeasController["panel"]>({ open: false, shownId: null });

  const ideas = (answer?.ideas ?? []).map((idea) =>
    idea.status === "pending" ? (decided.get(idea.id) ?? idea) : idea,
  );
  const pending = ideas.filter((idea) => idea.status === "pending");

  const decide = async (idea: DotIdea, status: "accepted" | "declined", note: string) => {
    if (busyId !== null) return;
    setBusyId(idea.id);
    // Pip hears first: an accepted card never resolves without Pip getting it.
    if (status === "accepted") {
      const message = acceptedIdeaMessage(idea, note);
      if (!(await actions.ask(dot, message.text, message.context))) {
        setBusyId(null);
        return;
      }
    }
    const saved = await forkPost("/__fork/dot-idea", {
      memory: dot.memory,
      id: idea.id,
      status,
      note,
    })
      .then((response) => response.ok)
      .catch(() => false);
    setBusyId(null);
    if (!saved) {
      toastManager.add({
        type: "error",
        title:
          status === "accepted"
            ? `${dot.name} has it, but the card couldn't be saved`
            : "The idea couldn't be declined",
      });
      if (status === "declined") return;
    }
    const resolved: DotIdea = {
      ...idea,
      status,
      decidedAt: new Date().toISOString(),
      note: note.trim() || null,
    };
    setDecided((current) => new Map(current).set(idea.id, resolved));
    const rest = pending.filter((entry) => entry.id !== idea.id);
    setPanel((current) => {
      if (current.shownId !== idea.id) return current;
      const index = pending.findIndex((entry) => entry.id === idea.id);
      const next = rest[Math.min(index, rest.length - 1)] ?? null;
      return { open: current.open && rest.length > 0, shownId: next?.id ?? null };
    });
    if (status === "accepted") toastManager.add({ type: "success", title: `${dot.name} is on it` });
  };

  return {
    ideas,
    pending,
    busyId,
    decide: (idea, status, note) => void decide(idea, status, note),
    panel,
    showPanel: (open, shownId = null) => setPanel({ open, shownId: open ? shownId : null }),
  };
}

/** Lets the chat's idea cards reach the same controller as the floating panel. */
export const DotIdeasContext = createContext<DotIdeasController | null>(null);

/**
 * Pip's improvement ideas waiting on my call: a pill floating at the bottom right of Pip's chat,
 * just above the composer, that opens the cards. Absent while none is pending.
 */
export function DotIdeas(props: {
  readonly dot: DotIdentity;
  readonly ideas: DotIdeasController;
  readonly composerInset: number;
}) {
  const { dot, ideas } = props;
  const now = useMinuteClock();
  const { pending, panel } = ideas;
  if (pending.length === 0) return null;
  const shownIndex = pending.findIndex((idea) => idea.id === panel.shownId);
  const shown = shownIndex === -1 ? null : pending[shownIndex]!;

  return (
    <div
      className="pointer-events-none absolute end-4 z-30 flex justify-end"
      style={{ bottom: props.composerInset + COMPOSER_GAP_PX }}
      data-dot-ideas=""
    >
      <Popover open={panel.open} onOpenChange={(open) => ideas.showPanel(open)}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`${pending.length} ideas from ${dot.name}`}
              className={cn(
                "pointer-events-auto flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 bg-popover/90 ps-2.5 pe-1.5 text-xs font-medium text-foreground shadow-lg/5 outline-hidden backdrop-blur-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-popover/80",
                panel.open && "bg-accent",
              )}
            />
          }
        >
          <LightbulbIcon aria-hidden className="size-3.5 text-info-foreground" />
          Ideas
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-info/12 px-1.5 text-2xs font-semibold tabular-nums text-info-foreground">
            {pending.length}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          side="top"
          align="end"
          sideOffset={8}
          padding="none"
          className="w-[400px] max-w-[calc(100vw-1.5rem)]"
        >
          <div className="flex max-h-[min(34rem,70vh)] flex-col" data-dot-ideas-panel="">
            {shown ? (
              <IdeaDetail
                key={shown.id}
                idea={shown}
                index={shownIndex}
                count={pending.length}
                busy={ideas.busyId !== null}
                environmentId={dot.environmentId}
                onBack={() => ideas.showPanel(true)}
                onStep={(step) => ideas.showPanel(true, pending[shownIndex + step]?.id ?? shown.id)}
                onDecide={(status, note) => ideas.decide(shown, status, note)}
              />
            ) : (
              <IdeaList
                ideas={pending}
                now={now}
                dotName={dot.name}
                onOpen={(idea) => ideas.showPanel(true, idea.id)}
              />
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

/**
 * One idea in Pip's chat, where the review wrote it: title, kind and effort, the first line of why,
 * and Accept / Decline right there. Decided ideas shrink to one resolved line.
 */
export function DotIdeaCard(props: { readonly idea: DotIdea; readonly avatarGutter: boolean }) {
  const ideas = use(DotIdeasContext);
  const { idea } = props;
  const { label, Icon } = KIND[idea.kind];
  const resolved = idea.status !== "pending";
  return (
    <div
      data-slot="dot-idea-card"
      data-status={idea.status}
      className={cn(
        "min-w-0 max-w-[min(85%,44rem)] overflow-hidden rounded-xl border text-sm transition-[opacity,background-color,border-color] duration-200 motion-reduce:transition-none",
        resolved ? "border-border/50 bg-card/45" : "border-border bg-card",
        props.avatarGutter && "ml-10",
      )}
    >
      {resolved ? (
        <div className="flex min-h-8.5 min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs">
          {idea.status === "accepted" ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          ) : (
            <XIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 text-muted-foreground">
            {idea.status === "accepted" ? "Accepted idea" : "Declined idea"}
          </span>
          <span
            className={cn(
              "min-w-0 truncate font-medium",
              idea.status === "accepted" ? "text-foreground" : "text-muted-foreground line-through",
            )}
          >
            {idea.title}
          </span>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-1 px-3 pt-2.5 pb-2">
            <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
              <LightbulbIcon aria-hidden className="size-3 shrink-0 text-info-foreground" />
              <span className="font-medium text-info-foreground">New idea</span>
              <span aria-hidden>·</span>
              <Icon aria-hidden className="size-3 shrink-0" />
              <span>{label}</span>
              <span aria-hidden>·</span>
              <span>{EFFORT[idea.effort]} effort</span>
            </span>
            <span className="text-sm font-medium leading-snug text-foreground">{idea.title}</span>
            <span className="line-clamp-1 text-xs text-muted-foreground">
              {ideaSummary(idea.why)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 border-t border-border/60 px-2 py-1.5">
            <Button size="xs" variant="ghost-muted" onClick={() => ideas?.showPanel(true, idea.id)}>
              Details
            </Button>
            <span className="flex-1" />
            <Button
              size="xs"
              variant="outline"
              disabled={!ideas || ideas.busyId !== null}
              onClick={() => ideas?.decide(idea, "declined", "")}
            >
              <XIcon />
              Decline
            </Button>
            <Button
              size="xs"
              disabled={!ideas || ideas.busyId !== null}
              onClick={() => ideas?.decide(idea, "accepted", "")}
            >
              <CheckIcon />
              Accept
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** The why's first sentence as plain text: links keep their label, Markdown marks go. */
function ideaSummary(why: string) {
  const plain = why
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const end = plain.search(/[.:;](\s|$)/);
  return end === -1 ? plain : plain.slice(0, end + 1);
}

function IdeaList(props: {
  readonly ideas: ReadonlyArray<DotIdea>;
  readonly now: number;
  readonly dotName: string;
  readonly onOpen: (idea: DotIdea) => void;
}) {
  return (
    <>
      <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <LightbulbIcon aria-hidden className="size-3.5 text-info-foreground" />
        <span className="text-xs font-semibold text-foreground">Ideas from {props.dotName}</span>
        <Badge size="sm" variant="info">
          {props.ideas.length}
        </Badge>
        <span className="ms-auto text-2xs text-muted-foreground">From your recent sessions</span>
      </div>
      <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto p-2">
        {props.ideas.map((idea) => {
          const { label, Icon } = KIND[idea.kind];
          return (
            <li key={idea.id}>
              <button
                type="button"
                data-dot-idea-card={idea.id}
                onClick={() => props.onOpen(idea)}
                className="flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-border/60 bg-background/60 px-3 py-2 text-left outline-hidden transition-colors hover:border-border hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-white/[0.03]"
              >
                <span className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
                  {idea.title}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                  <Icon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{label}</span>
                  <span aria-hidden>·</span>
                  <span className="shrink-0">{EFFORT[idea.effort]} effort</span>
                  <span className="ms-auto shrink-0 tabular-nums">
                    {formatWaitDuration(props.now - Date.parse(idea.createdAt))}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function IdeaDetail(props: {
  readonly idea: DotIdea;
  readonly index: number;
  readonly count: number;
  readonly busy: boolean;
  /** Where the evidence's thread links open. */
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
  readonly onStep: (step: -1 | 1) => void;
  readonly onDecide: (status: "accepted" | "declined", note: string) => void;
}) {
  const { idea } = props;
  const [note, setNote] = useState("");
  const { label, Icon } = KIND[idea.kind];
  return (
    <>
      <div className="flex items-center gap-1.5 border-b border-border/70 py-1.5 ps-1.5 pe-2">
        <Button size="icon-xs" variant="ghost-muted" aria-label="All ideas" onClick={props.onBack}>
          <ArrowLeftIcon />
        </Button>
        <Badge size="sm" variant="secondary">
          <Icon aria-hidden />
          {label}
        </Badge>
        <Badge
          size="sm"
          variant={idea.effort === "S" ? "success" : idea.effort === "M" ? "info" : "warning"}
        >
          {EFFORT[idea.effort]}
        </Badge>
        <span className="ms-auto flex items-center text-2xs tabular-nums text-muted-foreground">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label="Previous idea"
            disabled={props.index === 0}
            onClick={() => props.onStep(-1)}
          >
            <ChevronLeftIcon />
          </Button>
          {props.index + 1}/{props.count}
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label="Next idea"
            disabled={props.index === props.count - 1}
            onClick={() => props.onStep(1)}
          >
            <ChevronRightIcon />
          </Button>
        </span>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 py-3">
        <h3 className="text-sm font-semibold leading-snug text-foreground">{idea.title}</h3>
        <IdeaField title="Why">
          <ChatMarkdown
            text={idea.why}
            cwd={undefined}
            environmentId={props.environmentId}
            parseRawHtml={false}
          />
        </IdeaField>
        <IdeaField title="Proposal">
          <ChatMarkdown
            text={idea.proposal}
            cwd={undefined}
            environmentId={props.environmentId}
            parseRawHtml={false}
          />
        </IdeaField>
        <Textarea
          size="sm"
          rows={2}
          value={note}
          maxLength={DOT_IDEA_NOTE_MAX_CHARS}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Add a note (optional): what to change, or why not"
          aria-label="Note"
        />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-3 py-2">
        <span className="me-auto text-2xs text-muted-foreground">
          Declined ideas never come back
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={props.busy}
          onClick={() => props.onDecide("declined", note)}
        >
          <XIcon />
          Decline
        </Button>
        <Button size="xs" disabled={props.busy} onClick={() => props.onDecide("accepted", note)}>
          <CheckIcon />
          Accept
        </Button>
      </div>
    </>
  );
}

function IdeaField(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
        {props.title}
      </span>
      <div className="text-xs leading-relaxed text-foreground/90 [&_p]:my-0">{props.children}</div>
    </section>
  );
}
