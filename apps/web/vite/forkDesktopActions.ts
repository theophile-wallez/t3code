// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import type * as NodeHttp from "node:http";
import type { Connect, Plugin } from "vite-plus";

import { DESKTOP_FRONTEND_HEADER } from "@t3tools/shared/devProxy";

// Electron's `t3code://app` custom-frontend proxy rejects non-GET requests with 404 before Vite.
// Serve Vite's live origin on signed GET `/__fork/origin.json` and allow desktop-origin CORS on `/__fork/*`.
const DESKTOP_PRODUCTION_ORIGIN = "t3code://app";
const DESKTOP_ORIGINS = new Set([DESKTOP_PRODUCTION_ORIGIN, "t3code-dev://app"]);
const ORIGIN_ROUTE = "/__fork/origin.json";
const ALLOWED_METHODS = "GET, POST, DELETE, OPTIONS";
const ALLOWED_HEADERS = "content-type, x-fork-action";

function firstHeaderValue(value: string | Array<string> | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const first = raw?.split(",")[0]?.trim();
  return first ? first : null;
}

export function resolveRequestOrigin(
  request: Pick<NodeHttp.IncomingMessage, "headers"> & { readonly socket?: unknown },
): string | null {
  const host =
    firstHeaderValue(request.headers["x-forwarded-host"]) ?? firstHeaderValue(request.headers.host);
  if (!host || /[\s/?#@]/.test(host)) return null;
  const forwardedProto = firstHeaderValue(request.headers["x-forwarded-proto"])?.toLowerCase();
  const encrypted = (request.socket as { readonly encrypted?: boolean } | undefined)?.encrypted;
  const proto =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : encrypted
        ? "https"
        : "http";
  return URL.parse(`${proto}://${host}`)?.origin ?? null;
}

function desktopAllowedOrigin(request: NodeHttp.IncomingMessage): string | null {
  const origin = request.headers.origin;
  if (typeof origin === "string") {
    return DESKTOP_ORIGINS.has(origin) ? origin : null;
  }
  // Production Electron strips `Origin: t3code://app` on outbound HTTP while Chromium still checks ACAO.
  // Browsers never omit `Origin` on cross-origin requests, and `t3code://app` never matches web origins.
  if (
    request.method === "OPTIONS" ||
    request.method === "POST" ||
    request.method === "DELETE" ||
    (request.method === "GET" && !request.headers[DESKTOP_FRONTEND_HEADER])
  ) {
    return DESKTOP_PRODUCTION_ORIGIN;
  }
  return null;
}

export function forkDesktopActionsPlugin(): Plugin {
  return {
    name: "t3code-fork:desktop-actions",
    apply: "serve",
    configureServer(server) {
      const handle: Connect.NextHandleFunction = (request, response, next) => {
        const url = request.url ?? "";
        if (!url.startsWith("/__fork/")) return next();
        const allowOrigin = desktopAllowedOrigin(request);
        if (!allowOrigin) {
          const origin = request.headers.origin;
          if (
            (request.method === "POST" || request.method === "DELETE") &&
            typeof origin === "string" &&
            origin !== resolveRequestOrigin(request)
          ) {
            response.statusCode = 403;
            response.setHeader("content-type", "application/json");
            response.end(
              JSON.stringify({
                error: `Cross-origin ${request.method} to /__fork/ is not allowed`,
              }),
            );
            return;
          }
          return next();
        }

        response.setHeader("Access-Control-Allow-Origin", allowOrigin);
        response.appendHeader("Vary", "Origin");
        if (request.method === "OPTIONS") {
          response.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
          response.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS);
          response.setHeader("Access-Control-Max-Age", "600");
          if (request.headers["access-control-request-private-network"] === "true") {
            response.setHeader("Access-Control-Allow-Private-Network", "true");
          }
          response.statusCode = 204;
          response.end();
          return;
        }
        next();
      };
      // Run ahead of Vite's built-in CORS middleware, which terminates OPTIONS without `t3code://app`.
      server.middlewares.stack.unshift({ route: "", handle });

      server.middlewares.use(ORIGIN_ROUTE, (request, response) => {
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.statusCode = 405;
          response.end(JSON.stringify({ error: "GET only" }));
          return;
        }
        response.end(JSON.stringify({ origin: resolveRequestOrigin(request) }));
      });
    },
  };
}
