// oxlint-disable t3code/no-untranslated-copy -- Fork-only group context sidebar integration, English only.
import type { ThreadGroup } from "@t3tools/contracts";
import { BookOpenIcon, FolderOpenIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  extractSidebarGroupContextPayload,
  openSidebarGroupContext,
  syncSidebarGroupContext,
  type SyncableGroupThread,
} from "./groupContextClient";

export function useSidebarGroupContextSync(threads: ReadonlyArray<SyncableGroupThread>) {
  const enabled = useForkFeature("sidebarGroupContext") && import.meta.env.MODE !== "test";
  const lastSignatureRef = useRef<string | null>(null);
  const payload = enabled ? extractSidebarGroupContextPayload(threads) : null;
  const signature = payload?.signature ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors sidebar thread groups to the local shared-context folder middleware
  useEffect(() => {
    if (!enabled || !payload || signature === null) {
      lastSignatureRef.current = null;
      return;
    }
    if (payload.groups.length === 0 && Object.keys(payload.threadGroups).length === 0) {
      return;
    }
    if (lastSignatureRef.current === signature) {
      return;
    }
    let cancelled = false;
    void syncSidebarGroupContext(payload).then((ok) => {
      if (!cancelled && ok) {
        lastSignatureRef.current = signature;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, payload, signature]);
}

export function SidebarGroupContextMenuItems(props: { readonly group: ThreadGroup }) {
  const enabled = useForkFeature("sidebarGroupContext");
  if (!enabled) return null;

  const handleOpen = async (target: "obsidian" | "folder") => {
    try {
      await openSidebarGroupContext({ id: props.group.id, name: props.group.name }, target);
    } catch (error) {
      toastManager.add({
        type: "error",
        title:
          target === "obsidian"
            ? "Could not open group context in Obsidian"
            : "Could not open group context folder",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <>
      <MenuSeparator />
      <MenuItem onClick={() => void handleOpen("obsidian")}>
        <BookOpenIcon />
        Open in Obsidian
      </MenuItem>
      <MenuItem onClick={() => void handleOpen("folder")}>
        <FolderOpenIcon />
        Open context folder
      </MenuItem>
    </>
  );
}
