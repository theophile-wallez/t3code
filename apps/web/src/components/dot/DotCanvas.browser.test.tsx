import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DotCanvas, type DotCanvasProps } from "./DotCanvas";
import { buildOverview, type OverviewAsk, type OverviewThread } from "./dotOverview.logic";

const NOW = 2_000_000;

function thread(id: string, patch: Partial<OverviewThread> = {}): OverviewThread {
  return {
    environmentId: "env",
    id,
    title: id,
    group: { id: "g", name: "Workspace isolation" },
    parentThreadId: null,
    running: false,
    queued: false,
    needsInput: null,
    failed: false,
    runningSince: null,
    createdAt: 0,
    startedAt: null,
    completedAt: null,
    lastVisitedAt: null,
    settledAt: null,
    settled: false,
    snoozed: false,
    archived: false,
    activityAt: NOW - 60_000,
    pullRequests: [],
    issues: [],
    ...patch,
  };
}

const ASK: OverviewAsk = {
  id: "scope",
  headline: "Switch PR 5 to a workspace check?",
  body: "PR 5 waits on you.",
  at: NOW - 120_000,
  level: "question",
  answers: "yesNo",
  threadIds: ["design"],
  prNumbers: [],
};

function canvasProps(patch: Partial<DotCanvasProps> = {}): DotCanvasProps {
  return {
    overview: buildOverview({
      threads: [
        thread("design", { title: "Design the role", running: true, runningSince: NOW - 300_000 }),
        thread("worker", {
          title: "UM PR5 setting",
          parentThreadId: "design",
          needsInput: "input",
        }),
      ],
      asks: [ASK],
      pipName: "Pip",
      pipThreadId: "pip",
      dayStart: 0,
    }),
    pipName: "Pip",
    pipHue: "violet",
    pipMood: "working",
    now: NOW,
    dayStart: 0,
    pins: [],
    onTogglePin: vi.fn(),
    tasks: [],
    branchParents: new Map(),
    renderMessages: () => null,
    onOpenThread: vi.fn(),
    onSettle: vi.fn(),
    onAnswer: vi.fn(async () => true),
    onDismiss: vi.fn(),
    onOpenForm: vi.fn(),
    onSendToThread: vi.fn(async () => true),
    onSendToPip: vi.fn(async () => true),
    onBranch: vi.fn(async () => "new-thread"),
    ...patch,
  };
}

async function mount(props: DotCanvasProps) {
  await page.viewport(1200, 800);
  // The canvas reads no route; a router would only add a wrapper around its fixed viewport.
  return render(
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <DotCanvas {...props} />
    </div>,
    { router: false },
  );
}

it("flies to what the Recent feed names, then messages that thread and branches off it", async () => {
  const props = canvasProps();
  await using screen = await mount(props);

  await userEvent.click(screen.getByRole("button", { name: /Needs you · UM PR5 setting/ }));
  const composer = screen.getByPlaceholder("Message this thread…");
  await expect.element(composer).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Answer" })).toBeVisible();

  await userEvent.type(composer, "Use the Postgres setting{Enter}");
  await vi.waitFor(() =>
    expect(props.onSendToThread).toHaveBeenCalledWith(
      expect.objectContaining({ id: "worker" }),
      "Use the Postgres setting",
    ),
  );
  await expect.element(composer).toHaveValue("");

  await userEvent.click(screen.getByRole("button", { name: "Branch" }));
  await userEvent.type(
    screen.getByPlaceholder("What should this branch do?"),
    "Bench the check{Enter}",
  );
  await vi.waitFor(() =>
    expect(props.onBranch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "thread", id: "thread:worker" }),
      "Bench the check",
    ),
  );
  await expect
    .element(screen.getByPlaceholder("What should this branch do?"))
    .not.toBeInTheDocument();
});

it("answers Pip's question from its node and keeps a failed send in the composer", async () => {
  const props = canvasProps({ onSendToPip: vi.fn(async () => false) });
  await using screen = await mount(props);

  await userEvent.click(screen.getByRole("button", { name: ASK.headline, exact: true }));
  await userEvent.click(screen.getByRole("button", { name: "Yes" }));
  await vi.waitFor(() => expect(props.onAnswer).toHaveBeenCalledWith(ASK, "Yes"));

  await userEvent.click(screen.getByRole("button", { name: "Pip", exact: true }));
  const composer = screen.getByPlaceholder("Message Pip…");
  await userEvent.type(composer, "Catch me up{Enter}");
  await vi.waitFor(() => expect(props.onSendToPip).toHaveBeenCalledWith(null, "Catch me up"));
  await expect.element(composer).toHaveValue("Catch me up");
});

it("keeps a topic's label clear of the thread growing out of it", async () => {
  // These group ids put "Pip overview mode" due west of Pip, its thread straight out past its label.
  const threads = ["g0-2", "g1-2", "g2-2", "g3-2"].map((group) =>
    thread(`${group}-thread`, {
      title: group === "g2-2" ? "Design a new overview mode (live canvas)" : `Work in ${group}`,
      group: { id: group, name: group === "g2-2" ? "Pip overview mode" : group },
      running: true,
      runningSince: NOW - 60_000,
    }),
  );
  await using screen = await mount(
    canvasProps({
      overview: buildOverview({
        threads,
        asks: [],
        pipName: "Pip",
        pipThreadId: "pip",
        dayStart: 0,
      }),
      initialZoom: 0.8,
    }),
  );
  await expect.element(screen.getByText("Pip overview mode")).toBeVisible();

  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const topicLabel = box('[data-canvas-node="topic:g2-2"] [data-canvas-label]');
  const child = '[data-canvas-node="thread:g2-2-thread"]';
  for (const other of [box(`${child} button`), box(`${child} [data-canvas-label]`)]) {
    const apart =
      topicLabel.right <= other.left ||
      other.right <= topicLabel.left ||
      topicLabel.bottom <= other.top ||
      other.bottom <= topicLabel.top;
    expect(apart).toBe(true);
  }
});

it("opens Pip's whole message on its question card and keeps the answers in reach", async () => {
  const body = [
    "A few ideas, the ones I'd do first at the top:",
    "",
    ...Array.from({ length: 10 }, (_, index) => `${index + 1}. Idea number ${index + 1}`),
    "",
    "Should I build the first three?",
  ].join("\n");
  const ask = { ...ASK, headline: "Should I build the first three?", body };
  await using screen = await mount(
    canvasProps({
      overview: buildOverview({
        threads: [],
        asks: [ask],
        pipName: "Pip",
        pipThreadId: "pip",
        dayStart: 0,
      }),
      initialFocus: `ask:${ask.id}`,
    }),
  );

  await expect.element(screen.getByText("Idea number 1", { exact: true })).toBeInTheDocument();
  await expect
    .element(screen.getByText("A few ideas, the ones I'd do first at the top:"))
    .not.toBeInTheDocument();
  const toggle = screen.getByRole("button", { name: "Show full message" });
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("button", { name: "Show less" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByText("A few ideas, the ones I'd do first at the top:"))
    .toBeInTheDocument();
  await expect.element(screen.getByText("Idea number 10")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Yes" })).toBeVisible();
  await expect.element(screen.getByPlaceholder("Reply to Pip…")).toBeVisible();
});

it("opens a quick note on the node under the pointer with N and sends it to that thread", async () => {
  const props = canvasProps();
  await using screen = await mount(props);

  await userEvent.hover(screen.getByRole("button", { name: "UM PR5 setting", exact: true }));
  (screen.getByRole("application").element() as HTMLElement).focus();
  await userEvent.keyboard("n");
  const note = screen.getByPlaceholder("Note to this thread…");
  await expect.element(note).toHaveFocus();
  await expect.element(note).toHaveValue("");

  await userEvent.type(note, "Use the Postgres setting{Enter}");
  await vi.waitFor(() =>
    expect(props.onSendToThread).toHaveBeenCalledWith(
      expect.objectContaining({ id: "worker" }),
      "Use the Postgres setting",
    ),
  );
  await expect.element(note).not.toBeInTheDocument();
});

it("jumps from ⌘K to a thread, and settles today's finished work only after confirming", async () => {
  const props = canvasProps({
    overview: buildOverview({
      threads: [
        thread("design", { title: "Design the role", running: true, runningSince: NOW - 300_000 }),
        thread("shipped", { title: "Ship the guard", completedAt: NOW - 120_000 }),
        thread("yesterday", { title: "Old notes", completedAt: -5 }),
      ],
      asks: [],
      pipName: "Pip",
      pipThreadId: "pip",
      dayStart: 0,
    }),
  });
  await using screen = await mount(props);
  const canvas = screen.getByRole("application");

  (canvas.element() as HTMLElement).focus();
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard("Design the role");
  await expect.element(screen.getByRole("option", { name: /Design the role/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByPlaceholder("Message this thread…")).toBeVisible();
  await expect.element(screen.getByRole("group", { name: "Design the role" })).toBeVisible();

  (canvas.element() as HTMLElement).focus();
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.click(screen.getByRole("option", { name: /Settle everything done today/ }));
  await expect.element(screen.getByText("Settle 1 thread done today?")).toBeVisible();
  expect(props.onSettle).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Settle 1" }));
  await vi.waitFor(() =>
    expect(props.onSettle).toHaveBeenCalledWith(expect.objectContaining({ id: "shipped" })),
  );
  expect(props.onSettle).toHaveBeenCalledTimes(1);
});

it("opens a '+N done' leaf in place by click or keyboard, lists what it folds, and folds it back", async () => {
  const workers = [1, 2, 3].map((index) =>
    thread(`worker-${index}`, {
      title: `Finished worker ${index}`,
      parentThreadId: "design",
      settled: true,
      settledAt: NOW - index * 60_000,
      activityAt: NOW - index * 60_000,
    }),
  );
  // Room for the whole branch around Pip.
  await page.viewport(1400, 1400);
  await using screen = await render(
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <DotCanvas
        {...canvasProps({
          overview: buildOverview({
            threads: [
              thread("design", {
                title: "Design the role",
                running: true,
                runningSince: NOW - 300_000,
              }),
              ...workers,
            ],
            asks: [],
            pipName: "Pip",
            pipThreadId: "pip",
            dayStart: 0,
          }),
          initialZoom: 0.75,
        })}
      />
    </div>,
    { router: false },
  );

  const fold = screen.getByRole("button", { name: "Show 1 done" });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await userEvent.hover(fold);
  // Only the tooltip names it while it is folded.
  await expect.element(page.getByText("Finished worker 3")).toBeVisible();
  await userEvent.click(fold);
  await expect
    .element(screen.getByRole("button", { name: "Finished worker 3", exact: true }))
    .toBeInTheDocument();

  const back = screen.getByRole("button", { name: "Fold 1 done" });
  await expect.element(back).toHaveAttribute("aria-expanded", "true");
  (back.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Finished worker 3", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Show 1 done" })).toBeInTheDocument();
});
