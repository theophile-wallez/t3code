import { describe, expect, it, vi } from "vite-plus/test";

import {
  BOOT_MODULE_RETRY_DELAYS_MS,
  chunkLoadState,
  clearBootModuleRetry,
  handleChunkLoadErrors,
  isChunkLoadError,
  loadOptionalChunk,
  preloadChunk,
  reloadOnceForChunkLoadError,
  scheduleBootModuleReload,
  trackRequiredChunkLoad,
} from "./chunkReloadGuard";

function createStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

describe("reloadOnceForChunkLoadError", () => {
  it("reloads on the first failure and lets the second one surface", () => {
    const storage = createStorageStub();
    const reload = vi.fn();

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("isChunkLoadError", () => {
  it.each([
    ["Failed to fetch dynamically imported module: t3code://app/assets/a.js", true],
    ["Unable to preload CSS for /assets/route.css", true],
    ["Cannot read properties of undefined", false],
  ])("%s", (message, expected) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(expected);
  });
});

describe("preloadChunk and trackRequiredChunkLoad", () => {
  function stubWindowWithGuard() {
    const storage = createStorageStub();
    const reload = vi.fn();
    const page = Object.assign(new EventTarget(), {
      sessionStorage: storage,
      location: { reload },
    });
    vi.stubGlobal("window", page);
    chunkLoadState.reloadScheduled = false;
    handleChunkLoadErrors();
    return { page, reload };
  }

  function dispatchPreloadError(page: EventTarget, payload: Error) {
    const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload });
    page.dispatchEvent(event);
    return event;
  }

  it("leaves a failed language switch to the caller without reloading the editor", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      const error = new TypeError("Failed to fetch dynamically imported module: fr.js");
      const catalog = loadOptionalChunk(async () => {
        dispatchPreloadError(page, error);
        throw error;
      });
      await expect(catalog).rejects.toBe(error);
      await vi.runAllTimersAsync();
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });

  it("suppresses vite:preloadError reload only for a failing speculative hover preload", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      const deferred = Promise.withResolvers<void>();
      preloadChunk(() => deferred.promise);

      const error = new TypeError("Failed to fetch dynamically imported module: hover.js");
      const preloadEvent = dispatchPreloadError(page, error);
      deferred.reject(error);
      await vi.runAllTimersAsync();

      expect(reload).not.toHaveBeenCalled();
      expect(preloadEvent.defaultPrevented).toBe(false);

      // Once the speculative preload finishes, a real chunk failure still reloads once.
      const realEvent = dispatchPreloadError(
        page,
        new TypeError("Failed to fetch dynamically imported module: real.js"),
      );
      expect(reload).toHaveBeenCalledTimes(1);
      expect(realEvent.defaultPrevented).toBe(true);
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });

  it("still reloads for an unrelated untracked import failing while a speculative preload is pending", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      const speculative = Promise.withResolvers<void>();
      preloadChunk(() => speculative.promise);

      const unrelatedError = new TypeError("Failed to fetch dynamically imported module: diff.js");
      dispatchPreloadError(page, unrelatedError);
      await vi.runAllTimersAsync();

      expect(reload).toHaveBeenCalledTimes(1);
      speculative.resolve();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });

  it("still reloads when a required load rejects with the same error as a speculative preload", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      const shared = Promise.withResolvers<void>();
      preloadChunk(() => shared.promise);
      const requiredPromise = trackRequiredChunkLoad(() => shared.promise).catch(() => {});

      const sharedError = new TypeError("Failed to fetch dynamically imported module: shared.js");
      dispatchPreloadError(page, sharedError);
      shared.reject(sharedError);
      await requiredPromise;
      await vi.runAllTimersAsync();

      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });
});

describe("scheduleBootModuleReload and clearBootModuleRetry", () => {
  const chunkError = () =>
    new TypeError("Failed to fetch dynamically imported module: t3code://app/src/main.tsx");

  it("backs off across retries, stops once exhausted, and resets on clean boot or window expiry", () => {
    const storage = createStorageStub();
    const scheduled: Array<number> = [];
    const reload = vi.fn();
    let now = 1_000;
    const run = (error: unknown = chunkError()) => {
      chunkLoadState.reloadScheduled = false;
      return scheduleBootModuleReload(error, {
        getStorage: () => storage,
        reload,
        schedule: (cb, delayMs) => {
          scheduled.push(delayMs);
          cb();
        },
        now: () => now,
      });
    };

    try {
      for (const expectedDelay of BOOT_MODULE_RETRY_DELAYS_MS) {
        expect(run()).toBe(true);
        expect(chunkLoadState.reloadScheduled).toBe(true);
        expect(scheduled.at(-1)).toBe(expectedDelay);
        now += expectedDelay;
      }
      expect(run()).toBe(false);
      expect(chunkLoadState.reloadScheduled).toBe(false);

      // Clearing after a clean boot restores the full retry budget for future wakes.
      clearBootModuleRetry(() => storage);
      expect(run()).toBe(true);
      expect(scheduled.at(-1)).toBe(BOOT_MODULE_RETRY_DELAYS_MS[0]);

      // Expiry after the retry window also resets a stale counter.
      now += 60_000;
      expect(run()).toBe(true);
      expect(scheduled.at(-1)).toBe(BOOT_MODULE_RETRY_DELAYS_MS[0]);
    } finally {
      chunkLoadState.reloadScheduled = false;
    }
  });

  it("skips non-chunk errors and offline non-desktop browsers, but retries on desktop while offline", () => {
    const storage = createStorageStub();
    const schedule = vi.fn();
    try {
      chunkLoadState.reloadScheduled = false;
      expect(
        scheduleBootModuleReload(new Error("boom"), { getStorage: () => storage, schedule }),
      ).toBe(false);

      vi.stubGlobal("navigator", { onLine: false });
      vi.stubGlobal("window", { sessionStorage: storage, location: { reload: vi.fn() } });
      expect(scheduleBootModuleReload(chunkError(), { getStorage: () => storage, schedule })).toBe(
        false,
      );

      vi.stubGlobal("window", {
        desktopBridge: {},
        sessionStorage: storage,
        location: { reload: vi.fn() },
      });
      expect(scheduleBootModuleReload(chunkError(), { getStorage: () => storage, schedule })).toBe(
        true,
      );
      expect(schedule).toHaveBeenCalledTimes(1);
    } finally {
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });
});
