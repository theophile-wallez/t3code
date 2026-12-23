import { useSyncExternalStore } from "react";

import { forkPost } from "../../forkFeatures/forkPost";

// Fork-only: one poll per dev-server URL however many chips show it; each URL picks its next
// delay from its last answer. Answers a URL's options `keep` are saved in localStorage, so a
// reload shows them at once and refreshes behind them.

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
  keep: ((value: unknown) => boolean) | undefined;
  /** Shown from a previous page load: its next answer isn't news that happened on screen. */
  restored: boolean;
}

const entries = new Map<string, Entry>();

const SAVED_KEY = "t3code:fork-reference-cache:v1";
const SAVED_LIMIT = 500;
const SAVED_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
type Saved = Record<string, { readonly at: number; readonly value: unknown }>;
let saved: Saved | null = null;
const unsaved = new Map<string, { readonly at: number; readonly value: unknown }>();
let saving = false;
/** One snapshot object per restored URL, as useSyncExternalStore needs a stable value. */
const restoredSnapshots = new Map<string, Snapshot>();

function restoredSnapshot(url: string): Snapshot | undefined {
  const known = restoredSnapshots.get(url);
  if (known) return known;
  // Only URLs whose options keep answers are ever saved.
  const restored = readSaved()[url];
  if (!restored) return undefined;
  const snapshot = { value: restored.value, loaded: true };
  restoredSnapshots.set(url, snapshot);
  return snapshot;
}

function readSaved(): Saved {
  if (saved) return saved;
  try {
    const raw = JSON.parse(window.localStorage.getItem(SAVED_KEY) ?? "{}") as unknown;
    saved = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Saved) : {};
  } catch {
    saved = {};
  }
  return saved;
}

/** Merges this tab's new answers into what other tabs saved, keeping the newest. */
function writeSaved() {
  saving = false;
  saved = null;
  const now = Date.now();
  const merged = Object.entries({ ...readSaved(), ...Object.fromEntries(unsaved) })
    .filter(([, entry]) => now - entry.at < SAVED_MAX_AGE_MS)
    .toSorted(([, a], [, b]) => b.at - a.at)
    .slice(0, SAVED_LIMIT);
  unsaved.clear();
  saved = Object.fromEntries(merged);
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  } catch {
    // Storage full or disabled: chips still work, they just load after a reload.
  }
}

function save(url: string, value: unknown) {
  unsaved.set(url, { at: Date.now(), value });
  if (saving) return;
  saving = true;
  window.setTimeout(writeSaved, 1_000);
}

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
      const good = value !== null && (entry.keep?.(value) ?? true);
      // A failed refresh keeps what was shown, as does an outage answer over a kept one; the
      // first failure still counts as loaded.
      const next = good || previous.value === null ? (value ?? previous.value) : previous.value;
      entry.snapshot = { value: next, loaded: true };
      entry.version += 1;
      if (previous.loaded && good && !entry.restored) entry.onAnswer?.(previous.value, value);
      if (good) {
        entry.restored = false;
        if (entry.keep) save(url, value);
      }
      for (const listener of entry.listeners) listener();
      if (entry.timer === null) schedule(url, entry);
    });
}

function entryFor(url: string, options: StoreOptions) {
  let entry = entries.get(url);
  if (!entry) {
    const restored = options.keep ? readSaved()[url] : undefined;
    entry = {
      snapshot: (restored && restoredSnapshot(url)) || { value: null, loaded: false },
      version: restored ? 1 : 0,
      inFlight: false,
      listeners: new Set(),
      timer: null,
      readAt: restored?.at ?? 0,
      delay: options.delay,
      onAnswer: options.onAnswer,
      keep: options.keep,
      restored: restored !== undefined,
    };
    entries.set(url, entry);
  }
  return entry;
}

export interface StoreOptions {
  readonly delay: (value: unknown) => number;
  /** Called with each fresh answer after the first, to notice what changed. */
  readonly onAnswer?: (previous: unknown, next: unknown) => void;
  /**
   * Which answers are good: saved across reloads and never replaced by one that isn't (an
   * outage). Without it, nothing is saved and every answer replaces the last.
   */
  readonly keep?: (value: unknown) => boolean;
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
  return entries.get(url)?.snapshot ?? restoredSnapshot(url);
}

export function referenceSnapshotVersion(url: string): number {
  return entries.get(url)?.version ?? (restoredSnapshot(url) ? 1 : 0);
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
      keep: undefined,
      restored: false,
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
  const response = await forkPost(url, body ?? {});
  const answer = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `Failed with ${response.status}`);
  return answer;
}
