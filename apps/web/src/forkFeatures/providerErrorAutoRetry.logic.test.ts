import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isTransientProviderError,
  planProviderErrorRetry,
  type ProviderErrorRetryChain,
  type ProviderErrorRetryThreadState,
} from "./providerErrorAutoRetry.logic";

const EFFORT_400 =
  "API Error: 400 litellm.BadRequestError: AzureException BadRequestError - Unsupported parameter: 'reasoning.effort' is not supported with this model.\n\nLiteLLM: model group 'azure_ai/example-model' failed with the error above. No fallback was attempted.";

const runA = RunId.make("run:a");
const runB = RunId.make("run:b");

function failed(overrides: Partial<ProviderErrorRetryThreadState> = {}) {
  return {
    status: "failed",
    latestRunId: runA,
    activeRunId: null,
    latestRunStopRequested: false,
    latestRunRequestedAtMs: 1_000,
    latestRunCompletedAtMs: 10_000,
    lastError: EFFORT_400,
    lastErrorClass: "provider_error",
    lastErrorCode: "api_error_400",
    hasPendingRuntimeRequest: false,
    closed: false,
    ...overrides,
  } satisfies ProviderErrorRetryThreadState;
}

describe("isTransientProviderError", () => {
  it.each([
    [EFFORT_400, "api_error_400", true],
    ["API Error: 429 litellm.RateLimitError: rate limited", "api_error_429", true],
    ["API Error: 503 litellm.ServiceUnavailableError: upstream down", null, true],
    ["API Error: 400 litellm.BadRequestError: prompt is too long", "api_error_400", false],
    ["API Error: 401 litellm.AuthenticationError: bad key", "api_error_401", false],
    ["API Error: 500 Internal server error", "api_error_500", false],
    [null, null, false],
  ])("%s → %s", (message, code, expected) => {
    expect(isTransientProviderError(message, code)).toBe(expected);
  });
});

describe("planProviderErrorRetry", () => {
  it("backs off 2s, 4s, 8s across a chain of failures, then stops at the cap", () => {
    let chain: ProviderErrorRetryChain | undefined;
    const delays: Array<number> = [];
    let completedAtMs = 10_000;
    let state = failed();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const plan = planProviderErrorRetry(state, chain, completedAtMs + 100);
      if (plan.kind === "none") throw new Error("expected a plan");
      chain = plan.chain;
      if (plan.kind === "retry") delays.push(plan.delayMs);
      else expect(attempt).toBe(4);
      // The retry's own run starts after the backoff and fails again.
      const requestedAtMs = completedAtMs + (delays.at(-1) ?? 0);
      completedAtMs = requestedAtMs + 5_000;
      state = failed({
        latestRunId: RunId.make(`run:retry-${attempt}`),
        latestRunRequestedAtMs: requestedAtMs,
        latestRunCompletedAtMs: completedAtMs,
      });
    }
    expect(delays).toEqual([2_000, 4_000, 8_000]);
  });

  it("handles each failed run once", () => {
    const plan = planProviderErrorRetry(failed(), undefined, 10_100);
    expect(plan.kind).toBe("retry");
    if (plan.kind !== "retry") return;
    expect(planProviderErrorRetry(failed(), plan.chain, 12_100)).toEqual({ kind: "none" });
  });

  it("starts a new chain when the user sends the next failing turn much later", () => {
    const chain = { attempts: 3, lastFailedRunId: runA, lastFailedCompletedAtMs: 10_000 };
    const later = failed({
      latestRunId: runB,
      latestRunRequestedAtMs: 600_000,
      latestRunCompletedAtMs: 610_000,
    });
    expect(planProviderErrorRetry(later, chain, 610_100)).toMatchObject({
      kind: "retry",
      attempt: 1,
    });
  });

  it.each([
    ["a run the user stopped", failed({ latestRunStopRequested: true })],
    ["an interrupted run", failed({ status: "interrupted" })],
    ["a thread already running again", failed({ activeRunId: runB })],
    ["a thread waiting on an approval", failed({ hasPendingRuntimeRequest: true })],
    ["an archived thread", failed({ closed: true })],
    ["a usage limit", failed({ lastErrorClass: "usage_limit" })],
    [
      "another 400",
      failed({ lastError: "API Error: 400 litellm.BadRequestError: context window exceeded" }),
    ],
  ])("never retries %s", (_label, state) => {
    expect(planProviderErrorRetry(state, undefined, 10_100)).toEqual({ kind: "none" });
  });

  it("leaves failures it only sees long after they happened", () => {
    expect(planProviderErrorRetry(failed(), undefined, 10_000 + 10 * 60_000)).toEqual({
      kind: "none",
    });
  });
});
