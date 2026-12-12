// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useLocation, useNavigate } from "@tanstack/react-router";

import { cn } from "../../lib/utils";
import { useSidebarMobile } from "../ui/sidebar";
import { DotAvatar } from "./DotAvatar";
import { DOT_PATH, DOT_SETTINGS_PATH } from "./DotCoordinator";
import type { DotMood } from "./dot.logic";
import { useDot, useDotMood, type DotState } from "./useDot";

function shortStatus(state: DotState, mood: DotMood, unread: number) {
  switch (mood) {
    case "working":
      return "Thinking…";
    case "needsYou":
      return state.needsInput ? "Has a question for you" : "Has something for you";
    case "happy":
      return unread === 1 ? "1 new message" : `${unread} new messages`;
    case "paused":
      return "Napping";
    case "unwell":
      return "Feeling a bit off";
    case "egg":
    case "sleeping":
      return state.dot?.heartbeatJobId || state.dot?.eventsJobId
        ? "Keeping an eye on things"
        : "All caught up";
  }
}

/** The dot's spot at the top of the sidebar footer: who it is, how it's doing, what's new. */
export function SidebarDot() {
  const state = useDot();
  const { mood, unread } = useDotMood(state);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const active = useLocation({
    select: (location) => location.pathname === DOT_PATH || location.pathname === DOT_SETTINGS_PATH,
  });
  const open = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: DOT_PATH });
  };
  const { dot } = state;
  return (
    <button
      type="button"
      onClick={open}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group/dot flex h-11 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-2 text-left outline-hidden transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active && "bg-sidebar-row-active",
      )}
    >
      <DotAvatar hue={dot?.hue ?? "violet"} mood={mood} size={dot ? 28 : 24} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-sidebar-foreground">
          {dot ? dot.name : "Hatch a dot"}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {dot ? shortStatus(state, mood, unread.length) : "An agent that works while you don't"}
        </span>
      </span>
      {unread.length > 0 ? (
        <span
          className={cn(
            "flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-2xs font-semibold tabular-nums",
            unread.some((report) => report.level === "ping")
              ? "bg-warning text-warning-foreground"
              : "bg-primary text-primary-foreground",
          )}
        >
          {unread.length}
        </span>
      ) : null}
    </button>
  );
}
