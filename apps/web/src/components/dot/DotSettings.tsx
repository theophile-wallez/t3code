// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScheduledTask } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  HeartPulseIcon,
  MessageSquareTextIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { type PipMessageAvatarMode } from "../../forkFeatures/forkNetwork.logic";
import { usePipMessageAvatarSettings } from "../../forkFeatures/forkNetworkStore";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DotAutonomyPanel, DotAutonomyPicker } from "./DotAutonomy";
import { DotAvatar } from "./DotAvatar";
import { DOT_PATH } from "./DotCoordinator";
import { DotJobDialog, type DotJobDraft } from "./DotJobDialog";
import { DotJobs } from "./DotJobs";
import { DotLookingAfter } from "./DotLookingAfter";
import { DOT_HUES, dotTasksDir, friendlyTrouble } from "./dot.logic";
import { useDotStore, type DotIdentity } from "./dotStore";
import { useDot, useDotMood, type DotState } from "./useDot";
import { autonomyOf, configureDotPump, useDotActions } from "./useDotActions";

export function DotSettingsPage() {
  const state = useDot();
  const navigate = useNavigate();
  const back = () => void navigate({ to: DOT_PATH });
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <Button variant="ghost" size="sm" onClick={back}>
            <ArrowLeftIcon />
            {state.dot ? `Back to ${state.dot.name}` : "Back"}
          </Button>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {state.dot ? (
            <DotSettings state={state} dot={state.dot} />
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">No dot yet.</p>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function DotSettings(props: { readonly state: DotState; readonly dot: DotIdentity }) {
  const { state, dot } = props;
  const actions = useDotActions();
  const navigate = useNavigate();
  const { mood } = useDotMood(state);
  const project = useProject({ environmentId: dot.environmentId, projectId: dot.projectId });
  const [jobDraft, setJobDraft] = useState<DotJobDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);

  const autonomous = Boolean(dot.heartbeatJobId || dot.eventsJobId);
  const allPaused = state.jobs.length > 0 && state.jobs.every((job) => !job.enabled);
  const heartbeat = state.jobs.find((job) => job.id === dot.heartbeatJobId) ?? null;
  const events = state.jobs.find((job) => job.id === dot.eventsJobId) ?? null;
  const routines = state.jobs.filter((job) => job !== heartbeat && job !== events);
  const trouble = state.jobs.find((job) => job.enabled && job.lastRunStatus === "failed");
  const model = state.shell?.modelSelection ?? null;

  const withBusy = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };

  const removeRoutine = async (job: ScheduledTask) => {
    const confirmed = await requestConfirmDialog(`Remove "${job.title}"?`, {
      variant: "destructive",
    });
    if (confirmed) await actions.deleteJob(dot, job.id);
  };

  const release = async () => {
    const confirmed = await requestConfirmDialog(
      `Say goodbye to ${dot.name}? Its routines stop, and its conversation stays in your history.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    await actions.release(dot, state.jobs);
    void navigate({ to: DOT_PATH });
  };

  return (
    <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-10 px-6 pt-8 pb-16">
      <IdentityForm
        key={`${dot.name}:${dot.hue}:${dot.instructions}`}
        dot={dot}
        mood={mood}
        onSave={async (patch) => {
          useDotStore.getState().update({ hue: patch.hue });
          if (patch.name !== dot.name) await actions.rename(dot, state.jobs, patch.name);
          if (patch.instructions !== dot.instructions) {
            await actions.updateInstructions({ ...dot, name: patch.name }, patch.instructions);
          }
        }}
      />

      <Section title={`How much may ${dot.name} do on its own?`}>
        <DotAutonomyPicker
          value={autonomyOf(dot)}
          disabled={busy}
          onChange={(value) => {
            if (value === autonomyOf(dot)) return;
            void withBusy(async () => {
              if (autonomous) await actions.setAutonomy(dot, state.jobs, value);
              else useDotStore.getState().update({ autonomy: value });
            });
          }}
        />
        {autonomous ? null : (
          <div className="flex min-w-0 items-center gap-3 rounded-2xl border bg-card px-4 py-3">
            <HeartPulseIcon className="size-4 shrink-0 text-destructive-foreground" />
            <span className="min-w-0 flex-1 text-sm wrap-anywhere">
              {dot.name} only works when you text it. Let it look after things in the background.
            </span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void withBusy(() =>
                  actions.enableAutonomy(dot, model, state.jobs, { introduce: true }),
                )
              }
            >
              Wake up
            </Button>
          </div>
        )}
      </Section>

      <DotLookingAfter
        name={dot.name}
        memory={dot.memory}
        autonomous={autonomous}
        routines={routines}
        onAdd={(idea) => setJobDraft({ mode: "new", idea })}
        onEdit={(task) => setJobDraft({ mode: "edit", task })}
        onToggle={(job, enabled) => void actions.toggleJob(dot, job.id, enabled)}
        onRun={(job) => void actions.runJob(dot, job.id)}
        onRemove={(job) => void removeRoutine(job)}
      />

      <Section title="Chat appearance">
        <DotMessageAvatarSetting dotName={dot.name} />
      </Section>

      <Section title="Conversation">
        <div className="grid min-w-0 grid-cols-1 divide-y overflow-hidden rounded-2xl border bg-card">
          <Row
            icon={MessageSquareTextIcon}
            label="Open the full conversation"
            hint="Everything it did, step by step."
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(dot.environmentId, dot.threadId)),
              })
            }
          />
          {state.jobs.length > 0 ? (
            <Row
              icon={allPaused ? PlayIcon : PauseIcon}
              label={allPaused ? `Wake ${dot.name}` : `Let ${dot.name} nap`}
              hint={
                allPaused ? "Its routines start again." : "Pauses every routine until you wake it."
              }
              onClick={() => void withBusy(() => actions.setAll(dot, state.jobs, allPaused))}
            />
          ) : null}
          <Row
            icon={RotateCcwIcon}
            label="Start a fresh conversation"
            hint="A clean slate. It keeps its memory and routines."
            onClick={() => void withBusy(() => actions.rehome(dot, state.jobs, model))}
          />
          <Row
            icon={Trash2Icon}
            label="Say goodbye"
            hint="Stops its routines for good."
            destructive
            onClick={() => void release()}
          />
        </div>
      </Section>

      <section className="grid min-w-0 grid-cols-1 gap-3">
        <button
          type="button"
          aria-expanded={showTechnical}
          onClick={() => setShowTechnical((value) => !value)}
          className="flex w-fit cursor-pointer items-center gap-1.5 text-sm font-semibold outline-hidden focus-visible:underline"
        >
          Behind the scenes
          <ChevronDownIcon
            className={cn("size-4 transition-transform", showTechnical && "rotate-180")}
          />
        </button>
        {trouble ? (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            Lately it {friendlyTrouble(trouble.lastRunError)}. It tries again on its own.
          </p>
        ) : null}
        {showTechnical ? (
          <div className="grid min-w-0 grid-cols-1 gap-6">
            {autonomous ? (
              <DotAutonomyPanel
                name={dot.name}
                heartbeat={heartbeat}
                events={events}
                dispatcher={
                  dot.dispatcherThreadId
                    ? scopeThreadRef(dot.environmentId, dot.dispatcherThreadId)
                    : null
                }
                timeZone={state.timeZone}
                onToggleJob={(job, enabled) => actions.toggleJob(dot, job.id, enabled)}
                onPump={(patch) =>
                  configureDotPump({
                    ...patch,
                    ...(patch.enabled === undefined ? {} : { userDisabled: !patch.enabled }),
                    ...(patch.enabled && events?.webhook ? { hookPath: events.webhook.path } : {}),
                  })
                }
              />
            ) : null}
            <DotJobs
              dotName={dot.name}
              jobs={routines}
              timeZone={state.timeZone}
              error={state.tasksError}
              onAdd={(idea) => setJobDraft({ mode: "new", idea })}
              onEdit={(task) => setJobDraft({ mode: "edit", task })}
              onToggle={(job, enabled) => void actions.toggleJob(dot, job.id, enabled)}
              onRun={(job) => void actions.runJob(dot, job.id)}
              onDelete={(job) => void removeRoutine(job)}
            />
            <p className="text-xs break-all text-muted-foreground">
              Lives in {project?.title ?? "its project"}. Memory: <code>{dot.memory}</code>, task
              files in <code>{dotTasksDir(dot.memory)}</code>
            </p>
          </div>
        ) : null}
      </section>

      {jobDraft ? (
        <DotJobDialog
          dotName={dot.name}
          draft={jobDraft}
          onClose={() => setJobDraft(null)}
          onSave={async (job) => (await actions.saveJob(dot, model, job)) !== null}
        />
      ) : null}
    </div>
  );
}

const AVATAR_MODE_OPTIONS: ReadonlyArray<{
  readonly value: PipMessageAvatarMode;
  readonly label: string;
}> = [
  { value: "always", label: "Always" },
  { value: "home", label: "Home Wi-Fi only" },
  { value: "never", label: "Never" },
];

export function DotMessageAvatarSetting(props: { readonly dotName: string }) {
  const { mode, setMode, status, loaded, busy, error, setCurrentAsHome, clearHome } =
    usePipMessageAvatarSettings();

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border bg-card px-4 py-3.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium wrap-anywhere">
            Show {props.dotName} avatar before messages
          </p>
          <p className="text-xs wrap-anywhere text-muted-foreground">
            Keeps the header and sidebar avatars. Syncs with Settings → Fork features.
          </p>
        </div>
        <ToggleGroup
          aria-label={`Show ${props.dotName} avatar before messages`}
          variant="segmented"
          value={[mode]}
          onValueChange={(next) => {
            const selected = next[0] as PipMessageAvatarMode | undefined;
            if (selected) setMode(selected);
          }}
        >
          {AVATAR_MODE_OPTIONS.map((option) => (
            <Toggle key={option.value} value={option.value}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>

      {mode === "home" ? (
        <div className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border bg-background/60 px-3 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  status?.isHome ? "bg-success" : "bg-muted-foreground/50",
                )}
              />
              <div className="min-w-0 text-xs wrap-anywhere">
                {!loaded && !status ? (
                  <span className="text-muted-foreground">Checking current network…</span>
                ) : !status ? (
                  <span className="text-muted-foreground">
                    Network detection needs the local dev server.
                  </span>
                ) : !status.homeConfigured ? (
                  <>
                    <span className="font-medium text-foreground">
                      No home network set (avatar hidden)
                    </span>
                    {status.currentLabel ? (
                      <span className="block truncate text-muted-foreground">
                        Current: {status.currentLabel}
                      </span>
                    ) : null}
                  </>
                ) : status.isHome ? (
                  <span className="font-medium text-foreground">
                    Detected: Home
                    {(status.homeLabel ?? status.currentLabel) ? (
                      <span className="font-normal text-muted-foreground">
                        {" · "}
                        {status.homeLabel ?? status.currentLabel}
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <>
                    <span className="font-medium text-foreground">Away (avatar hidden)</span>
                    <span className="block truncate text-muted-foreground">
                      Home: {status.homeLabel ?? "saved"}
                      {status.currentLabel ? ` · Now: ${status.currentLabel}` : ""}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                variant={status?.isHome ? "outline" : "default"}
                disabled={busy || !status?.connected}
                onClick={() => void setCurrentAsHome()}
              >
                Set current network as Home
              </Button>
              {status?.homeConfigured ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={() => void clearHome()}
                >
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
          {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function Section(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3">
      <h2 className="text-sm font-semibold">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Row(props: {
  readonly icon: typeof PlayIcon;
  readonly label: string;
  readonly hint: string;
  readonly destructive?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-3 text-left outline-hidden transition-colors hover:bg-accent focus-visible:bg-accent"
    >
      <props.icon
        className={cn(
          "size-4 shrink-0",
          props.destructive ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block text-sm wrap-anywhere",
            props.destructive && "text-destructive-foreground",
          )}
        >
          {props.label}
        </span>
        <span className="block text-xs text-muted-foreground wrap-anywhere">{props.hint}</span>
      </span>
    </button>
  );
}

function IdentityForm(props: {
  readonly dot: DotIdentity;
  readonly mood: Parameters<typeof DotAvatar>[0]["mood"];
  readonly onSave: (patch: { name: string; hue: string; instructions: string }) => Promise<void>;
}) {
  const [name, setName] = useState(props.dot.name);
  const [hue, setHue] = useState(props.dot.hue);
  const [instructions, setInstructions] = useState(props.dot.instructions);
  const [saving, setSaving] = useState(false);
  const dirty =
    name.trim() !== props.dot.name ||
    hue !== props.dot.hue ||
    instructions.trim() !== props.dot.instructions;
  return (
    <section className="grid min-w-0 grid-cols-1 gap-5">
      <div className="flex min-w-0 items-center gap-4">
        <DotAvatar hue={hue} mood={props.mood} size={72} />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-2">
          <Input
            aria-label="Name"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            {DOT_HUES.map((each) => (
              <button
                key={each.id}
                type="button"
                aria-label={each.label}
                aria-pressed={hue === each.id}
                onClick={() => setHue(each.id)}
                className={cn(
                  "size-6 cursor-pointer rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  hue === each.id && "ring-2 ring-inset ring-foreground/70",
                )}
                style={{
                  background: `radial-gradient(circle at 38% 32%, ${each.from}, ${each.to})`,
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <label className="grid min-w-0 grid-cols-1 gap-1.5">
        <span className="text-xs font-medium">About you</span>
        <Textarea
          value={instructions}
          rows={4}
          placeholder="What you do, who you work with, when not to disturb you…"
          onChange={(event) => setInstructions(event.currentTarget.value)}
        />
        <span className="text-xs text-muted-foreground">
          {props.dot.name} reads this and remembers it.
        </span>
      </label>
      {dirty ? (
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setName(props.dot.name);
              setHue(props.dot.hue);
              setInstructions(props.dot.instructions);
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={!name.trim() || saving}
            onClick={async () => {
              setSaving(true);
              await props.onSave({ name: name.trim(), hue, instructions: instructions.trim() });
              setSaving(false);
            }}
          >
            Save
          </Button>
        </div>
      ) : null}
    </section>
  );
}
