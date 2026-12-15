import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import type { TrackedTask } from "../../../vite/forkTaskTrackerModel";
import { render } from "../../../test/render";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeHeader } from "./SidebarChrome";
import { useTaskTrackerStore } from "./taskTrackerClient";

const FIXED_CREATED_AT = "2026-12-15T10:00:00.000Z";
const FIXED_UPDATED_AT = "2026-12-15T10:05:00.000Z";

function makeTask(overrides: Partial<TrackedTask> = {}): TrackedTask {
  return {
    id: "task-1",
    title: "Refactor auth pipeline",
    status: "Running integration tests",
    state: "running",
    progress: 50,
    steps: [
      { label: "Fixes", state: "done" },
      { label: "Tests", state: "active", detail: "42/80 specs" },
      { label: "Push", state: "pending" },
      { label: "Preview", state: "pending" },
    ],
    links: [
      { label: "PR #123", url: "https://github.com/org/repo/pull/123" },
      { label: "Worker thread", url: "t3-thread://v2/env-1/thread-9" },
    ],
    updatedBy: "agent",
    createdAt: FIXED_CREATED_AT,
    updatedAt: FIXED_UPDATED_AT,
    acknowledgedAt: null,
    history: [
      {
        at: FIXED_CREATED_AT,
        state: "running",
        status: "Started refactor",
        updatedBy: "agent",
      },
      {
        at: FIXED_UPDATED_AT,
        state: "running",
        status: "Running integration tests",
        updatedBy: "agent",
      },
    ],
    ...overrides,
  };
}

class MockEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener() {}
  close() {}
}

function createTrackerTestScope(): DisposableStack {
  const stack = new DisposableStack();
  stack.defer(() => {
    useForkFeatureStore.setState({ values: {} });
    useTaskTrackerStore.setState({
      tasks: [],
      updatedAt: null,
      connected: false,
      loaded: false,
      pendingIds: {},
    });
    vi.restoreAllMocks();
  });
  return stack;
}

describe("SidebarTaskTracker & SidebarChromeHeader", () => {
  it("replaces top sidebar brand with clean idle header and restores brand when feature switch is off", async () => {
    using _scope = createTrackerTestScope();
    vi.stubGlobal("EventSource", MockEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ tasks: [], updatedAt: FIXED_UPDATED_AT }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    useForkFeatureStore.setState({ values: {} });
    await using enabledScreen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron />
      </SidebarProvider>,
    );

    expect(
      enabledScreen.container.querySelector("[data-sidebar-header-mode='task-tracker']"),
    ).not.toBeNull();
    expect(enabledScreen.container.textContent).not.toContain("Code");
    expect(enabledScreen.container.querySelector("[data-custom-frontend='badge']")).toBeNull();
    expect(enabledScreen.container.querySelector("[data-task-tracker-trigger]")).toBeNull();
    expect(
      enabledScreen.container.querySelector("[aria-label='Toggle main sidebar']"),
    ).not.toBeNull();

    // Turning off the fork feature restores the default brand header.
    useForkFeatureStore.setState({ values: { sidebarTaskTracker: false } });
    await using disabledScreen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron />
      </SidebarProvider>,
    );
    expect(
      disabledScreen.container.querySelector("[data-sidebar-header-mode='task-tracker']"),
    ).toBeNull();
    expect(disabledScreen.container.textContent).toContain("Code");
    expect(disabledScreen.container.querySelector("[data-custom-frontend='badge']")).not.toBeNull();
  });

  it("renders horizontal stepped bar, opens popover on click-pin, and acknowledges done tasks", async () => {
    using _scope = createTrackerTestScope();
    const runningTask = makeTask();
    const doneTask = makeTask({
      id: "task-done",
      title: "Fix sidebar layout",
      state: "done",
      progress: 100,
      status: "Deployed and verified live",
      steps: [
        { label: "Build", state: "done" },
        { label: "Verify", state: "done" },
      ],
      links: [{ label: "Preview", url: "http://127.0.0.1:5733" }],
    });

    let serverTasks: Array<TrackedTask> = [runningTask, doneTask];

    vi.stubGlobal("EventSource", MockEventSource);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/__fork/task-tracker" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ tasks: serverTasks, updatedAt: FIXED_UPDATED_AT }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/__fork/task-tracker/task-done/ack") && init?.method === "POST") {
        const ackedAt = "2026-12-15T10:06:00.000Z";
        serverTasks = serverTasks.map((task) =>
          task.id === "task-done" ? { ...task, acknowledgedAt: ackedAt, updatedAt: ackedAt } : task,
        );
        return new Response(
          JSON.stringify({
            task: serverTasks.find((t) => t.id === "task-done"),
            tasks: serverTasks,
            updatedAt: ackedAt,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/__fork/task-tracker/task-1") && init?.method === "DELETE") {
        serverTasks = serverTasks.filter((task) => task.id !== "task-1");
        return new Response(
          JSON.stringify({
            ok: true,
            id: "task-1",
            tasks: serverTasks,
            updatedAt: "2026-12-15T10:07:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron />
      </SidebarProvider>,
    );

    // Done task is prioritized over running task, with +1 badge for the second active task.
    await expect
      .poll(() => screen.container.querySelector("[data-task-tracker-trigger]")?.textContent ?? "")
      .toContain("Fix sidebar layout");
    expect(
      screen.container.querySelector("[data-task-tracker-extra-count]")?.textContent,
    ).toContain("+1");

    // Hovering opens the popover, and clicking while already hover-open pins it open.
    const triggerButton = screen.getByRole("button", { name: /^Fix sidebar layout/ });
    await triggerButton.hover();
    await expect.element(page.getByText("Deployed and verified live")).toBeVisible();
    await triggerButton.click();
    await expect.element(page.getByText("Pinned")).toBeVisible();
    await expect.element(page.getByText("Running integration tests")).toBeVisible();
    await expect.element(page.getByText("42/80 specs")).toBeVisible();

    // Acknowledge the done task -> clears it from active list, leaving the running task as primary.
    await page.getByRole("button", { name: "Acknowledge" }).click();
    await expect
      .poll(() => screen.container.querySelector("[data-task-tracker-trigger]")?.textContent ?? "")
      .toContain("Refactor auth pipeline");
    expect(screen.container.querySelector("[data-task-tracker-extra-count]")).toBeNull();

    // Dismiss the running task -> active bar disappears, quiet history button appears for acked task.
    await page.getByRole("button", { name: "Dismiss Refactor auth pipeline" }).click();
    await expect
      .poll(() => screen.container.querySelector("[data-task-tracker-trigger]"))
      .toBeNull();
    await expect
      .poll(() => screen.container.querySelector("[data-task-tracker-history-trigger]"))
      .not.toBeNull();
  });
});
