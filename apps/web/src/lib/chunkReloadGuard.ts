// Deploys and desktop server swaps can invalidate lazy chunks; one reload fetches the fresh index.
// Keyed by build and kept across boots: a chunk loaded after boot can fail on every visit.
const CHUNK_RELOAD_GUARD_KEY = "t3code:chunk-load-reloaded";
// Native dynamic imports (e.g. Vite dev) do not emit vite:preloadError and can abort mid-graph
// during OS wake network churn. Retry with backoff across the churn window, reset on clean boot.
const BOOT_MODULE_RETRY_KEY = "t3code:boot-module-retry";
const BOOT_MODULE_RETRY_WINDOW_MS = 30_000;
export const BOOT_MODULE_RETRY_DELAYS_MS = [600, 1_200, 2_400, 4_000] as const;

export function reloadOnceForChunkLoadError(
  getStorage: () => Storage = () => window.sessionStorage,
  reload: () => void = () => window.location.reload(),
  build = import.meta.env.APP_VERSION,
): boolean {
  let alreadyReloaded: boolean;
  try {
    const storage = getStorage();
    alreadyReloaded = storage.getItem(CHUNK_RELOAD_GUARD_KEY) === build;
    if (!alreadyReloaded) storage.setItem(CHUNK_RELOAD_GUARD_KEY, build);
  } catch {
    // Without storage, the reload guard cannot prevent an infinite loop.
    return false;
  }
  if (alreadyReloaded) return false;
  reload();
  return true;
}

// Browsers cache a failed dynamic import per document, so only a reload can retry it.
const CHUNK_LOAD_ERROR_PREFIXES = [
  "Failed to fetch dynamically imported module", // Chromium
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // Safari
  "Unable to preload CSS for ", // Vite
];

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : undefined;
  return (
    message !== undefined && CHUNK_LOAD_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix))
  );
}

export const chunkLoadState = { reloadScheduled: false };

let pendingOptionalLoads = 0;
const optionalChunkErrors = new WeakSet<object>();
const requiredChunkLoadErrors = new WeakSet<object>();
const handledPreloadErrors = new WeakSet<object>();

function readBootModuleRetryCount(storage: Storage, now: number): number {
  const raw = storage.getItem(BOOT_MODULE_RETRY_KEY);
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { count?: unknown; updatedAt?: unknown };
    if (
      typeof parsed.count === "number" &&
      Number.isInteger(parsed.count) &&
      parsed.count > 0 &&
      typeof parsed.updatedAt === "number" &&
      Math.abs(now - parsed.updatedAt) < BOOT_MODULE_RETRY_WINDOW_MS
    ) {
      return parsed.count;
    }
  } catch {
    return 0;
  }
  return 0;
}

export function scheduleBootModuleReload(
  error: unknown,
  options: {
    getStorage?: () => Storage;
    reload?: () => void;
    schedule?: (callback: () => void, delayMs: number) => unknown;
    now?: () => number;
  } = {},
): boolean {
  if (!isChunkLoadError(error)) return false;
  if (typeof error === "object" && error !== null && handledPreloadErrors.has(error)) {
    return false;
  }
  if (
    typeof window !== "undefined" &&
    !(window as { desktopBridge?: unknown }).desktopBridge &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  ) {
    return false;
  }
  const getStorage = options.getStorage ?? (() => window.sessionStorage);
  const reload = options.reload ?? (() => window.location.reload());
  const schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const now = (options.now ?? Date.now)();

  let delayMs: number | undefined;
  try {
    const storage = getStorage();
    const count = readBootModuleRetryCount(storage, now);
    delayMs = BOOT_MODULE_RETRY_DELAYS_MS[count];
    if (delayMs === undefined) return false;
    storage.setItem(BOOT_MODULE_RETRY_KEY, JSON.stringify({ count: count + 1, updatedAt: now }));
  } catch {
    // Without storage, the retry guard cannot prevent an infinite loop.
    return false;
  }
  chunkLoadState.reloadScheduled = true;
  schedule(reload, delayMs);
  return true;
}

export function clearBootModuleRetry(
  getStorage: () => Storage = () => window.sessionStorage,
): void {
  try {
    getStorage().removeItem(BOOT_MODULE_RETRY_KEY);
  } catch {
    // Ignore missing or restricted sessionStorage.
  }
}

/** Lets callers with a fallback handle a missing chunk without reloading the app. */
export async function loadOptionalChunk<T>(load: () => Promise<T>): Promise<T> {
  pendingOptionalLoads += 1;
  try {
    return await load();
  } catch (error) {
    if (typeof error === "object" && error !== null) optionalChunkErrors.add(error);
    throw error;
  } finally {
    pendingOptionalLoads -= 1;
  }
}

export function preloadChunk(load: () => Promise<unknown>): void {
  void loadOptionalChunk(load).catch(() => {});
}

/**
 * Marks errors from a user-initiated lazy chunk load as required so a concurrent
 * speculative preload of the same chunk cannot suppress the one-shot reload.
 */
export function trackRequiredChunkLoad<T>(load: () => Promise<T>): Promise<T> {
  let promise: Promise<T>;
  try {
    promise = load();
  } catch (error) {
    if (typeof error === "object" && error !== null) requiredChunkLoadErrors.add(error);
    throw error;
  }
  return promise.catch((error: unknown) => {
    if (typeof error === "object" && error !== null) requiredChunkLoadErrors.add(error);
    throw error;
  });
}

function scheduleChunkReload(): boolean {
  if (!reloadOnceForChunkLoadError()) return false;
  chunkLoadState.reloadScheduled = true;
  return true;
}

// Registered from the entry before main loads, so main-chunk and route-chunk failures share one decision.
export function handleChunkLoadErrors() {
  window.addEventListener("vite:preloadError", (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (typeof payload === "object" && payload !== null) {
      handledPreloadErrors.add(payload);
    }
    if (pendingOptionalLoads > 0 && typeof payload === "object" && payload !== null) {
      // Wait for the microtask checkpoint so the rejecting import's catch handler
      // can tag `payload` before deciding whether the failed chunk was optional.
      setTimeout(() => {
        if (optionalChunkErrors.has(payload) && !requiredChunkLoadErrors.has(payload)) return;
        scheduleChunkReload();
      }, 0);
      return;
    }
    if (scheduleChunkReload()) event.preventDefault();
  });
}
