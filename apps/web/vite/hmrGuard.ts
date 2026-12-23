// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  parseSync,
  searchForWorkspaceRoot,
  transformWithOxc,
  type DevEnvironment,
  type EnvironmentModuleNode,
  type ESTree,
  type Plugin,
  type ViteDevServer,
} from "vite-plus";

import {
  HMR_GUARD_EVENT,
  HMR_GUARD_FORCE_EVENT,
  HMR_GUARD_SYNC_EVENT,
  type HmrGuardStatus,
} from "../src/lib/hmrGuardChannel";

// Fork-only. Agents edit the checkout :5733 serves one write at a time; holding hot updates until
// every import among the edited files and their importers links keeps a half-done edit off the
// page. Held files serve their last good source, so a reload or lazy route stays coherent too.
// Type errors don't break a running page and aren't checked.

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
// Specifiers that must resolve to a file of this repo; bare package names may be prebundled deps.
const LOCAL_SPECIFIER = /^(?:\.{1,2}\/|\/|~\/)/;

interface ImportEntry {
  readonly specifier: string;
  /** Names the importer reads; `default` for a default import. Empty for side-effect imports. */
  readonly names: readonly string[];
  readonly reexport: boolean;
}

interface ModuleRecord {
  readonly code: string;
  readonly error?: string;
  readonly exports: ReadonlySet<string>;
  readonly starSpecifiers: readonly string[];
  readonly imports: readonly ImportEntry[];
}

function exportName(node: ESTree.ModuleExportName): string {
  return node.type === "Literal" ? String(node.value) : node.name;
}

function collectBindingNames(pattern: ESTree.BindingPattern, names: Set<string>) {
  switch (pattern.type) {
    case "Identifier":
      names.add(pattern.name);
      return;
    case "AssignmentPattern":
      collectBindingNames(pattern.left, names);
      return;
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element === null) continue;
        collectBindingNames(element.type === "RestElement" ? element.argument : element, names);
      }
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        collectBindingNames(
          property.type === "RestElement" ? property.argument : property.value,
          names,
        );
      }
  }
}

/** Reads the runtime imports and exports of a module after TypeScript is stripped. */
function analyzeModuleCode(file: string, code: string): Omit<ModuleRecord, "code" | "error"> {
  const exports = new Set<string>();
  const starSpecifiers: string[] = [];
  const imports: ImportEntry[] = [];
  const parsed = parseSync(file, code, { lang: "js", sourceType: "module" });
  if (parsed.errors.length > 0) throw new Error(parsed.errors[0]!.message);
  for (const statement of parsed.program.body) {
    switch (statement.type) {
      case "ImportDeclaration":
        imports.push({
          specifier: statement.source.value,
          names: statement.specifiers.flatMap((specifier) =>
            specifier.type === "ImportSpecifier"
              ? [exportName(specifier.imported)]
              : specifier.type === "ImportDefaultSpecifier"
                ? ["default"]
                : [],
          ),
          reexport: false,
        });
        break;
      case "ExportDefaultDeclaration":
        exports.add("default");
        break;
      case "ExportAllDeclaration":
        if (statement.exported) exports.add(exportName(statement.exported));
        else starSpecifiers.push(statement.source.value);
        imports.push({ specifier: statement.source.value, names: [], reexport: true });
        break;
      case "ExportNamedDeclaration": {
        const declaration = statement.declaration;
        if (declaration?.type === "VariableDeclaration") {
          for (const declarator of declaration.declarations) {
            collectBindingNames(declarator.id, exports);
          }
        } else if (
          (declaration?.type === "FunctionDeclaration" ||
            declaration?.type === "ClassDeclaration") &&
          declaration.id
        ) {
          exports.add(declaration.id.name);
        }
        for (const specifier of statement.specifiers) exports.add(exportName(specifier.exported));
        if (statement.source) {
          imports.push({
            specifier: statement.source.value,
            names: statement.specifiers.map((specifier) => exportName(specifier.local)),
            reexport: true,
          });
        }
        break;
      }
    }
  }
  return { exports, starSpecifiers, imports };
}

interface HmrGuardOptions {
  /** Quiet period after the last edit before the batch is checked. */
  readonly debounceMs?: number;
}

export function hmrGuardPlugin(options: HmrGuardOptions = {}): Plugin {
  const debounceMs = options.debounceMs ?? 1_000;
  let server: ViteDevServer | undefined;
  let repoRoot = "";
  // Edited files whose updates are held, with the modules each update would have sent.
  const pending = new Map<string, EnvironmentModuleNode[]>();
  // Last source of each file the page could have loaded, served for held files.
  const lastGood = new Map<string, string>();
  const records = new Map<string, ModuleRecord>();
  let problems: string[] = [];
  let heldSince = 0;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let primeTimer: ReturnType<typeof setTimeout> | undefined;
  let replaying: string | undefined;
  let releasing: { file: string; modules: EnvironmentModuleNode[] } | undefined;

  const client = (): DevEnvironment => server!.environments.client;
  const relative = (file: string) => NodePath.relative(repoRoot, file);
  const isSource = (file: string) =>
    NodePath.isAbsolute(file) && SOURCE_FILE.test(file) && !file.includes("/node_modules/");

  const status = (released = false): HmrGuardStatus =>
    pending.size > 0 && problems.length > 0
      ? { state: "held", files: [...pending.keys()].map(relative), problems, heldSince }
      : { state: "clear", released };

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void settle(), debounceMs);
  }

  async function readRecord(file: string): Promise<ModuleRecord | undefined> {
    let code: string;
    try {
      code = await NodeFSP.readFile(file, "utf8");
    } catch {
      return undefined;
    }
    const cached = records.get(file);
    if (cached?.code === code) return cached;
    let record: ModuleRecord;
    try {
      const transformed = await transformWithOxc(
        code,
        file,
        { sourcemap: false, jsx: { runtime: "automatic" } },
        undefined,
        server!.config,
      );
      record = { code, ...analyzeModuleCode(file, transformed.code) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record = { code, error: message, exports: new Set(), starSpecifiers: [], imports: [] };
    }
    records.set(file, record);
    return record;
  }

  // A file of this repo the specifier points at, `null` when it can't resolve, or undefined for
  // targets whose exports aren't checked (packages, virtual modules, queried assets, styles).
  // Editing a widely imported file checks all its importers, so successful lookups are cached.
  const resolutions = new Map<string, string | undefined>();
  async function resolveSource(specifier: string, importer: string) {
    const key = `${importer}\0${specifier}`;
    if (resolutions.has(key)) return resolutions.get(key);
    const resolved = await client().pluginContainer.resolveId(specifier, importer);
    if (!resolved) return LOCAL_SPECIFIER.test(specifier) ? null : undefined;
    const id = resolved.id;
    const source = resolved.external || id.includes("?") || !isSource(id) ? undefined : id;
    resolutions.set(key, source);
    return source;
  }

  async function exportsOf(
    file: string,
    seen = new Set<string>(),
  ): Promise<{ names: Set<string>; open: boolean } | undefined> {
    const record = await readRecord(file);
    if (!record) return undefined;
    const names = new Set(record.exports);
    let open = record.error !== undefined;
    if (seen.has(file)) return { names, open };
    seen.add(file);
    for (const specifier of record.starSpecifiers) {
      const target = await resolveSource(specifier, file);
      const starred = target ? await exportsOf(target, seen) : undefined;
      if (!starred) {
        open = true;
        continue;
      }
      for (const name of starred.names) if (name !== "default") names.add(name);
      open ||= starred.open;
    }
    return { names, open };
  }

  async function findProblems(): Promise<string[]> {
    const found: string[] = [];
    const changed = new Set(pending.keys());
    const checked = new Set<string>();
    const queue = [...changed];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (checked.has(file)) continue;
      checked.add(file);
      const own = changed.has(file);
      const record = await readRecord(file);
      if (own) {
        for (const mod of client().moduleGraph.getModulesByFile(file) ?? []) {
          for (const importer of mod.importers) {
            if (importer.file && isSource(importer.file)) queue.push(importer.file);
          }
        }
      }
      if (!record) continue;
      if (record.error) {
        if (own) found.push(`${relative(file)}: ${record.error.split("\n").slice(0, 3).join(" ")}`);
        continue;
      }
      for (const entry of record.imports) {
        const target = await resolveSource(entry.specifier, file);
        if (target === null) {
          found.push(`${relative(file)} imports "${entry.specifier}", which does not exist`);
          continue;
        }
        // Importers that didn't change only need their links into the changed files checked.
        if (target === undefined || (!own && !changed.has(target))) continue;
        if (entry.reexport && !changed.has(file)) {
          // Its exports follow the changed file, so its own importers need checking too.
          changed.add(file);
          checked.delete(file);
          queue.push(file);
        }
        if (entry.names.length === 0) continue;
        const exported = await exportsOf(target);
        if (!exported) {
          found.push(`${relative(file)} imports "${entry.specifier}", which does not exist`);
          continue;
        }
        if (exported.open) continue;
        for (const name of entry.names) {
          if (!exported.names.has(name)) {
            found.push(
              `${relative(file)} imports "${name}" from "${entry.specifier}", which no longer exports it`,
            );
          }
        }
      }
    }
    return found;
  }

  async function settle() {
    if (pending.size === 0) return;
    const checking = generation;
    let found: string[];
    try {
      found = await findProblems();
    } catch (error) {
      // A guard bug must not freeze the page: release and report it.
      server!.config.logger.error(`[hmr-guard] check failed, releasing: ${String(error)}`);
      found = [];
    }
    if (checking !== generation) return; // newer edits arrived; their timer checks again
    if (found.length > 0) {
      const changedProblems = found.join("\n") !== problems.join("\n");
      problems = found;
      if (changedProblems) {
        server!.config.logger.warn(
          `[hmr-guard] holding ${pending.size} edited file(s), the page keeps their last good version:\n  ${found.join("\n  ")}`,
          { timestamp: true },
        );
        client().hot.send(HMR_GUARD_EVENT, status());
      }
      return;
    }
    release();
  }

  function release() {
    clearTimeout(timer);
    const files = [...pending.keys()];
    const modules = [...new Set([...pending.values()].flat())];
    const wasHeld = problems.length > 0;
    pending.clear();
    problems = [];
    for (const file of files) {
      const record = records.get(file);
      if (record) lastGood.set(file, record.code);
      else lastGood.delete(file);
      // Drop transforms of the last good source served while held.
      client().moduleGraph.onFileChange(file);
    }
    if (wasHeld) {
      server!.config.logger.info(`[hmr-guard] released ${files.length} held file(s)`, {
        timestamp: true,
      });
    }
    if (modules.length > 0) {
      // Replaying one file's change lets Vite send every held module in one update, under one
      // timestamp, so the page never imports a new module next to a stale sibling.
      const trigger = files.find((file) => lastGood.has(file));
      if (trigger) {
        replaying = trigger;
        releasing = { file: trigger, modules };
        server!.watcher.emit("change", trigger);
      } else {
        for (const mod of modules) void client().reloadModule(mod);
      }
    }
    client().hot.send(HMR_GUARD_EVENT, status(true));
  }

  async function primeLastGood() {
    for (const file of client().moduleGraph.fileToModulesMap.keys()) {
      if (lastGood.has(file) || pending.has(file) || !isSource(file)) continue;
      try {
        lastGood.set(file, await NodeFSP.readFile(file, "utf8"));
      } catch {
        // Deleted since it was imported; nothing to keep.
      }
    }
  }

  return {
    name: "t3code:hmr-guard",
    apply: (config, env) =>
      env.command === "serve" &&
      !env.isPreview &&
      config.mode !== "test" &&
      config.server?.hmr !== false,
    enforce: "pre",
    configResolved(config) {
      repoRoot = searchForWorkspaceRoot(config.root);
    },
    configureServer(devServer) {
      if (devServer.config.experimental.bundledDev) return;
      server = devServer;
      const hot = devServer.environments.client.hot;
      hot.on(HMR_GUARD_SYNC_EVENT, (_data, sender) => sender.send(HMR_GUARD_EVENT, status()));
      hot.on(HMR_GUARD_FORCE_EVENT, () => {
        if (pending.size === 0) return;
        devServer.config.logger.warn("[hmr-guard] releasing held files on request", {
          timestamp: true,
        });
        release();
      });
      devServer.middlewares.use("/__fork/hmr-guard.json", (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ...status(), pending: [...pending.keys()].map(relative) }));
      });
    },
    watchChange(file, change) {
      if (!server || this.environment.name !== "client") return;
      if (change.event !== "update") resolutions.clear();
      if (replaying === file) {
        replaying = undefined;
        return;
      }
      if (!isSource(file)) return;
      const inPageGraph = (client().moduleGraph.getModulesByFile(file)?.size ?? 0) > 0;
      if (!pending.has(file) && !inPageGraph) return;
      if (server.config.configFileDependencies.includes(file)) return; // Vite restarts instead
      if (pending.size === 0) heldSince = Date.now();
      if (!pending.has(file)) pending.set(file, []);
      generation += 1;
      schedule();
    },
    hotUpdate: {
      order: "post",
      handler({ file, modules }) {
        if (this.environment.name !== "client") return;
        if (releasing?.file === file) {
          const held = releasing.modules;
          releasing = undefined;
          return [...new Set([...modules, ...held])];
        }
        const held = pending.get(file);
        if (!held) return;
        for (const mod of modules) if (!held.includes(mod)) held.push(mod);
        return [];
      },
    },
    load(id) {
      if (this.environment.name !== "client" || pending.size === 0) return;
      const [file = id, query] = id.split("?");
      if (query && !query.startsWith("tsr-split")) return;
      const code = pending.has(file) ? lastGood.get(file) : undefined;
      if (code !== undefined) return { code };
    },
    transform(code, id) {
      if (!server || this.environment.name !== "client" || id.includes("?")) return;
      if (pending.has(id) || !isSource(id)) return;
      lastGood.set(id, code);
      // Keep a copy of files the page imports but hasn't loaded yet (lazy routes), too.
      clearTimeout(primeTimer);
      primeTimer = setTimeout(() => void primeLastGood(), 3_000);
    },
  };
}
