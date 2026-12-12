import { useGT } from "gt-react";
import { AtSignIcon, MessageCircleIcon, XIcon } from "lucide-react";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Badge } from "../ui/badge";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openExternal, useMinuteClock } from "./SidebarMyPullRequests";
import { formatWaitDuration } from "./sidebarMyPullRequests.logic";
import { useDevServerJson } from "./useSlackPullRequestPosts";

// Served by the fork's Vite plugin (apps/web/vite/forkSlackInbox.ts); absent from builds.
const ENDPOINT = "/__fork/slack-inbox.json";
const POLL_MS = 2 * 60_000;
const COLLAPSED_STORAGE_KEY = "t3code:fork:sidebar-slack-inbox:collapsed";
const DISMISSED_STORAGE_KEY = "t3code:fork:sidebar-slack-inbox:dismissed";
const DISMISSED_KEEP = 200;
const Dismissed = Schema.Array(Schema.String);
const NO_DISMISSED: ReadonlyArray<string> = [];

export interface SlackInboxItem {
  readonly key: string;
  readonly kind: "dm" | "mention";
  readonly ts: string;
  readonly url: string;
  readonly from: string;
  readonly channel: string;
  readonly text: string;
  readonly count: number;
}

/** A dismissal holds for the message it was made on; a newer message brings the row back. */
const dismissKey = (item: SlackInboxItem) => `${item.key}@${item.ts}`;

export function SidebarSlackInbox() {
  const answer = useDevServerJson<{ items: ReadonlyArray<SlackInboxItem> }>(ENDPOINT, POLL_MS);
  const now = useMinuteClock();
  const [collapsed, setCollapsed] = useLocalStorage(COLLAPSED_STORAGE_KEY, false, Schema.Boolean);
  const [dismissed, setDismissed] = useLocalStorage(DISMISSED_STORAGE_KEY, NO_DISMISSED, Dismissed);
  const items = (answer?.items ?? []).filter((item) => !dismissed.includes(dismissKey(item)));
  if (items.length === 0) return null;
  const dismiss = (item: SlackInboxItem) =>
    setDismissed([dismissKey(item), ...dismissed].slice(0, DISMISSED_KEEP));
  return (
    <SlackInboxSection
      items={items}
      now={now}
      open={!collapsed}
      onOpenChange={(open) => setCollapsed(!open)}
      onOpenItem={(item) => {
        openExternal(item.url);
        dismiss(item);
      }}
      onDismiss={dismiss}
    />
  );
}

export function SlackInboxSection({
  items,
  now,
  open,
  onOpenChange,
  onOpenItem,
  onDismiss,
}: {
  items: ReadonlyArray<SlackInboxItem>;
  now: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenItem: (item: SlackInboxItem) => void;
  onDismiss: (item: SlackInboxItem) => void;
}) {
  const gt = useGT();
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="-mx-1 flex min-h-0 flex-col">
      <CollapsibleTrigger
        render={
          <CollapsibleSectionHeader
            expanded={open}
            accessory={<Badge variant="info">{items.length}</Badge>}
          />
        }
      >
        {gt({ context: "sidebar section of Slack DMs and mentions waiting on the user" })`Slack`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {/* Two rows tall: the newest two show, the rest scroll. */}
        <ul className="flex max-h-24.5 snap-y flex-col gap-px overflow-y-auto *:shrink-0 *:snap-start">
          {items.map((item) => (
            <SlackInboxRow
              key={item.key}
              item={item}
              now={now}
              onOpen={onOpenItem}
              onDismiss={onDismiss}
            />
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function SlackInboxRow({
  item,
  now,
  onOpen,
  onDismiss,
}: {
  item: SlackInboxItem;
  now: number;
  onOpen: (item: SlackInboxItem) => void;
  onDismiss: (item: SlackInboxItem) => void;
}) {
  const gt = useGT();
  const Icon = item.kind === "dm" ? MessageCircleIcon : AtSignIcon;
  const age = formatWaitDuration(now - Number(item.ts) * 1000);
  return (
    <li className="group/inbox relative flex h-12 items-center rounded-md text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex h-full min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md ps-2 pe-7 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon aria-hidden className="size-4 shrink-0 text-info-foreground" />
          <span className="shrink-0 truncate font-medium">{item.from}</span>
          {item.channel ? (
            <span className="min-w-0 truncate text-xs text-sidebar-muted-foreground">
              {item.channel}
            </span>
          ) : null}
          <span className="ms-auto shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground group-hover/inbox:invisible">
            {age}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 ps-6 text-xs text-sidebar-muted-foreground">
          {item.count > 1 ? <Badge variant="secondary">{item.count}</Badge> : null}
          <span className="truncate">{item.text}</span>
        </span>
      </button>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt`Dismiss`}
            onClick={() => onDismiss(item)}
            className="invisible absolute end-1 top-1.5 flex size-6 items-center justify-center rounded text-sidebar-muted-foreground outline-hidden group-hover/inbox:visible hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:visible focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={gt`Dismiss until a new message`}
        side="right"
      >
        <XIcon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
    </li>
  );
}
