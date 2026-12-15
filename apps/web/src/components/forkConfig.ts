import { useSyncExternalStore } from "react";

import type { ForkClientConfig } from "../../vite/forkConfig";
import { forkPost } from "../forkFeatures/forkPost";

// Fork-only: reads browser-safe fork configuration from the Vite dev server (`/__fork/config.json`),
// cached in localStorage so the board and sidebar open with the right orgs and Linear team keys
// before the first fetch resolves. Absent from production builds, where it falls back to empty defaults.

const ENDPOINT = "/__fork/config.json";
const STORAGE_KEY = "t3code:fork:config:v1";
const REFRESH_MIN_GAP_MS = 30_000;

export const DEFAULT_FORK_CLIENT_CONFIG: ForkClientConfig = {
  connectors: { configured: false },
  github: {
    orgs: [],
    ciCheck: "",
    lgtmCheck: "",
    teamAliases: {},
  },
  slack: {
    workspaceUrl: "",
    reviewChannels: [],
  },
  linear: {
    workspaceSlug: "",
    teamKeys: [],
  },
  groupContext: {
    baseDir: "~/Documents/T3 Groups",
    obsidianVaultName: "",
  },
};

export interface ForkConfigState {
  readonly config: ForkClientConfig;
  readonly loaded: boolean;
}

function readCachedConfig(): ForkClientConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ForkClientConfig>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      connectors: { configured: parsed.connectors?.configured === true },
      github: {
        orgs: Array.isArray(parsed.github?.orgs) ? parsed.github.orgs : [],
        ciCheck: typeof parsed.github?.ciCheck === "string" ? parsed.github.ciCheck : "",
        lgtmCheck: typeof parsed.github?.lgtmCheck === "string" ? parsed.github.lgtmCheck : "",
        teamAliases:
          parsed.github?.teamAliases && typeof parsed.github.teamAliases === "object"
            ? parsed.github.teamAliases
            : {},
      },
      slack: {
        workspaceUrl:
          typeof parsed.slack?.workspaceUrl === "string" ? parsed.slack.workspaceUrl : "",
        reviewChannels: Array.isArray(parsed.slack?.reviewChannels)
          ? parsed.slack.reviewChannels
          : [],
      },
      linear: {
        workspaceSlug:
          typeof parsed.linear?.workspaceSlug === "string" ? parsed.linear.workspaceSlug : "",
        teamKeys: Array.isArray(parsed.linear?.teamKeys) ? parsed.linear.teamKeys : [],
      },
      groupContext: {
        baseDir:
          typeof parsed.groupContext?.baseDir === "string" && parsed.groupContext.baseDir.trim()
            ? parsed.groupContext.baseDir.trim()
            : "~/Documents/T3 Groups",
        obsidianVaultName:
          typeof parsed.groupContext?.obsidianVaultName === "string"
            ? parsed.groupContext.obsidianVaultName.trim()
            : "",
      },
    };
  } catch {
    return null;
  }
}

function writeCachedConfig(config: ForkClientConfig) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage disabled or full.
  }
}

const initialCached = readCachedConfig();
let state: ForkConfigState = {
  config: initialCached ?? DEFAULT_FORK_CLIENT_CONFIG,
  loaded: initialCached !== null,
};
let lastFetchAt = 0;
let inflight: Promise<void> | null = null;
let focusAttached = false;
const listeners = new Set<() => void>();

function emit(next: ForkConfigState) {
  state = next;
  for (const listener of listeners) listener();
}

export async function refreshForkConfig(force = false): Promise<void> {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const now = Date.now();
  if (!force && inflight) return inflight;
  if (!force && lastFetchAt > 0 && now - lastFetchAt < REFRESH_MIN_GAP_MS) return;
  lastFetchAt = now;
  inflight = (async () => {
    try {
      const response = await fetch(ENDPOINT);
      if (!response.ok || !response.headers.get("content-type")?.includes("json")) {
        if (!state.loaded) emit({ config: DEFAULT_FORK_CLIENT_CONFIG, loaded: true });
        return;
      }
      const next = (await response.json()) as ForkClientConfig;
      writeCachedConfig(next);
      emit({ config: next, loaded: true });
    } catch {
      if (!state.loaded) emit({ config: DEFAULT_FORK_CLIENT_CONFIG, loaded: true });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export async function saveForkConfig(
  patch: Partial<Pick<ForkClientConfig, "github" | "slack" | "linear" | "groupContext">>,
): Promise<ForkClientConfig> {
  const response = await forkPost(ENDPOINT, patch);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Failed to save fork config (${response.status})`);
  }
  const next = (await response.json()) as ForkClientConfig;
  writeCachedConfig(next);
  emit({ config: next, loaded: true });
  return next;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void refreshForkConfig();
  if (!focusAttached && typeof window !== "undefined") {
    focusAttached = true;
    window.addEventListener("focus", () => {
      void refreshForkConfig();
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getForkConfig(): ForkClientConfig {
  return state.config;
}

export function useForkConfig(): ForkConfigState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}
