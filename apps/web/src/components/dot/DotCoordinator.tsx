// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type CommandId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { nextDotQueueMove } from "./dotQueue.logic";

import { getClientSettings } from "../../hooks/useSettings";
import { isForkFeatureOn, useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { forkPost } from "../../forkFeatures/forkPost";
import { useQuietThreadShell, useThreadStatus } from "../../state/entities";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { DotAvatar } from "./DotAvatar";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { dotJobRoute, notificationText, type DotFeedEntry } from "./dot.logic";
import { DotText } from "./DotText";
import { useDotStore, type DotIdentity, type DotReport } from "./dotStore";
import { useDot, useDotFeed } from "./useDot";

export const DOT_PATH = "/dot";
export const DOT_SETTINGS_PATH = "/dot-settings";

export function DotCoordinator() {
  const dot = useDotStore((state) => state.dot);
  const pip = useForkFeature("pip");
  const liveEvents = useForkFeature("pipLiveEvents");
  if (!pip) return null;
  return (
    <>
      {dot ? <DotPumpKeeper dot={dot} liveEvents={liveEvents} /> : null}
      <DotRunReports />
    </>
  );
}

/** Keeps the dev server's pump aligned with the dot's Live events job. */
async function syncDotPump(patch: { ensureHookPath: string } | { pauseForDisabledJob: true }) {
  try {
    await forkPost("/__fork/dot-pump/config", patch);
  } catch {
    // A server without the fork's pump has nothing to heal; the settings page says so.
  }
}

/** Rechecks now and then: the pump turns itself off when a delivery finds no job. */
const PUMP_HEAL_MS = 5 * 60_000;

/** Keeps the dev server's event pump in step with the dot's Live events job. */
function DotPumpKeeper(props: { readonly dot: DotIdentity; readonly liveEvents: boolean }) {
  const { jobs, jobsSynced } = useDot();
  const events = jobs.find((job) => job.id === props.dot.eventsJobId);
  const dispatcherThreadId =
    events && dotJobRoute(props.dot, events) === "dispatcher" ? events.threadId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist the server binding across reloads, never a loading or failed snapshot.
  useEffect(() => {
    if (!jobsSynced || dispatcherThreadId === (props.dot.dispatcherThreadId ?? null)) return;
    const store = useDotStore.getState();
    if (store.dot === props.dot) store.update({ dispatcherThreadId });
  }, [jobsSynced, dispatcherThreadId, props.dot]);
  const enabled = props.liveEvents ? events?.enabled : undefined;
  const hookPath = events?.webhook?.path ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs the dev server's pump config, outside React, with the job.
  useEffect(() => {
    if (enabled === undefined) return;
    if (!enabled) {
      void syncDotPump({ pauseForDisabledJob: true });
      return;
    }
    if (!hookPath) return;
    void syncDotPump({ ensureHookPath: hookPath });
    const timer = setInterval(() => void syncDotPump({ ensureHookPath: hookPath }), PUMP_HEAL_MS);
    return () => clearInterval(timer);
  }, [enabled, hookPath]);
  return null;
}

/** Only subscribe to the home thread while it's active or has an unread result. */
function DotRunReports() {
  const dot = useDotStore((state) => state.dot);
  const handledAt = useDotStore((state) => state.handledAt);
  const shell = useQuietThreadShell(dot ? scopeThreadRef(dot.environmentId, dot.threadId) : null);
  const completedAt = shell?.latestRun?.completedAt
    ? Date.parse(shell.latestRun.completedAt)
    : null;
  if (!dot || !shell) return null;
  if (threadRuntimeIsActive(shell.runtime)) return <DotQueuePriority dot={dot} />;
  if (completedAt === null || completedAt <= handledAt) return null;
  return <DotReader dot={dot} completedAt={completedAt} latestRunId={shell.latestRun!.runId} />;
}

/** A steer can become a queued run after the send returns, even after leaving Pip's page. */
function DotQueuePriority({ dot }: { readonly dot: DotIdentity }) {
  const { environmentId, threadId } = dot;
  const ref = scopeThreadRef(environmentId, threadId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const status = useThreadStatus(ref);
  const workflow = useAtomValue(environmentThreadDetails.queueWorkflowAtom(ref));
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun, { reportFailure: false });
  const lastAttempt = useRef<CommandId | null>(null);
  const move =
    canOperate && status === "live" && workflow?.activeRun && !workflow.isHeld
      ? nextDotQueueMove(workflow.queuedRuns)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize Pip's priority with the server's live, reorderable queue.
  useEffect(() => {
    if (!move || lastAttempt.current === move.commandId) return;
    lastAttempt.current = move.commandId;
    void reorder({ environmentId, input: { threadId, ...move } }).then((result) => {
      if (result._tag === "Failure") {
        // The target may already have started. Never retry the send or resume a held queue.
        console.warn("[pip] Could not prioritize queued message", result.cause);
      }
    });
  }, [environmentId, threadId, move, reorder]);
  return null;
}

function DotReader(props: {
  readonly dot: DotIdentity;
  readonly completedAt: number;
  readonly latestRunId: string;
}) {
  const { jobs } = useDot();
  const feed = useDotFeed(props.dot, jobs);
  const status = useThreadStatus(scopeThreadRef(props.dot.environmentId, props.dot.threadId));
  const onDotPage = useLocation({ select: (location) => location.pathname === DOT_PATH });
  const navigate = useNavigate();
  // A cached detail can say "live" before it has the run the shell just finished, so wait for it.
  const ready =
    status === "live" &&
    feed !== null &&
    feed.some((entry) => entry.runId === props.latestRunId && !entry.working);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hands finished runs to the persisted report log and the OS notifier, both outside React.
  useEffect(() => {
    if (!ready) return;
    const { handledAt, record } = useDotStore.getState();
    const fresh = feed.filter(
      (entry) => !entry.working && entry.completedAt !== null && entry.completedAt > handledAt,
    );
    record(fresh.map(toReport), props.completedAt);
    if (onDotPage && document.visibilityState === "visible" && document.hasFocus()) return;
    // A ping always reaches me; an answer to something I asked does too, once I've left the chat.
    const pings = fresh.filter(
      (entry) =>
        entry.reply?.level === "ping" ||
        ((entry.trigger.kind === "you" || entry.steered.length > 0) &&
          !entry.failed &&
          (entry.reply !== null || entry.renders.length > 0)),
    );
    if (pings.length === 0) return;
    notifyPings(props.dot, pings, () => void navigate({ to: DOT_PATH }));
  }, [ready, feed, props.completedAt, props.dot, onDotPage, navigate]);
  return null;
}

function renderTitle(entry: DotFeedEntry) {
  const html = entry.renders.find((render) => "htmlRender" in render);
  if (html) return html.htmlRender.title;
  if (entry.renders.length && (entry.trigger.kind === "you" || entry.steered.length))
    return "Buildkite";
  return undefined;
}

function toReport(entry: DotFeedEntry): DotReport {
  const title =
    entry.trigger.kind === "job"
      ? entry.trigger.title
      : entry.trigger.kind === "hatch"
        ? "Hello"
        : entry.trigger.kind === "setup"
          ? "Setup"
          : entry.trigger.kind === "session"
            ? "Session update"
            : entry.trigger.kind === "system"
              ? "System update"
              : "Reply";
  const rendered = renderTitle(entry);
  return {
    runId: entry.runId,
    level:
      entry.trigger.kind === "setup" &&
      entry.reply?.level !== "fyi" &&
      entry.reply?.level !== "ping"
        ? "quiet"
        : (entry.reply?.level ?? (entry.failed || rendered ? "fyi" : "quiet")),
    headline:
      entry.reply?.headline || rendered || (entry.failed ? `Couldn't finish: ${title}` : title),
    at: entry.completedAt ?? entry.at,
  };
}

function notifyPings(dot: DotIdentity, pings: ReadonlyArray<DotFeedEntry>, open: () => void) {
  const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
  const first = pings[0]!;
  const text = first.reply?.lead || first.reply?.headline || renderTitle(first) || "Rendered view";
  const headline = notificationText(text);
  const title = pings.length > 1 ? `${dot.name} sent ${pings.length} messages` : dot.name;
  if (hasNotificationSound(notificationMode)) {
    void playNotificationSound("input", () =>
      hasNotificationSound(getClientSettings().notificationMode),
    );
  }
  if (document.visibilityState === "visible" && document.hasFocus()) {
    if (!inAppNotificationsEnabled) return;
    const toastId = toastManager.add({
      type: "info",
      title,
      // The chat's own chips: sessions, PRs and Linear issues with their title and status.
      description: isForkFeatureOn("pipNotificationChips") ? (
        <ReferenceThreadContext
          value={{ environmentId: dot.environmentId, threadId: dot.threadId }}
        >
          <DotText text={text} />
        </ReferenceThreadContext>
      ) : (
        headline
      ),
      data: {
        hideCopyButton: true,
        leadingIcon: <DotAvatar hue={dot.hue} mood="needsYou" size={18} />,
      },
      actionProps: {
        children: "Open",
        onClick: () => {
          toastManager.close(toastId);
          open();
        },
      },
    });
    return;
  }
  if (
    !hasDesktopNotifications(notificationMode) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return;
  }
  try {
    const notification = new Notification(title, { body: headline, tag: "t3-dot", silent: true });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      open();
    });
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
  }
}
