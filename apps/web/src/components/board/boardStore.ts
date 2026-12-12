import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { randomUUID } from "../../lib/utils";
import type { BoardTask, TaskStage } from "./board.logic";

// Fork-only: what the board keeps on this device: local tasks, links made by hand, and the
// cards I hid. Nothing syncs.
interface BoardState {
  readonly tasks: ReadonlyArray<BoardTask>;
  /** `pr:<key>` or `thread:<key>` to the card key it belongs to. */
  readonly links: Readonly<Record<string, string>>;
  readonly hidden: ReadonlyArray<string>;
  readonly addTask: (title: string) => string;
  readonly renameTask: (id: string, title: string) => void;
  readonly setTaskStage: (id: string, stage: TaskStage) => void;
  readonly removeTask: (id: string) => void;
  readonly link: (subject: string, card: string) => void;
  readonly unlink: (subject: string) => void;
  readonly hide: (card: string) => void;
  readonly unhideAll: () => void;
}

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
      links: {},
      hidden: [],
      addTask: (title) => {
        const id = randomUUID();
        set((state) => ({
          tasks: [...state.tasks, { id, title, stage: "backlog", createdAt: Date.now() }],
        }));
        return id;
      },
      renameTask: (id, title) =>
        set((state) => ({
          tasks: state.tasks.map((task) => (task.id === id ? { ...task, title } : task)),
        })),
      setTaskStage: (id, stage) =>
        set((state) => ({
          tasks: state.tasks.map((task) =>
            task.id === id
              ? { ...task, stage, doneAt: stage === "done" ? Date.now() : null }
              : task,
          ),
        })),
      removeTask: (id) =>
        set((state) => ({
          tasks: state.tasks.filter((task) => task.id !== id),
          links: Object.fromEntries(
            Object.entries(state.links).filter(([, card]) => card !== `task:${id}`),
          ),
        })),
      link: (subject, card) => set((state) => ({ links: { ...state.links, [subject]: card } })),
      unlink: (subject) =>
        set((state) => {
          const { [subject]: _dropped, ...links } = state.links;
          return { links };
        }),
      hide: (card) =>
        set((state) => ({
          hidden: state.hidden.includes(card) ? state.hidden : [...state.hidden, card],
        })),
      unhideAll: () => set({ hidden: [] }),
    }),
    {
      name: "t3code:fork:board:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);
