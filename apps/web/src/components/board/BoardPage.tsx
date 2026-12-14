// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useMinuteClock } from "../sidebar/SidebarMyPullRequests";
import { formatWaitDuration } from "../sidebar/sidebarMyPullRequests.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { cardsByStage, type BoardStage } from "./board.logic";
import { BoardCardSheet } from "./BoardCardSheet";
import { BoardColumn, BoardRail } from "./BoardColumn";
import { useBoardStore } from "./boardStore";
import { useBoardData } from "./useBoardData";

// Fork-only: one card per piece of work (a Linear issue, a local task, or a PR with no issue),
// in the column its PRs, Slack review reactions and Linear status put it in.

const MIDDLE: ReadonlyArray<BoardStage> = [
  "in_progress",
  "review_requested",
  "in_review",
  "changes_requested",
  "approved",
  "mergeable",
  "merged",
];
const RAILS_KEY = "t3code:fork:board:open-rails";
const OpenRails = Schema.Array(Schema.String);
const NO_RAILS: ReadonlyArray<string> = [];

function NewTaskInput(props: { readonly onDone: () => void }) {
  const addTask = useBoardStore((state) => state.addTask);
  const [title, setTitle] = useState("");
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const next = title.trim();
        if (next) addTask(next);
        setTitle("");
        props.onDone();
      }}
    >
      <Input
        autoFocus
        size="sm"
        className="w-64"
        placeholder="New task, then Enter"
        aria-label="New task title"
        value={title}
        onChange={(event) => setTitle(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onDone();
        }}
        onBlur={() => {
          if (!title.trim()) props.onDone();
        }}
      />
    </form>
  );
}

/** The very first load only; after it, the cached board shows while it refreshes. */
function BoardSkeleton() {
  return (
    <div aria-busy className="flex min-h-0 flex-1 gap-2 overflow-hidden p-3">
      <Skeleton shape="card" className="h-full w-9 shrink-0" />
      {MIDDLE.map((stage) => (
        <div key={stage} className="flex w-64 shrink-0 flex-col gap-2 rounded-xl bg-muted/40 p-2">
          <Skeleton className="mx-1 my-2 h-3 w-24" />
          <Skeleton shape="card" className="h-24" />
          <Skeleton shape="card" className="h-20" />
        </div>
      ))}
    </div>
  );
}

export function BoardPage() {
  const now = useMinuteClock();
  const data = useBoardData(now);
  const unhideAll = useBoardStore((state) => state.unhideAll);
  const [openRails, setOpenRails] = useLocalStorage(RAILS_KEY, NO_RAILS, OpenRails);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const columns = cardsByStage(data.cards);
  const toggleRail = (stage: BoardStage) =>
    setOpenRails((held) =>
      held.includes(stage) ? held.filter((each) => each !== stage) : [...held, stage],
    );
  const rail = (stage: BoardStage) =>
    openRails.includes(stage) ? (
      <BoardColumn
        stage={stage}
        cards={columns[stage]}
        now={now}
        onOpen={setSelected}
        onToggle={() => toggleRail(stage)}
      />
    ) : (
      <BoardRail stage={stage} count={columns[stage].length} onToggle={() => toggleRail(stage)} />
    );
  const selectedCard = data.cards.find((card) => card.key === selected) ?? null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="gap-2 border-b">
          <span className="text-sm font-medium">Board</span>
          {data.readAt ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              Updated {formatWaitDuration(now - data.readAt)} ago
            </span>
          ) : null}
          {data.fetching && !data.loading ? (
            <Spinner size="sm" tone="muted" aria-label="Updating" />
          ) : null}
          {data.errors.length > 0 ? (
            <SharedTooltipTrigger
              label={`${data.errors.join("\n")}\nShowing the last data that loaded.`}
              render={<Badge size="sm" variant="warning" />}
            >
              Not refreshed
            </SharedTooltipTrigger>
          ) : null}
          <div className="ml-auto flex items-center gap-1.5 [-webkit-app-region:no-drag]">
            {data.hiddenCount > 0 ? (
              <Button size="xs" variant="ghost-muted" onClick={unhideAll}>
                Show {data.hiddenCount} hidden
              </Button>
            ) : null}
            {adding ? (
              <NewTaskInput onDone={() => setAdding(false)} />
            ) : (
              <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
                <PlusIcon />
                Task
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Refresh"
              title="Refresh"
              onClick={data.refresh}
            >
              <RefreshCwIcon />
            </Button>
          </div>
        </WorkspacePageHeader>
        {data.unavailable ? (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>The board needs the fork's dev server</EmptyTitle>
              <EmptyDescription>
                Its data comes from the Vite dev server's /__fork routes, which builds and the
                bundled frontend don't have. Load the frontend from the dev server.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : data.loading ? (
          <BoardSkeleton />
        ) : (
          <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto p-3">
            {rail("backlog")}
            {MIDDLE.map((stage) => (
              <BoardColumn
                key={stage}
                stage={stage}
                cards={columns[stage]}
                now={now}
                onOpen={setSelected}
              />
            ))}
            {rail("done")}
          </div>
        )}
      </div>
      <BoardCardSheet
        card={selectedCard}
        cards={data.cards}
        threads={data.threads}
        now={now}
        onClose={() => setSelected(null)}
      />
    </SidebarInset>
  );
}
