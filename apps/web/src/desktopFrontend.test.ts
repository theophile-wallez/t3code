// oxlint-disable effecttsgo/node-builtin-import -- Run real Vite middleware with an isolated checkout and signing key.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_PROOF,
  DESKTOP_FRONTEND_WATCH_PATH,
  desktopViteClient,
  frontendProof,
} from "@t3tools/shared/devProxy";
import { createServer } from "vite-plus";
import { expect, it, vi } from "vite-plus/test";

import { desktopFrontendPlugin, worktreeKey } from "../vite/desktopFrontend";

it("keeps the same signing key across st_dev changes and migrates legacy dev-hashed keys", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-frontend-key-"),
  );
  const keysDir = NodePath.join(temp.path, "keys");
  const root = "/tmp/fake-checkout/apps/web";
  const ino = 123456;
  const birthtimeMs = 1700000000000;

  // Seed a legacy key hashed with [root, dev, ino, birthtimeMs] before migration.
  const { privateKey } = NodeCrypto.generateKeyPairSync("ml-dsa-44");
  const legacyId = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([root, 16777231, ino, birthtimeMs]))
    .digest("hex");
  await NodeFSP.mkdir(keysDir, { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(
    NodePath.join(keysDir, `${legacyId}.pem`),
    privateKey.export({ format: "pem", type: "pkcs8" }),
    { mode: 0o600 },
  );

  const migrated = worktreeKey(root, keysDir, { dev: 16777231, ino, birthtimeMs });
  const afterReboot = worktreeKey(root, keysDir, { dev: 16777233, ino, birthtimeMs });
  const recreated = worktreeKey(root, keysDir, {
    dev: 16777233,
    ino: ino + 1,
    birthtimeMs: birthtimeMs + 1000,
  });

  const expectedPub = NodeCrypto.createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .toString("base64url");
  expect(migrated.publicKey).toBe(expectedPub);
  expect(afterReboot.publicKey).toBe(expectedPub);
  expect(afterReboot.fingerprint).toBe(migrated.fingerprint);
  expect(recreated.publicKey).not.toBe(expectedPub);
});

it.each([
  { bundledDev: false, clientPath: "/@vite/client" },
  { bundledDev: true, clientPath: "/bundledDevClient.mjs" },
])(
  "signs $clientPath and streamed assets for the same desktop connection",
  async ({ bundledDev, clientPath }) => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-frontend-"),
    );
    const root = NodePath.join(temp.path, "web");
    await NodeFSP.mkdir(NodePath.join(root, "public"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(root, "index.html"),
      '<script type="module">export default 1</script>',
    );
    const asset = NodeCrypto.randomBytes(128 * 1024);
    await NodeFSP.writeFile(NodePath.join(root, "public/asset.bin"), asset);
    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [desktopFrontendPlugin(NodePath.join(temp.path, "keys"))],
      experimental: { bundledDev },
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null },
    });
    let connection: Response | undefined;
    try {
      await server.listen();
      const origin = server.resolvedUrls!.local[0]!;
      const request = async (path: string) => {
        const challenge = NodeCrypto.randomBytes(16).toString("hex");
        const response = await fetch(new URL(path, origin), {
          headers: { [DESKTOP_FRONTEND_HEADER]: challenge },
        });
        return { response, challenge };
      };
      const watch = await request(DESKTOP_FRONTEND_WATCH_PATH);
      connection = watch.response;
      const instance = connection.headers.get(DESKTOP_FRONTEND_HEADER)!;
      const key = NodeCrypto.createPublicKey({
        format: "der",
        type: "spki",
        key: Buffer.from(connection.headers.get(DESKTOP_FRONTEND_KEY)!, "base64url"),
      });
      expect(key.asymmetricKeyType).toBe("ml-dsa-44");
      const verify = (response: Response, proof: Uint8Array) => {
        expect(response.status).toBe(200);
        expect(response.headers.get(DESKTOP_FRONTEND_HEADER)).toBe(instance);
        const signature = Buffer.from(response.headers.get(DESKTOP_FRONTEND_PROOF)!, "base64url");
        expect(NodeCrypto.verify(null, proof, key, signature)).toBe(true);
      };
      verify(connection, frontendProof(watch.challenge, instance));
      const load = async (path: string) => {
        const { response, challenge } = await request(path);
        const body = Buffer.from(await response.arrayBuffer());
        const type = response.headers.get("content-type") ?? "";
        const digest = NodeCrypto.createHash("sha256").update(body).digest("hex");
        verify(response, frontendProof(challenge, instance, path, response.status, type, digest));
        return body;
      };
      expect((await load("/asset.bin?v=1")).equals(asset)).toBe(true);
      const client = await load(clientPath);
      const target = new URL(clientPath, "https://dev.example.ts.net");
      const rewritten = desktopViteClient(client.toString(), target);
      expect(rewritten).toContain(`new URL("${target.href}")`);
      expect(rewritten).toContain("const directSocketHost = socketHost;");
      // Bundled dev builds in the background and reads its state when done. Closing mid-read
      // rejects that unawaited read ("Failed to get bundle state"), so let the first build finish.
      const bundled = server.environments.client.bundledDev;
      if (bundled !== undefined) {
        await vi.waitFor(() => expect(bundled["initialBuildCompleted"]).toBe(true), {
          timeout: 10_000,
        });
      }
    } finally {
      await connection?.body?.cancel();
      await server.close();
    }
  },
);
