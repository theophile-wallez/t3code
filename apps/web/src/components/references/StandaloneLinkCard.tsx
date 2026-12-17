// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  GlobeIcon,
  ImagesIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { cn } from "../../lib/utils";
import { sourceControlIcon } from "../../sourceControlPresentation";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { LinearIcon } from "../Icons";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { buildPrExpandedImagePreview, usePhasePulseClassName } from "./PullRequestVisualCard";
import { openOutside, useReferenceImageExpand, type ReferenceThread } from "./ReferenceCards";
import { pullRequestChipLabel, ReferenceHoverCard, SlackGlyph } from "./ReferenceChips";
import { BuildkiteBuildStatus } from "./BuildkiteBuildStatus";
import { ApprovalFill, BuildkiteGlyph, CheckRing, LinearStatusIcon } from "./ReferenceIcons";
import {
  pullRequestReview,
  useLinearIssue,
  usePullRequestChipState,
  usePullRequestMedia,
  useSlackMessage,
  type PullRequestChipData,
} from "./referenceHooks";
import {
  customStandaloneLabel,
  formatCompactSlackTime,
  type StandaloneLinkItem,
} from "./standaloneLink.logic";

export type StandaloneLinkOpenHandler = (url: string, event: MouseEvent<HTMLAnchorElement>) => void;

const CARD_SURFACE_CLASS_NAME =
  "group/link-card relative block min-w-0 max-w-full overflow-hidden rounded-2xl bg-message px-3.5 py-2.5 text-left text-message-foreground no-underline ring-1 ring-inset ring-foreground/10 transition-[background-color,box-shadow,transform] duration-200 ease-out before:pointer-events-none before:absolute before:inset-0 before:bg-foreground/0 before:transition-colors hover:-translate-y-px hover:no-underline hover:ring-foreground/22 hover:before:bg-foreground/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0";

const RICH_CARD_WIDTH_CLASS_NAME = "w-[25rem] max-w-full";
const COMPACT_CARD_WIDTH_CLASS_NAME = "w-fit min-w-[min(15rem,100%)] max-w-[25rem]";

const failedFaviconHosts = new Set<string>();

function defaultOpenLink(url: string, event: MouseEvent<HTMLAnchorElement>) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openOutside(url);
}

export function StandaloneLinkCards(props: {
  readonly items: ReadonlyArray<StandaloneLinkItem>;
  readonly thread?: ReferenceThread | null | undefined;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly groupedWithPrevious?: boolean | undefined;
  readonly groupedWithNext?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const { items } = props;
  if (items.length === 0) return null;
  const seen = new Map<string, number>();
  const keyed = items.map((item) => {
    const count = seen.get(item.raw) ?? 0;
    seen.set(item.raw, count + 1);
    return { key: `${item.raw}:${count}`, item };
  });
  const stacked = items.length > 1;
  return (
    <div
      data-standalone-link-cards=""
      className={cn(
        "flex min-w-0 max-w-full flex-col items-end gap-1",
        stacked && RICH_CARD_WIDTH_CLASS_NAME,
        props.className,
      )}
    >
      {keyed.map(({ key, item }, index) => {
        const isFirst = index === 0;
        const isLast = index === keyed.length - 1;
        const cornerClassName = cn(
          stacked && "w-full max-w-full",
          (isFirst ? props.groupedWithPrevious : true) && "rounded-tr-md",
          (isLast ? props.groupedWithNext : true) && "rounded-br-md",
        );
        return (
          <StandaloneLinkCard
            key={key}
            item={item}
            thread={props.thread}
            onOpen={props.onOpen}
            onImageExpand={props.onImageExpand}
            className={cornerClassName}
          />
        );
      })}
    </div>
  );
}

export function StandaloneLinkCard(props: {
  readonly item: StandaloneLinkItem;
  readonly thread?: ReferenceThread | null | undefined;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const { item, thread, onOpen, onImageExpand, className } = props;
  switch (item.kind) {
    case "slack":
      return (
        <SlackStandaloneCard item={item} thread={thread} onOpen={onOpen} className={className} />
      );
    case "pr":
      return (
        <PullRequestStandaloneCard
          item={item}
          thread={thread}
          onOpen={onOpen}
          onImageExpand={onImageExpand}
          className={className}
        />
      );
    case "linear":
      return (
        <LinearStandaloneCard item={item} thread={thread} onOpen={onOpen} className={className} />
      );
    case "github-issue":
      return <GithubIssueStandaloneCard item={item} onOpen={onOpen} className={className} />;
    case "buildkite":
      return <BuildkiteStandaloneCard item={item} onOpen={onOpen} className={className} />;
    case "figma":
      return <FigmaStandaloneCard item={item} onOpen={onOpen} className={className} />;
    case "generic":
      return <GenericStandaloneCard item={item} onOpen={onOpen} className={className} />;
  }
}

function CardLinkAnchor(props: {
  readonly item: StandaloneLinkItem;
  readonly ariaLabel: string;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const handleOpen = props.onOpen ?? defaultOpenLink;
  return (
    <a
      href={props.item.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={props.ariaLabel}
      data-standalone-link-card=""
      data-link-kind={props.item.kind}
      data-loading={props.loading ? "true" : undefined}
      data-markdown-copy={props.item.raw}
      onClick={(event) => handleOpen(props.item.url, event)}
      className={cn(CARD_SURFACE_CLASS_NAME, props.className)}
    >
      {props.children}
    </a>
  );
}

function HoverExternalIcon() {
  return (
    <ExternalLinkIcon
      aria-hidden
      data-slot="external-affordance"
      className="size-3 shrink-0 text-muted-foreground opacity-35 transition-opacity duration-150 group-hover/link-card:opacity-100 group-focus-visible/link-card:opacity-100"
    />
  );
}

function CardPill(props: {
  readonly className?: string | undefined;
  readonly tooltip?: string | undefined;
  readonly children: ReactNode;
}) {
  const pill = (
    <span
      className={cn(
        "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full bg-foreground/6 px-1.5 text-3xs leading-none font-medium whitespace-nowrap text-muted-foreground",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
  return props.tooltip ? <SharedTooltipTrigger label={props.tooltip} render={pill} /> : pill;
}

function SlackStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "slack" }>;
  readonly thread?: ReferenceThread | null | undefined;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const { message, loaded } = useSlackMessage(item.channel, item.ts, item.threadTs);
  const compactTime = formatCompactSlackTime(message?.time);
  const customLabel = customStandaloneLabel(item);
  const channelLabel = message?.channel || "Slack";
  const isThread = item.threadTs !== null;
  const ariaLabel = message
    ? `Slack message in ${channelLabel} from ${message.author}: ${message.text.slice(0, 120)}. Open in browser.`
    : `Slack link (${item.channel}). Open in browser.`;

  const card = (
    <CardLinkAnchor
      item={item}
      ariaLabel={ariaLabel}
      onOpen={props.onOpen}
      loading={!loaded}
      className={cn(RICH_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <SlackGlyph className="size-3.5 text-message-foreground/75" />
        <span className="min-w-0 shrink truncate font-semibold text-message-foreground">
          {channelLabel}
        </span>
        {message?.author ? (
          <>
            <span aria-hidden className="shrink-0 text-muted-foreground/60">
              ·
            </span>
            <span className="min-w-0 truncate text-muted-foreground">{message.author}</span>
          </>
        ) : null}
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {message && message.replies > 0 ? (
            <CardPill className="tabular-nums">
              <MessageSquareIcon aria-hidden className="size-2.5" />
              {message.replies}
            </CardPill>
          ) : isThread ? (
            <CardPill>Thread</CardPill>
          ) : null}
          {compactTime ? (
            <span className="text-2xs tabular-nums text-muted-foreground/80">{compactTime}</span>
          ) : null}
          <HoverExternalIcon />
        </span>
      </div>

      {!loaded ? (
        <div className="mt-1.5 space-y-1.5" aria-busy="true">
          <Skeleton className="h-3.5 w-[92%]" />
          <Skeleton className="h-3.5 w-[64%]" />
          <span className="sr-only">Loading Slack message…</span>
        </div>
      ) : message ? (
        <p className="mt-1.5 line-clamp-3 text-sm leading-snug text-message-foreground/90 [overflow-wrap:anywhere]">
          {message.text || customLabel || "Slack message"}
        </p>
      ) : (
        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {customLabel ?? `slack.com/archives/${item.channel}`}
        </p>
      )}
    </CardLinkAnchor>
  );

  return (
    <ReferenceHoverCard
      reference={{
        kind: "slack",
        channel: item.channel,
        ts: item.ts,
        threadTs: item.threadTs,
        url: item.url,
      }}
      thread={props.thread}
      trigger={card}
    />
  );
}

function PullRequestStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "pr" }>;
  readonly thread?: ReferenceThread | null | undefined;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const messages = useMessages();
  const visualsEnabled = useForkFeature("chatPullRequestVisuals");
  const contextExpand = useReferenceImageExpand();
  const onImageExpand = props.onImageExpand ?? contextExpand;
  const { chip, loaded } = usePullRequestChipState(item.repo, item.number);
  const { media } = usePullRequestMedia(item.repo, item.number, visualsEnabled);
  const pulseClass = usePhasePulseClassName(item.repo, item.number);
  const [heroFailed, setHeroFailed] = useState(false);
  const customLabel = customStandaloneLabel(item);
  const state =
    chip === null
      ? null
      : resolvePullRequestState(
          {
            state: chip.state === "MERGED" ? "merged" : chip.state === "CLOSED" ? "closed" : "open",
            isDraft: chip.draft,
          },
          messages,
        );
  const isOpen = chip?.state === "OPEN";
  const ariaLabel = `${pullRequestChipLabel(chip, item.repo, item.number)}. Open on GitHub.`;
  const hero = visualsEnabled && !heroFailed ? (media?.images[0] ?? null) : null;

  const card = (
    <CardLinkAnchor
      item={item}
      ariaLabel={ariaLabel}
      onOpen={props.onOpen}
      loading={!loaded}
      className={cn(RICH_CARD_WIDTH_CLASS_NAME, pulseClass, props.className)}
    >
      {hero && media ? (
        <div
          data-pr-standalone-banner=""
          className="relative -mx-3.5 -mt-2.5 mb-2.5 overflow-hidden border-b border-border/50 bg-muted/40"
        >
          <img
            src={hero.proxyUrl}
            alt={hero.alt || `PR #${item.number} preview`}
            loading="lazy"
            onError={() => setHeroFailed(true)}
            onClick={(event) => {
              if (!onImageExpand) return;
              event.preventDefault();
              event.stopPropagation();
              onImageExpand(buildPrExpandedImagePreview(media.images, 0, item.url));
            }}
            className="block max-h-36 w-full cursor-zoom-in object-cover transition-transform duration-200 ease-out group-hover/link-card:scale-[1.015] motion-reduce:transition-none"
          />
          {media.totalImages > 1 ? (
            <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-3xs font-medium tabular-nums text-white backdrop-blur-xs">
              <ImagesIcon aria-hidden className="size-2.5" />
              {media.totalImages}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        {state ? (
          <state.Icon aria-hidden className={cn("size-3.5 shrink-0", state.toneClassName)} />
        ) : (
          <CheckRing chip={chip} />
        )}
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
          {item.repo}
        </span>
        <span className="shrink-0 font-mono text-2xs font-semibold tabular-nums text-message-foreground/90">
          #{item.number}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1">
          {chip ? <PullRequestStatusBadges chip={chip} isOpen={isOpen} /> : null}
          <HoverExternalIcon />
        </span>
      </div>

      {!loaded ? (
        <div className="mt-1.5 space-y-1.5" aria-busy="true">
          <Skeleton className="h-4 w-[86%]" />
          <Skeleton className="h-3 w-28" />
          <span className="sr-only">Loading pull request…</span>
        </div>
      ) : chip ? (
        <>
          <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
            {chip.title}
          </p>
          {chip.author || (chip.additions != null && chip.deletions != null) ? (
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
              {chip.author ? <span className="truncate">{chip.author}</span> : null}
              {chip.head ? (
                <>
                  {chip.author ? <span aria-hidden>·</span> : null}
                  <span className="min-w-0 truncate font-mono text-muted-foreground/80">
                    {chip.head}
                  </span>
                </>
              ) : null}
              {chip.additions != null && chip.deletions != null ? (
                <span className="ms-auto shrink-0 font-mono tabular-nums">
                  <span className="text-success-foreground">+{chip.additions}</span>{" "}
                  <span className="text-destructive-foreground">−{chip.deletions}</span>
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-message-foreground">
          {customLabel ?? `Pull request #${item.number}`}
        </p>
      )}
    </CardLinkAnchor>
  );

  return (
    <ReferenceHoverCard
      reference={{ kind: "pr", repo: item.repo, number: item.number, url: item.url }}
      thread={props.thread}
      trigger={card}
    />
  );
}

function PullRequestStatusBadges(props: {
  readonly chip: PullRequestChipData;
  readonly isOpen: boolean;
}) {
  const { chip, isOpen } = props;
  if (chip.state === "MERGED") {
    return (
      <CardPill
        // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
        className="bg-violet-500/12 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300"
      >
        Merged
      </CardPill>
    );
  }
  if (chip.state === "CLOSED") {
    return <CardPill>Closed</CardPill>;
  }
  const { total, done, failed } = chip.checks;
  const review = pullRequestReview(chip);
  return (
    <>
      {chip.draft ? <CardPill>Draft</CardPill> : null}
      {isOpen && chip.mergeable === "CONFLICTING" ? (
        <CardPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
          <AlertTriangleIcon aria-hidden className="size-2.5" />
          Conflict
        </CardPill>
      ) : null}
      {review?.kind === "approved" ? (
        <CardPill className="bg-success/10 text-success-foreground dark:bg-success/18">
          <CheckIcon aria-hidden className="size-2.5" />
          Approved
        </CardPill>
      ) : review?.kind === "partial" ? (
        <CardPill
          className="relative overflow-hidden tabular-nums text-success-foreground"
          tooltip={review.hint}
        >
          <ApprovalFill met={review.met} total={review.total} />
          <span className="relative">
            {review.met}/{review.total} approved
          </span>
        </CardPill>
      ) : review?.kind === "changes" ? (
        <CardPill className="bg-destructive/10 text-destructive-foreground dark:bg-destructive/18">
          Changes
        </CardPill>
      ) : null}
      {isOpen && total > 0 ? (
        <CardPill
          className={cn(
            "font-mono tabular-nums",
            failed > 0
              ? "bg-destructive/10 text-destructive-foreground dark:bg-destructive/18"
              : done < total
                ? "bg-warning/10 text-warning-foreground dark:bg-warning/18"
                : "bg-success/10 text-success-foreground dark:bg-success/18",
          )}
        >
          <CheckRing chip={chip} />
          {failed > 0 ? `${failed} failed` : `${done}/${total}`}
        </CardPill>
      ) : null}
    </>
  );
}

function LinearStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "linear" }>;
  readonly thread?: ReferenceThread | null | undefined;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const { issue, loaded } = useLinearIssue(item.id);
  const customLabel = customStandaloneLabel(item);
  const ariaLabel = issue
    ? `Linear ${issue.id}: ${issue.title} (${issue.status}). Open in Linear.`
    : `Linear issue ${item.id}. Open in Linear.`;

  const card = (
    <CardLinkAnchor
      item={item}
      ariaLabel={ariaLabel}
      onOpen={props.onOpen}
      loading={!loaded}
      className={cn(RICH_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        {issue ? (
          <LinearStatusIcon
            status={issue.status}
            statusType={issue.statusType}
            cutout="var(--message-surface)"
            className="size-3.5"
          />
        ) : (
          <LinearIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="shrink-0 font-mono text-2xs font-semibold text-message-foreground">
          {item.id}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {issue?.status ? <CardPill className="max-w-32 truncate">{issue.status}</CardPill> : null}
          {issue?.priority ? (
            <span className="text-2xs text-muted-foreground/80">{issue.priority}</span>
          ) : null}
          <HoverExternalIcon />
        </span>
      </div>

      {!loaded ? (
        <div className="mt-1.5" aria-busy="true">
          <Skeleton className="h-4 w-[82%]" />
          <span className="sr-only">Loading Linear issue…</span>
        </div>
      ) : issue ? (
        <>
          <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
            {issue.title}
          </p>
          {issue.assignee || issue.project ? (
            <p className="mt-1 truncate text-2xs text-muted-foreground">
              {[issue.assignee, issue.project, issue.milestone].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-message-foreground">
          {customLabel ?? `Linear issue ${item.id}`}
        </p>
      )}
    </CardLinkAnchor>
  );

  return (
    <ReferenceHoverCard
      reference={{ kind: "linear", id: item.id, url: issue?.url ?? item.url }}
      thread={props.thread}
      trigger={card}
    />
  );
}

function GithubIssueStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "github-issue" }>;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const customLabel = customStandaloneLabel(item);
  return (
    <CardLinkAnchor
      item={item}
      ariaLabel={`GitHub issue ${item.repo}#${item.number}. Open on GitHub.`}
      onOpen={props.onOpen}
      className={cn(COMPACT_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <CircleDotIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
          {item.repo}
        </span>
        <span className="shrink-0 font-mono text-2xs font-semibold tabular-nums text-message-foreground">
          #{item.number}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          <CardPill>Issue</CardPill>
          <HoverExternalIcon />
        </span>
      </div>
      {customLabel ? (
        <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
          {customLabel}
        </p>
      ) : null}
    </CardLinkAnchor>
  );
}

function BuildkiteStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "buildkite" }>;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const customLabel = customStandaloneLabel(item);
  const subtitle =
    customLabel ??
    (item.buildNumber !== null ? `${item.pipeline} · Build #${item.buildNumber}` : item.pipeline);
  return (
    <CardLinkAnchor
      item={item}
      ariaLabel={`Buildkite ${item.org}/${item.pipeline}${item.buildNumber !== null ? ` #${item.buildNumber}` : ""}. Open in browser.`}
      onOpen={props.onOpen}
      className={cn(COMPACT_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <BuildkiteGlyph />
        <span className="shrink-0 font-medium text-muted-foreground">Buildkite</span>
        <span aria-hidden className="shrink-0 text-muted-foreground/60">
          ·
        </span>
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
          {item.org}/{item.pipeline}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {item.buildNumber !== null ? (
            <CardPill className="font-mono tabular-nums">#{item.buildNumber}</CardPill>
          ) : null}
          <HoverExternalIcon />
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
        {subtitle}
      </p>
      {item.buildNumber !== null ? (
        <BuildkiteBuildStatus
          target={{ org: item.org, pipeline: item.pipeline, number: String(item.buildNumber) }}
          linkJob={false}
          className="ms-0 mt-1.5 flex empty:mt-0"
        />
      ) : null}
    </CardLinkAnchor>
  );
}

function FigmaStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "figma" }>;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const customLabel = customStandaloneLabel(item);
  const title = customLabel ?? item.title ?? `Figma ${item.fileKind}`;
  return (
    <CardLinkAnchor
      item={item}
      ariaLabel={`Figma ${item.fileKind}: ${title}. Open in Figma.`}
      onOpen={props.onOpen}
      className={cn(COMPACT_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <FigmaGlyph />
        <span className="shrink-0 font-medium text-muted-foreground">Figma</span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          <CardPill>{item.fileKind}</CardPill>
          <HoverExternalIcon />
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
        {title}
      </p>
    </CardLinkAnchor>
  );
}

function GenericStandaloneCard(props: {
  readonly item: Extract<StandaloneLinkItem, { kind: "generic" }>;
  readonly onOpen?: StandaloneLinkOpenHandler | undefined;
  readonly className?: string | undefined;
}) {
  const { item } = props;
  const customLabel = customStandaloneLabel(item);
  return (
    <CardLinkAnchor
      item={item}
      ariaLabel={`${customLabel ?? item.displayHost}. Open link.`}
      onOpen={props.onOpen}
      className={cn(COMPACT_CARD_WIDTH_CLASS_NAME, props.className)}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <HostFavicon host={item.host} />
        <span className="min-w-0 truncate font-medium text-muted-foreground">
          {item.displayHost}
        </span>
        <span className="ms-auto flex shrink-0 items-center">
          <HoverExternalIcon />
        </span>
      </div>
      {customLabel ? (
        <>
          <p className="mt-1 line-clamp-2 text-sm leading-snug font-medium text-pretty text-message-foreground">
            {customLabel}
          </p>
          {item.pathSummary ? (
            <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground/80">
              {item.pathSummary}
            </p>
          ) : null}
        </>
      ) : item.pathSummary ? (
        <p className="mt-1 line-clamp-2 text-sm leading-snug text-message-foreground/90 [overflow-wrap:anywhere]">
          {item.pathSummary}
        </p>
      ) : null}
    </CardLinkAnchor>
  );
}

function sourceControlHostGlyph(host: string): ReactNode {
  const definition = sourceControlClients.findByPublicDomain(host);
  if (!definition) return null;
  const BrandIcon = sourceControlIcon(definition);
  return <BrandIcon aria-hidden className="size-3.5 shrink-0 text-message-foreground/80" />;
}

function HostFavicon(props: { readonly host: string }) {
  const [failedHost, setFailedHost] = useState<string | null>(null);
  const brandIcon = sourceControlHostGlyph(props.host);
  if (brandIcon) return brandIcon;
  const faviconUrl = faviconUrlForOrigin(`https://${props.host}`);
  if (faviconUrl === null || failedHost === props.host || failedFaviconHosts.has(props.host)) {
    return <GlobeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return (
    <img
      src={faviconUrl}
      alt=""
      aria-hidden
      loading="lazy"
      draggable={false}
      className="size-3.5 shrink-0 rounded-sm"
      onError={() => {
        failedFaviconHosts.add(props.host);
        setFailedHost(props.host);
      }}
    />
  );
}

function FigmaGlyph() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0 text-message-foreground/80">
      <path
        fill="currentColor"
        d="M5.7 1.5h2.3v4.3H5.7a2.15 2.15 0 1 1 0-4.3Zm2.3 0h2.3a2.15 2.15 0 1 1 0 4.3H8V1.5Zm0 4.3h2.3a2.15 2.15 0 1 1 0 4.3H8V5.8Zm-2.3 0H8v4.3H5.7a2.15 2.15 0 1 1 0-4.3Zm0 4.3H8v2.2a2.15 2.15 0 1 1-2.3-2.2Z"
      />
    </svg>
  );
}
