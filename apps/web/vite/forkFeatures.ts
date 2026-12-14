// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

import {
  forkFeatureOn,
  sanitizeForkFeatureValues,
  type ForkFeatureId,
} from "../src/forkFeatures/forkFeatures.logic";

// Fork-only: the app's fork feature switches, mirrored here so the dev server's own background
// work (the Live events pump) stops while its feature is off, with the window closed too.
// A worktree's dev server can point this elsewhere so testing never pauses the real pump.
const FEATURES_FILE =
  process.env.T3CODE_FORK_FEATURES_FILE?.trim() ||
  NodePath.join(NodeOS.homedir(), ".t3-dots", "features.json");

async function readForkFeatures(): Promise<Record<string, boolean>> {
  try {
    return sanitizeForkFeatureValues(JSON.parse(await NodeFSP.readFile(FEATURES_FILE, "utf8")));
  } catch {
    return {};
  }
}

export async function forkFeatureRuns(id: ForkFeatureId) {
  return forkFeatureOn(await readForkFeatures(), id);
}

async function writeForkFeatures(values: Record<string, boolean>) {
  await NodeFSP.mkdir(NodePath.dirname(FEATURES_FILE), { recursive: true, mode: 0o700 });
  const temp = `${FEATURES_FILE}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify(values, null, 2), { mode: 0o600 });
  await NodeFSP.rename(temp, FEATURES_FILE);
}

export function forkFeaturesPlugin(): Plugin {
  return {
    name: "t3code-fork:features",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__fork/features.json", (request, response) => {
        const send = (body: unknown, code = 200) => {
          response.statusCode = code;
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(body));
        };
        if (request.method === "GET") {
          void readForkFeatures().then((values) => send({ values }));
          return;
        }
        if (request.method !== "POST") return send({ error: "GET or POST only" }, 405);
        // A JSON body makes cross-site pages preflight, which the dev server's CORS refuses.
        if (!request.headers["content-type"]?.startsWith("application/json")) {
          return send({ error: "JSON only" }, 415);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          void (async () => {
            try {
              const body = JSON.parse(raw || "{}") as { values?: unknown };
              const values = sanitizeForkFeatureValues(body.values);
              await writeForkFeatures(values);
              send({ values });
            } catch (error) {
              send({ error: error instanceof Error ? error.message : String(error) }, 400);
            }
          })();
        });
      });
    },
  };
}
