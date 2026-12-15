import type { ThreadGroup } from "@t3tools/contracts";

import { forkPost } from "../../forkFeatures/forkPost";

export interface SyncableGroupThread {
  readonly id: string;
  readonly group?: ThreadGroup | null | undefined;
  readonly archivedAt: string | null;
  readonly settledOverride?: "settled" | "active" | null | undefined;
  readonly updatedAt?: string | null | undefined;
}

export interface SidebarGroupContextEntry {
  readonly id: string;
  readonly name: string;
}

export interface SidebarGroupContextSyncPayload {
  readonly groups: ReadonlyArray<SidebarGroupContextEntry>;
  readonly threadGroups: Readonly<Record<string, SidebarGroupContextEntry>>;
  readonly signature: string;
}

export function extractSidebarGroupContextPayload(
  threads: ReadonlyArray<SyncableGroupThread>,
): SidebarGroupContextSyncPayload {
  // Resolve one canonical name per group id, preferring non-settled threads and latest updatedAt
  // so older settled threads with stale group names never revert a rename.
  const bestById = new Map<
    string,
    { name: string; hasActive: boolean; isActiveName: boolean; updatedAt: string }
  >();
  const groupedThreads: Array<{ readonly threadId: string; readonly groupId: string }> = [];

  for (const thread of threads) {
    if (thread.archivedAt !== null || !thread.group) continue;
    const groupId = thread.group.id.trim();
    const groupName = thread.group.name.trim();
    if (!groupId || !groupName) continue;

    const isActive = thread.settledOverride !== "settled";
    const updatedAt = thread.updatedAt ?? "";
    groupedThreads.push({ threadId: thread.id, groupId });

    const prev = bestById.get(groupId);
    if (!prev) {
      bestById.set(groupId, {
        name: groupName,
        hasActive: isActive,
        isActiveName: isActive,
        updatedAt,
      });
      continue;
    }

    const hasActive = prev.hasActive || isActive;
    const betterName =
      (isActive && !prev.isActiveName) ||
      (isActive === prev.isActiveName && updatedAt > prev.updatedAt);

    bestById.set(groupId, {
      name: betterName ? groupName : prev.name,
      hasActive,
      isActiveName: betterName ? isActive : prev.isActiveName,
      updatedAt: betterName ? updatedAt : prev.updatedAt,
    });
  }

  const groups: Array<SidebarGroupContextEntry> = [...bestById.entries()]
    .filter(([, meta]) => meta.hasActive)
    .map(([id, meta]) => ({ id, name: meta.name }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const threadGroups: Record<string, SidebarGroupContextEntry> = {};
  groupedThreads.sort((a, b) => a.threadId.localeCompare(b.threadId));
  for (const { threadId, groupId } of groupedThreads) {
    const meta = bestById.get(groupId);
    if (meta) {
      threadGroups[threadId] = { id: groupId, name: meta.name };
    }
  }

  const groupsSig = groups.map((g) => `${g.id}\u0000${g.name}`).join("\n");
  const threadsSig = Object.entries(threadGroups)
    .map(([tid, g]) => `${tid}\u0000${g.id}\u0000${g.name}`)
    .join("\n");

  return {
    groups,
    threadGroups,
    signature: `${groupsSig}\u0001${threadsSig}`,
  };
}

export async function syncSidebarGroupContext(
  payload: Pick<SidebarGroupContextSyncPayload, "groups" | "threadGroups">,
): Promise<boolean> {
  try {
    const response = await forkPost("/__fork/group-context/sync", {
      groups: payload.groups,
      threadGroups: payload.threadGroups,
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function openSidebarGroupContext(
  group: SidebarGroupContextEntry,
  target: "obsidian" | "folder",
): Promise<void> {
  const response = await forkPost("/__fork/group-context/open", {
    id: group.id,
    name: group.name,
    target,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Failed to open group context (${response.status})`);
  }
}
