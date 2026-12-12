import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";
import {
  forkFeatureOn,
  sanitizeForkFeatureValues,
  type ForkFeatureId,
  type ForkFeatureValues,
} from "./forkFeatures.logic";

// Fork-only. Saved on this device like T3's own device preferences: the installed desktop
// app's client settings schema would drop keys it doesn't know.
interface ForkFeatureState {
  readonly values: ForkFeatureValues;
  /** Pip's jobs that turning Pip off paused, so turning it on resumes only those. */
  readonly pausedPipJobs: ReadonlyArray<string>;
  readonly set: (id: ForkFeatureId, on: boolean) => void;
  readonly setPausedPipJobs: (ids: ReadonlyArray<string>) => void;
}

export const useForkFeatureStore = create<ForkFeatureState>()(
  persist(
    (set) => ({
      values: {},
      pausedPipJobs: [],
      // On is the default, so only an "off" needs saving.
      set: (id, on) =>
        set((state) => {
          const { [id]: _previous, ...rest } = state.values;
          return { values: on ? rest : { ...rest, [id]: false } };
        }),
      setPausedPipJobs: (ids) => set({ pausedPipJobs: ids }),
    }),
    {
      name: "t3code:fork:features:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ values, pausedPipJobs }) => ({ values, pausedPipJobs }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ForkFeatureState>;
        return {
          ...current,
          values: sanitizeForkFeatureValues(saved.values),
          pausedPipJobs: Array.isArray(saved.pausedPipJobs)
            ? saved.pausedPipJobs.filter((id) => typeof id === "string")
            : [],
        };
      },
    },
  ),
);

/** Whether a fork feature runs, for code outside React. */
export function isForkFeatureOn(id: ForkFeatureId) {
  return forkFeatureOn(useForkFeatureStore.getState().values, id);
}

export function useForkFeature(id: ForkFeatureId) {
  return useForkFeatureStore((state) => forkFeatureOn(state.values, id));
}

/** The dev server stops its own background work (the Live events pump) for features that are off. */
async function pushToDevServer(values: ForkFeatureValues) {
  try {
    await fetch("/__fork/features.json", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values }),
    });
  } catch {
    // A build folder has no dev server, and so no background work to stop.
  }
}

if (typeof window !== "undefined" && import.meta.env.MODE !== "test") {
  void pushToDevServer(useForkFeatureStore.getState().values);
  useForkFeatureStore.subscribe((state, previous) => {
    if (state.values !== previous.values) void pushToDevServer(state.values);
  });
}
