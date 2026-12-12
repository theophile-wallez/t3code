// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { ListPlusIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { usePromptTodoStore } from "./promptTodoStore";

/** Moves the composer's text to the prompt to-do, so an idea waits without derailing the thread. */
export function ParkPromptButton(props: {
  readonly prompt: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly onParked: () => void;
}) {
  const text = props.prompt.trim();
  if (!text) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Save to prompt to-do"
          // Keeps the caret in the composer.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            usePromptTodoStore.getState().add({
              text,
              environmentId: props.environmentId,
              projectId: props.projectId,
              threadId: props.threadId,
            });
            props.onParked();
            toastManager.add({ type: "success", title: "Saved to your prompt to-do" });
          }}
          className="shrink-0"
        >
          <ListPlusIcon />
        </Button>
      }
      label="Save to prompt to-do"
    />
  );
}
