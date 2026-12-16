import type { RunId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useEffect, useRef } from "react";

import { useQuietThreadShells } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { isForkFeatureOn, useForkFeature } from "./forkFeatureStore";
import {
  planProviderErrorRetry,
  providerErrorRetryIds,
  providerErrorRetryText,
  providerErrorRetryThreadState,
  retryableFailedRunId,
  type ProviderErrorRetryChain,
} from "./providerErrorAutoRetry.logic";

/** Fork-only: sends a short continue turn when a thread fails on a transient gateway error. */
export function ProviderErrorAutoRetry() {
  return useForkFeature("chatProviderErrorAutoRetry") ? <ProviderErrorAutoRetryRunner /> : null;
}

const threadKey = (shell: EnvironmentThreadShell) => `${shell.environmentId}\u0000${shell.id}`;

function ProviderErrorAutoRetryRunner() {
  const shells = useQuietThreadShells();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const chains = useRef(new Map<string, ProviderErrorRetryChain>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const latestShells = useRef(new Map<string, EnvironmentThreadShell>());
  const startTurnRef = useRef(startTurn);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules retry timers from live thread shells
  useEffect(() => {
    startTurnRef.current = startTurn;
    const byKey = new Map<string, EnvironmentThreadShell>();
    const nowMs = Date.now();
    for (const shell of shells) {
      const key = threadKey(shell);
      byKey.set(key, shell);
      if (shell.latestRun?.status !== "failed") continue;
      const plan = planProviderErrorRetry(
        providerErrorRetryThreadState(shell.source),
        chains.current.get(key),
        nowMs,
      );
      if (plan.kind === "none") continue;
      chains.current.set(key, plan.chain);
      if (plan.kind === "exhausted") continue;
      const fire = async (failedRunId: RunId, attempt: number) => {
        timers.current.delete(key);
        const current = latestShells.current.get(key);
        if (
          !current ||
          !isForkFeatureOn("chatProviderErrorAutoRetry") ||
          retryableFailedRunId(providerErrorRetryThreadState(current.source)) !== failedRunId
        ) {
          return;
        }
        const ids = providerErrorRetryIds(failedRunId);
        const result = await startTurnRef.current({
          environmentId: current.environmentId,
          input: {
            threadId: current.id,
            commandId: ids.commandId,
            message: {
              messageId: ids.messageId,
              role: "user",
              text: providerErrorRetryText(attempt),
              attachments: [],
            },
            runtimeMode: current.runtimeMode,
            interactionMode: current.interactionMode,
            dispatchMode: "start",
          },
        });
        if (result._tag === "Failure") {
          console.warn("[fork] provider error retry was not sent", current.id, result.cause);
        }
      };
      clearTimeout(timers.current.get(key));
      timers.current.set(
        key,
        setTimeout(() => void fire(plan.failedRunId, plan.attempt), plan.delayMs),
      );
    }
    latestShells.current = byKey;
  }, [shells, startTurn]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending retry timers when switched off
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return null;
}
