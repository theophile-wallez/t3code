import { describe, expect, it } from "vite-plus/test";

import { BOARD_CACHE_KEY, createBoardCache } from "./boardCache";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fetcher whose answers the test releases one at a time. */
function gatedFetcher() {
  const pending: Array<(response: Response) => void> = [];
  const urls: Array<string> = [];
  return {
    urls,
    fetcher: (url: string) =>
      new Promise<Response>((resolve) => {
        urls.push(url);
        pending.push(resolve);
      }),
    answer: (response: Response) => pending.shift()!(response),
  };
}

describe("board cache", () => {
  it("hydrates the last good answers from storage before any request", () => {
    const storage = memoryStorage({
      [BOARD_CACHE_KEY]: JSON.stringify({
        version: 1,
        entries: { "board-prs": { url: "/prs", value: { n: 39 }, at: 1000 } },
      }),
    });
    const cache = createBoardCache({ storage, version: 1, fetcher: () => new Promise(() => {}) });
    expect(cache.get("board-prs")).toEqual({
      entry: { url: "/prs", value: { n: 39 }, at: 1000 },
      fetching: false,
      error: null,
      unavailable: false,
    });
  });

  it("keeps showing the stale answer while a refresh runs, then swaps it in place", async () => {
    let clock = 1000;
    const gate = gatedFetcher();
    const storage = memoryStorage();
    const cache = createBoardCache({ storage, fetcher: gate.fetcher, now: () => clock });
    const first = cache.revalidate("board-prs", "/prs");
    gate.answer(json({ n: 1 }));
    await first;

    clock = 10_000;
    const second = cache.revalidate("board-prs", "/prs");
    expect(cache.get("board-prs")).toMatchObject({ fetching: true, entry: { value: { n: 1 } } });
    gate.answer(json({ n: 2 }));
    await second;
    expect(cache.get("board-prs")).toMatchObject({
      fetching: false,
      entry: { value: { n: 2 }, at: 10_000 },
    });
    expect(JSON.parse(storage.data.get(BOARD_CACHE_KEY)!).entries["board-prs"].value).toEqual({
      n: 2,
    });
  });

  it("keeps the stale answer through a failed refresh and says why", async () => {
    let clock = 1000;
    const gate = gatedFetcher();
    const cache = createBoardCache({ storage: null, fetcher: gate.fetcher, now: () => clock });
    const first = cache.revalidate("board-prs", "/prs");
    gate.answer(json({ n: 1 }));
    await first;
    clock = 10_000;
    const second = cache.revalidate("board-prs", "/prs");
    gate.answer(json({ error: "gh failed" }, 502));
    await second;
    expect(cache.get("board-prs")).toMatchObject({
      error: "gh failed",
      entry: { value: { n: 1 } },
    });
  });

  it("drops a cache written under another schema version", () => {
    const storage = memoryStorage({
      [BOARD_CACHE_KEY]: JSON.stringify({
        version: 1,
        entries: { "board-prs": { url: "/prs", value: { old: true }, at: 1 } },
      }),
    });
    const cache = createBoardCache({ storage, version: 2, fetcher: () => new Promise(() => {}) });
    expect(cache.get("board-prs").entry).toBeNull();
    expect(storage.data.has(BOARD_CACHE_KEY)).toBe(false);
  });

  it("shares one request between a mount and a focus that coincide, unless forced", async () => {
    const gate = gatedFetcher();
    const cache = createBoardCache({ storage: null, fetcher: gate.fetcher, now: () => 1000 });
    const mount = cache.revalidate("board-prs", "/prs");
    const focus = cache.revalidate("board-prs", "/prs");
    expect(gate.urls).toEqual(["/prs"]);
    gate.answer(json({ n: 1 }));
    await Promise.all([mount, focus]);
    await cache.revalidate("board-prs", "/prs");
    expect(gate.urls).toEqual(["/prs"]);
    const forced = cache.revalidate("board-prs", "/prs", { force: true });
    expect(gate.urls).toEqual(["/prs", "/prs?refresh=1"]);
    gate.answer(json({ n: 2 }));
    await forced;
  });

  it("stores the shaped answer, so only what the board uses is kept", async () => {
    const gate = gatedFetcher();
    const cache = createBoardCache({ storage: null, fetcher: gate.fetcher });
    const read = cache.revalidate<{ posts: Record<string, number> }>(
      "slack-prs",
      "/slack?watch=a",
      { shape: (value) => ({ posts: { a: value.posts.a! } }) },
    );
    gate.answer(json({ posts: { a: 1, b: 2 } }));
    await read;
    expect(cache.get("slack-prs").entry?.value).toEqual({ posts: { a: 1 } });
  });
});
