import { describe, expect, it } from "vite-plus/test";

import { heavyJobs, type ProcessRow } from "../../../vite/forkDotLoad";

describe("heavyJobs", () => {
  it("counts each dev server, other dev stack and browser test run once", () => {
    const rows: Array<ProcessRow> = [
      { pid: 10, ppid: 1, command: "node /x/node_modules/next/dist/bin/next dev" },
      { pid: 11, ppid: 10, command: "next-server (v15.1.0)" },
      { pid: 20, ppid: 1, command: "node scripts/dev-runner.ts dev" },
      { pid: 21, ppid: 1, command: "node scripts/dev-runner.ts dev" },
      { pid: 30, ppid: 1, command: "node /x/bin/vp test run src" },
      { pid: 31, ppid: 30, command: "node /x/node_modules/vitest/vitest.mjs run" },
      {
        pid: 32,
        ppid: 31,
        command: "/x/chrome-headless-shell --headless --remote-debugging-pipe",
      },
      { pid: 33, ppid: 32, command: "/x/chrome-headless-shell --type=renderer --headless" },
      { pid: 40, ppid: 1, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
    ];
    expect(heavyJobs(rows, 21)).toEqual([
      { kind: "next", pid: 10 },
      { kind: "devStack", pid: 20 },
      { kind: "browserTests", pid: 30 },
    ]);
  });
});
