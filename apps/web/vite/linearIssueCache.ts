// Fork-only: the Linear issues behind the chat's issue chips, served stale-while-revalidate. A key
// read before answers at once and is refreshed behind the answer once older than FRESH_MS. Keys
// asked for within a few milliseconds of each other (one message's chips) share one Linear call.
// A failed refresh keeps the last good answer; only a key never read says Linear is unreachable.

export const FRESH_MS = 5 * 60_000;
export const UNREACHABLE_RETRY_MS = 30_000;
/** Linear's RetrieveEntities takes at most 10 entities per call. */
const BATCH = 10;
/** How long a read waits for the rest of a message's chips before asking Linear. */
const GATHER_MS = 15;
/** Most keys kept on disk, newest reads first. */
const SAVED_LIMIT = 2000;

export type IssueOutcome<Issue> =
  | { readonly issue: Issue }
  | { readonly missing: true }
  | { readonly unreachable: string };

export interface KnownIssue<Issue> {
  readonly at: number;
  readonly outcome: IssueOutcome<Issue>;
}

export interface IssuesAnswer<Issue> {
  readonly issues: Record<string, Issue>;
  readonly unreachable?: Record<string, string>;
}

export interface LinearIssueCacheOptions<Issue> {
  /** Reads up to 10 keys in one call; keys absent from the answer are no issue. */
  readonly retrieve: (ids: ReadonlyArray<string>) => Promise<ReadonlyMap<string, Issue>>;
  readonly unreachableReason: (error: unknown) => string;
  readonly known?: Iterable<readonly [string, KnownIssue<Issue>]>;
  /** After each Linear read: null when it answered, else why not. */
  readonly onRead?: (error: unknown) => void;
  /** After each Linear read changed what's known, to save it. */
  readonly onChange?: () => void;
  readonly now?: () => number;
}

export function createLinearIssueCache<Issue>(options: LinearIssueCacheOptions<Issue>) {
  const now = options.now ?? Date.now;
  const known = new Map(options.known);
  const pending = new Map<string, Promise<void>>();
  let gathered: Array<{ readonly id: string; readonly done: () => void }> = [];
  let gathering = false;

  const readBatch = async (ids: ReadonlyArray<string>) => {
    let found: ReadonlyMap<string, Issue> | null = null;
    let failure: unknown = null;
    try {
      found = await options.retrieve(ids);
    } catch (error) {
      failure = error;
    }
    options.onRead?.(found ? null : failure);
    const at = now();
    for (const id of ids) {
      const issue = found?.get(id);
      if (found) {
        known.set(id, { at, outcome: issue ? { issue } : { missing: true } });
        continue;
      }
      const previous = known.get(id);
      known.set(
        id,
        previous && !("unreachable" in previous.outcome)
          ? // Keep the last good answer, and try again soon rather than after FRESH_MS.
            { at: at - FRESH_MS + UNREACHABLE_RETRY_MS, outcome: previous.outcome }
          : { at, outcome: { unreachable: options.unreachableReason(failure) } },
      );
    }
    options.onChange?.();
  };

  const flush = () => {
    gathering = false;
    const batch = gathered;
    gathered = [];
    for (let start = 0; start < batch.length; start += BATCH) {
      const chunk = batch.slice(start, start + BATCH);
      void readBatch(chunk.map(({ id }) => id)).then(() => {
        for (const { id, done } of chunk) {
          pending.delete(id);
          done();
        }
      });
    }
  };

  /** One read per key at a time, gathered with the keys asked for alongside it. */
  const refresh = (id: string) => {
    const inFlight = pending.get(id);
    if (inFlight) return inFlight;
    const { promise, resolve } = Promise.withResolvers<void>();
    gathered.push({ id, done: resolve });
    pending.set(id, promise);
    if (!gathering) {
      gathering = true;
      setTimeout(flush, GATHER_MS);
    }
    return promise;
  };

  return {
    async read(ids: ReadonlyArray<string>): Promise<IssuesAnswer<Issue>> {
      const at = now();
      const waits: Array<Promise<void>> = [];
      for (const id of ids) {
        const entry = known.get(id);
        const age = entry ? at - entry.at : Number.POSITIVE_INFINITY;
        const unreachable = !entry || "unreachable" in entry.outcome;
        if (unreachable && age >= UNREACHABLE_RETRY_MS) waits.push(refresh(id));
        else if (age >= FRESH_MS) void refresh(id);
      }
      await Promise.all(waits);
      const issues: Record<string, Issue> = {};
      const unreachable: Record<string, string> = {};
      for (const id of ids) {
        const outcome = known.get(id)?.outcome;
        if (!outcome) continue;
        if ("issue" in outcome) issues[id] = outcome.issue;
        else if ("unreachable" in outcome) unreachable[id] = outcome.unreachable;
      }
      return Object.keys(unreachable).length > 0 ? { issues, unreachable } : { issues };
    },
    /** Drops a key after an action changed it, so the next read waits for Linear. */
    forget(id: string) {
      known.delete(id);
    },
    /** The good answers worth keeping across restarts, newest first. */
    saved(): Record<string, KnownIssue<Issue>> {
      return Object.fromEntries(
        [...known]
          .filter(([, entry]) => !("unreachable" in entry.outcome))
          .toSorted(([, a], [, b]) => b.at - a.at)
          .slice(0, SAVED_LIMIT),
      );
    },
  };
}

/** What `saved()` wrote, read back; anything malformed is dropped. */
export function parseSavedIssues<Issue>(
  raw: unknown,
  isIssue: (value: unknown) => value is Issue,
): Array<[string, KnownIssue<Issue>]> {
  const issues = (raw as { issues?: unknown } | null)?.issues;
  if (!issues || typeof issues !== "object") return [];
  const entries: Array<[string, KnownIssue<Issue>]> = [];
  for (const [id, value] of Object.entries(issues)) {
    const { at, outcome } = (value ?? {}) as { at?: unknown; outcome?: unknown };
    if (typeof at !== "number" || !outcome || typeof outcome !== "object") continue;
    if ("missing" in outcome && outcome.missing === true) {
      entries.push([id, { at, outcome: { missing: true } }]);
    } else if ("issue" in outcome && isIssue(outcome.issue)) {
      entries.push([id, { at, outcome: { issue: outcome.issue } }]);
    }
  }
  return entries;
}
