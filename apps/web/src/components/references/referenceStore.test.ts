import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type * as Store from "./referenceStore";
import type { StoreOptions } from "./referenceStore";

const URL_ = "/__fork/linear-issues.json?ids=IAM-6139";
const GOOD = { issues: { "IAM-6139": { title: "User Management", status: "Backlog" } } };
const OUTAGE = { issues: {}, unreachable: { "IAM-6139": "Linear is unreachable" } };
const KEEP: StoreOptions = {
  delay: () => 5 * 60_000,
  keep: (value) => !(value && typeof value === "object" && "unreachable" in value),
};

let answers: Array<unknown> = [];
const fetches = vi.fn(async () => Response.json(answers.shift()));
const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  clear: () => storage.clear(),
};

/** A fresh copy of the store, as a page load gets. */
const pageLoad = async () => {
  vi.resetModules();
  return import("./referenceStore");
};

/** Subscribes until the next answer lands. */
async function nextAnswer(store: typeof Store, options: StoreOptions, url = URL_) {
  const answered = Promise.withResolvers<void>();
  const stop = store.subscribeReference(url, options, answered.resolve);
  await answered.promise;
  stop();
}

beforeEach(() => {
  localStorage.clear();
  answers = [];
  fetches.mockClear();
  vi.stubGlobal("fetch", fetches);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("window", { localStorage, setTimeout, clearTimeout });
  vi.stubGlobal("document", { visibilityState: "visible" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("shows a kept answer at once after a reload, without asking again while fresh", async () => {
  answers = [GOOD];
  await nextAnswer(await pageLoad(), KEEP);
  await vi.advanceTimersByTimeAsync(1_000);

  const reloaded = await pageLoad();
  expect(reloaded.referenceSnapshot(URL_)).toEqual({ value: GOOD, loaded: true });
  const stop = reloaded.subscribeReference(URL_, KEEP, () => {});
  stop();
  expect(fetches).toHaveBeenCalledTimes(1);
});

it("refreshes a stale kept answer behind it and never replaces it with an outage", async () => {
  answers = [GOOD];
  await nextAnswer(await pageLoad(), KEEP);
  await vi.advanceTimersByTimeAsync(1_000);

  const stale = { ...KEEP, delay: () => 0 };
  const reloaded = await pageLoad();
  answers = [OUTAGE];
  await nextAnswer(reloaded, stale);
  expect(fetches).toHaveBeenCalledTimes(2);
  expect(reloaded.referenceSnapshot(URL_)?.value).toEqual(GOOD);
});

it("saves nothing for a URL that doesn't keep its answers", async () => {
  const PR = "/__fork/dot-pr.json?repo=a/b&number=1";
  answers = [{ state: "OPEN" }];
  await nextAnswer(await pageLoad(), { delay: () => 60_000 }, PR);
  await vi.advanceTimersByTimeAsync(1_000);

  expect((await pageLoad()).referenceSnapshot(PR)).toBeUndefined();
});
