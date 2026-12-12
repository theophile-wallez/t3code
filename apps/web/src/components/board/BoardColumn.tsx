// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { ChevronsLeftRightIcon, ChevronsRightLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { BOARD_STAGE_LABELS, type BoardCard, type BoardStage } from "./board.logic";
import { BoardCardView } from "./BoardCard";

export function BoardColumn(props: {
  readonly stage: BoardStage;
  readonly cards: ReadonlyArray<BoardCard>;
  readonly now: number;
  readonly onOpen: (key: string) => void;
  /** Rails (Backlog, Done) can fold to a narrow strip. */
  readonly onToggle?: () => void;
  readonly footer?: ReactNode;
}) {
  const label = BOARD_STAGE_LABELS[props.stage];
  return (
    <section
      aria-label={label}
      className="flex h-full w-64 shrink-0 flex-col rounded-xl bg-muted/40 dark:bg-muted/24"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 px-3">
        <h2 className="text-xs font-semibold">{label}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{props.cards.length}</span>
        {props.onToggle ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            className="ml-auto"
            aria-label={`Fold ${label}`}
            onClick={props.onToggle}
          >
            <ChevronsRightLeftIcon />
          </Button>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {props.cards.map((card) => (
          <BoardCardView key={card.key} card={card} now={props.now} onOpen={props.onOpen} />
        ))}
        {props.footer}
      </div>
    </section>
  );
}

/** A folded rail: its name and count, read top to bottom. */
export function BoardRail(props: {
  readonly stage: BoardStage;
  readonly count: number;
  readonly onToggle: () => void;
}) {
  const label = BOARD_STAGE_LABELS[props.stage];
  return (
    <button
      type="button"
      onClick={props.onToggle}
      aria-label={`Show ${label}, ${props.count} cards`}
      className="flex h-full w-9 shrink-0 cursor-pointer flex-col items-center gap-2 rounded-xl bg-muted/40 py-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset dark:bg-muted/24"
    >
      <ChevronsLeftRightIcon className="size-3.5" />
      <span className="tabular-nums">{props.count}</span>
      <span className="font-semibold [writing-mode:vertical-rl]">{label}</span>
    </button>
  );
}
