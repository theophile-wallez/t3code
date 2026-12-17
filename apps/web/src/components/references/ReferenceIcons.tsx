// Fork-only: the glyphs reference chips and cards share.
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { PullRequestChipData } from "./referenceHooks";

export function BuildkiteGlyph() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0 text-success-foreground">
      <path fill="currentColor" d="M1 4.2 5.6 6.5v4.6L1 8.8V4.2Zm9.2 0L15 6.5l-4.8 2.3V4.2Z" />
      <path
        fill="currentColor"
        opacity="0.65"
        d="M10.2 4.2 5.6 6.5v4.6l4.6-2.3V4.2Zm4.8 2.3-4.8 2.3v4.6L15 11.1V6.5Z"
      />
    </svg>
  );
}

/** Fills the approved share of a partly approved PR's pill, behind its `relative` label. */
export function ApprovalFill(props: { readonly met: number; readonly total: number }) {
  return (
    <span
      aria-hidden
      className="absolute inset-y-0 start-0 bg-success/15 dark:bg-success/22"
      style={{ width: `${(props.met / props.total) * 100}%` }}
    />
  );
}

/** A ring that fills as checks finish: amber while running, red once one fails, green when done. */
export function CheckRing(props: {
  readonly chip: PullRequestChipData | null;
  readonly onAccent?: boolean | undefined;
}) {
  const { chip, onAccent } = props;
  if (chip?.state === "MERGED" || chip?.state === "CLOSED") {
    return (
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-3 shrink-0",
          chip.state === "MERGED"
            ? onAccent
              ? // oxlint-disable-next-line shadcn/no-raw-colors -- High-contrast merged lavender over bright primary user bubbles.
                "text-violet-200"
              : // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, as PullRequestThreadDialog uses.
                "text-violet-600 dark:text-violet-300/90"
            : onAccent
              ? "text-primary-foreground/75"
              : "text-muted-foreground",
        )}
        aria-hidden
      >
        <circle cx="8" cy="8" r="6" fill="currentColor" />
      </svg>
    );
  }
  const total = chip?.checks.total ?? 0;
  const share = total === 0 ? 0 : (chip?.checks.done ?? 0) / total;
  const tone =
    total === 0
      ? onAccent
        ? "text-primary-foreground/75"
        : "text-muted-foreground"
      : (chip?.checks.failed ?? 0) > 0
        ? onAccent
          ? // oxlint-disable-next-line shadcn/no-raw-colors -- Bright coral-red for legible contrast over primary blue bubbles.
            "text-rose-200"
          : "text-destructive"
        : share === 1
          ? onAccent
            ? // oxlint-disable-next-line shadcn/no-raw-colors -- Bright mint-green for legible contrast over primary blue bubbles.
              "text-emerald-300"
            : "text-success"
          : onAccent
            ? // oxlint-disable-next-line shadcn/no-raw-colors -- Bright amber for legible contrast over primary blue bubbles.
              "text-amber-300"
            : "text-warning";
  return (
    <svg viewBox="0 0 16 16" className={cn("size-3 shrink-0", tone)} aria-hidden>
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        opacity={onAccent ? "0.35" : "0.2"}
      />
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        pathLength={100}
        strokeDasharray={`${share * 100} 100`}
        transform="rotate(-90 8 8)"
        style={{ transition: "stroke-dasharray 400ms ease-out" }}
      />
    </svg>
  );
}

/** Linear's status glyphs: dashed backlog, empty todo, half-filled in progress, filled done. */
export function LinearStatusIcon(props: {
  readonly status: string;
  readonly statusType: string;
  /** What shows through the check mark: the surface the icon sits on. */
  readonly cutout?: string;
  readonly onAccent?: boolean | undefined;
  readonly className?: string;
}) {
  const { status, statusType, onAccent } = props;
  const inReview = statusType === "started" && /review/i.test(status);
  const tone = onAccent
    ? statusType === "completed"
      ? "text-primary-foreground"
      : statusType === "started"
        ? inReview
          ? // oxlint-disable-next-line shadcn/no-raw-colors -- Bright mint-green for legible contrast over primary blue bubbles.
            "text-emerald-300"
          : // oxlint-disable-next-line shadcn/no-raw-colors -- Bright amber for legible contrast over primary blue bubbles.
            "text-amber-300"
        : "text-primary-foreground/80"
    : statusType === "completed"
      ? "text-info-foreground"
      : statusType === "started"
        ? inReview
          ? "text-success-foreground"
          : "text-warning-foreground"
        : "text-muted-foreground";
  const cutout = props.cutout ?? (onAccent ? "var(--primary)" : "var(--background)");
  return (
    <svg aria-hidden viewBox="0 0 14 14" className={cn("size-3 shrink-0", tone, props.className)}>
      {statusType === "completed" || statusType === "canceled" ? (
        <>
          <circle cx="7" cy="7" r="6" fill="currentColor" />
          <path
            d={statusType === "completed" ? "M4.5 7.2 6.2 8.8 9.5 5.4" : "M5 5l4 4M9 5l-4 4"}
            fill="none"
            stroke={cutout}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <circle
            cx="7"
            cy="7"
            r="5.75"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeDasharray={statusType === "backlog" ? "2 1.6" : undefined}
          />
          {statusType === "started" ? (
            <path
              d={inReview ? "M7 3.5A3.5 3.5 0 1 1 3.5 7H7Z" : "M7 3.5A3.5 3.5 0 0 1 7 10.5Z"}
              fill="currentColor"
            />
          ) : null}
        </>
      )}
    </svg>
  );
}

export function GithubAvatar(props: { readonly login: string; readonly className?: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : (
    <img
      aria-hidden
      alt=""
      src={`https://github.com/${encodeURIComponent(props.login)}.png?size=32`}
      loading="lazy"
      className={cn("size-4 shrink-0 rounded-full bg-muted", props.className)}
      onError={() => setFailed(true)}
    />
  );
}
