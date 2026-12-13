// oxlint-disable t3code/no-untranslated-copy -- Fork-only network store, English only.
import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";
import {
  resolvePipMessageAvatarMode,
  shouldShowPipMessageAvatars,
  type ForkNetworkStatus,
  type PipMessageAvatarMode,
} from "./forkNetwork.logic";
import { useForkFeature, useForkFeatureStore } from "./forkFeatureStore";

const NETWORK_POLL_MS = 60_000;

interface ForkNetworkState {
  readonly status: ForkNetworkStatus | null;
  /** Mirrored locally so Home-only mode never flashes avatars before the first network check resolves. */
  readonly homeOnly: boolean;
  readonly loaded: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly refresh: (options?: { readonly force?: boolean }) => Promise<ForkNetworkStatus | null>;
  readonly setHomeOnly: (homeOnly: boolean) => Promise<ForkNetworkStatus | null>;
  readonly setCurrentAsHome: () => Promise<ForkNetworkStatus | null>;
  readonly clearHome: () => Promise<ForkNetworkStatus | null>;
}

function isForkNetworkStatus(value: unknown): value is ForkNetworkStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.connected === "boolean" &&
    typeof record.isHome === "boolean" &&
    typeof record.homeConfigured === "boolean" &&
    typeof record.homeOnly === "boolean" &&
    (record.currentLabel === null || typeof record.currentLabel === "string") &&
    (record.homeLabel === null || typeof record.homeLabel === "string")
  );
}

let inFlightRefresh: Promise<ForkNetworkStatus | null> | null = null;
let refreshSeq = 0;

async function postNetwork(
  path: string,
  payload: Record<string, unknown>,
): Promise<{ readonly status?: ForkNetworkStatus; readonly error?: string }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-fork-action": "1" },
    body: JSON.stringify(payload),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    return { error: body.error ?? `Request failed (${response.status})` };
  }
  if (!isForkNetworkStatus(body)) {
    return { error: "Unexpected response from network endpoint" };
  }
  return { status: body };
}

export const useForkNetworkStore = create<ForkNetworkState>()(
  persist(
    (set) => ({
      status: null,
      homeOnly: false,
      loaded: false,
      busy: false,
      error: null,
      refresh: async (options) => {
        if (!options?.force && inFlightRefresh) return inFlightRefresh;
        const url = options?.force ? "/__fork/network.json?refresh=1" : "/__fork/network.json";
        const seq = ++refreshSeq;
        const work = (async () => {
          try {
            const response = await fetch(url);
            if (!response.ok || !response.headers.get("content-type")?.includes("json")) {
              set({ loaded: true });
              return null;
            }
            const data: unknown = await response.json();
            if (!isForkNetworkStatus(data)) {
              set({ loaded: true });
              return null;
            }
            set({ status: data, homeOnly: data.homeOnly, loaded: true, error: null });
            return data;
          } catch {
            set({ loaded: true });
            return null;
          } finally {
            if (refreshSeq === seq) inFlightRefresh = null;
          }
        })();
        if (!options?.force) inFlightRefresh = work;
        return work;
      },
      setHomeOnly: async (homeOnly) => {
        set({ homeOnly, error: null });
        try {
          const outcome = await postNetwork("/__fork/network.json", { homeOnly });
          if (outcome.status) {
            set({
              status: outcome.status,
              homeOnly: outcome.status.homeOnly,
              loaded: true,
              error: null,
            });
            return outcome.status;
          }
          if (outcome.error) set({ error: outcome.error });
          return null;
        } catch {
          return null;
        }
      },
      setCurrentAsHome: async () => {
        set({ busy: true, error: null });
        try {
          const outcome = await postNetwork("/__fork/network/home", { action: "set" });
          if (outcome.status) {
            set({
              status: outcome.status,
              homeOnly: outcome.status.homeOnly,
              loaded: true,
              busy: false,
              error: null,
            });
            return outcome.status;
          }
          set({ busy: false, error: outcome.error ?? "Could not save home network." });
          return null;
        } catch (error) {
          set({
            busy: false,
            error: error instanceof Error ? error.message : "Could not reach local dev server.",
          });
          return null;
        }
      },
      clearHome: async () => {
        set({ busy: true, error: null });
        try {
          const outcome = await postNetwork("/__fork/network/home", { action: "clear" });
          if (outcome.status) {
            set({
              status: outcome.status,
              homeOnly: outcome.status.homeOnly,
              loaded: true,
              busy: false,
              error: null,
            });
            return outcome.status;
          }
          set({ busy: false, error: outcome.error ?? "Could not clear home network." });
          return null;
        } catch (error) {
          set({
            busy: false,
            error: error instanceof Error ? error.message : "Could not reach local dev server.",
          });
          return null;
        }
      },
    }),
    {
      name: "t3code:fork:network:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ homeOnly }) => ({ homeOnly }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ForkNetworkState>;
        return {
          ...current,
          homeOnly: saved.homeOnly === true,
        };
      },
    },
  ),
);

/** Subscribes to `/__fork/network.json` on mount and (when polling) on focus, wake, online, and every 60s. */
export function useForkNetwork(options?: { readonly enabled?: boolean; readonly poll?: boolean }) {
  const enabled = options?.enabled ?? true;
  const poll = options?.poll ?? false;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes local network status from the dev-server probe on focus, online, visibility, and a 60s timer.
  useEffect(() => {
    if (!enabled || import.meta.env.MODE === "test") return;
    const refresh = (force = false) => void useForkNetworkStore.getState().refresh({ force });
    refresh(false);
    if (!poll) return;

    const onVisible = () => {
      if (document.visibilityState === "visible") refresh(true);
    };
    const onWake = () => refresh(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh(false);
    }, NETWORK_POLL_MS);

    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, poll]);

  return useForkNetworkStore();
}

/** Whether Pip's avatar should appear beside each chat message right now. */
export function usePipMessageAvatars(): boolean {
  const featureOn = useForkFeature("pipMessageAvatars");
  const homeOnly = useForkNetworkStore((state) => state.homeOnly);
  const isHome = useForkNetworkStore((state) => state.status?.isHome ?? false);
  useForkNetwork({ enabled: featureOn, poll: featureOn && homeOnly });
  return shouldShowPipMessageAvatars({ featureOn, homeOnly, isHome });
}

export function usePipMessageAvatarSettings() {
  const featureOn = useForkFeature("pipMessageAvatars");
  const network = useForkNetwork({ enabled: true, poll: true });
  const mode = resolvePipMessageAvatarMode(featureOn, network.homeOnly);

  const setMode = (next: PipMessageAvatarMode) => {
    const features = useForkFeatureStore.getState();
    if (next === "never") {
      features.set("pipMessageAvatars", false);
      return;
    }
    features.set("pipMessageAvatars", true);
    void network.setHomeOnly(next === "home");
  };

  return {
    mode,
    setMode,
    status: network.status,
    loaded: network.loaded,
    busy: network.busy,
    error: network.error,
    setCurrentAsHome: network.setCurrentAsHome,
    clearHome: network.clearHome,
  };
}
