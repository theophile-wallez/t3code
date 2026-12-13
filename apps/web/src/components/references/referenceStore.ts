import { useSyncExternalStore } from "react";

// Fork-only: one poll per dev-server URL however many chips and cards show it, so a PR linked
// ten times in a thread reads once. Each URL picks its next delay from its last answer, so a
// PR's ring follows CI closely while checks run and settles down once they're done.

interface Snapshot {
  readonly value: unknown;
  readonly loaded: boolean;
}

interface Entry {
  /** Replaced, never mutated, so React sees each answer. */
  snapshot: Snapshot;
  /** Bumped on every snapshot replacement so multi-URL hooks can return a primitive key. */
  version: number;
  inFlight: boolean;
  listeners: Set<() => void>;
  timer: number | null;
  readAt: number;
  delay: (value: unknown) => number;
  onAnswer: ((previous: unknown, next: unknown) => void) | undefined;
}

const entries = new Map<string, Entry>();

function schedule(url: string, entry: Entry) {
  if (entry.listeners.size === 0) return;
  entry.timer = window.setTimeout(() => {
    entry.timer = null;
    if (document.visibilityState === "visible") read(url, entry);
    else schedule(url, entry);
  }, entry.delay(entry.snapshot.value));
}

function read(url: string, entry: Entry) {
  if (entry.inFlight) return;
  entry.inFlight = true;
  entry.readAt = Date.now();
  void fetch(url)
    .then(async (response) => {
      if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
      return (await response.json()) as unknown;
    })
    .catch(() => null)
    .then((value) => {
      entry.inFlight = false;
      const previous = entry.snapshot;
      // A failed refresh keeps what was shown; the first failure still counts as loaded.
      entry.snapshot = { value: value ?? previous.value, loaded: true };
      entry.version += 1;
      if (previous.loaded && value !== null) entry.onAnswer?.(previous.value, value);
      for (const listener of entry.listeners) listener();
      if (entry.timer === null) schedule(url, entry);
    });
}

function entryFor(url: string, options: StoreOptions) {
  let entry = entries.get(url);
  if (!entry) {
    entry = {
      snapshot: { value: null, loaded: false },
      version: 0,
      inFlight: false,
      listeners: new Set(),
      timer: null,
      readAt: 0,
      delay: options.delay,
      onAnswer: options.onAnswer,
    };
    entries.set(url, entry);
  }
  return entry;
}

export interface StoreOptions {
  readonly delay: (value: unknown) => number;
  /** Called with each fresh answer after the first, to notice what changed. */
  readonly onAnswer?: (previous: unknown, next: unknown) => void;
}

export function subscribeReference(url: string, options: StoreOptions, listener: () => void) {
  const entry = entryFor(url, options);
  const first = entry.listeners.size === 0;
  entry.listeners.add(listener);
  // A chip that remounts (scrolling, re-render) shouldn't refetch what was just read.
  if (first && entry.timer === null) {
    if (Date.now() - entry.readAt >= entry.delay(entry.snapshot.value)) read(url, entry);
    else schedule(url, entry);
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0 && entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
  };
}

export function referenceSnapshot(url: string): Snapshot | undefined {
  return entries.get(url)?.snapshot;
}

export function referenceSnapshotVersion(url: string): number {
  return entries.get(url)?.version ?? 0;
}

/** Seeds a cached snapshot for tests or isolated previews without making a network request. */
export function seedReferenceSnapshot(url: string, value: unknown) {
  let entry = entries.get(url);
  if (!entry) {
    entry = {
      snapshot: { value, loaded: true },
      version: 1,
      inFlight: false,
      listeners: new Set(),
      timer: null,
      readAt: Date.now(),
      delay: () => 60 * 60_000,
      onAnswer: undefined,
    };
    entries.set(url, entry);
  } else {
    entry.snapshot = { value, loaded: true };
    entry.version += 1;
    entry.readAt = Date.now();
  }
  for (const listener of entry.listeners) listener();
}

/** Reads `url` again now, after an action changed what it shows or a prior read failed. */
export function refreshReference(url: string) {
  const entry = entries.get(url);
  if (!entry) return;
  if (entry.timer !== null) window.clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.snapshot.value === null && entry.snapshot.loaded) {
    entry.snapshot = { value: null, loaded: false };
    entry.version += 1;
    for (const listener of entry.listeners) listener();
  }
  read(url, entry);
}

export function useReference<T>(url: string | null, options: StoreOptions) {
  const snapshot = useSyncExternalStore(
    (listener) => (url ? subscribeReference(url, options, listener) : () => undefined),
    () => (url ? referenceSnapshot(url) : undefined),
  );
  return { value: (snapshot?.value ?? null) as T | null, loaded: snapshot?.loaded ?? false };
}

/** POSTs a fork action; the custom header keeps other sites from firing it. */
export async function postForkAction(url: string, body?: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "x-fork-action": "1", "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const answer = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `Failed with ${response.status}`);
  return answer;
}
