// Fork-only: retries a turn that failed on a known transient gateway error.
import {
  CommandId,
  MessageId,
  type OrchestrationV2ThreadShell,
  type RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const PROVIDER_ERROR_RETRY_MAX_ATTEMPTS = 3;
const PROVIDER_ERROR_RETRY_BASE_DELAY_MS = 2_000;
// Failures older than this were seen on page load, not as they happened: leave them alone.
const RECENT_FAILURE_WINDOW_MS = 5 * 60_000;
// A failed run requested this soon after the previous retried failure is that retry's run.
const RETRY_CHAIN_GAP_MS = 60_000;

const REASONING_EFFORT_REJECTED = /Unsupported parameter[^\n]*\breasoning\.effort\b/i;
const LITELLM = /litellm/i;

/** The HTTP status a provider failure carries, from its `api_error_NNN` code or its message. */
function failureHttpStatus(message: string, code: string | null): number | null {
  const raw =
    code?.match(/^api_error_(\d{3})$/)?.[1] ?? message.match(/API Error:\s*(\d{3})\b/)?.[1];
  return raw === undefined ? null : Number(raw);
}

/**
 * Only gateway errors that a second attempt can clear: the intermittent `reasoning.effort`
 * rejection, and LiteLLM rate limits and server errors. Every other 4xx stays failed.
 */
export function isTransientProviderError(message: string | null, code: string | null): boolean {
  if (!message) return false;
  const status = failureHttpStatus(message, code);
  if (REASONING_EFFORT_REJECTED.test(message)) return status === null || status === 400;
  if (!LITELLM.test(message)) return false;
  return status === 429 || (status !== null && status >= 500 && status <= 599);
}

export interface ProviderErrorRetryThreadState {
  readonly status: OrchestrationV2ThreadShell["status"];
  readonly latestRunId: RunId | null;
  readonly activeRunId: RunId | null;
  readonly latestRunStopRequested: boolean;
  readonly latestRunRequestedAtMs: number | null;
  readonly latestRunCompletedAtMs: number | null;
  readonly lastError: string | null;
  readonly lastErrorClass: OrchestrationV2ThreadShell["lastErrorClass"] | null;
  readonly lastErrorCode: string | null;
  readonly hasPendingRuntimeRequest: boolean;
  readonly closed: boolean;
}

const epochMillis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

export function providerErrorRetryThreadState(
  shell: OrchestrationV2ThreadShell,
): ProviderErrorRetryThreadState {
  return {
    status: shell.status,
    latestRunId: shell.latestRunId,
    activeRunId: shell.activeRunId,
    latestRunStopRequested: shell.latestRunStopRequested ?? false,
    latestRunRequestedAtMs: epochMillis(shell.latestRunRequestedAt),
    latestRunCompletedAtMs: epochMillis(shell.latestRunCompletedAt),
    lastError: shell.lastError ?? null,
    lastErrorClass: shell.lastErrorClass ?? null,
    lastErrorCode: shell.lastErrorCode ?? null,
    hasPendingRuntimeRequest: shell.pendingRuntimeRequest !== null,
    closed: shell.archivedAt !== null || shell.deletedAt !== null,
  };
}

/** The thread's latest run failed on a transient gateway error and nothing has happened since. */
export function retryableFailedRunId(state: ProviderErrorRetryThreadState): RunId | null {
  if (
    state.status !== "failed" ||
    state.latestRunId === null ||
    state.activeRunId !== null ||
    state.latestRunStopRequested ||
    state.hasPendingRuntimeRequest ||
    state.closed ||
    state.latestRunCompletedAtMs === null ||
    (state.lastErrorClass !== "provider_error" &&
      state.lastErrorClass !== "transport_error" &&
      state.lastErrorClass !== "unknown") ||
    !isTransientProviderError(state.lastError, state.lastErrorCode)
  ) {
    return null;
  }
  return state.latestRunId;
}

export function providerErrorRetryDelayMs(attempt: number): number {
  return PROVIDER_ERROR_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
}

/** What this client did about the latest failure it saw on a thread. */
export interface ProviderErrorRetryChain {
  /** Retries sent for this run of consecutive failures, capped at the max. */
  readonly attempts: number;
  readonly lastFailedRunId: RunId;
  readonly lastFailedCompletedAtMs: number;
}

export type ProviderErrorRetryPlan =
  | { readonly kind: "none" }
  | { readonly kind: "exhausted"; readonly chain: ProviderErrorRetryChain }
  | {
      readonly kind: "retry";
      readonly failedRunId: RunId;
      readonly attempt: number;
      readonly delayMs: number;
      readonly chain: ProviderErrorRetryChain;
    };

export function planProviderErrorRetry(
  state: ProviderErrorRetryThreadState,
  chain: ProviderErrorRetryChain | undefined,
  nowMs: number,
): ProviderErrorRetryPlan {
  const failedRunId = retryableFailedRunId(state);
  const completedAtMs = state.latestRunCompletedAtMs;
  if (failedRunId === null || completedAtMs === null) return { kind: "none" };
  if (chain?.lastFailedRunId === failedRunId) return { kind: "none" };
  if (nowMs - completedAtMs > RECENT_FAILURE_WINDOW_MS) return { kind: "none" };
  const requestedAtMs = state.latestRunRequestedAtMs;
  const continuesChain =
    chain !== undefined &&
    requestedAtMs !== null &&
    requestedAtMs >= chain.lastFailedCompletedAtMs &&
    requestedAtMs - chain.lastFailedCompletedAtMs <=
      providerErrorRetryDelayMs(chain.attempts) + RETRY_CHAIN_GAP_MS;
  const attempt = (continuesChain ? chain.attempts : 0) + 1;
  if (attempt > PROVIDER_ERROR_RETRY_MAX_ATTEMPTS) {
    return {
      kind: "exhausted",
      chain: {
        attempts: PROVIDER_ERROR_RETRY_MAX_ATTEMPTS,
        lastFailedRunId: failedRunId,
        lastFailedCompletedAtMs: completedAtMs,
      },
    };
  }
  return {
    kind: "retry",
    failedRunId,
    attempt,
    delayMs: providerErrorRetryDelayMs(attempt),
    chain: {
      attempts: attempt,
      lastFailedRunId: failedRunId,
      lastFailedCompletedAtMs: completedAtMs,
    },
  };
}

export function providerErrorRetryText(attempt: number): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the agent, which reads English; it doubles as the visible note
  return `Retrying after provider error (${attempt}/${PROVIDER_ERROR_RETRY_MAX_ATTEMPTS}). Continue where you left off.`;
}

/** Keyed on the failed run: the server keeps one receipt per command id, so every open client sends one retry. */
export function providerErrorRetryIds(failedRunId: RunId) {
  return {
    commandId: CommandId.make(`fork-provider-error-retry:${failedRunId}`),
    messageId: MessageId.make(`fork-provider-error-retry:${failedRunId}`),
  };
}
