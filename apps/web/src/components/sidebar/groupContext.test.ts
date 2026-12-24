// oxlint-disable effecttsgo/node-builtin-import -- tests Vite dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  forkGroupContextPlugin,
  lookupThreadGroupFromStateDb,
} from "../../../vite/forkGroupContext";
import {
  GROUP_CONTEXT_INDEX_FILE,
  GROUP_CONTEXT_META_FILE,
  MAX_INJECTED_CONTEXT_BYTES,
  buildObsidianOpenUrl,
  readGroupContextMeta,
  resolveGroupContextForGroup,
  sanitizeGroupFolderName,
  syncGroupContextFolders,
} from "../../../vite/forkGroupContextModel";
import { extractSidebarGroupContextPayload } from "./groupContextClient";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const tempDirs: Array<string> = [];

async function makeTempDir(prefix = "t3-group-context-"): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("forkGroupContextModel", () => {
  it("sanitizes folder names for Obsidian and filesystem safety", () => {
    expect(sanitizeGroupFolderName("API redesign")).toBe("API redesign");
    expect(sanitizeGroupFolderName("Docs & Setup")).toBe("Docs & Setup");
    expect(sanitizeGroupFolderName("Phase 2: Search/index *test*?")).toBe(
      "Phase 2- Search-index test",
    );
    expect(sanitizeGroupFolderName("..hidden/name..")).toBe("hidden-name");
    expect(sanitizeGroupFolderName("...///...", "abc12345-def")).toBe("Group abc12345");
    expect(sanitizeGroupFolderName("   ")).toBe("Untitled Group");
    expect(sanitizeGroupFolderName("CON")).toBe("CON Group");
    expect(sanitizeGroupFolderName("a".repeat(120)).length).toBeLessThanOrEqual(80);
  });

  it("builds properly encoded obsidian://open URLs", () => {
    expect(buildObsidianOpenUrl("T3 Groups", "My Group/CONTEXT.md")).toBe(
      "obsidian://open?vault=T3%20Groups&file=My%20Group%2FCONTEXT.md",
    );
  });

  it("creates folders, preserves user edits, renames cleanly, resolves collisions, and never deletes", async () => {
    const baseDir = await makeTempDir();

    // 1. Initial sync creates folder + starter CONTEXT.md + hidden metadata.
    const first = await syncGroupContextFolders(baseDir, [
      { id: "g-alpha", name: "Alpha Work" },
      { id: "g-beta", name: "Beta: Research/Notes" },
    ]);
    expect(first.map((g) => g.folderName)).toEqual(["Alpha Work", "Beta- Research-Notes"]);

    const alphaContextPath = NodePath.join(baseDir, "Alpha Work", GROUP_CONTEXT_INDEX_FILE);
    const starter = await NodeFSP.readFile(alphaContextPath, "utf8");
    expect(starter).toContain("# Alpha Work");
    expect(starter).toContain("[[notes]]");

    // 2. Edit CONTEXT.md and add a topic file; re-syncing must never overwrite user content.
    const customContent = "# Alpha Work\n\nCustom user notes.\n";
    await NodeFSP.writeFile(alphaContextPath, customContent, "utf8");
    await NodeFSP.writeFile(
      NodePath.join(baseDir, "Alpha Work", "decisions.md"),
      "# Decisions\n",
      "utf8",
    );

    await syncGroupContextFolders(baseDir, [{ id: "g-alpha", name: "Alpha Work" }]);
    expect(await NodeFSP.readFile(alphaContextPath, "utf8")).toBe(customContent);

    // 3. Omitting g-beta from sync must NEVER delete its folder or files on disk.
    expect(NodeFS.existsSync(NodePath.join(baseDir, "Beta- Research-Notes", "CONTEXT.md"))).toBe(
      true,
    );

    // 4. Renaming g-alpha moves the folder with all files intact.
    const renamed = await syncGroupContextFolders(baseDir, [
      { id: "g-alpha", name: "Alpha Renamed" },
    ]);
    expect(renamed[0]?.folderName).toBe("Alpha Renamed");
    expect(NodeFS.existsSync(NodePath.join(baseDir, "Alpha Work"))).toBe(false);
    expect(
      await NodeFSP.readFile(NodePath.join(baseDir, "Alpha Renamed", "CONTEXT.md"), "utf8"),
    ).toBe(customContent);
    expect(NodeFS.existsSync(NodePath.join(baseDir, "Alpha Renamed", "decisions.md"))).toBe(true);

    // 5. Case-only rename updates folder name without losing files (including on APFS).
    const caseRenamed = await syncGroupContextFolders(baseDir, [
      { id: "g-alpha", name: "alpha renamed" },
    ]);
    expect(caseRenamed[0]?.folderName).toBe("alpha renamed");
    const entriesAfterCase = await NodeFSP.readdir(baseDir);
    expect(entriesAfterCase).toContain("alpha renamed");
    expect(
      await NodeFSP.readFile(NodePath.join(baseDir, "alpha renamed", "CONTEXT.md"), "utf8"),
    ).toBe(customContent);

    // 6. Distinct group ID with colliding name gets a disambiguated folder name.
    const colliding = await syncGroupContextFolders(baseDir, [
      { id: "g-alpha", name: "alpha renamed" },
      { id: "g-alpha-2", name: "Alpha Renamed" },
    ]);
    expect(colliding.map((g) => g.folderName)).toEqual(["alpha renamed", "Alpha Renamed (2)"]);

    // 7. Metadata file tracks every group ID cleanly.
    const meta = await readGroupContextMeta(baseDir);
    expect(Object.keys(meta.groups).sort()).toEqual(["g-alpha", "g-alpha-2", "g-beta"]);
    expect(NodeFS.existsSync(NodePath.join(baseDir, GROUP_CONTEXT_META_FILE))).toBe(true);
  });

  it("adopts an unclaimed existing folder on disk without overwriting its CONTEXT.md", async () => {
    const baseDir = await makeTempDir();
    const existingDir = NodePath.join(baseDir, "Existing Group");
    await NodeFSP.mkdir(existingDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(existingDir, "CONTEXT.md"),
      "# Handcrafted Context\n",
      "utf8",
    );

    const [synced] = await syncGroupContextFolders(baseDir, [
      { id: "g-existing", name: "Existing Group" },
    ]);
    expect(synced?.folderName).toBe("Existing Group");
    expect(await NodeFSP.readFile(synced!.contextPath, "utf8")).toBe("# Handcrafted Context\n");
  });

  it("resolves context with topic files, fingerprint updates, and truncation guard", async () => {
    const baseDir = await makeTempDir();
    const first = await resolveGroupContextForGroup(
      baseDir,
      { id: "g-1", name: "Sprint" },
      { obsidianVaultName: "T3 Groups" },
    );
    expect(first.topicFiles).toEqual([]);
    expect(first.additionalContext).toContain("## Shared T3 Group Context: Sprint");
    expect(first.additionalContext).toContain(first.folderPath);
    expect(first.contextTruncated).toBe(false);

    // Add topic files (top-level + 1-level nested) and edit CONTEXT.md -> fingerprint must change.
    await NodeFSP.writeFile(NodePath.join(first.folderPath, "notes.md"), "Notes\n", "utf8");
    await NodeFSP.mkdir(NodePath.join(first.folderPath, "research"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(first.folderPath, "research", "rfc.md"), "RFC\n", "utf8");
    await NodeFSP.writeFile(NodePath.join(first.folderPath, ".hidden.md"), "ignore\n", "utf8");

    const second = await resolveGroupContextForGroup(baseDir, { id: "g-1", name: "Sprint" });
    expect(second.topicFiles).toEqual(["notes.md", "research/rfc.md"]);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(second.additionalContext).toContain("`notes.md`, `research/rfc.md`");

    // Oversized CONTEXT.md is cleanly truncated.
    await NodeFSP.writeFile(
      first.contextPath,
      "x".repeat(MAX_INJECTED_CONTEXT_BYTES + 500),
      "utf8",
    );
    const huge = await resolveGroupContextForGroup(baseDir, { id: "g-1", name: "Sprint" });
    expect(huge.contextTruncated).toBe(true);
    expect(huge.additionalContext).toContain("truncated above");
  });
});

describe("extractSidebarGroupContextPayload", () => {
  it("picks the canonical active name and excludes archived or all-settled groups from sync list", () => {
    const payload = extractSidebarGroupContextPayload([
      {
        id: "t-old-settled",
        group: { id: "g1", name: "Old Name" },
        archivedAt: null,
        settledOverride: "settled",
        updatedAt: "2026-12-10T00:00:00Z",
      },
      {
        id: "t-active",
        group: { id: "g1", name: "Current Name" },
        archivedAt: null,
        settledOverride: null,
        updatedAt: "2026-12-15T00:00:00Z",
      },
      {
        id: "t-settled-only",
        group: { id: "g2", name: "Done Group" },
        archivedAt: null,
        settledOverride: "settled",
        updatedAt: "2026-12-14T00:00:00Z",
      },
      {
        id: "t-archived",
        group: { id: "g3", name: "Archived Group" },
        archivedAt: "2026-12-12T00:00:00Z",
        settledOverride: null,
        updatedAt: "2026-12-12T00:00:00Z",
      },
    ]);

    expect(payload.groups).toEqual([{ id: "g1", name: "Current Name" }]);
    expect(payload.threadGroups).toEqual({
      "t-active": { id: "g1", name: "Current Name" },
      "t-old-settled": { id: "g1", name: "Current Name" },
      "t-settled-only": { id: "g2", name: "Done Group" },
    });
  });
});

describe("forkGroupContextPlugin HTTP middleware", () => {
  async function startMiddlewareServer(options: Parameters<typeof forkGroupContextPlugin>[0]) {
    const handlers: Array<{
      route: string;
      fn: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, next: () => void) => void;
    }> = [];
    const middlewares = {
      use: (
        route: string,
        fn: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, next: () => void) => void,
      ) => {
        handlers.push({ route, fn });
      },
    };
    const plugin = forkGroupContextPlugin(options);
    const configureServer =
      typeof plugin.configureServer === "function"
        ? plugin.configureServer
        : plugin.configureServer?.handler;
    configureServer?.call({} as never, { middlewares } as never);

    const server = NodeHttp.createServer((req, res) => {
      const url = req.url ?? "/";
      let idx = 0;
      const next = () => {
        while (idx < handlers.length) {
          const entry = handlers[idx++]!;
          if (
            url === entry.route ||
            url.startsWith(`${entry.route}/`) ||
            url.startsWith(`${entry.route}?`)
          ) {
            req.url = url.slice(entry.route.length) || "/";
            entry.fn(req, res, next);
            return;
          }
        }
        res.statusCode = 404;
        res.end("Not found");
      };
      next();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
      origin: `http://127.0.0.1:${port}`,
      close: () =>
        new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
    };
  }

  it("handles sync, status, resolve (including live SQLite lookup), open, and feature toggle", async () => {
    const root = await makeTempDir();
    const baseDir = NodePath.join(root, "T3 Groups");
    const dbPath = NodePath.join(root, "statev2.sqlite");

    // Create a minimal SQLite DB matching orchestration_v2_projection_threads.
    const createSql = `
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        deleted_at TEXT,
        payload_json TEXT NOT NULL
      );
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('t-old', '2026-12-10T00:00:00Z', NULL, NULL, '{"group":{"id":"g-db","name":"Stale Name"},"settledOverride":"settled"}'),
        ('t-new', '2026-12-15T00:00:00Z', NULL, NULL, '{"group":{"id":"g-db","name":"Fresh Name"}}'),
        ('t-none', '2026-12-15T00:00:00Z', NULL, NULL, '{}'),
        ('t-sub', '2026-12-15T00:00:00Z', NULL, NULL, '{"lineage":{"parentThreadId":"t-new","rootThreadId":"t-new"}}'),
        ('t-subsub', '2026-12-15T00:00:00Z', NULL, NULL, '{"lineage":{"parentThreadId":"t-sub","rootThreadId":"t-new"}}'),
        ('t-orphan', '2026-12-15T00:00:00Z', NULL, NULL, '{"lineage":{"parentThreadId":"t-none"}}');
    `;
    await execFileAsync("sqlite3", [dbPath, createSql]);

    // Direct lookup prefers canonical active name even when querying the old settled thread.
    expect(await lookupThreadGroupFromStateDb(dbPath, "t-old")).toEqual({
      id: "g-db",
      name: "Fresh Name",
    });
    expect(await lookupThreadGroupFromStateDb(dbPath, "t-none")).toBeNull();
    // Delegated subagents inherit their nearest grouped ancestor's group.
    expect(await lookupThreadGroupFromStateDb(dbPath, "t-subsub")).toEqual({
      id: "g-db",
      name: "Fresh Name",
    });
    expect(await lookupThreadGroupFromStateDb(dbPath, "t-orphan")).toBeNull();

    let enabled = true;
    const opened: Array<string> = [];
    const srv = await startMiddlewareServer({
      baseDir: () => baseDir,
      obsidianVaultName: () => "T3 Groups",
      stateDbPath: () => dbPath,
      isEnabled: async () => enabled,
      openTarget: async (target) => {
        opened.push(target);
      },
    });

    try {
      // Missing x-fork-action rejected.
      const rejected = await fetch(`${srv.origin}/__fork/group-context/sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groups: [] }),
      });
      expect(rejected.status).toBe(405);

      // Sync creates folders and stores fallback thread map.
      const syncResp = await fetch(`${srv.origin}/__fork/group-context/sync`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
        body: JSON.stringify({
          groups: [{ id: "g-ui", name: "UI Group" }],
          threadGroups: { "t-mem": { id: "g-ui", name: "UI Group" } },
        }),
      });
      expect(syncResp.status).toBe(200);
      const syncBody = (await syncResp.json()) as {
        enabled: boolean;
        groups: Array<{ folderName: string }>;
      };
      expect(syncBody.enabled).toBe(true);
      expect(syncBody.groups.map((g) => g.folderName)).toEqual(["UI Group"]);

      // Resolve hits SQLite live for MCP/DB thread and creates folder automatically.
      const resolveDb = await fetch(`${srv.origin}/__fork/group-context/resolve?threadId=t-new`);
      expect(resolveDb.status).toBe(200);
      const resolveDbBody = (await resolveDb.json()) as {
        enabled: boolean;
        group: { id: string; name: string; folderName: string; additionalContext: string } | null;
      };
      expect(resolveDbBody.group?.id).toBe("g-db");
      expect(resolveDbBody.group?.folderName).toBe("Fresh Name");
      expect(resolveDbBody.group?.additionalContext).toContain("# Fresh Name");

      // Resolve falls back to synced memory map when thread isn't in DB.
      const resolveMem = await fetch(`${srv.origin}/__fork/group-context/resolve?threadId=t-mem`);
      const resolveMemBody = (await resolveMem.json()) as {
        group: { id: string; folderName: string } | null;
      };
      expect(resolveMemBody.group?.id).toBe("g-ui");

      // Ungrouped thread resolves to null.
      const resolveNone = await fetch(`${srv.origin}/__fork/group-context/resolve?threadId=t-none`);
      const resolveNoneBody = (await resolveNone.json()) as { group: unknown };
      expect(resolveNoneBody.group).toBeNull();

      // Open in Obsidian & Finder invoke openTarget with the exact URI / folder path.
      const openObsidian = await fetch(`${srv.origin}/__fork/group-context/open`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
        body: JSON.stringify({ id: "g-ui", name: "UI Group", target: "obsidian" }),
      });
      expect(openObsidian.status).toBe(200);

      const openFolder = await fetch(`${srv.origin}/__fork/group-context/open`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
        body: JSON.stringify({ id: "g-ui", name: "UI Group", target: "folder" }),
      });
      expect(openFolder.status).toBe(200);
      expect(opened).toEqual([
        "obsidian://open?vault=T3%20Groups&file=UI%20Group%2FCONTEXT.md",
        NodePath.join(baseDir, "UI Group"),
      ]);

      // Status lists tracked groups.
      const statusResp = await fetch(`${srv.origin}/__fork/group-context/status.json`);
      const statusBody = (await statusResp.json()) as {
        enabled: boolean;
        groups: Array<{ id: string }>;
      };
      expect(statusBody.enabled).toBe(true);
      expect(statusBody.groups.map((g) => g.id).sort()).toEqual(["g-db", "g-ui"]);

      // Feature switch off disables resolve and open cleanly.
      enabled = false;
      const disabledResolve = await fetch(
        `${srv.origin}/__fork/group-context/resolve?threadId=t-new`,
      );
      expect(await disabledResolve.json()).toEqual({ enabled: false, group: null });
      const disabledOpen = await fetch(`${srv.origin}/__fork/group-context/open`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fork-action": "1" },
        body: JSON.stringify({ id: "g-ui", name: "UI Group", target: "obsidian" }),
      });
      expect(disabledOpen.status).toBe(403);
    } finally {
      await srv.close();
      vi.restoreAllMocks();
    }
  });
});
