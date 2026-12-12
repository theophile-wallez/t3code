import type { Plugin } from "vite-plus";

import {
  connectorsConfigured,
  openConnectorSession,
  reportIntegration,
} from "./forkConnectorsGateway";

// Fork-only: the viewer's next meetings from Google Calendar, read through the connectors
// gateway. The sidebar picks the one to show against its own clock. Dev server only.
const ROUTE = "/__fork/next-meetings.json";
// One events.list a minute, far inside Google Calendar's per-user quota (hundreds a minute).
const FRESH_MS = 60_000;
const LOOK_BACK_MS = 15 * 60_000;
const LOOK_AHEAD_MS = 3 * 60 * 60_000;

export interface NextMeeting {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly url: string;
  readonly meetUrl: string | null;
  readonly location: string | null;
}

interface CalendarEvent {
  id: string;
  status?: string;
  summary?: string | null;
  htmlLink?: string;
  location?: string | null;
  conferenceUrl?: string | null;
  eventType?: string | null;
  start?: { dateTime?: string | null };
  end?: { dateTime?: string | null };
  attendees?: Array<{ self?: boolean | null; responseStatus?: string | null }> | null;
}

/** Timed meetings the viewer hasn't declined; all-day, working-location and focus blocks aren't. */
export function meetingsFrom(events: ReadonlyArray<CalendarEvent>): Array<NextMeeting> {
  return events.flatMap((event) => {
    const start = event.start?.dateTime;
    const end = event.end?.dateTime;
    const type = (event.eventType ?? "default").toLowerCase();
    const mine = event.attendees?.find((attendee) => attendee.self);
    if (!start || !end || event.status === "cancelled") return [];
    if (type !== "default" || mine?.responseStatus === "declined") return [];
    return [
      {
        id: event.id,
        summary: event.summary?.trim() || "(No title)",
        start,
        end,
        url: event.htmlLink ?? "https://calendar.google.com",
        meetUrl: event.conferenceUrl ?? null,
        location: event.location ?? null,
      },
    ];
  });
}

async function readMeetings() {
  const now = Date.now();
  if (!connectorsConfigured()) return { meetings: [], readAt: now };
  const call = await openConnectorSession("google_calendar");
  const answer = (await call("list_events", {
    startTime: new Date(now - LOOK_BACK_MS).toISOString(),
    endTime: new Date(now + LOOK_AHEAD_MS).toISOString(),
    orderBy: "startTime",
    pageSize: 20,
  })) as { events?: Array<CalendarEvent> };
  return { meetings: meetingsFrom(answer.events ?? []), readAt: now };
}

export function forkNextMeetingsPlugin(): Plugin {
  type Answer = { meetings: Array<NextMeeting>; readAt: number; error?: string };
  let held: Answer | null = null;
  let reading: Promise<Answer> | null = null;
  const read = () => {
    reading ??= readMeetings()
      .then((answer) => {
        reportIntegration("Google Calendar", null);
        return (held = answer);
      })
      .catch((error: unknown) => {
        reportIntegration("Google Calendar", error);
        return {
          ...(held ?? { meetings: [], readAt: 0 }),
          error: error instanceof Error ? error.message : String(error),
        };
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
  return {
    name: "t3code-fork:next-meetings",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(ROUTE, (_request, response) => {
        const fresh = held !== null && Date.now() - held.readAt < FRESH_MS;
        void (fresh ? Promise.resolve(held!) : read()).then((answer) => {
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(answer));
        });
      });
    },
  };
}
