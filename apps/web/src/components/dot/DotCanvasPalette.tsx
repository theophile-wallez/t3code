// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useState } from "react";

import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
} from "../ui/command";
import { Kbd, KbdGroup } from "../ui/kbd";

// Fork-only: ⌘K on Pip's canvas. Jump to a topic, thread or PR, switch lenses, and run the few
// canvas-wide actions.

export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  /** Shown dimmed after the label, and searched with it. */
  readonly detail?: string;
  readonly run: () => void;
  /** ⌘Enter: open the thread instead of jumping to it. */
  readonly open?: () => void;
}

export interface PaletteGroup {
  readonly value: string;
  readonly items: ReadonlyArray<PaletteItem>;
}

const searchText = (item: PaletteItem) =>
  item.detail ? `${item.label} ${item.detail}` : item.label;

export function CanvasPalette(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly groups: ReadonlyArray<PaletteGroup>;
}) {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<PaletteItem | null>(null);
  const run = (item: PaletteItem, open: boolean) => {
    props.onOpenChange(false);
    setQuery("");
    if (open && item.open) item.open();
    else item.run();
  };
  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <CommandDialogPopup
          aria-label="Canvas commands"
          className="overflow-hidden"
          onBackdropPointerDown={() => props.onOpenChange(false)}
        >
          <Command
            items={props.groups as Array<PaletteGroup>}
            itemToStringValue={(item: unknown) => searchText(item as PaletteItem)}
            value={query}
            onValueChange={(value: string) => setQuery(value)}
            onItemHighlighted={(item: unknown) => setHighlighted((item as PaletteItem) ?? null)}
          >
            <CommandInput
              placeholder="Jump to a topic, thread or PR, or run a command…"
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.metaKey && highlighted?.open) {
                  event.preventDefault();
                  run(highlighted, true);
                }
              }}
            />
            <CommandPanel className="flex max-h-[min(28rem,70vh)] min-h-0 flex-col">
              <CommandList>
                {(group: PaletteGroup) => (
                  <CommandGroup items={group.items as Array<PaletteItem>} key={group.value}>
                    <CommandGroupLabel>{group.value}</CommandGroupLabel>
                    <CommandCollection>
                      {(item: PaletteItem) => (
                        <CommandItem
                          key={item.id}
                          value={item}
                          onClick={(event) => run(item, event.metaKey)}
                        >
                          <span className="min-w-0 truncate">{item.label}</span>
                          {item.detail ? (
                            <span className="ms-auto shrink-0 truncate ps-3 text-xs text-muted-foreground">
                              {item.detail}
                            </span>
                          ) : null}
                        </CommandItem>
                      )}
                    </CommandCollection>
                  </CommandGroup>
                )}
              </CommandList>
            </CommandPanel>
            <CommandFooter>
              <KbdGroup>
                <Kbd>↵</Kbd>
                <span>Jump</span>
              </KbdGroup>
              <KbdGroup>
                <Kbd>⌘</Kbd>
                <Kbd>↵</Kbd>
                <span>Open thread</span>
              </KbdGroup>
            </CommandFooter>
          </Command>
        </CommandDialogPopup>
      ) : null}
    </CommandDialog>
  );
}
