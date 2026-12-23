import { type M, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import {
  HMR_GUARD_EVENT,
  HMR_GUARD_FORCE_EVENT,
  HMR_GUARD_SYNC_EVENT,
  type HmrGuardStatus,
} from "./hmrGuardChannel";

type HotChannel = Pick<NonNullable<ImportMeta["hot"]>, "on" | "off" | "send">;

// Dev-only: says why the page is not showing the latest edits, without interrupting it.
export function startHmrGuardToast(hot: HotChannel, m: M): () => void {
  let toastId: string | undefined;
  const close = () => {
    if (toastId !== undefined) toastManager.close(toastId);
    toastId = undefined;
  };
  const onStatus = (status: HmrGuardStatus) => {
    if (status.state === "clear") {
      close();
      return;
    }
    const options = {
      type: "warning" as const,
      title: m(msg`Update held: these edits would break the app`),
      description: status.problems.join("\n"),
      timeout: 0,
      actionVariant: "outline" as const,
      actionProps: {
        children: m(msg({ context: "button, applies held dev-server edits" })`Apply anyway`),
        onClick: () => hot.send(HMR_GUARD_FORCE_EVENT),
      },
    };
    if (toastId === undefined) toastId = toastManager.add(options);
    else toastManager.update(toastId, options);
  };
  hot.on(HMR_GUARD_EVENT, onStatus);
  hot.send(HMR_GUARD_SYNC_EVENT);
  return () => {
    hot.off(HMR_GUARD_EVENT, onStatus);
    close();
  };
}
