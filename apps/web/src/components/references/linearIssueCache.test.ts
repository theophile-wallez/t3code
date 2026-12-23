import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createLinearIssueCache,
  FRESH_MS,
  parseSavedIssues,
  UNREACHABLE_RETRY_MS,
} from "../../../vite/linearIssueCache";
import { retrievedIssues } from "../../../vite/forkLinearIssues";

type Issue = { readonly title: string };
const isIssue = (value: unknown): value is Issue =>
  typeof (value as Issue | null)?.title === "string";

function setup(answer: (ids: ReadonlyArray<string>) => Promise<ReadonlyMap<string, Issue>>) {
  let clock = 1_000_000;
  const calls: Array<ReadonlyArray<string>> = [];
  const retrieve = vi.fn(async (ids: ReadonlyArray<string>) => {
    calls.push(ids);
    return answer(ids);
  });
  const make = (known: ReturnType<typeof parseSavedIssues<Issue>> = []) =>
    createLinearIssueCache<Issue>({
      retrieve,
      unreachableReason: (error) => `unreachable: ${String(error)}`,
      known,
      now: () => clock,
    });
  return {
    calls,
    make,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const titled = (ids: ReadonlyArray<string>) =>
  Promise.resolve(new Map(ids.map((id) => [id, { title: `${id} v1` }])));

/** Lets the 15 ms gathering window close and the reads it started settle. */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(20);
};

describe("createLinearIssueCache", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks Linear once for one message's chips, at most 10 keys per call", async () => {
    const { calls, make } = setup(titled);
    const cache = make();
    const ids = Array.from({ length: 12 }, (_, index) => `IAM-${6139 + index}`);
    const answers = Promise.all(ids.map((id) => cache.read([id])));
    await settle();

    expect((await answers).map((answer) => answer.issues)).toEqual(
      ids.map((id) => ({ [id]: { title: `${id} v1` } })),
    );
    expect(calls.map((batch) => batch.length)).toEqual([10, 2]);

    // Rendering the same chips again doesn't reach Linear.
    await Promise.all(ids.map((id) => cache.read([id])));
    expect(calls).toHaveLength(2);
  });

  it("answers a stale key at once with the last value and refreshes it behind", async () => {
    let version = 1;
    const { calls, make, advance } = setup((ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, { title: `${id} v${version}` }]))),
    );
    const cache = make();
    const first = cache.read(["IAM-1"]);
    await settle();
    await first;

    version = 2;
    advance(FRESH_MS);
    expect(await cache.read(["IAM-1"])).toEqual({ issues: { "IAM-1": { title: "IAM-1 v1" } } });
    await settle();
    expect(calls).toHaveLength(2);
    expect(await cache.read(["IAM-1"])).toEqual({ issues: { "IAM-1": { title: "IAM-1 v2" } } });
  });

  it("keeps the last good issue when Linear fails, and tries again soon", async () => {
    let down = false;
    const { calls, make, advance } = setup((ids) =>
      down ? Promise.reject(new Error("502")) : titled(ids),
    );
    const cache = make();
    const first = cache.read(["IAM-1"]);
    await settle();
    await first;

    down = true;
    advance(FRESH_MS);
    void cache.read(["IAM-1"]);
    await settle();
    expect(await cache.read(["IAM-1"])).toEqual({ issues: { "IAM-1": { title: "IAM-1 v1" } } });
    expect(calls).toHaveLength(2);

    down = false;
    advance(UNREACHABLE_RETRY_MS);
    void cache.read(["IAM-1"]);
    await settle();
    expect(calls).toHaveLength(3);
  });

  it("says Linear is unreachable only for a key never read, and waits for the retry", async () => {
    let down = true;
    const { calls, make, advance } = setup((ids) =>
      down ? Promise.reject(new Error("502")) : titled(ids),
    );
    const cache = make();
    const first = cache.read(["IAM-1"]);
    await settle();
    expect(await first).toEqual({
      issues: {},
      unreachable: { "IAM-1": "unreachable: Error: 502" },
    });

    // Within the retry window the outage answers without another call.
    expect((await cache.read(["IAM-1"])).unreachable).toBeDefined();
    expect(calls).toHaveLength(1);

    down = false;
    advance(UNREACHABLE_RETRY_MS);
    const retried = cache.read(["IAM-1"]);
    await settle();
    expect(await retried).toEqual({ issues: { "IAM-1": { title: "IAM-1 v1" } } });
  });

  it("starts from what a previous dev server saved, without asking Linear", async () => {
    const { calls, make } = setup((ids) => titled(ids.filter((id) => id !== "IAM-404")));
    const before = make();
    const first = before.read(["IAM-1", "IAM-404"]);
    await settle();
    await first;
    const saved = JSON.parse(JSON.stringify({ issues: before.saved() }));

    const after = make(parseSavedIssues(saved, isIssue));
    expect(await after.read(["IAM-1", "IAM-404"])).toEqual({
      issues: { "IAM-1": { title: "IAM-1 v1" } },
    });
    expect(calls).toHaveLength(1);
  });

  it("drops saved entries it can't read", () => {
    expect(parseSavedIssues(null, isIssue)).toEqual([]);
    expect(
      parseSavedIssues(
        {
          issues: {
            good: { at: 1, outcome: { issue: { title: "ok" } } },
            gone: { at: 2, outcome: { missing: true } },
            noAt: { outcome: { issue: { title: "x" } } },
            badIssue: { at: 3, outcome: { issue: { name: "x" } } },
            outage: { at: 4, outcome: { unreachable: "down" } },
          },
        },
        isIssue,
      ).map(([id]) => id),
    ).toEqual(["good", "gone"]);
  });
});

describe("retrievedIssues", () => {
  it("matches a batch answer to its keys and lists keys Linear answered under another", () => {
    const { byKey, unmatched } = retrievedIssues(
      {
        entities: [
          { identifier: "IAM-1", title: "one" },
          { identifier: "IAM-3", title: "trashed", trashed: true },
          { identifier: "NEW-9", title: "moved from IAM-2" },
        ],
      },
      ["IAM-1", "IAM-2", "IAM-3"],
    );
    expect([...byKey.keys()]).toEqual(["IAM-1"]);
    expect(unmatched).toEqual(["IAM-2", "IAM-3"]);
  });
});
