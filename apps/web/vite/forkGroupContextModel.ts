// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin module outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// Fork-only: Obsidian-ready shared context folders for T3 sidebar thread groups.
// Each group gets `<baseDir>/<sanitized-name>/CONTEXT.md` tracked by `<baseDir>/.t3-groups.json`
// so renames move the folder cleanly and deleted/ungrouped groups never lose files on disk.

export const GROUP_CONTEXT_META_FILE = ".t3-groups.json";
export const GROUP_CONTEXT_INDEX_FILE = "CONTEXT.md";
export const MAX_INJECTED_CONTEXT_BYTES = 24 * 1024;

const RESERVED_WINDOWS_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export interface GroupContextInput {
  readonly id: string;
  readonly name: string;
}

export interface GroupContextMetaEntry {
  readonly folderName: string;
  readonly name: string;
  readonly updatedAt: string;
}

export interface GroupContextMeta {
  readonly version: 1;
  readonly groups: Record<string, GroupContextMetaEntry>;
}

export interface SyncedGroupContext {
  readonly id: string;
  readonly name: string;
  readonly folderName: string;
  readonly folderPath: string;
  readonly contextPath: string;
  readonly obsidianUrl: string;
}

export interface ResolvedGroupContext extends SyncedGroupContext {
  readonly contextContent: string;
  readonly contextTruncated: boolean;
  readonly topicFiles: ReadonlyArray<string>;
  readonly fingerprint: string;
  readonly additionalContext: string;
}

export function isSafeSingleFolderName(name: string): boolean {
  if (!name || name === "." || name === "..") return false;
  if (name.startsWith(".")) return false;
  if (/[/\\\0]/.test(name)) return false;
  return true;
}

export function sanitizeGroupFolderName(rawName: string, fallbackId?: string): string {
  const cleaned = rawName
    .replace(/\p{Cc}/gu, " ")
    .replace(/[/\\:]+/g, "-")
    .replace(/[*?"<>|#^\]]+/g, "")
    .replaceAll("[", "")
    .replace(/\s+/g, " ")
    .replace(/\s*-\s*(?:-\s*)+/g, " - ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    .slice(0, 80)
    .replace(/[\s.-]+$/g, "");

  if (cleaned.length > 0 && isSafeSingleFolderName(cleaned)) {
    if (RESERVED_WINDOWS_NAMES.has(cleaned.toLowerCase())) {
      return `${cleaned} Group`;
    }
    return cleaned;
  }

  const shortId = (fallbackId ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8);
  return shortId.length > 0 ? `Group ${shortId}` : "Untitled Group";
}

export function resolveObsidianVaultName(baseDir: string, configuredName = ""): string {
  const trimmed = configuredName.trim();
  if (trimmed.length > 0) return trimmed;
  const base = NodePath.basename(NodePath.resolve(baseDir));
  return base || "T3 Groups";
}

export function buildObsidianOpenUrl(vaultName: string, relativeFilePath: string): string {
  const normalized = relativeFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(normalized)}`;
}

export function buildStarterContextMarkdown(groupName: string): string {
  const safeHeading = groupName.replace(/\r?\n/g, " ").trim() || "Untitled Group";
  return [
    `# ${safeHeading}`,
    "",
    `Shared context for threads in the **${safeHeading}** T3 group.`,
    "",
    "> Keep this file concise (~60-100 lines) and treat it as an index. Put detailed notes, research, and logs in separate topic `.md` files in this folder (linked with `[[topic-name]]`) so parallel threads in this group don't overwrite each other.",
    "",
    "## Goal",
    "",
    "- _What this group of threads is working toward._",
    "",
    "## Current State",
    "",
    "- _Where things stand right now (open PRs, blockers, next steps)._",
    "",
    "## Key Decisions",
    "",
    "- _Important choices made and why._",
    "",
    "## Topic Notes",
    "",
    "- [[notes]]",
    "",
  ].join("\n");
}

export function buildGroupAdditionalContext(input: {
  readonly name: string;
  readonly folderPath: string;
  readonly contextPath: string;
  readonly topicFiles: ReadonlyArray<string>;
  readonly contextContent: string;
  readonly contextTruncated: boolean;
}): string {
  const topicList =
    input.topicFiles.length > 0
      ? input.topicFiles.map((file) => `\`${file}\``).join(", ")
      : "(none yet)";
  const truncationNote = input.contextTruncated
    ? `\n\n> Note: \`CONTEXT.md\` exceeded ${MAX_INJECTED_CONTEXT_BYTES} bytes and was truncated above; read \`${input.contextPath}\` directly for the full file.`
    : "";

  return [
    `## Shared T3 Group Context: ${input.name}`,
    "",
    `This thread belongs to the T3 sidebar group **${input.name}**. All threads in this group share a persistent Obsidian-ready Markdown folder on disk:`,
    "",
    `- **Group folder:** \`${input.folderPath}\``,
    `- **Index file:** \`${input.contextPath}\``,
    `- **Topic files:** ${topicList}`,
    "",
    "### Convention for parallel threads",
    "- Read linked `[[topic]]` files in the group folder when relevant to your task.",
    "- When you learn durable facts, make key decisions, open PRs, or change project state, update the group folder so sibling threads stay in sync.",
    "- Keep `CONTEXT.md` concise (~60-100 lines) as a high-level index (goal, current state, key decisions, `[[wikilinks]]`).",
    "- Put detailed notes, research, or logs in separate topic `.md` files in this folder (e.g. `decisions.md`, `notes.md`) instead of expanding `CONTEXT.md`, so parallel threads in the same group do not clobber each other.",
    "",
    "### Current `CONTEXT.md`",
    "",
    input.contextContent.trimEnd(),
    truncationNote,
  ]
    .filter((line, index, all) => !(index === all.length - 1 && line === ""))
    .join("\n");
}

function childPathInsideBase(baseDir: string, folderName: string): string {
  if (!isSafeSingleFolderName(folderName)) {
    throw new Error(`Invalid group folder name: ${folderName}`);
  }
  const resolvedBase = NodePath.resolve(baseDir);
  const candidate = NodePath.resolve(resolvedBase, folderName);
  if (NodePath.dirname(candidate) !== resolvedBase) {
    throw new Error(`Group folder escapes base directory: ${folderName}`);
  }
  return candidate;
}

export async function readGroupContextMeta(baseDir: string): Promise<GroupContextMeta> {
  const file = NodePath.join(baseDir, GROUP_CONTEXT_META_FILE);
  try {
    const raw = JSON.parse(await NodeFSP.readFile(file, "utf8")) as {
      groups?: Record<string, unknown>;
    };
    const groups: Record<string, GroupContextMetaEntry> = {};
    if (raw && typeof raw === "object" && raw.groups && typeof raw.groups === "object") {
      for (const [id, value] of Object.entries(raw.groups)) {
        if (!id.trim() || typeof value !== "object" || value === null) continue;
        const entry = value as Record<string, unknown>;
        const folderName = typeof entry.folderName === "string" ? entry.folderName.trim() : "";
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        const updatedAt =
          typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString();
        if (isSafeSingleFolderName(folderName) && name.length > 0) {
          groups[id] = { folderName, name, updatedAt };
        }
      }
    }
    return { version: 1, groups };
  } catch {
    return { version: 1, groups: {} };
  }
}

export async function writeGroupContextMeta(
  baseDir: string,
  meta: GroupContextMeta,
): Promise<void> {
  await NodeFSP.mkdir(baseDir, { recursive: true });
  const file = NodePath.join(baseDir, GROUP_CONTEXT_META_FILE);
  const temp = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  await NodeFSP.writeFile(temp, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  await NodeFSP.rename(temp, file);
}

async function pathStat(targetPath: string): Promise<NodeFS.Stats | null> {
  try {
    return await NodeFSP.stat(targetPath);
  } catch {
    return null;
  }
}

async function listDiskEntriesLower(baseDir: string): Promise<Set<string>> {
  try {
    const entries = await NodeFSP.readdir(baseDir);
    return new Set(entries.map((entry) => entry.toLowerCase()));
  } catch {
    return new Set();
  }
}

async function ensureStarterContextFile(folderPath: string, groupName: string): Promise<string> {
  const contextPath = NodePath.join(folderPath, GROUP_CONTEXT_INDEX_FILE);
  try {
    await NodeFSP.writeFile(contextPath, buildStarterContextMarkdown(groupName), {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "EEXIST") throw error;
  }
  return contextPath;
}

function pickAvailableFolderName(desiredBase: string, takenLower: ReadonlySet<string>): string {
  if (!takenLower.has(desiredBase.toLowerCase())) return desiredBase;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${desiredBase} (${suffix})`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${desiredBase}-${NodeCrypto.randomBytes(3).toString("hex")}`;
}

export async function syncGroupContextFolders(
  baseDir: string,
  inputs: ReadonlyArray<GroupContextInput>,
  options: { readonly obsidianVaultName?: string; readonly now?: string } = {},
): Promise<ReadonlyArray<SyncedGroupContext>> {
  const resolvedBase = NodePath.resolve(baseDir);
  await NodeFSP.mkdir(resolvedBase, { recursive: true });

  const meta = await readGroupContextMeta(resolvedBase);
  const groupsMeta: Record<string, GroupContextMetaEntry> = { ...meta.groups };
  const diskLower = await listDiskEntriesLower(resolvedBase);
  const vaultName = resolveObsidianVaultName(resolvedBase, options.obsidianVaultName ?? "");
  const now = options.now ?? new Date().toISOString();

  // Deduplicate inputs by id (last wins).
  const byId = new Map<string, GroupContextInput>();
  for (const input of inputs) {
    const id = input.id.trim();
    const name = input.name.trim();
    if (!id || !name) continue;
    byId.set(id, { id, name });
  }

  let metaChanged = false;
  const results: Array<SyncedGroupContext> = [];

  for (const { id, name } of byId.values()) {
    const existing = groupsMeta[id];
    const desiredBase = sanitizeGroupFolderName(name, id);

    // Folder names claimed by *other* group IDs in metadata.
    const claimedByOthers = new Set<string>();
    for (const [otherId, entry] of Object.entries(groupsMeta)) {
      if (otherId !== id) claimedByOthers.add(entry.folderName.toLowerCase());
    }

    let folderName: string;
    if (existing) {
      const existingPath = childPathInsideBase(resolvedBase, existing.folderName);
      const existingStat = await pathStat(existingPath);

      if (existing.name !== name) {
        if (existingStat?.isDirectory()) {
          if (desiredBase === existing.folderName) {
            folderName = existing.folderName;
          } else if (desiredBase.toLowerCase() === existing.folderName.toLowerCase()) {
            // Case-only rename on case-insensitive filesystems (macOS APFS) requires a two-step hop.
            const tempPath = NodePath.join(
              resolvedBase,
              `.t3-rename-${process.pid}-${NodeCrypto.randomBytes(4).toString("hex")}`,
            );
            const targetPath = childPathInsideBase(resolvedBase, desiredBase);
            await NodeFSP.rename(existingPath, tempPath);
            await NodeFSP.rename(tempPath, targetPath);
            folderName = desiredBase;
          } else {
            const taken = new Set<string>([...claimedByOthers, ...diskLower]);
            taken.delete(existing.folderName.toLowerCase());
            folderName = pickAvailableFolderName(desiredBase, taken);
            const targetPath = childPathInsideBase(resolvedBase, folderName);
            await NodeFSP.rename(existingPath, targetPath);
            diskLower.delete(existing.folderName.toLowerCase());
            diskLower.add(folderName.toLowerCase());
          }
        } else {
          // Previously tracked folder is gone on disk; adopt unclaimed desiredBase or create fresh.
          const desiredPath = childPathInsideBase(resolvedBase, desiredBase);
          const desiredStat = await pathStat(desiredPath);
          if (desiredStat?.isDirectory() && !claimedByOthers.has(desiredBase.toLowerCase())) {
            folderName = desiredBase;
          } else {
            const taken = new Set<string>([...claimedByOthers, ...diskLower]);
            folderName = pickAvailableFolderName(desiredBase, taken);
            await NodeFSP.mkdir(childPathInsideBase(resolvedBase, folderName), { recursive: true });
            diskLower.add(folderName.toLowerCase());
          }
        }
        groupsMeta[id] = { folderName, name, updatedAt: now };
        metaChanged = true;
      } else {
        folderName = existing.folderName;
        if (!existingStat?.isDirectory()) {
          await NodeFSP.mkdir(existingPath, { recursive: true });
          diskLower.add(folderName.toLowerCase());
        }
      }
    } else {
      // New group ID: if an unclaimed folder with the exact sanitized name already exists on disk, adopt it.
      const desiredPath = childPathInsideBase(resolvedBase, desiredBase);
      const desiredStat = await pathStat(desiredPath);
      if (desiredStat?.isDirectory() && !claimedByOthers.has(desiredBase.toLowerCase())) {
        folderName = desiredBase;
      } else {
        const taken = new Set<string>([...claimedByOthers, ...diskLower]);
        folderName = pickAvailableFolderName(desiredBase, taken);
        await NodeFSP.mkdir(childPathInsideBase(resolvedBase, folderName), { recursive: true });
        diskLower.add(folderName.toLowerCase());
      }
      groupsMeta[id] = { folderName, name, updatedAt: now };
      metaChanged = true;
    }

    const folderPath = childPathInsideBase(resolvedBase, folderName);
    const contextPath = await ensureStarterContextFile(folderPath, name);
    const obsidianUrl = buildObsidianOpenUrl(
      vaultName,
      `${folderName}/${GROUP_CONTEXT_INDEX_FILE}`,
    );

    results.push({
      id,
      name,
      folderName,
      folderPath,
      contextPath,
      obsidianUrl,
    });
  }

  if (metaChanged) {
    await writeGroupContextMeta(resolvedBase, { version: 1, groups: groupsMeta });
  }

  return results;
}

export async function listTopicMarkdownFiles(folderPath: string): Promise<Array<string>> {
  const files: Array<string> = [];
  let entries: Array<NodeFS.Dirent>;
  try {
    entries = await NodeFSP.readdir(folderPath, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isFile()) {
      if (
        entry.name.toLowerCase().endsWith(".md") &&
        entry.name.toLowerCase() !== GROUP_CONTEXT_INDEX_FILE.toLowerCase()
      ) {
        files.push(entry.name);
      }
    } else if (entry.isDirectory()) {
      try {
        const nested = await NodeFSP.readdir(NodePath.join(folderPath, entry.name), {
          withFileTypes: true,
        });
        for (const sub of nested) {
          if (sub.name.startsWith(".") || !sub.isFile()) continue;
          if (sub.name.toLowerCase().endsWith(".md")) {
            files.push(`${entry.name}/${sub.name}`);
          }
        }
      } catch {
        // Ignore unreadable nested directories.
      }
    }
  }

  files.sort((a, b) => a.localeCompare(b));
  return files;
}

export async function resolveGroupContextForGroup(
  baseDir: string,
  input: GroupContextInput,
  options: { readonly obsidianVaultName?: string } = {},
): Promise<ResolvedGroupContext> {
  const [synced] = await syncGroupContextFolders(baseDir, [input], options);
  if (!synced) {
    throw new Error("Invalid group id or name");
  }

  const rawBuffer = await NodeFSP.readFile(synced.contextPath);
  const contextTruncated = rawBuffer.byteLength > MAX_INJECTED_CONTEXT_BYTES;
  const contextContent = contextTruncated
    ? rawBuffer.subarray(0, MAX_INJECTED_CONTEXT_BYTES).toString("utf8")
    : rawBuffer.toString("utf8");
  const topicFiles = await listTopicMarkdownFiles(synced.folderPath);

  const fingerprint = NodeCrypto.createHash("sha256")
    .update(synced.id)
    .update("\0")
    .update(synced.folderPath)
    .update("\0")
    .update(contextContent)
    .update("\0")
    .update(topicFiles.join("\n"))
    .digest("hex");

  const additionalContext = buildGroupAdditionalContext({
    name: synced.name,
    folderPath: synced.folderPath,
    contextPath: synced.contextPath,
    topicFiles,
    contextContent,
    contextTruncated,
  });

  return {
    ...synced,
    contextContent,
    contextTruncated,
    topicFiles,
    fingerprint,
    additionalContext,
  };
}
