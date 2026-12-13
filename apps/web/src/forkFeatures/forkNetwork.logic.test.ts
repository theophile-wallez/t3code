import { describe, expect, it } from "vite-plus/test";

import {
  buildForkNetworkStatus,
  fingerprintsMatch,
  formatNetworkLabel,
  isPhysicalInterface,
  normalizeMac,
  normalizeSsid,
  parseArpMac,
  parseDefaultRoute,
  parseIpconfigSummary,
  parseNetworkSetupAirport,
  resolvePipMessageAvatarMode,
  sanitizeNetworkFingerprint,
  sanitizeStoredNetworkConfig,
  shouldShowPipMessageAvatars,
} from "./forkNetwork.logic";

describe("forkNetwork.logic", () => {
  it("normalizes MAC addresses and rejects invalid or sentinel values", () => {
    expect(normalizeMac("AA:BB:CC:5:EE:1")).toBe("aa:bb:cc:05:ee:01");
    expect(normalizeMac("aa-bb-cc-dd-ee-ff")).toBe("aa:bb:cc:dd:ee:ff");
    expect(normalizeMac("(incomplete)")).toBeUndefined();
    expect(normalizeMac("00:00:00:00:00:00")).toBeUndefined();
    expect(normalizeMac("ff:ff:ff:ff:ff:ff")).toBeUndefined();
    expect(normalizeMac("not-a-mac")).toBeUndefined();
  });

  it("filters redacted and invalid SSID strings", () => {
    expect(normalizeSsid("ExampleHome")).toBe("ExampleHome");
    expect(normalizeSsid("  ExampleHome  ")).toBe("ExampleHome");
    expect(normalizeSsid("<redacted>")).toBeUndefined();
    expect(normalizeSsid("(redacted)")).toBeUndefined();
    expect(normalizeSsid("You are not associated with an AirPort network.")).toBeUndefined();
    expect(normalizeSsid("")).toBeUndefined();
  });

  it("parses macOS default route and distinguishes physical vs tunnel interfaces", () => {
    const wifiRoute = parseDefaultRoute(`
   route to: default
destination: default
    gateway: 192.168.1.1
  interface: en0
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
`);
    expect(wifiRoute).toEqual({ gateway: "192.168.1.1", iface: "en0" });
    expect(isPhysicalInterface("en0")).toBe(true);
    expect(isPhysicalInterface("en7")).toBe(true);
    expect(isPhysicalInterface("utun3")).toBe(false);
    expect(isPhysicalInterface("wg0")).toBe(false);
  });

  it("parses macOS arp -n output including single-digit octets", () => {
    expect(parseArpMac("? (192.168.1.1) at aa:bb:cc:5:ee:1 on en0 ifscope [ethernet]")).toBe(
      "aa:bb:cc:05:ee:01",
    );
    expect(
      parseArpMac("? (192.168.1.1) at (incomplete) on en0 ifscope [ethernet]"),
    ).toBeUndefined();
  });

  it("parses ipconfig getsummary output when macOS redacts SSID", () => {
    const parsed = parseIpconfigSummary(`
  BSSID : <redacted>
      Router : 192.168.1.1
        source link-address option (1), length 8 (1): aa:bb:cc:dd:ee:01
  InterfaceType : WiFi
  LinkStatusActive : TRUE
  SSID : <redacted>
`);
    expect(parsed).toEqual({
      ssidRedacted: true,
      routerIp: "192.168.1.1",
      routerMac: "aa:bb:cc:dd:ee:01",
      active: true,
      isWifi: true,
    });
  });

  it("parses unredacted SSID from ipconfig getsummary and networksetup", () => {
    const parsed = parseIpconfigSummary(`
  InterfaceType : WiFi
  LinkStatusActive : TRUE
  SSID : ExampleHome
`);
    expect(parsed.ssid).toBe("ExampleHome");
    expect(parsed.ssidRedacted).toBe(false);
    expect(parseNetworkSetupAirport("Current Wi-Fi Network: ExampleHome\n")).toBe("ExampleHome");
    expect(
      parseNetworkSetupAirport("You are not associated with an AirPort network.\n"),
    ).toBeUndefined();
  });

  it("matches on unredacted SSID first and falls back to gateway MAC", () => {
    const home = { ssid: "ExampleHome", gatewayMac: "aa:bb:cc:dd:ee:01" };
    expect(fingerprintsMatch({ ssid: "ExampleHome", gatewayMac: "11:22:33:44:55:66" }, home)).toBe(
      true,
    );
    expect(fingerprintsMatch({ ssid: "OfficeWifi", gatewayMac: "aa:bb:cc:dd:ee:01" }, home)).toBe(
      false,
    );
    // When SSID is redacted on modern macOS, gateway MAC still matches.
    expect(fingerprintsMatch({ gatewayMac: "aa:bb:cc:dd:ee:01" }, home)).toBe(true);
    expect(fingerprintsMatch({ gatewayMac: "11:22:33:44:55:66" }, home)).toBe(false);
    expect(fingerprintsMatch(null, home)).toBe(false);
    expect(fingerprintsMatch({ gatewayMac: "aa:bb:cc:dd:ee:01" }, null)).toBe(false);
  });

  it("formats generic labels without exposing full MAC addresses", () => {
    const fp = { gatewayMac: "aa:bb:cc:dd:ee:01" };
    expect(formatNetworkLabel(fp, "current")).toBe("Router (ee:01)");
    expect(formatNetworkLabel(fp, "home")).toBe("Home router (ee:01)");
    expect(formatNetworkLabel({ ssid: "ExampleHome", gatewayMac: "aa:bb:cc:dd:ee:01" })).toBe(
      "ExampleHome",
    );
  });

  it("builds network status safely and sanitizes stored config", () => {
    const stored = sanitizeStoredNetworkConfig({
      home: { gatewayMac: "AA:BB:CC:DD:EE:01" },
      homeOnly: true,
    });
    expect(stored).toEqual({
      home: { gatewayMac: "aa:bb:cc:dd:ee:01" },
      homeOnly: true,
    });

    const atHome = buildForkNetworkStatus({
      connected: true,
      current: { gatewayMac: "aa:bb:cc:dd:ee:01" },
      stored,
    });
    expect(atHome).toEqual({
      connected: true,
      isHome: true,
      currentLabel: "Router (ee:01)",
      homeConfigured: true,
      homeLabel: "Home router (ee:01)",
      homeOnly: true,
    });

    const atWork = buildForkNetworkStatus({
      connected: true,
      current: { gatewayMac: "11:22:33:44:55:66" },
      stored,
    });
    expect(atWork.isHome).toBe(false);
    expect(atWork.currentLabel).toBe("Router (55:66)");

    expect(sanitizeNetworkFingerprint({ ssid: "<redacted>" })).toBeNull();
  });

  it("resolves avatar mode and visibility across all states", () => {
    expect(resolvePipMessageAvatarMode(true, false)).toBe("always");
    expect(resolvePipMessageAvatarMode(true, true)).toBe("home");
    expect(resolvePipMessageAvatarMode(false, false)).toBe("never");
    expect(resolvePipMessageAvatarMode(false, true)).toBe("never");

    expect(shouldShowPipMessageAvatars({ featureOn: true, homeOnly: false, isHome: false })).toBe(
      true,
    );
    expect(shouldShowPipMessageAvatars({ featureOn: true, homeOnly: true, isHome: true })).toBe(
      true,
    );
    expect(shouldShowPipMessageAvatars({ featureOn: true, homeOnly: true, isHome: false })).toBe(
      false,
    );
    expect(shouldShowPipMessageAvatars({ featureOn: false, homeOnly: false, isHome: true })).toBe(
      false,
    );
  });
});
