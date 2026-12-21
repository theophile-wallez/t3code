// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import type { Plugin } from "vite-plus";

import { expandHome, readForkConfig } from "./forkConfig";

// Fork-only: optional MCP connectors gateway configured in ~/.t3-dots/fork-config.json.
// When headersHelper is set, the dev server invokes it locally so credentials never reach the browser.
const run = NodeUtil.promisify(NodeChildProcess.execFile);

export function connectorsConfigured(): boolean {
  return readForkConfig().connectors.gatewayUrl.length > 0;
}

/** The body, or the gateway's `proxy-status` details when the body is empty. */
async function failureDetail(response: Response) {
  const body = (await response.text().catch(() => "")).trim().slice(0, 200);
  if (body) return body;
  return /details="([^"]*)"/.exec(response.headers.get("proxy-status") ?? "")?.[1] ?? "";
}

/** Opens one MCP session on a connector; the returned `call` runs a tool and parses its JSON. */
export async function openConnectorSession(connector: "slack" | "linear" | "google_calendar") {
  const { gatewayUrl, headersHelper } = readForkConfig().connectors;
  if (!gatewayUrl) throw new Error("Connectors gateway is not configured");
  let headers: Record<string, string> = {};
  if (headersHelper) {
    try {
      const { stdout } = await run(expandHome(headersHelper), { timeout: 10_000 });
      headers = JSON.parse(stdout) as Record<string, string>;
    } catch (error) {
      throw new Error(
        `${connector} gateway headersHelper failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  const url = `${gatewayUrl}/${connector}/mcp`;
  const post = (body: unknown, session?: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify(body),
    });
  const init = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t3-sidebar", version: "1" },
    },
  });
  if (!init.ok) {
    const detail = await failureDetail(init);
    throw new Error(
      `${connector} gateway answered ${init.status} on initialize${detail ? `: ${detail}` : ""}`,
    );
  }
  const session = init.headers.get("mcp-session-id") ?? undefined;
  await init.text();
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
  let id = 1;
  const invoke = async (name: string, args: Record<string, unknown>) => {
    id += 1;
    const response = await post(
      { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
      session,
    );
    if (!response.ok) {
      const detail = await failureDetail(response);
      throw new Error(
        `${connector} gateway answered ${response.status} on ${name}${detail ? `: ${detail}` : ""}`,
      );
    }
    const answer = (await response.json()) as {
      result?: {
        content?: Array<{ text?: string }>;
        structuredContent?: Record<string, unknown>;
        isError?: boolean;
      };
      error?: { message?: string };
    };
    const content = answer.result?.content?.[0]?.text;
    if (answer.error || answer.result?.isError || !content) {
      throw new Error(answer.error?.message ?? content ?? `${connector} ${name} failed`);
    }
    return { content, structured: answer.result?.structuredContent };
  };
  /** Runs a tool and returns its text answer as is. */
  const text = async (name: string, args: Record<string, unknown>) =>
    (await invoke(name, args)).content;
  /** Runs a tool and returns its `structuredContent`, for tools whose text isn't JSON. */
  const structured = async (name: string, args: Record<string, unknown>) => {
    const answer = await invoke(name, args);
    if (!answer.structured) throw new Error(`${connector} ${name} returned no structured content`);
    return answer.structured;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> =>
    JSON.parse(await text(name, args));
  return Object.assign(call, { text, structured });
}

// Last outcome of each integration, so the sidebar can say when one is failing instead of
// quietly showing nothing.
const failures = new Map<string, { readonly error: string; readonly at: number }>();

export function reportIntegration(name: string, error: unknown | null) {
  if (error === null) failures.delete(name);
  else
    failures.set(name, {
      error: error instanceof Error ? error.message : String(error),
      at: Date.now(),
    });
}

export function forkIntegrationsStatusPlugin(): Plugin {
  return {
    name: "t3code-fork:integrations-status",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__fork/status.json", (_request, response) => {
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        response.end(
          JSON.stringify({
            failures: [...failures].map(([name, failure]) => ({ name, ...failure })),
          }),
        );
      });
    },
  };
}
