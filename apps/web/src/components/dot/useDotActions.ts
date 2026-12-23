// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationMessageContext,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskUpsertInput,
  ScheduledTaskUpsertSchedule,
  ThreadId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { forkPost } from "../../forkFeatures/forkPost";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE } from "../../types";
import { toastManager } from "../ui/toast";
import {
  dotAutonomyIntro,
  dotAutonomyUpdate,
  CHARTER_VERSION,
  dotAsk,
  dotCharter,
  dotUpgrade,
  dotCharterUpdate,
  SETUP_MARKER,
  dotInstructionsUpdate,
  EVENTS_INSTRUCTIONS,
  EVENTS_TITLE,
  HEARTBEAT_INSTRUCTIONS,
  HEARTBEAT_TITLE,
  heartbeatInstructions,
  type DotAutonomy,
  dotJobInstructions,
  dotJobPrompt,
  dotJobRoute,
  rehomeDotJob,
  dotMemoryPath,
} from "./dot.logic";
import { newInteractiveMessageId, useDotStore, type DotIdentity } from "./dotStore";

function defaultModel(environmentId: EnvironmentId, projectId: ProjectId): ModelSelection | null {
  const providers = readEnvironmentProviders(environmentId) ?? [];
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  if (!settings) return null;
  return (
    settings.defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(providers, settings, projectId)
  );
}

/** A job's stored fields as an upsert, so edits keep what the dot page doesn't show. */
/** A webhook schedule as an upsert that keeps its signature check, secret and age limit. */
function keptWebhookSchedule(
  stored: Extract<ScheduledTask["schedule"], { type: "webhook" }>,
): ScheduledTaskUpsertSchedule {
  return {
    type: "webhook",
    // Without `secret`, the server keeps the stored one.
    signature: stored.signature,
    maxDeliveryAgeMinutes: stored.maxDeliveryAgeMinutes ?? null,
    ...(stored.filters ? { filters: stored.filters } : {}),
    ...(stored.dedupe ? { dedupe: stored.dedupe } : {}),
  };
}

/** A job's stored fields as an upsert, so edits keep what the dot page doesn't show. */
function upsertFrom(task: ScheduledTask): ScheduledTaskUpsertInput {
  const schedule: ScheduledTaskUpsertSchedule =
    task.schedule.type === "webhook" ? keptWebhookSchedule(task.schedule) : task.schedule;
  return {
    id: task.id,
    requireExisting: true,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    schedule,
    projectId: task.projectId,
    threadId: task.threadId,
    threadMode: task.threadMode ?? "continue",
    workspaceStrategy: task.workspaceStrategy,
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
  };
}

/** Kept outside the hook: handlers read the clock, render never does. */
const stamp = () => Date.now();

export const autonomyOf = (dot: DotIdentity): DotAutonomy => dot.autonomy ?? "helper";

/** Tells the dev server's event pump where the dot's "Live events" job listens. */
export async function configureDotPump(patch: {
  readonly enabled?: boolean;
  /** Set by the settings switch only, so the self-heal never turns a user's choice back on. */
  readonly userDisabled?: boolean;
  readonly hookPath?: string | null;
  readonly origin?: string | null;
  readonly sources?: Partial<Record<"github" | "slack" | "calendar", boolean>>;
}) {
  try {
    const response = await forkPost("/__fork/dot-pump/config", patch);
    if (!response.ok) throw new Error(`The event pump answered ${response.status}`);
    return true;
  } catch (error) {
    toastManager.add({
      type: "warning",
      title: "Live events are off",
      description: `Only the fork's dev server can watch GitHub, Slack and Calendar. ${error instanceof Error ? error.message : ""}`,
    });
    return false;
  }
}

export function useDotActions() {
  const messages = useMessages();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, { label: "dot job save" });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, { label: "dot job delete" });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "dot job toggle",
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, { label: "dot job run" });

  const failed = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure") return false;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title,
        description: thrownErrorMessage(error, messages) ?? String(error),
      });
    }
    return true;
  };

  /** Starts a home thread with the charter; the first reply is the dot saying hi. */
  const launchHome = async (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly name: string;
    readonly instructions: string;
    readonly memory: string;
    readonly autonomy?: DotAutonomy;
    readonly greeting?: string;
    readonly preferredModel?: ModelSelection | null;
  }): Promise<{ threadId: ThreadId; modelSelection: ModelSelection } | null> => {
    const modelSelection =
      input.preferredModel ?? defaultModel(input.environmentId, input.projectId);
    if (!modelSelection) {
      toastManager.add({
        type: "error",
        title: "No model available",
        description: "Set up a provider in Settings, then try again.",
      });
      return null;
    }
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const title = `${input.name} · dot`;
    const charter = dotCharter({
      ...input,
      autonomy: input.autonomy ?? "helper",
      home: { environmentId: input.environmentId, threadId },
    });
    const text = input.greeting ? `${charter}\n\n${input.greeting}` : charter;
    const result = await startTurn({
      environmentId: input.environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        modelSelection,
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: input.projectId,
            title,
            modelSelection,
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (failed("Could not start the dot's home thread", result)) return null;
    return { threadId, modelSelection };
  };

  const hatch = async (
    input: Omit<DotIdentity, "threadId" | "hatchedAt" | "memory"> & {
      readonly preferredModel: ModelSelection | null;
    },
  ) => {
    const { preferredModel, ...rest } = input;
    const identity = { ...rest, memory: dotMemoryPath(`${rest.name}-${stamp().toString(36)}`) };
    const home = await launchHome({ ...identity, preferredModel });
    if (!home) return false;
    const dot = {
      ...identity,
      threadId: home.threadId,
      hatchedAt: stamp(),
      charterVersion: CHARTER_VERSION,
    };
    const { heartbeat, events } = await createAutonomyJobs(dot, home.modelSelection, []);
    useDotStore.getState().hatch({
      ...dot,
      autonomy: autonomyOf(dot),
      ...(heartbeat ? { heartbeatJobId: heartbeat.id } : {}),
      ...(events ? { eventsJobId: events.id } : {}),
    });
    if (events?.webhook)
      await configureDotPump({
        enabled: true,
        userDisabled: false,
        hookPath: events.webhook.path,
      });
    return true;
  };

  /** A new home thread, with every job moved over: for a lost or overgrown thread. */
  const rehome = async (
    dot: DotIdentity,
    jobs: ReadonlyArray<ScheduledTask>,
    preferredModel: ModelSelection | null,
  ) => {
    const home = await launchHome({
      ...dot,
      preferredModel,
      greeting: `${SETUP_MARKER} you just moved into a fresh thread. Your memory has everything from before: read it, then say hi with a one-line \`[fyi]\`.`,
    });
    if (!home) return false;
    useDotStore.getState().update({ threadId: home.threadId });
    for (const job of jobs) {
      const result = await upsert({
        environmentId: dot.environmentId,
        input: { ...upsertFrom(job), ...rehomeDotJob(dot, job, home.threadId) },
      });
      failed(`Could not move ${job.title}`, result);
    }
    return true;
  };

  const send = async (
    dot: DotIdentity,
    text: string,
    messageId = newMessageId(),
    context?: OrchestrationMessageContext,
  ) => {
    const result = await startTurn({
      environmentId: dot.environmentId,
      input: {
        threadId: dot.threadId,
        message: {
          messageId,
          role: "user",
          text,
          attachments: [],
          ...(context === undefined ? {} : { context }),
        },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        createdAt: new Date().toISOString(),
      },
    });
    return !failed(`Could not reach ${dot.name}`, result);
  };

  /** Something I text the dot from the chat. */
  const ask = (dot: DotIdentity, text: string, context?: OrchestrationMessageContext) =>
    send(dot, dotAsk(text), newInteractiveMessageId(dot.environmentId, dot.threadId), context);

  /** Tells an older dot how it works now, and rewrites its jobs' rules to match. */
  const upgrade = async (
    dot: DotIdentity,
    jobs: ReadonlyArray<ScheduledTask>,
    modelSelection: ModelSelection | null,
  ) => {
    const from = useDotStore.getState().dot?.charterVersion ?? 1;
    // Effects run twice in development: the store, not the render, says whether it's done.
    if (from >= CHARTER_VERSION) return false;
    useDotStore.getState().update({ charterVersion: CHARTER_VERSION });
    // Watches and follow-through need the heartbeat and live events, so an older dot gets them.
    if (!dot.heartbeatJobId && !dot.eventsJobId) {
      await enableAutonomy(dot, modelSelection, jobs, { introduce: true });
    }
    await rewriteJobs(dot, jobs);
    return send(
      dot,
      from >= 2
        ? dotCharterUpdate(from, dot)
        : dotUpgrade({ ...dot, autonomy: autonomyOf(dot), home: dot }),
    );
  };

  const saveJob = async (
    dot: DotIdentity,
    modelSelection: ModelSelection | null,
    job: {
      readonly existing: ScheduledTask | null;
      readonly title: string;
      readonly instructions: string;
      readonly schedule: ScheduledTaskUpsertSchedule;
    },
  ): Promise<ScheduledTask | null> => {
    const prompt = dotJobPrompt({
      name: dot.name,
      memory: dot.memory,
      autonomy: autonomyOf(dot),
      home: dot,
      ...job,
    });
    const stored = job.existing?.schedule;
    const schedule =
      job.schedule.type === "webhook" && stored?.type === "webhook"
        ? keptWebhookSchedule(stored)
        : job.schedule;
    const base = job.existing ? upsertFrom(job.existing) : null;
    const selection =
      base?.modelSelection ?? modelSelection ?? defaultModel(dot.environmentId, dot.projectId);
    if (!selection) {
      toastManager.add({
        type: "error",
        title: "No model available",
        description: "Set up a provider in Settings, then try again.",
      });
      return null;
    }
    const input: ScheduledTaskUpsertInput = {
      ...(base ?? {
        enabled: true,
        projectId: dot.projectId,
        workspaceStrategy: { type: "root" },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        creationSource: "web",
      }),
      title: job.title.trim(),
      prompt,
      schedule,
      threadId: dot.threadId,
      threadMode: "fresh_session",
      modelSelection: selection,
    };
    const result = await upsert({ environmentId: dot.environmentId, input });
    if (failed(`Could not save ${job.title}`, result) || result._tag !== "Success") return null;
    return result.value.task;
  };

  /** The heartbeat and the live-events job, and the pump pointed at the latter. */
  /** The Heartbeat and Live events jobs; the heartbeat learns its own id so it can retune. */
  const createAutonomyJobs = async (
    dot: DotIdentity,
    modelSelection: ModelSelection | null,
    jobs: ReadonlyArray<ScheduledTask>,
  ) => {
    const autonomous = { ...dot, autonomy: autonomyOf(dot) };
    const existing = (id: ScheduledTaskId | undefined) => jobs.find((job) => job.id === id) ?? null;
    let heartbeat = existing(dot.heartbeatJobId);
    if (!heartbeat) {
      const created = await saveJob(autonomous, modelSelection, {
        existing: null,
        title: HEARTBEAT_TITLE,
        instructions: HEARTBEAT_INSTRUCTIONS,
        schedule: { type: "interval", everyMs: 60 * 60_000 },
      });
      heartbeat = created
        ? ((await saveJob(autonomous, modelSelection, {
            existing: created,
            title: HEARTBEAT_TITLE,
            instructions: heartbeatInstructions(created.id),
            schedule: created.schedule.type === "webhook" ? { type: "webhook" } : created.schedule,
          })) ?? created)
        : null;
    }
    const events =
      existing(dot.eventsJobId) ??
      (await saveJob(autonomous, modelSelection, {
        existing: null,
        title: EVENTS_TITLE,
        instructions: EVENTS_INSTRUCTIONS,
        schedule: { type: "webhook", dedupe: { replayKey: "{{body.id}}" } },
      }));
    return { autonomous, heartbeat, events };
  };

  const enableAutonomy = async (
    dot: DotIdentity,
    modelSelection: ModelSelection | null,
    jobs: ReadonlyArray<ScheduledTask>,
    options: { readonly introduce: boolean },
  ) => {
    const { autonomous, heartbeat, events } = await createAutonomyJobs(dot, modelSelection, jobs);
    useDotStore.getState().update({
      autonomy: autonomous.autonomy,
      ...(heartbeat ? { heartbeatJobId: heartbeat.id } : {}),
      ...(events ? { eventsJobId: events.id } : {}),
    });
    if (events?.webhook) {
      await configureDotPump({
        enabled: true,
        userDisabled: false,
        hookPath: events.webhook.path,
      });
    }
    if (options.introduce) await send(autonomous, dotAutonomyIntro(autonomous));
    return heartbeat !== null && events !== null;
  };

  /** Rewrites every job made from the dot page, whose rules carry the name and autonomy. */
  const rewriteJobs = async (dot: DotIdentity, jobs: ReadonlyArray<ScheduledTask>) => {
    let ok = true;
    for (const job of jobs) {
      if (dotJobRoute(dot, job) !== "home") continue;
      const result = await upsert({
        environmentId: dot.environmentId,
        input: {
          ...upsertFrom(job),
          prompt: dotJobPrompt({
            name: dot.name,
            memory: dot.memory,
            autonomy: autonomyOf(dot),
            home: dot,
            title: job.title,
            // The app owns these two jobs' instructions, so they follow its latest wording.
            instructions:
              job.id === dot.heartbeatJobId
                ? heartbeatInstructions(job.id)
                : job.id === dot.eventsJobId
                  ? EVENTS_INSTRUCTIONS
                  : dotJobInstructions(job.prompt),
          }),
        },
      });
      if (failed(`Could not update ${job.title}`, result)) ok = false;
    }
    return ok;
  };

  const setAutonomy = async (
    dot: DotIdentity,
    jobs: ReadonlyArray<ScheduledTask>,
    autonomy: DotAutonomy,
  ) => {
    const next = { ...dot, autonomy };
    // The level only changes once every job carries it, so the page never shows less than runs.
    if (!(await rewriteJobs(next, jobs))) return false;
    useDotStore.getState().update({ autonomy });
    return send(next, dotAutonomyUpdate(autonomy));
  };

  const deleteJob = async (dot: DotIdentity, id: ScheduledTaskId) =>
    !failed(
      "Could not delete the job",
      await remove({ environmentId: dot.environmentId, input: { id } }),
    );

  const toggleJob = async (dot: DotIdentity, id: ScheduledTaskId, enabled: boolean) =>
    !failed(
      "Could not update the job",
      await setEnabled({ environmentId: dot.environmentId, input: { id, enabled } }),
    );

  const runJob = async (dot: DotIdentity, id: ScheduledTaskId) =>
    !failed(
      "Could not run the job",
      await runNow({ environmentId: dot.environmentId, input: { id } }),
    );

  const setAll = async (dot: DotIdentity, jobs: ReadonlyArray<ScheduledTask>, enabled: boolean) => {
    const eventsJob = jobs.find((job) => job.id === dot.eventsJobId);
    if (!enabled && eventsJob) {
      await configureDotPump({ enabled: false });
    }
    for (const job of jobs) {
      if (job.enabled !== enabled) await toggleJob(dot, job.id, enabled);
    }
    if (enabled && eventsJob?.webhook) {
      await configureDotPump({
        enabled: true,
        userDisabled: false,
        hookPath: eventsJob.webhook.path,
      });
    }
  };

  const release = async (dot: DotIdentity, jobs: ReadonlyArray<ScheduledTask>) => {
    for (const job of jobs) await deleteJob(dot, job.id);
    if (dot.eventsJobId) await configureDotPump({ enabled: false, hookPath: null });
    useDotStore.getState().release();
  };

  const updateInstructions = async (dot: DotIdentity, instructions: string) => {
    useDotStore.getState().update({ instructions });
    return send(dot, dotInstructionsUpdate(instructions));
  };

  /** Jobs carry the dot's name in their rules, so a rename rewrites them too. */
  const rename = async (dot: DotIdentity, jobs: ReadonlyArray<ScheduledTask>, name: string) => {
    const renamed = { ...dot, name };
    useDotStore.getState().update({ name });
    await rewriteJobs(renamed, jobs);
    return send(
      renamed,
      `${SETUP_MARKER} I renamed you: you're ${name} now (you were ${dot.name}). Note it in your memory file and reply with a one-line \`[quiet]\` acknowledgement.`,
    );
  };

  return {
    enableAutonomy,
    setAutonomy,
    rename,
    hatch,
    rehome,
    ask,
    upgrade,
    saveJob,
    deleteJob,
    toggleJob,
    runJob,
    setAll,
    release,
    updateInstructions,
  };
}
