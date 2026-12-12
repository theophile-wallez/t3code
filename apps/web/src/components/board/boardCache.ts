// Fork-only: stale-while-revalidate for the board's reads. The last good answer of each read
// lives in memory for the whole session and in localStorage across reloads, so opening the
// board shows it at once and refreshes it in place.

export const BOARD_CACHE_KEY = "t3code:fork:board-cache:v1";
/** Bump when a cached payload's shape changes; older caches are dropped, not misread. */
export const BOARD_CACHE_VERSION = 1;
/** Reads closer together than this share one request (mount, focus and poll can coincide). */
const DEDUPE_MS = 3_000;

export interface BoardCacheEntry<T = unknown> {
  readonly url: string;
  readonly value: T;
  /** Epoch ms of the answer. */
  readonly at: number;
}

export interface BoardResourceState<T = unknown> {
  /** The last good answer, possibly from an earlier session; kept through refreshes and errors. */
  readonly entry: BoardCacheEntry<T> | null;
  readonly fetching: boolean;
  readonly error: string | null;
  /** The route is missing: a build folder or the bundled frontend, not the dev server. */
  readonly unavailable: boolean;
}

type CacheStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Fetcher = (url: string) => Promise<Response>;

const EMPTY: BoardResourceState = { entry: null, fetching: false, error: null, unavailable: false };

export function createBoardCache(options: {
  readonly storage: CacheStorage | null;
  readonly fetcher?: Fetcher;
  readonly version?: number;
  readonly now?: () => number;
}) {
  const version = options.version ?? BOARD_CACHE_VERSION;
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? ((url: string) => fetch(url));
  const entries = new Map<string, BoardCacheEntry>(Object.entries(hydrate()));
  const states = new Map<string, BoardResourceState>();
  const listeners = new Set<() => void>();
  const inflight = new Map<string, Promise<void>>();
  const lastStart = new Map<string, number>();

  function hydrate(): Record<string, BoardCacheEntry> {
    if (!options.storage) return {};
    try {
      const raw = options.storage.getItem(BOARD_CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as {
        version?: number;
        entries?: Record<string, BoardCacheEntry>;
      };
      if (parsed.version !== version || !parsed.entries) {
        options.storage.removeItem(BOARD_CACHE_KEY);
        return {};
      }
      return parsed.entries;
    } catch {
      options.storage.removeItem(BOARD_CACHE_KEY);
      return {};
    }
  }

  function persist() {
    if (!options.storage) return;
    try {
      options.storage.setItem(
        BOARD_CACHE_KEY,
        JSON.stringify({ version, savedAt: now(), entries: Object.fromEntries(entries) }),
      );
    } catch {
      // Over quota or storage off: the in-memory cache still serves this session.
    }
  }

  function get<T>(resource: string): BoardResourceState<T> {
    let state = states.get(resource);
    if (!state) {
      const entry = entries.get(resource) ?? null;
      state = entry ? { ...EMPTY, entry } : EMPTY;
      states.set(resource, state);
    }
    return state as BoardResourceState<T>;
  }

  function set(resource: string, patch: Partial<BoardResourceState>) {
    states.set(resource, { ...get(resource), ...patch });
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /**
   * Reads `url` into `resource`, keeping the held answer on screen until the new one lands and
   * through failures. `force` skips the dedupe window and the route's own cache.
   */
  function revalidate<T>(
    resource: string,
    url: string,
    read: {
      readonly force?: boolean;
      readonly shape?: ((value: T, url: string) => T) | undefined;
    } = {},
  ): Promise<void> {
    const running = inflight.get(resource);
    if (running && !read.force) return running;
    const started = lastStart.get(`${resource} ${url}`);
    if (!read.force && started !== undefined && now() - started < DEDUPE_MS) {
      return Promise.resolve();
    }
    lastStart.set(`${resource} ${url}`, now());
    set(resource, { fetching: true });
    const target = read.force ? `${url}${url.includes("?") ? "&" : "?"}refresh=1` : url;
    const run = (async () => {
      try {
        const response = await fetcher(target);
        if (!(response.headers.get("content-type") ?? "").includes("json")) {
          set(resource, { fetching: false, unavailable: true });
          return;
        }
        const body = (await response.json()) as T & { error?: string };
        if (!response.ok) {
          set(resource, { fetching: false, error: body.error ?? `HTTP ${response.status}` });
          return;
        }
        const entry = { url, value: read.shape ? read.shape(body, url) : body, at: now() };
        entries.set(resource, entry);
        persist();
        set(resource, { entry, fetching: false, unavailable: false, error: body.error ?? null });
      } catch (error) {
        set(resource, {
          fetching: false,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        inflight.delete(resource);
      }
    })();
    inflight.set(resource, run);
    return run;
  }

  /** Stores a value the board derives itself (the threads it showed), without notifying. */
  function remember(resource: string, value: unknown) {
    entries.set(resource, { url: "", value, at: now() });
    persist();
  }

  return { get, subscribe, revalidate, remember };
}

export type BoardCache = ReturnType<typeof createBoardCache>;

export const boardCache = createBoardCache({
  storage: typeof window !== "undefined" ? window.localStorage : null,
});
