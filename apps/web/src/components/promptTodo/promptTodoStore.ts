import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { randomUUID } from "../../lib/utils";

// Fork-only: prompts I park for later, each remembering the thread it was written in.
export interface PromptTodo {
  readonly id: string;
  readonly text: string;
  readonly createdAt: number;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  /** Null when written in a draft that had no thread yet. */
  readonly threadId: ThreadId | null;
}

/** What the floating thread card shows: its details, or the prompt to-do. */
export type ThreadCardView = "details" | "todo";

interface PromptTodoState {
  readonly items: ReadonlyArray<PromptTodo>;
  readonly view: ThreadCardView;
  readonly add: (item: Omit<PromptTodo, "id" | "createdAt">) => void;
  readonly edit: (id: string, text: string) => void;
  readonly remove: (id: string) => void;
  readonly setView: (view: ThreadCardView) => void;
}

export const usePromptTodoStore = create<PromptTodoState>()(
  persist(
    (set) => ({
      items: [],
      view: "details",
      add: (item) =>
        set((state) => ({
          items: [...state.items, { ...item, id: randomUUID(), createdAt: Date.now() }],
        })),
      edit: (id, text) =>
        set((state) => ({
          items: state.items.map((item) => (item.id === id ? { ...item, text } : item)),
        })),
      remove: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
      setView: (view) => set({ view }),
    }),
    {
      name: "t3code:fork:prompt-todo:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);
