import type { QueuedThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import { CommandId, MessageId, type RunId } from "@t3tools/contracts";

// Nightly preserves the message ID even when a declined steer gets a new run. Setup notes
// and scheduled tasks can also be user/web, so mark asks at the point of user interaction.
const ASK_PREFIX = "pip-ask:";
export function dotAskId(id: MessageId) {
  return MessageId.make(`${ASK_PREFIX}${id}`);
}

type QueueEntry = {
  readonly run: Pick<QueuedThreadRun["run"], "id" | "userMessageId">;
  readonly message?: Pick<
    NonNullable<QueuedThreadRun["message"]>,
    | "runId"
    | "role"
    | "createdBy"
    | "creationSource"
    | "scheduledTaskId"
    | "senderThreadId"
    | "linkedSender"
    | "idleCompaction"
  >;
};

/** Move one ask across contiguous automation. Recompute from the next server snapshot, not an optimistic queue. */
export function nextDotQueueMove(queued: ReadonlyArray<QueueEntry>) {
  let beforeRunId: RunId | undefined;
  for (const { run, message } of queued) {
    if (!message || message.runId !== run.id) return null;
    if (
      message.scheduledTaskId !== undefined ||
      message.senderThreadId !== undefined ||
      message.linkedSender !== undefined ||
      message.createdBy === "agent" ||
      message.createdBy === "system"
    ) {
      beforeRunId ??= run.id;
      continue;
    }
    if (
      beforeRunId !== undefined &&
      message.role === "user" &&
      message.createdBy === "user" &&
      message.creationSource === "web" &&
      message.idleCompaction === undefined &&
      run.userMessageId.startsWith(ASK_PREFIX)
    ) {
      return {
        runId: run.id,
        beforeRunId,
        commandId: CommandId.make(`pip-priority:${JSON.stringify([run.id, beforeRunId])}`),
      };
    }
    // Never pass another person or a message whose provenance we don't know.
    beforeRunId = undefined;
  }
  return null;
}
