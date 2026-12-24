# Personal fork: custom frontend for the installed T3 Code desktop app

This checkout is a personal fork of T3 Code. Only its web frontend (`apps/web`) is used: the
installed T3 Code (Nightly) desktop app loads it from **View → Use Custom Frontend…**. The
desktop app supplies the backend, the desktop bridge, providers and settings. Read this before
the rest of AGENTS.md.

## What "change T3" means here

- The user is looking at this frontend in their everyday T3 window, which may be the very window
  running your thread. A broken build or a crash breaks their UI, so keep changes small and
  build before you hand back.
- Change the UI in `apps/web` (and shared packages it imports). Don't change `apps/server`,
  `apps/desktop` or provider code: the installed app doesn't run them, so those edits have no
  effect. If a feature needs server or bridge support the installed app lacks, say so instead of
  building it.
- Only call bridge methods and server APIs that the installed desktop app supports (guard newer
  optional bridge methods and capability-gated RPCs whenever `custom` is rebased ahead of the
  installed app).

## Every fork feature has a switch

Settings → Fork features turns each feature this fork adds on or off. When you add a
user-facing feature, register it in `apps/web/src/forkFeatures/forkFeatures.logic.ts` (on by
default: a key that isn't saved is on, so no migration) and gate it with `useForkFeature(id)`, or
`isForkFeatureOn(id)` outside React. Off must really remove it: hide its UI, entries and commands,
stop its polling, and wrap a page route in `forkFeaturePage(id, Page)`. Background work in a
`apps/web/vite/fork*.ts` plugin checks `forkFeatureRuns(id)` (the app mirrors the switches to
`~/.t3-dots/features.json`). Pure fixes don't get a switch.

## Branches and remotes

- Work on the `custom` branch (or a branch from it). It starts from an upstream release tag (or
  `upstream/main` when rebased ahead of the installed app).
- `origin` is the public GitHub fork. Whenever you land changes on `custom` (feature, bugfix, or
  nightly rebase), verify locally (tests, typecheck, lint, build), check that no private,
  org-specific, or secret strings and no work email addresses slipped into the diff or commit
  metadata (`git log origin/custom..custom`), then push `custom` to `origin` with
  `agent-push custom` (or `git push --force-with-lease origin custom` after a rebase).
- `upstream` is `pingdotgg/t3code`, with pushing turned off. Never push to it, never open PRs
  against it.

## How the user sees your change (hot reload)

- A Vite dev server for the main checkout runs all the time as a launchd service
  (`com.user.t3code-frontend`, log in `~/Library/Logs/t3code-frontend.log`), at
  `http://127.0.0.1:5733/`. The desktop app loads that URL: it is the user's everyday window, and
  every write to the main checkout reaches it. Don't start another `dev:web` in the main checkout,
  and never start a backend (`vp run dev`, `dev:server`, `dev:desktop`).
- **Never write to the main checkout.** No edits, `git add`, `git commit`, `git apply`, hooks,
  `vp fmt`/`check --fix`, checkout, stash or reset there: every write hot-reloads the user's
  window, and a multi-file edit landing one write at a time shows its half-done state
  (2026-12-23: a removed export crashed `/dot` before its importer was updated). Changes reach
  it as verified patches, in batches, through one integrator:
  1. `~/.t3-dots/bin/fork-promote new <name>`: a worktree in `~/.t3/worktrees/t3code/` holding
     the main checkout as it is now, uncommitted work included.
  2. Edit there. To see it, run `~/.t3-dots/bin/heavy-guard <sandbox>`, then `vp run dev:web` from
     the sandbox root (its own port, from the `[dev-runner]` output); stop it when done.
  3. Verify there (checks and tests below), then
     `fork-promote submit <name> --thread <your threadId> --subject "<commit subject>"`
     (`--body-file` for a body). If it no longer applies, `fork-promote sync <name>`, re-verify,
     submit again. A T3 worktree thread queues its `git diff` with `fork-promote enqueue`.
  4. Stop there. `fork-promote land` (launchd `com.user.fork-promote`, at most every 10 minutes,
     after 30 s without input) stacks the queue on `custom` in its own worktree, runs
     `vp run check apps/web`, `knip:check` and `i18n:check` on the result, commits each patch as
     its own signed commit, writes the batch to the main checkout in one `git apply` (one browser
     update) and pushes once. Your thread gets the SHA, or the error if your patch conflicts or
     breaks the checks (the others still land); then `fork-promote rm <name>`. Workers never
     commit or push from the main checkout.
- The dev server also guards the window (`apps/web/vite/hmrGuard.ts`): it holds hot updates to
  files the page has loaded, waits a second for edits to settle, and sends them together only
  once every import among them links. While held, the page keeps the last good version of those
  files, even across a reload, and shows an "Update held" toast. `curl -s
  127.0.0.1:5733/__fork/hmr-guard.json` says what is held and why: after a land it must report
  `clear`. The guard is a backstop, not a license to edit live: it can't catch runtime
  errors, and edits to files `vite.config.ts` imports restart the server unguarded.
- If the window doesn't update, restart the service:
  `launchctl kickstart -k gui/$UID/com.user.t3code-frontend`, then read the log.
- To let the user try a change before it lands, give them the sandbox's Local URL to paste into
  **View → Use Custom Frontend…**, and tell them to switch back to `http://127.0.0.1:5733/` once
  it has landed.
- `vp` lives in `~/.local/share/vite-plus/bin`. If it isn't on PATH, prefix
  `PATH="$HOME/.local/share/vite-plus/bin:$PATH"`. Don't source `~/.config/vite-plus/env` in a
  non-interactive shell: its zsh completion fails there.
- Fallback without Vite: `vp build` in `apps/web` writes `apps/web/dist`, which the user can load
  as a build folder instead.
- Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset, and keep hash routing.
- Check your change in the sandbox with `vp run check apps/web`, `vp run knip:check` and
  `vp run i18n:check`, then submit it. Upstream CI enforces the last two, so `vp run check:changed` fails
  on any drift they leave. Knip flags an export nothing imports: drop the `export` (tests count
  as importers). i18n flags fork copy missing from the catalogs: run `vp run i18n:generate` in
  `apps/web`, then `vp fmt apps/web/src/i18n/translations` (gt writes unformatted JSON), and submit
  the catalogs with the change. New keys keep their English seed in every locale.

## Local configuration

Org-specific and personal integration settings (GitHub org filter, CI/lgtm check names, team aliases, Slack workspace URL & review channels, Linear workspace slug & team keys, shared group context folder, and optional MCP connectors gateway) live outside git in `~/.t3-dots/fork-config.json` (mode `0600`). Copy `fork-config.example.json` to `~/.t3-dots/fork-config.json` and edit it for your setup; when absent, every integration falls back to empty defaults with no errors. The Vite dev server exposes the browser-safe subset at `/__fork/config.json` (connector helper paths stay server-side).

## Shared group context (Obsidian-ready folders + Claude Code hook)

When the **Shared group context** fork feature (`sidebarGroupContext`) is on, each active T3 sidebar thread group gets an Obsidian-ready Markdown folder under `~/Documents/T3 Groups/<sanitized-group-name>/` (configurable via `groupContext.baseDir` and `groupContext.obsidianVaultName` in `~/.t3-dots/fork-config.json`):

- `CONTEXT.md` is created once from a starter template and never overwritten. Treat it as a concise (~60–100 line) index linking topic files (`[[notes]]`, `[[decisions]]`, etc.) so parallel threads in the same group do not clobber each other.
- `<baseDir>/.t3-groups.json` maps `groupId -> folderName` so renaming a sidebar group renames its folder cleanly without losing files; deleting or ungrouping a group never deletes files on disk.
- Each sidebar group's `⋯` / right-click menu offers **Open in Obsidian** and **Open context folder** (served by `POST /__fork/group-context/open`).
- **Turn injection without cluttering chat bubbles:** install `apps/web/vite/t3GroupContextHook.sh` at `~/.claude/hooks/t3-group-context.sh` and register it on `UserPromptSubmit` and `SessionStart` in `~/.claude/settings.json`. On each prompt (UI-typed, thread moved between groups, or MCP-launched via `t3_thread_launch` / `t3_thread_send`), the hook queries `GET /__fork/group-context/resolve?threadId=$T3CODE_THREAD_ID` (which resolves the thread's current group (a delegated subagent thread takes its nearest grouped ancestor's) read-only from T3's `statev2.sqlite` projection with a frontend-synced fallback) and returns `hookSpecificOutput.additionalContext` only when the group or its files' fingerprint changed (or after `compact`). The hook fails open (`exit 0`) when the frontend is offline, when the feature switch is off, or in non-T3 sessions.

## Keep it in sync with upstream

`custom` can be updated onto the latest upstream nightly tag or `upstream/main` whenever the
desktop app updates — or even before the installed app updates, provided all verification checks
and wire-contract / desktop-bridge compatibility checks pass against the running app:

1. Fetch upstream (`git fetch upstream --tags`) and rebase `custom` onto the target tag or
   `upstream/main` in a trial worktree (`git -c rerere.enabled=true rebase <target>`). On a
   conflict in `apps/*/src/i18n/translations/*.json`, take upstream's side
   (`git checkout --ours -- <file>`; in a rebase "ours" is upstream) and go on: step 2 regenerates
   the fork's keys.
2. Run `vp i`, `vp run check apps/web`, `vp run knip:check`, `vp run i18n:check`, web unit + fork
   browser tests, `vp build` in `apps/web`, and verify wire contracts / optional desktop-bridge
   guards and `/__fork/*` routes. If i18n reports drift, regenerate and format the catalogs (see
   above) and commit them in the rebase's fix commit; if knip reports an export upstream stopped
   using, unexport or delete it there too.
3. In the main checkout (clean tree), create a backup branch (`git branch custom-backup-<date> custom`),
   move `custom` to the verified commit, run `vp i`, and restart the Vite service
   (`launchctl kickstart -k gui/$UID/com.user.t3code-frontend`).
4. Verify the live frontend log and `/__fork/*` health endpoints; if anything fails, roll `custom`
   back to the backup branch, re-run `vp i`, and kickstart again.
5. Audit commits for private/org/secret strings and work emails, then push `custom` to `origin`
   (`agent-push custom`, or `git push --force-with-lease origin custom` — never push backup
   branches or to `upstream`). Keep this file and the fork's commits; report conflicts resolved.

## Recovery

If the window is blank or broken, the user can choose **View → Restore Bundled Frontend**. The
app's crash screen also offers **Use bundled frontend**.
