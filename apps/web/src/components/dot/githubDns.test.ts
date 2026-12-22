import { describe, expect, it } from "vite-plus/test";

import {
  isResolveFailure,
  makeGithubDnsHealer,
  type GithubDnsDeps,
} from "../../../vite/forkGithubDns";

function fakeResolver(options: { cached: boolean; serverUp: boolean; flushFixes?: boolean }) {
  let cached = options.cached;
  const calls = { flushes: 0, serverQueries: 0, logs: [] as Array<string> };
  let now = 0;
  const deps: GithubDnsDeps = {
    systemResolves: async () => !cached,
    serverAnswers: async () => {
      calls.serverQueries += 1;
      return options.serverUp;
    },
    flush: async () => {
      calls.flushes += 1;
      if (options.flushFixes ?? true) cached = false;
    },
    log: async (line) => {
      calls.logs.push(line);
    },
    now: () => now,
  };
  return { deps, calls, advance: (ms: number) => (now += ms) };
}

describe("GitHub DNS self-heal", () => {
  it("leaves a working resolver alone", async () => {
    const { deps, calls } = fakeResolver({ cached: false, serverUp: true });
    expect(await makeGithubDnsHealer(deps)("tick")).toBe("ok");
    expect(calls.flushes + calls.serverQueries).toBe(0);
  });

  it("flushes a stale negative cache entry when the DNS server answers", async () => {
    const { deps, calls } = fakeResolver({ cached: true, serverUp: true });
    expect(await makeGithubDnsHealer(deps)("tick")).toBe("healed");
    expect(calls.flushes).toBe(1);
    expect(calls.logs).toHaveLength(1);
  });

  it("doesn't flush during a real outage, and says so once", async () => {
    const { deps, calls, advance } = fakeResolver({ cached: true, serverUp: false });
    const heal = makeGithubDnsHealer(deps);
    expect(await heal("tick")).toBe("server-down");
    advance(61_000);
    expect(await heal("tick")).toBe("server-down");
    expect(calls.flushes).toBe(0);
    expect(calls.logs).toHaveLength(1);
  });

  it("queries the DNS server and flushes at most once a minute", async () => {
    const { deps, calls, advance } = fakeResolver({
      cached: true,
      serverUp: true,
      flushFixes: false,
    });
    const heal = makeGithubDnsHealer(deps);
    const [first, second] = await Promise.all([heal("a"), heal("b")]);
    expect([first, second]).toEqual(["still-failing", "still-failing"]);
    expect(await heal("c")).toBe("skipped");
    advance(61_000);
    expect(await heal("d")).toBe("still-failing");
    expect(calls.flushes).toBe(2);
  });

  it("recognizes resolve failures from gh, curl and Node", () => {
    expect(isResolveFailure({ stderr: "error connecting to api.github.com\n" })).toBe(true);
    expect(isResolveFailure(new Error("curl: (6) Could not resolve host: api.github.com"))).toBe(
      true,
    );
    expect(isResolveFailure({ code: "ENOTFOUND", message: "getaddrinfo" })).toBe(true);
    expect(isResolveFailure({ stderr: "HTTP 502: Bad Gateway" })).toBe(false);
  });
});
