// oxlint-disable t3code/no-untranslated-copy -- Fork-only network matching logic, English only.
// No Node imports: both the Vite dev-server plugin and browser code read these helpers.

export type PipMessageAvatarMode = "always" | "home" | "never";

export interface NetworkFingerprint {
  readonly ssid?: string;
  readonly gatewayMac?: string;
  readonly label?: string;
}

export interface StoredNetworkConfig {
  readonly home: NetworkFingerprint | null;
  readonly homeOnly: boolean;
}

export interface ForkNetworkStatus {
  readonly connected: boolean;
  readonly isHome: boolean;
  readonly currentLabel: string | null;
  readonly homeConfigured: boolean;
  readonly homeLabel: string | null;
  readonly homeOnly: boolean;
}

export interface DefaultRouteInfo {
  readonly gateway: string;
  readonly iface: string;
}

export interface IpconfigSummaryInfo {
  readonly ssid?: string;
  readonly ssidRedacted: boolean;
  readonly routerIp?: string;
  readonly routerMac?: string;
  readonly active: boolean;
  readonly isWifi: boolean;
}

const REDACTED_SSIDS = new Set([
  "<redacted>",
  "(redacted)",
  "redacted",
  "<unknown>",
  "(null)",
  "none",
]);

const TUNNEL_INTERFACE_RE = /^(?:utun|tun|tap|ppp|ipsec|wg|lo|gif|stf|anpi|awdl|llw)\d*/i;

export function normalizeMac(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  const parts = trimmed.split(/[:-]/);
  if (parts.length !== 6) return undefined;
  const padded: Array<string> = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,2}$/.test(part)) return undefined;
    padded.push(part.padStart(2, "0"));
  }
  const normalized = padded.join(":");
  if (normalized === "00:00:00:00:00:00" || normalized === "ff:ff:ff:ff:ff:ff") return undefined;
  return normalized;
}

export function normalizeSsid(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return undefined;
  if (/[\r\n\t\0]/.test(trimmed)) return undefined;
  if (REDACTED_SSIDS.has(trimmed.toLowerCase())) return undefined;
  if (/^you are not associated/i.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80 || /[\r\n\t\0]/.test(trimmed)) return undefined;
  return trimmed;
}

export function formatNetworkLabel(
  fingerprint: NetworkFingerprint | null,
  kind: "current" | "home" = "current",
): string | null {
  if (!fingerprint) return null;
  if (fingerprint.label) return fingerprint.label;
  if (fingerprint.ssid) return fingerprint.ssid;
  if (fingerprint.gatewayMac) {
    const tail = fingerprint.gatewayMac.split(":").slice(-2).join(":");
    return kind === "home" ? `Home router (${tail})` : `Router (${tail})`;
  }
  return null;
}

export function sanitizeNetworkFingerprint(raw: unknown): NetworkFingerprint | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const ssid = normalizeSsid(record.ssid);
  const gatewayMac = normalizeMac(record.gatewayMac);
  if (!ssid && !gatewayMac) return null;
  const label = normalizeLabel(record.label);
  return {
    ...(ssid ? { ssid } : {}),
    ...(gatewayMac ? { gatewayMac } : {}),
    ...(label ? { label } : {}),
  };
}

export function sanitizeStoredNetworkConfig(raw: unknown): StoredNetworkConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { home: null, homeOnly: false };
  }
  const record = raw as Record<string, unknown>;
  return {
    home: sanitizeNetworkFingerprint(record.home),
    homeOnly: record.homeOnly === true,
  };
}

export function fingerprintsMatch(
  current: NetworkFingerprint | null,
  home: NetworkFingerprint | null,
): boolean {
  if (!current || !home) return false;
  if (current.ssid && home.ssid) return current.ssid === home.ssid;
  if (current.gatewayMac && home.gatewayMac) return current.gatewayMac === home.gatewayMac;
  return false;
}

export function buildForkNetworkStatus(params: {
  readonly connected: boolean;
  readonly current: NetworkFingerprint | null;
  readonly stored: StoredNetworkConfig;
}): ForkNetworkStatus {
  const { connected, current, stored } = params;
  const homeConfigured = stored.home !== null;
  const isHome = connected && homeConfigured && fingerprintsMatch(current, stored.home);
  return {
    connected,
    isHome,
    currentLabel: connected ? formatNetworkLabel(current, "current") : null,
    homeConfigured,
    homeLabel: formatNetworkLabel(stored.home, "home"),
    homeOnly: stored.homeOnly,
  };
}

export function isPhysicalInterface(iface: string): boolean {
  const trimmed = iface.trim();
  if (!trimmed) return false;
  return !TUNNEL_INTERFACE_RE.test(trimmed);
}

export function parseDefaultRoute(output: string): DefaultRouteInfo | null {
  const gatewayMatch = output.match(/^\s*gateway:\s*(\S+)/m);
  const ifaceMatch = output.match(/^\s*interface:\s*(\S+)/m);
  const gateway = gatewayMatch?.[1]?.trim();
  const iface = ifaceMatch?.[1]?.trim();
  if (!gateway || !iface) return null;
  return { gateway, iface };
}

export function parseArpMac(output: string): string | undefined {
  const match = output.match(/\bat\s+([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})\b/);
  return normalizeMac(match?.[1]);
}

export function parseIpconfigSummary(output: string): IpconfigSummaryInfo {
  const rawSsid = output.match(/^\s*SSID\s*:\s*(.+)$/m)?.[1]?.trim();
  const ssid = normalizeSsid(rawSsid);
  const ssidRedacted = Boolean(rawSsid && !ssid);
  const routerIp = output.match(/^\s*Router\s*:\s*([0-9]+(?:\.[0-9]+){3})\b/m)?.[1]?.trim();
  const routerMac = normalizeMac(
    output.match(
      /source link-address option[^:]*:\s*([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})/i,
    )?.[1],
  );
  const active = /^\s*LinkStatusActive\s*:\s*TRUE\b/im.test(output);
  const isWifi = /^\s*InterfaceType\s*:\s*WiFi\b/im.test(output);
  return {
    ...(ssid ? { ssid } : {}),
    ssidRedacted,
    ...(routerIp ? { routerIp } : {}),
    ...(routerMac ? { routerMac } : {}),
    active,
    isWifi,
  };
}

export function parseNetworkSetupAirport(output: string): string | undefined {
  const match = output.match(/Current Wi-Fi Network:\s*(.+)$/m);
  return normalizeSsid(match?.[1]);
}

export function resolvePipMessageAvatarMode(
  featureOn: boolean,
  homeOnly: boolean,
): PipMessageAvatarMode {
  if (!featureOn) return "never";
  return homeOnly ? "home" : "always";
}

export function shouldShowPipMessageAvatars(params: {
  readonly featureOn: boolean;
  readonly homeOnly: boolean;
  readonly isHome: boolean;
}): boolean {
  if (!params.featureOn) return false;
  if (!params.homeOnly) return true;
  return params.isHome;
}
