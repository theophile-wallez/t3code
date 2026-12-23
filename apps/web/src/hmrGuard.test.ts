// oxlint-disable effecttsgo/node-builtin-import -- drives a real dev server over files on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { createServer, type HotPayload } from "vite-plus";
import { expect, it } from "vite-plus/test";

import { hmrGuardPlugin } from "../vite/hmrGuard";
import { HMR_GUARD_EVENT, type HmrGuardStatus } from "./lib/hmrGuardChannel";

it("holds an edit that removes an export until its importer follows, then sends both at once", async () => {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-hmr-guard-")),
  );
  const logic = NodePath.join(root, "logic.ts");
  const view = NodePath.join(root, "view.ts");
  await NodeFSP.writeFile(logic, "export const greeting: string = 'hi';\n");
  await NodeFSP.writeFile(
    view,
    "import { greeting } from './logic';\nexport const shown = greeting;\nimport.meta.hot?.accept();\n",
  );
  const server = await createServer({
    configFile: false,
    root,
    logLevel: "silent",
    server: { watch: null },
    plugins: [hmrGuardPlugin({ debounceMs: 0 })],
  });

  try {
    const client = server.environments.client;
    const sent: HotPayload[] = [];
    const waiters: Array<{ match: (payload: HotPayload) => boolean; resolve: () => void }> = [];
    const send = client.hot.send.bind(client.hot);
    client.hot.send = ((...args: [HotPayload] | [string, unknown]) => {
      const payload: HotPayload =
        typeof args[0] === "string"
          ? { type: "custom", event: args[0], data: args[1] }
          : (args[0] as HotPayload);
      sent.push(payload);
      for (const waiter of waiters.splice(0)) {
        if (waiter.match(payload)) waiter.resolve();
        else waiters.push(waiter);
      }
      return send(...(args as [HotPayload]));
    }) as typeof client.hot.send;
    const nextPayload = (match: (payload: HotPayload) => boolean) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      waiters.push({ match, resolve });
      return promise;
    };
    const guardStatus = (payload: HotPayload) =>
      payload.type === "custom" && payload.event === HMR_GUARD_EVENT
        ? (payload.data as HmrGuardStatus)
        : undefined;

    await client.transformRequest("/view.ts");
    await client.transformRequest("/logic.ts");

    // Step one of a two-step edit: the export goes away before its importer is updated.
    const held = nextPayload((payload) => guardStatus(payload)?.state === "held");
    await NodeFSP.writeFile(logic, "export const salutation: string = 'hi';\n");
    server.watcher.emit("change", logic);
    await held;

    const status = guardStatus(sent.at(-1)!);
    expect(status?.state === "held" && status.problems).toEqual([
      `view.ts imports "greeting" from "./logic", which no longer exports it`,
    ]);
    expect(sent.filter((payload) => payload.type !== "custom")).toEqual([]);
    // A reload while held still gets the module that links.
    expect((await client.transformRequest("/logic.ts"))?.code).toContain("greeting");

    // Step two: the importer follows, and both changes go out in one update.
    const update = nextPayload((payload) => payload.type === "update");
    const released = nextPayload((payload) => {
      const next = guardStatus(payload);
      return next?.state === "clear" && next.released;
    });
    await NodeFSP.writeFile(
      view,
      "import { salutation } from './logic';\nexport const shown = salutation;\nimport.meta.hot?.accept();\n",
    );
    server.watcher.emit("change", view);
    await Promise.all([update, released]);

    const updates = sent.filter((payload) => payload.type === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.type === "update" && updates[0].updates.map((u) => u.path)).toContain(
      "/view.ts",
    );
    expect((await client.transformRequest("/logic.ts"))?.code).toContain("salutation");
  } finally {
    await server.close();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
