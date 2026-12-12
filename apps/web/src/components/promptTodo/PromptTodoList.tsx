// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { ListTodoIcon, SquarePenIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { newMessageId } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { type PromptTodo, usePromptTodoStore } from "./promptTodoStore";

const RUNNING = new Set(["preparing", "queued", "starting", "running"]);

/** Prompts parked for later; each goes to its own thread, now or after the current turn. */
export function PromptTodoList(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
}) {
  const items = usePromptTodoStore((state) => state.items);
  const add = usePromptTodoStore((state) => state.add);
  const [draft, setDraft] = useState("");
  const isHere = (item: PromptTodo) =>
    item.environmentId === props.environmentId && item.threadId === props.threadId;
  const here = items.filter(isHere);
  const elsewhere = items.filter((item) => !isHere(item));

  const addDraft = () => {
    const text = draft.trim();
    if (!text) return;
    add({
      text,
      environmentId: props.environmentId,
      projectId: props.projectId,
      threadId: props.threadId,
    });
    setDraft("");
  };

  return (
    <>
      <ThreadDetailsSection
        headingId="prompt-todo-here"
        title={here.length > 0 ? `Prompt to-do · ${here.length}` : "Prompt to-do"}
        separated={false}
      >
        <textarea
          value={draft}
          rows={1}
          aria-label="Add a prompt for later"
          placeholder="Add a prompt for later…"
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addDraft();
            }
          }}
          className="field-sizing-content mb-1 max-h-32 min-h-8 w-full resize-none rounded-lg border border-border/65 bg-transparent px-2.5 py-1.5 text-sm outline-hidden placeholder:text-muted-foreground focus-visible:border-ring"
        />
        {here.length === 0 ? (
          <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground">
            <ListTodoIcon className="size-4 shrink-0" />
            Park an idea here, or from the composer, and send it when the thread is ready.
          </div>
        ) : (
          <div className="flex flex-col">
            {here.map((item) => (
              <PromptTodoRow key={item.id} item={item} />
            ))}
          </div>
        )}
      </ThreadDetailsSection>
      {elsewhere.length > 0 ? (
        <ThreadDetailsSection
          headingId="prompt-todo-elsewhere"
          title={`Other threads · ${elsewhere.length}`}
        >
          <div className="flex flex-col">
            {elsewhere.map((item) => (
              <PromptTodoRow key={item.id} item={item} showThread />
            ))}
          </div>
        </ThreadDetailsSection>
      ) : null}
    </>
  );
}

function PromptTodoRow(props: { readonly item: PromptTodo; readonly showThread?: boolean }) {
  const { item } = props;
  const messages = useMessages();
  const remove = usePromptTodoStore((state) => state.remove);
  const edit = usePromptTodoStore((state) => state.edit);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const handleNewThread = useNewThreadHandler();
  const thread = useThreadShell(
    item.threadId ? scopeThreadRef(item.environmentId, item.threadId) : null,
  );
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const running = thread?.latestRun ? RUNNING.has(thread.latestRun.status) : false;

  const send = async (mode: "auto" | "steer" | "queue") => {
    if (!thread || busy) return;
    setBusy(true);
    const result = await startTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: newMessageId(), role: "user", text: item.text, attachments: [] },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: mode,
        createdAt: new Date().toISOString(),
      },
    });
    setBusy(false);
    if (result._tag !== "Failure") {
      remove(item.id);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: "Could not send the prompt",
      description: thrownErrorMessage(error, messages) ?? String(error),
    });
  };

  const openNewThread = async () => {
    const projectId = item.projectId ?? thread?.projectId;
    if (!projectId || busy) return;
    setBusy(true);
    const opened = await handleNewThread(scopeProjectRef(item.environmentId, projectId), {
      prompt: item.text,
    }).catch(() => null);
    setBusy(false);
    if (opened) remove(item.id);
    else toastManager.add({ type: "error", title: "Could not open a new thread" });
  };

  return (
    <div className="rounded-lg px-2.5 py-2 hover:bg-black/[0.035] dark:hover:bg-white/[0.08]">
      {props.showThread ? (
        <div className="mb-1 truncate text-2xs font-medium text-muted-foreground">
          {thread?.title ?? (item.threadId ? "Deleted thread" : "New thread draft")}
        </div>
      ) : null}
      {editing ? (
        <textarea
          autoFocus
          defaultValue={item.text}
          aria-label="Edit prompt"
          onBlur={(event) => {
            const text = event.currentTarget.value.trim();
            if (text) edit(item.id, text);
            setEditing(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          className="field-sizing-content max-h-48 w-full resize-none rounded-md border border-ring bg-transparent px-1.5 py-1 text-sm outline-hidden"
        />
      ) : (
        <button
          type="button"
          aria-label={`Edit prompt: ${item.text}`}
          onClick={() => setEditing(true)}
          className="line-clamp-4 w-full cursor-text text-left text-sm break-words whitespace-pre-wrap text-foreground/90"
        >
          {item.text}
        </button>
      )}
      <div className="mt-1.5 flex items-center gap-1">
        {thread ? (
          running ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void send("steer")}
              >
                Steer
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => void send("queue")}>
                Queue
              </Button>
            </>
          ) : (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void send("auto")}>
              Send
            </Button>
          )
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || !(item.projectId ?? thread?.projectId)}
          onClick={() => void openNewThread()}
        >
          <SquarePenIcon />
          New thread
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Delete prompt"
          className="ms-auto"
          onClick={() => remove(item.id)}
        >
          <Trash2Icon />
        </Button>
      </div>
    </div>
  );
}
