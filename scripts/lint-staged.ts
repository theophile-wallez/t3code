// oxlint-disable effecttsgo/node-builtin-import -- a git hook entry point: it only spawns the linter and passes its exit code on
// Lints the staged files with the Effect build of Oxlint.
// A worktree's hook runs the main checkout's `vp`, which points NODE_PATH at that checkout's
// packages. The linter would load its Oxlint from there, so this starts it from this checkout
// with NODE_PATH cleared.
// Type-aware rules read every imported file from disk, so in a checkout shared with other agents
// their unstaged edits would fail (or pass) a commit that doesn't contain them. When anything
// besides the staged files differs from the index, the linter runs on a copy of the index instead.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const { NODE_PATH: _mainCheckoutPackages, ...env } = process.env;
const root = NodePath.join(import.meta.dirname, "..");
const files = process.argv.slice(2).map((file) => NodePath.relative(root, file));

const git = (args: ReadonlyArray<string>, input?: string) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    input,
    maxBuffer: 1024 * 1024 * 1024,
  });
const gitPaths = (args: ReadonlyArray<string>) =>
  git([...args, "-z"])
    .split("\0")
    .filter(Boolean);

const lint = (cwd: string) =>
  NodeChildProcess.spawnSync(
    process.execPath,
    [
      NodePath.join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
      "vp",
      "lint",
      "--no-error-on-unmatched-pattern",
      ...files,
    ],
    { cwd, env, stdio: "inherit" },
  ).status ?? 1;

// Recreates a node_modules folder from symlinks. pnpm's links are relative, so workspace packages
// resolve to the snapshot's copy while installed packages resolve to the real store.
const mirrorNodeModules = (from: string, to: string) => {
  NodeFS.mkdirSync(to, { recursive: true });
  for (const entry of NodeFS.readdirSync(from, { withFileTypes: true })) {
    const source = NodePath.join(from, entry.name);
    const target = NodePath.join(to, entry.name);
    if (entry.isSymbolicLink()) NodeFS.symlinkSync(NodeFS.readlinkSync(source), target);
    else if (entry.isDirectory() && entry.name.startsWith("@")) mirrorNodeModules(source, target);
    else NodeFS.symlinkSync(source, target);
  }
};

const lintIndexSnapshot = () => {
  const snapshot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-lint-staged-"));
  try {
    git(
      ["checkout-index", "-z", "--stdin", `--prefix=${snapshot}/`],
      git(["ls-files", "-z", "--", ":!:.repos"]),
    );
    // The working tree copies hold the formatter's output; lint-staged has already hidden
    // their unstaged hunks.
    for (const file of files) {
      NodeFS.rmSync(NodePath.join(snapshot, file), { force: true });
      NodeFS.cpSync(NodePath.join(root, file), NodePath.join(snapshot, file));
    }
    // Ignored files are installs and generated code the commit never contains.
    for (const ignored of gitPaths([
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ])) {
      const path = ignored.replace(/\/$/, "");
      if (path === ".repos" || path.startsWith(".repos/")) continue;
      const target = NodePath.join(snapshot, path);
      // Git also lists files inside an ignored folder that it already listed.
      if (NodeFS.existsSync(target)) continue;
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      if (NodePath.basename(path) === "node_modules")
        mirrorNodeModules(NodePath.join(root, path), target);
      else NodeFS.symlinkSync(NodePath.join(root, path), target);
    }
    return lint(snapshot);
  } finally {
    NodeFS.rmSync(snapshot, { recursive: true, force: true });
  }
};

const staged = new Set(files);
const otherChanges = [
  ...gitPaths(["diff", "--name-only"]),
  ...gitPaths(["ls-files", "--others", "--exclude-standard"]),
].some((path) => !staged.has(path));
process.exitCode = otherChanges ? lintIndexSnapshot() : lint(root);
