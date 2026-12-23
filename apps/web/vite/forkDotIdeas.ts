// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeHttp from "node:http";
import type { Plugin } from "vite-plus";

import { decideDotIdea, dotIdeaError, dotIdeaErrorStatus, parseDotIdeas } from "./dotIdeasModel";

// Fork-only: the improvement ideas Pip's session review writes next to its memory, in
// `<dot folder>/insights/ideas.jsonl`. Pip's chat lists them and records my decision.

const DOTS_DIR =
  process.env.T3CODE_FORK_DOTS_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t3-dots");

/** The ideas file beside a dot's memory file, or an error for any path outside the dots folder. */
async function ideasFile(memory: unknown) {
  const wanted = (typeof memory === "string" ? memory : "").replace(/^~(?=\/)/, NodeOS.homedir());
  const resolved = NodePath.resolve(wanted);
  if (
    !resolved.startsWith(`${DOTS_DIR}${NodePath.sep}`) ||
    NodePath.basename(resolved) !== "memory.md"
  ) {
    throw dotIdeaError("Only a dot's own ideas", 400);
  }
  const root = await NodeFSP.realpath(DOTS_DIR);
  const folder = await NodeFSP.realpath(NodePath.dirname(resolved)).catch(() => null);
  if (folder === null || !folder.startsWith(`${root}${NodePath.sep}`)) {
    throw dotIdeaError("Outside the dots folder", 400);
  }
  return NodePath.join(folder, "insights", "ideas.jsonl");
}

const readRaw = (file: string) => NodeFSP.readFile(file, "utf8").catch(() => "");

function send(response: NodeHttp.ServerResponse, body: unknown, code = 200) {
  response.statusCode = code;
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

export function forkDotIdeasPlugin(): Plugin {
  // Decisions on one file run one at a time, so two quick clicks never lose one.
  let writing: Promise<unknown> = Promise.resolve();

  return {
    name: "t3code-fork:dot-ideas",
    apply: "serve",
    configureServer(server) {
      if (process.env.VITEST || server.config.mode === "test") return;

      server.middlewares.use("/__fork/dot-ideas.json", (request, response) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return send(response, { error: "GET only" }, 405);
        }
        const memory = new URL(request.url ?? "/", "http://local").searchParams.get("memory");
        void ideasFile(memory)
          .then(readRaw)
          .then((raw) => send(response, { ideas: parseDotIdeas(raw) }))
          .catch((error: unknown) =>
            send(
              response,
              { ideas: [], error: error instanceof Error ? error.message : String(error) },
              dotIdeaErrorStatus(error, 500),
            ),
          );
      });

      // Singular, so it never shadows the `.json` read above.
      server.middlewares.use("/__fork/dot-idea", (request, response) => {
        // A custom header and a JSON body force a CORS preflight, so other sites can't post.
        if (
          request.method !== "POST" ||
          request.headers["x-fork-action"] !== "1" ||
          !request.headers["content-type"]?.startsWith("application/json")
        ) {
          return send(response, { error: "POST JSON with x-fork-action only" }, 405);
        }
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        request.on("end", () => {
          const decide = async () => {
            const input = JSON.parse(raw || "{}") as Record<string, unknown>;
            const file = await ideasFile(input.memory);
            const next = decideDotIdea(
              await readRaw(file),
              { id: input.id, status: input.status, note: input.note },
              Date.now(),
            );
            const temp = `${file}.${process.pid}.tmp`;
            await NodeFSP.writeFile(temp, next.raw, { mode: 0o600 });
            await NodeFSP.rename(temp, file);
            return next.idea;
          };
          const run = writing.then(decide);
          writing = run.catch(() => undefined);
          void run
            .then((idea) => send(response, { idea }))
            .catch((error: unknown) =>
              send(
                response,
                { error: error instanceof Error ? error.message : String(error) },
                dotIdeaErrorStatus(error, 400),
              ),
            );
        });
      });
    },
  };
}
