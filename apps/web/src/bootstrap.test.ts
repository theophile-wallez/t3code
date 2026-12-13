import { describe, expect, it, vi } from "vite-plus/test";

import { BOOT_MODULE_RETRY_DELAYS_MS } from "./lib/chunkReloadGuard";

const mocks = vi.hoisted(() => ({
  showBootError: vi.fn().mockName("showBootError"),
}));

vi.mock("./lib/bootError", () => ({ showBootError: mocks.showBootError }));

type MainMode = "preload-error" | "native-chunk-error" | "runtime-error" | "ok";

function createStorageStub(initial: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(initial));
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

async function bootWithMode(
  storage: Storage,
  mode: MainMode = "preload-error",
  options: {
    extraWindowProps?: Record<string, unknown>;
    afterBoot?: (result: {
      reload: ReturnType<typeof vi.fn>;
      showBootError: ReturnType<typeof vi.fn>;
    }) => Promise<void> | void;
  } = {},
) {
  vi.resetModules();
  mocks.showBootError.mockClear();
  vi.doMock("./main", () => {
    if (mode === "ok") {
      return { startup: Promise.resolve() };
    }
    if (mode === "runtime-error") {
      return { startup: Promise.reject(new Error("unexpected startup failure")) };
    }
    const error = new TypeError("Failed to fetch dynamically imported module: /assets/main.js");
    if (mode === "preload-error") {
      const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
        payload: error,
      });
      window.dispatchEvent(event);
    }
    return { startup: Promise.reject(error) };
  });
  const reload = vi.fn().mockName("location.reload");
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      sessionStorage: storage,
      location: { reload },
      ...options.extraWindowProps,
    }),
  );
  try {
    const { boot } = await import("./bootstrap");
    await boot;
    const result = { reload, showBootError: mocks.showBootError };
    await options.afterBoot?.(result);
    return result;
  } finally {
    vi.doUnmock("./main");
    vi.unstubAllGlobals();
  }
}

describe("bootstrap", () => {
  it("reloads once instead of showing the boot error when the main chunk fails to load", async () => {
    const { reload, showBootError } = await bootWithMode(createStorageStub());

    expect(reload).toHaveBeenCalledTimes(1);
    expect(showBootError).not.toHaveBeenCalled();
  });

  it("shows the boot error when the main chunk fails again after the reload", async () => {
    const { reload, showBootError } = await bootWithMode(
      createStorageStub({ "t3code:chunk-load-reloaded": import.meta.env.APP_VERSION }),
    );

    expect(reload).not.toHaveBeenCalled();
    expect(showBootError).toHaveBeenCalledTimes(1);
  });

  it("retries native module fetch failures with backoff and resets after a clean boot", async () => {
    vi.useFakeTimers();
    try {
      const storage = createStorageStub();
      // Wake #1: two transient wake fetch failures before the third attempt boots cleanly.
      await bootWithMode(storage, "native-chunk-error", {
        extraWindowProps: { desktopBridge: {} },
        afterBoot: async ({ reload, showBootError }) => {
          expect(showBootError).not.toHaveBeenCalled();
          expect(reload).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(BOOT_MODULE_RETRY_DELAYS_MS[0]);
          expect(reload).toHaveBeenCalledTimes(1);
        },
      });

      await bootWithMode(storage, "native-chunk-error", {
        extraWindowProps: { desktopBridge: {} },
        afterBoot: async ({ reload, showBootError }) => {
          expect(showBootError).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(BOOT_MODULE_RETRY_DELAYS_MS[1]);
          expect(reload).toHaveBeenCalledTimes(1);
        },
      });

      const recovered = await bootWithMode(storage, "ok", {
        extraWindowProps: { desktopBridge: {} },
      });
      expect(recovered.showBootError).not.toHaveBeenCalled();
      expect(recovered.reload).not.toHaveBeenCalled();

      // Wake #2 in the same persistent window gets a fresh retry budget.
      await bootWithMode(storage, "native-chunk-error", {
        extraWindowProps: { desktopBridge: {} },
        afterBoot: async ({ reload, showBootError }) => {
          expect(showBootError).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(BOOT_MODULE_RETRY_DELAYS_MS[0]);
          expect(reload).toHaveBeenCalledTimes(1);
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the boot error after exhausting native module reload retries", async () => {
    vi.useFakeTimers();
    try {
      const storage = createStorageStub();
      for (const delay of BOOT_MODULE_RETRY_DELAYS_MS) {
        await bootWithMode(storage, "native-chunk-error", {
          extraWindowProps: { desktopBridge: {} },
          afterBoot: async ({ reload, showBootError }) => {
            expect(showBootError).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(delay);
            expect(reload).toHaveBeenCalledTimes(1);
          },
        });
      }

      const finalAttempt = await bootWithMode(storage, "native-chunk-error", {
        extraWindowProps: { desktopBridge: {} },
      });
      expect(finalAttempt.reload).not.toHaveBeenCalled();
      expect(finalAttempt.showBootError).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the boot error immediately for non-chunk startup errors", async () => {
    const { reload, showBootError } = await bootWithMode(createStorageStub(), "runtime-error");

    expect(reload).not.toHaveBeenCalled();
    expect(showBootError).toHaveBeenCalledTimes(1);
  });
});
