import { useGT } from "gt-react";
import { CalendarClockIcon, VideoIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SidebarMenuItem } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openExternal, useMinuteClock } from "./SidebarMyPullRequests";
import { useDevServerJson } from "./useSlackPullRequestPosts";

// Served by the fork's Vite plugin (apps/web/vite/forkNextMeetings.ts); absent from builds.
const ENDPOINT = "/__fork/next-meetings.json";
const POLL_MS = 2 * 60_000;
const SHOW_BEFORE_MS = 60 * 60_000;
/** A meeting that already started stays up this long, for joining late. */
const SHOW_AFTER_START_MS = 15 * 60_000;
const SOON_MS = 5 * 60_000;

export interface NextMeeting {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly url: string;
  readonly meetUrl: string | null;
  readonly location: string | null;
}

export function pickNextMeeting(meetings: ReadonlyArray<NextMeeting>, now: number) {
  return (
    meetings
      .map((meeting) => ({
        meeting,
        start: Date.parse(meeting.start),
        end: Date.parse(meeting.end),
      }))
      .filter(
        ({ start, end }) =>
          end > now && start - now <= SHOW_BEFORE_MS && now - start <= SHOW_AFTER_START_MS,
      )
      .toSorted((left, right) => left.start - right.start)[0] ?? null
  );
}

export function SidebarNextMeeting() {
  const answer = useDevServerJson<{ meetings: ReadonlyArray<NextMeeting> }>(ENDPOINT, POLL_MS);
  const now = useMinuteClock();
  const next = pickNextMeeting(answer?.meetings ?? [], now);
  if (next === null) return null;
  return <NextMeetingChip meeting={next.meeting} startsInMs={next.start - now} />;
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function NextMeetingChip({
  meeting,
  startsInMs,
}: {
  meeting: NextMeeting;
  startsInMs: number;
}) {
  const gt = useGT();
  const started = startsInMs <= 0;
  const minutes = Math.max(1, Math.ceil(startsInMs / 60_000));
  const when = started ? gt({ context: "a meeting that is happening now" })`now` : `${minutes}m`;
  const range = `${TIME.format(Date.parse(meeting.start))}–${TIME.format(Date.parse(meeting.end))}`;
  const label = [
    meeting.summary,
    range,
    meeting.location,
    meeting.meetUrl ? gt`Click to join on Google Meet` : gt`Click to open in Google Calendar`,
  ]
    .filter(Boolean)
    .join(" · ");
  const Icon = meeting.meetUrl ? VideoIcon : CalendarClockIcon;
  return (
    <SidebarMenuItem className="ml-auto flex min-w-0 shrink">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={() => openExternal(meeting.meetUrl ?? meeting.url)}
            className={cn(
              "flex h-7 min-w-0 max-w-44 items-center gap-1.5 rounded-md px-2 text-xs outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              started || startsInMs <= SOON_MS
                ? "bg-warning/12 text-warning-foreground hover:bg-warning/20"
                : "bg-info/10 text-info-foreground hover:bg-info/16",
            )}
          />
        }
        label={label}
        side="top"
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium tabular-nums">{when}</span>
        <span className="min-w-0 truncate">{meeting.summary}</span>
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
}
