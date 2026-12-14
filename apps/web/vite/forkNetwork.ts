// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

import {
  buildForkNetworkStatus,
  formatNetworkLabel,
  isPhysicalInterface,
  parseArpMac,
  parseDefaultRoute,
  parseIpconfigSummary,
  parseNetworkSetupAirport,
  sanitizeStoredNetworkConfig,
  type ForkNetworkStatus,
  type NetworkFingerprint,
  type StoredNetworkConfig,
} from "../src/forkFeatures/forkNetwork.logic";

// Fork-only: detects whether the machine is on its configured home network (unredacted SSID
// when available, or LAN default-gateway MAC via ARP on macOS where SSIDs are redacted) so Pip
// can hide message avatars automatically when away from home.
const NETWORK_FILE =
  process.env.T3CODE_FORK_NETWORK_FILE?.trim() ||
  NodePath.join(NodeOS.homedir(), ".t3-dots", "network.json");

const CMD_TIMEOUT_MS = 1_500;
const DETECT_CACHE_MS = 5_000;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const SAFE_IFACE_RE = /^[a-zA-Z0-9._-]{1,16}$/;

interface DetectedNetwork {
  readonly connected: boolean;
  readonly fingerprint: NetworkFingerprint | null;
}

let cachedDetection: { readonly at: number; readonly result: DetectedNetwork } | null = null;

function runCommand(file: string, args: ReadonlyArray<string>): Promise<string | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      file,
      [...args],
      { timeout: CMD_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function detectDarwinNetwork(): Promise<DetectedNetwork> {
  const [routeOut, en0SummaryOut] = await Promise.all([
    runCommand("/sbin/route", ["-n", "get", "default"]),
    runCommand("/usr/sbin/ipconfig", ["getsummary", "en0"]),
  ]);

  const route = routeOut ? parseDefaultRoute(routeOut) : null;
  const en0Summary = en0SummaryOut ? parseIpconfigSummary(en0SummaryOut) : null;

  let activeSummary = en0Summary;
  if (
    route &&
    route.iface !== "en0" &&
    isPhysicalInterface(route.iface) &&
    SAFE_IFACE_RE.test(route.iface)
  ) {
    const otherSummaryOut = await runCommand("/usr/sbin/ipconfig", ["getsummary", route.iface]);
    if (otherSummaryOut) {
      const parsed = parseIpconfigSummary(otherSummaryOut);
      if (parsed.active || parsed.routerIp || parsed.ssid || parsed.routerMac) {
        activeSummary = parsed;
      }
    }
  }

  let gatewayMac: string | undefined;
  const candidateIps: Array<string> = [];
  if (route && isPhysicalInterface(route.iface) && IPV4_RE.test(route.gateway)) {
    candidateIps.push(route.gateway);
  }
  if (activeSummary?.routerIp && !candidateIps.includes(activeSummary.routerIp)) {
    candidateIps.push(activeSummary.routerIp);
  }
  if (en0Summary?.routerIp && !candidateIps.includes(en0Summary.routerIp)) {
    candidateIps.push(en0Summary.routerIp);
  }

  for (const ip of candidateIps) {
    const arpOut = await runCommand("/usr/sbin/arp", ["-n", ip]);
    const mac = arpOut ? parseArpMac(arpOut) : undefined;
    if (mac) {
      gatewayMac = mac;
      break;
    }
  }

  if (!gatewayMac) {
    gatewayMac = activeSummary?.routerMac ?? en0Summary?.routerMac;
  }

  let ssid = activeSummary?.ssid ?? en0Summary?.ssid;
  // On older macOS where ipconfig omits SSID, fall back to networksetup; skip when macOS explicitly redacted it.
  if (!ssid && !en0Summary?.ssidRedacted && en0Summary?.isWifi && en0Summary.active) {
    const airportOut = await runCommand("/usr/sbin/networksetup", ["-getairportnetwork", "en0"]);
    ssid = airportOut ? parseNetworkSetupAirport(airportOut) : undefined;
  }

  const connected = Boolean(
    ssid || gatewayMac || activeSummary?.active || en0Summary?.active || route !== null,
  );
  const fingerprint: NetworkFingerprint | null =
    ssid || gatewayMac
      ? {
          ...(ssid ? { ssid } : {}),
          ...(gatewayMac ? { gatewayMac } : {}),
        }
      : null;

  return { connected, fingerprint };
}

export async function detectCurrentNetwork(options?: {
  readonly force?: boolean;
}): Promise<DetectedNetwork> {
  const now = Date.now();
  if (!options?.force && cachedDetection && now - cachedDetection.at < DETECT_CACHE_MS) {
    return cachedDetection.result;
  }
  const result =
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Dev-server plugin outside the Effect runtime.
    NodeOS.platform() === "darwin"
      ? await detectDarwinNetwork()
      : { connected: false, fingerprint: null };
  cachedDetection = { at: Date.now(), result };
  return result;
}

export async function readStoredNetworkConfig(file = NETWORK_FILE): Promise<StoredNetworkConfig> {
  try {
    return sanitizeStoredNetworkConfig(JSON.parse(await NodeFSP.readFile(file, "utf8")));
  } catch {
    return { home: null, homeOnly: false };
  }
}

export async function writeStoredNetworkConfig(
  config: StoredNetworkConfig,
  file = NETWORK_FILE,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await NodeFSP.rename(temp, file);
}

function sendJson(response: NodeHttp.ServerResponse, body: unknown, code = 200) {
  response.statusCode = code;
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

function readJsonBody(request: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
      if (raw.length > 16_384) reject(new Error("Request body too large"));
    });
    request.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(raw || "{}");
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("Expected JSON object"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.on("error", reject);
  });
}

async function computeStatus(options?: { readonly force?: boolean }): Promise<ForkNetworkStatus> {
  const [detected, stored] = await Promise.all([
    detectCurrentNetwork(options),
    readStoredNetworkConfig(),
  ]);
  return buildForkNetworkStatus({
    connected: detected.connected,
    current: detected.fingerprint,
    stored,
  });
}

async function applyMutation(
  body: Record<string, unknown>,
  defaultAction: "set" | undefined,
): Promise<
  { readonly status: ForkNetworkStatus } | { readonly error: string; readonly code: number }
> {
  const stored = await readStoredNetworkConfig();
  let nextHome = stored.home;
  let nextHomeOnly = stored.homeOnly;

  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : defaultAction;
  const detected = await detectCurrentNetwork({ force: true });

  if (action === "set") {
    if (!detected.fingerprint) {
      return { error: "No active network detected to save as Home.", code: 400 };
    }
    const label = formatNetworkLabel(detected.fingerprint, "home");
    nextHome = {
      ...detected.fingerprint,
      ...(label ? { label } : {}),
    };
  } else if (action === "clear") {
    nextHome = null;
  } else if (action !== undefined) {
    return { error: `Unknown action: ${action}`, code: 400 };
  }

  if (typeof body.homeOnly === "boolean") {
    nextHomeOnly = body.homeOnly;
  }

  const nextStored: StoredNetworkConfig = { home: nextHome, homeOnly: nextHomeOnly };
  await writeStoredNetworkConfig(nextStored);
  return {
    status: buildForkNetworkStatus({
      connected: detected.connected,
      current: detected.fingerprint,
      stored: nextStored,
    }),
  };
}

export function forkNetworkPlugin(): Plugin {
  return {
    name: "t3code-fork:network",
    apply: "serve",
    configureServer(server) {
      const handlePost = (
        request: NodeHttp.IncomingMessage,
        response: NodeHttp.ServerResponse,
        defaultAction: "set" | undefined,
      ) => {
        if (
          request.headers["x-fork-action"] !== "1" ||
          !request.headers["content-type"]?.startsWith("application/json")
        ) {
          return sendJson(response, { error: "JSON POST with x-fork-action only" }, 405);
        }
        void (async () => {
          try {
            const body = await readJsonBody(request);
            const outcome = await applyMutation(body, defaultAction);
            if ("error" in outcome) {
              sendJson(response, { error: outcome.error }, outcome.code);
              return;
            }
            sendJson(response, outcome.status);
          } catch (error) {
            sendJson(
              response,
              { error: error instanceof Error ? error.message : String(error) },
              400,
            );
          }
        })();
      };

      server.middlewares.use("/__fork/network/home", (request, response) => {
        if (request.method !== "POST") {
          return sendJson(response, { error: "POST only" }, 405);
        }
        handlePost(request, response, "set");
      });

      server.middlewares.use("/__fork/network.json", (request, response) => {
        if (request.method === "GET" || request.method === "HEAD") {
          const force = (request.url ?? "").includes("refresh=1");
          void computeStatus({ force }).then((status) => sendJson(response, status));
          return;
        }
        if (request.method !== "POST") {
          return sendJson(response, { error: "GET or POST only" }, 405);
        }
        handlePost(request, response, undefined);
      });
    },
  };
}
