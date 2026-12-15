// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { ExternalLinkIcon, ImagesIcon, Maximize2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { cn } from "../../lib/utils";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { chipTitle } from "../dot/dot.logic";
import { ImageCompareSlider, type CompareImageInput } from "../media/ImageCompareSlider";
import { pairBeforeAfterImages } from "../media/imageCompare.logic";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { openOutside, useReferenceImageExpand, useReferenceThread } from "./ReferenceCards";
import { pullRequestChipLabel, ReferenceHoverCard } from "./ReferenceChips";
import { CheckRing } from "./ReferenceIcons";
import {
  usePullRequestChip,
  usePullRequestMedia,
  usePullRequestPhasePulse,
  type PullRequestChipData,
  type PullRequestMediaImageData,
  type PullRequestPhase,
} from "./referenceHooks";
import type { PullRequestBatchRef } from "./pullRequestBatch.logic";

/** Builds a gallery preview payload for `ExpandedImageDialog` from a PR's extracted images. */
export function buildPrExpandedImagePreview(
  images: ReadonlyArray<PullRequestMediaImageData>,
  index: number,
  prUrl: string,
): ExpandedImagePreview {
  return {
    images: images.map((img, i) => {
      const name = img.alt.trim() || `PR image ${i + 1}`;
      return {
        src: img.proxyUrl,
        name,
        originalUrl: prUrl,
        actionsSource: {
          kind: "image",
          name,
          src: img.proxyUrl,
        },
      };
    }),
    index: Math.max(0, Math.min(index, images.length - 1)),
  };
}

function toCompareInput(img: PullRequestMediaImageData, index: number): CompareImageInput {
  const alt = img.alt.trim() || `PR image ${index + 1}`;
  return {
    alt,
    src: img.proxyUrl,
    source: { _tag: "Direct", uri: img.proxyUrl },
    copyMarkdown: `![${alt}](${img.proxyUrl})`,
  };
}

/** Tracks transient pulse class when a PR's phase transitions live on screen. */
export function usePhasePulseClassName(repo: string, number: number): string | null {
  const pulse = usePullRequestPhasePulse(repo, number);
  const [activePhase, setActivePhase] = useState<PullRequestPhase | null>(null);
  const timerRef = useRef<number | null>(null);
  const seenSeqRef = useRef<number>(pulse?.seq ?? 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brief accent pulse triggered by live PR phase change events
  useEffect(() => {
    if (!pulse || pulse.seq === seenSeqRef.current) return;
    seenSeqRef.current = pulse.seq;
    setActivePhase(pulse.phase);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setActivePhase(null);
    }, 1_400);
  }, [pulse]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clean up pulse timeout on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  if (!activePhase) return null;
  if (activePhase === "passed") return "motion-safe:animate-pr-pulse-success";
  if (activePhase === "failing") return "motion-safe:animate-pr-pulse-destructive";
  if (activePhase === "merged") return "motion-safe:animate-pr-pulse-merged";
  return null;
}

/**
 * Interactive lightbox dialog for a PR's visuals — renders the swipeable `ImageCompareSlider`
 * directly inside the modal when Before/After pairs exist, alongside a filmstrip for all visuals.
 */
export function PullRequestMediaLightbox(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly images: ReadonlyArray<PullRequestMediaImageData>;
  readonly totalImages: number;
  readonly initialIndex?: number | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const compareEnabled = useForkFeature("imageCompareSlider");
  const thread = useReferenceThread();
  const chip = usePullRequestChip(props.repo, props.number);
  const [selectedIndex, setSelectedIndex] = useState(props.initialIndex ?? 0);

  if (!props.open || props.images.length === 0) return null;

  const paired = compareEnabled ? pairBeforeAfterImages(props.images, (img) => img.alt) : [];
  const firstCompare = paired.find((entry) => entry.kind === "compare") ?? null;
  const safeIndex = Math.min(selectedIndex, props.images.length - 1);
  const activeImage = props.images[safeIndex]!;
  const title = chip?.title ? chipTitle(chip.title) : `Pull request #${props.number}`;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup
        data-pr-media-lightbox=""
        className="w-[min(92vw,54rem)] max-w-[min(92vw,54rem)] overflow-hidden"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className="flex min-w-0 items-center gap-2 border-b border-border/60 px-4 py-3 pr-11 text-xs">
          <CheckRing chip={chip} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {title}
          </span>
          <a
            href={props.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              openOutside(props.url);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-mono text-2xs text-muted-foreground no-underline transition-colors hover:bg-accent hover:text-foreground"
          >
            #{props.number}
            <ExternalLinkIcon aria-hidden className="size-3" />
          </a>
        </div>

        <div className="flex flex-col gap-3 bg-background/60 p-4">
          {firstCompare !== null && safeIndex === 0 ? (
            <ImageCompareSlider
              before={toCompareInput(firstCompare.before, 0)}
              after={toCompareInput(firstCompare.after, 1)}
              caption={firstCompare.caption}
              threadRef={thread}
              maxHeightRem={32}
              onImageExpand={props.onImageExpand}
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5">
              <img
                src={activeImage.proxyUrl}
                alt={activeImage.alt || `PR #${props.number} screenshot`}
                className="block max-h-[65vh] max-w-full rounded-xl border border-border/50 bg-muted/20 object-contain"
              />
              {activeImage.alt ? (
                <p className="text-xs text-muted-foreground">{activeImage.alt}</p>
              ) : null}
            </div>
          )}

          {props.images.length > 1 ? (
            <div
              role="tablist"
              aria-label={`Screenshots for #${props.number}`}
              className="flex items-center justify-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {props.images.map((img, index) => {
                const selected = index === safeIndex;
                return (
                  <button
                    key={img.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={img.alt || `Image ${index + 1}`}
                    onClick={() => setSelectedIndex(index)}
                    className={cn(
                      "relative h-11 w-16 shrink-0 cursor-pointer overflow-hidden rounded-lg border bg-muted/40 transition-[border-color,opacity] duration-150 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "border-primary opacity-100 ring-1 ring-primary/40"
                        : "border-border/50 opacity-70 hover:opacity-100",
                    )}
                  >
                    <img
                      src={img.proxyUrl}
                      alt=""
                      loading="lazy"
                      className="size-full object-cover"
                    />
                    {img.role ? (
                      <span className="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1 text-4xs font-semibold uppercase leading-tight text-white">
                        {img.role === "before" ? "B" : "A"}
                      </span>
                    ) : null}
                  </button>
                );
              })}
              {props.totalImages > props.images.length ? (
                <button
                  type="button"
                  onClick={() => openOutside(props.url)}
                  className="flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border/50 bg-muted/40 px-2.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  +{props.totalImages - props.images.length}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Subtle clickable media trigger placed right next to an inline PR chip when the PR has
 * screenshots/diagrams. Clicking opens the interactive Before/After lightbox (when a pair exists)
 * or the gallery lightbox, with zero vertical bloat in the chat feed.
 */
export function PullRequestChipMediaTrigger(props: {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly onAccent?: boolean | undefined;
}) {
  const visualsEnabled = useForkFeature("chatPullRequestVisuals");
  const compareEnabled = useForkFeature("imageCompareSlider");
  const onImageExpand = useReferenceImageExpand();
  const { media } = usePullRequestMedia(props.repo, props.number, visualsEnabled);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  if (!visualsEnabled || !media || media.images.length === 0) return null;

  const hasComparePair =
    compareEnabled &&
    pairBeforeAfterImages(media.images, (img) => img.alt).some((entry) => entry.kind === "compare");

  return (
    <>
      <button
        type="button"
        data-pr-chip-media-trigger=""
        aria-label={`View ${media.totalImages} screenshot${media.totalImages === 1 ? "" : "s"} for #${props.number}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (hasComparePair) {
            setLightboxOpen(true);
          } else if (onImageExpand) {
            onImageExpand(buildPrExpandedImagePreview(media.images, 0, props.url));
          } else {
            setLightboxOpen(true);
          }
        }}
        className={cn(
          "mr-0.5 -ml-px inline-flex h-4.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-1.5 align-middle text-3xs leading-none font-medium tabular-nums transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.onAccent
            ? "bg-primary-foreground/15 text-primary-foreground/90 ring-1 ring-primary-foreground/25 hover:bg-primary-foreground/25"
            : "bg-background/70 text-muted-foreground ring-1 ring-foreground/10 hover:bg-background hover:text-foreground hover:ring-foreground/25",
        )}
      >
        <ImagesIcon aria-hidden className="size-2.5" />
        <span>{media.totalImages}</span>
      </button>
      {lightboxOpen ? (
        <PullRequestMediaLightbox
          open={lightboxOpen}
          onOpenChange={setLightboxOpen}
          repo={props.repo}
          number={props.number}
          url={props.url}
          images={media.images}
          totalImages={media.totalImages}
          onImageExpand={onImageExpand}
        />
      ) : null}
    </>
  );
}

/**
 * Compact visual PR card rendered beneath Pip bubbles ONLY when explicitly opted in via
 * `#dot-preview` (or `#preview`) on the PR link. Returns `null` when the PR has no visuals or when
 * the feature toggle is off.
 */
export function PullRequestVisualCard(props: {
  readonly pr: PullRequestBatchRef;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const visualsEnabled = useForkFeature("chatPullRequestVisuals");
  const compareEnabled = useForkFeature("imageCompareSlider");
  const { pr, onImageExpand } = props;
  const chip = usePullRequestChip(pr.repo, pr.number);
  const { media } = usePullRequestMedia(pr.repo, pr.number, visualsEnabled);
  const pulseClass = usePhasePulseClassName(pr.repo, pr.number);
  const thread = useReferenceThread();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [loadedIds, setLoadedIds] = useState<ReadonlySet<string>>(() => new Set());

  if (!visualsEnabled || !media || media.images.length === 0) return null;

  const images = media.images.filter((img) => !failedIds.has(img.id));
  if (images.length === 0) return null;

  const paired = compareEnabled ? pairBeforeAfterImages(images, (img) => img.alt) : [];
  const firstCompare = paired.find((entry) => entry.kind === "compare") ?? null;
  const safeIndex = Math.min(selectedIndex, images.length - 1);
  const activeImage = images[safeIndex]!;
  const isLoaded = loadedIds.has(activeImage.id);

  const openGallery = (index: number) => {
    onImageExpand?.(buildPrExpandedImagePreview(images, index, pr.url));
  };

  const title = chip?.title ? chipTitle(chip.title) : `#${pr.number}`;
  const hiddenCount = Math.max(0, media.totalImages - images.length);

  const headerTrigger = (
    <a
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${pullRequestChipLabel(chip, pr.repo, pr.number)}. Open on GitHub.`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openOutside(pr.url);
      }}
      className="group/pr-vis-head flex min-w-0 items-center gap-1.5 px-2.5 py-1.5 text-xs no-underline transition-colors hover:bg-accent/35 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <CheckRing chip={chip} />
      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
        #{pr.number}
      </span>
      <span className="min-w-0 flex-1 truncate font-medium text-foreground/95 group-hover/pr-vis-head:text-foreground">
        {title}
      </span>
      <VisualStatusSummary chip={chip} />
      <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-foreground/6 px-1.5 text-3xs font-medium tabular-nums text-muted-foreground">
        <ImagesIcon aria-hidden className="size-2.5" />
        {media.totalImages}
      </span>
      <ExternalLinkIcon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground opacity-45 transition-opacity group-hover/pr-vis-head:opacity-100"
      />
    </a>
  );

  return (
    <div
      data-pr-visual-card={pr.key}
      className={cn(
        "w-full min-w-0 overflow-hidden rounded-2xl border border-border/65 bg-card/85 text-foreground shadow-xs transition-[border-color,box-shadow,transform] duration-200 ease-out hover:border-border hover:shadow-sm dark:bg-card/75",
        pulseClass,
        props.className,
      )}
    >
      <ReferenceHoverCard
        reference={{ kind: "pr", repo: pr.repo, number: pr.number, url: pr.url }}
        thread={thread}
        trigger={headerTrigger}
      />

      <div className="border-t border-border/50 bg-background/50 p-1.5">
        {firstCompare !== null && images.length <= 2 ? (
          <ImageCompareSlider
            before={toCompareInput(firstCompare.before, 0)}
            after={toCompareInput(firstCompare.after, 1)}
            caption={firstCompare.caption}
            threadRef={thread}
            maxHeightRem={14}
            onImageExpand={onImageExpand}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            {firstCompare !== null && safeIndex === 0 ? (
              <ImageCompareSlider
                before={toCompareInput(firstCompare.before, 0)}
                after={toCompareInput(firstCompare.after, 1)}
                caption={firstCompare.caption}
                threadRef={thread}
                maxHeightRem={14}
                onImageExpand={onImageExpand}
              />
            ) : (
              <button
                type="button"
                data-pr-visual-hero=""
                onClick={() => openGallery(safeIndex)}
                aria-label={`Expand ${activeImage.alt || `PR #${pr.number} screenshot`}`}
                className="group/hero relative block w-full cursor-pointer overflow-hidden rounded-xl border border-border/45 bg-muted/30 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {!isLoaded ? <Skeleton className="h-36 w-full" /> : null}
                <img
                  src={activeImage.proxyUrl}
                  alt={activeImage.alt || `PR #${pr.number} preview`}
                  loading="lazy"
                  onLoad={() =>
                    setLoadedIds((prev) => {
                      if (prev.has(activeImage.id)) return prev;
                      const next = new Set(prev);
                      next.add(activeImage.id);
                      return next;
                    })
                  }
                  onError={() =>
                    setFailedIds((prev) => {
                      const next = new Set(prev);
                      next.add(activeImage.id);
                      return next;
                    })
                  }
                  className={cn(
                    "block max-h-44 w-full object-contain transition-transform duration-200 ease-out group-hover/hero:scale-[1.015] motion-reduce:transition-none",
                    !isLoaded && "sr-only",
                  )}
                />
                {activeImage.alt ? (
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/70 via-black/35 to-transparent px-2.5 pt-4 pb-1.5 text-2xs text-white opacity-0 transition-opacity duration-150 group-hover/hero:opacity-100 group-focus-visible/hero:opacity-100">
                    <span className="min-w-0 truncate">{activeImage.alt}</span>
                    <Maximize2Icon aria-hidden className="size-3 shrink-0" />
                  </span>
                ) : (
                  <span className="pointer-events-none absolute top-2 right-2 flex size-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 backdrop-blur-xs transition-opacity duration-150 group-hover/hero:opacity-100">
                    <Maximize2Icon aria-hidden className="size-3" />
                  </span>
                )}
              </button>
            )}

            {images.length > 1 ? (
              <div
                role="tablist"
                aria-label={`Screenshots for #${pr.number}`}
                className="flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {images.map((img, index) => {
                  const selected = index === safeIndex;
                  return (
                    <button
                      key={img.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-label={img.alt || `Image ${index + 1}`}
                      onClick={() => setSelectedIndex(index)}
                      onDoubleClick={() => openGallery(index)}
                      className={cn(
                        "relative h-8 w-12 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-muted/40 transition-[border-color,opacity,transform] duration-150 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-primary opacity-100 ring-1 ring-primary/40"
                          : "border-border/50 opacity-70 hover:opacity-100",
                      )}
                    >
                      <img
                        src={img.proxyUrl}
                        alt=""
                        loading="lazy"
                        className="size-full object-cover"
                      />
                      {img.role ? (
                        <span className="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1 text-4xs font-semibold uppercase leading-tight text-white">
                          {img.role === "before" ? "B" : "A"}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => openOutside(pr.url)}
                    className="flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/50 bg-muted/40 px-1.5 text-3xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    +{hiddenCount}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function VisualStatusSummary(props: { readonly chip: PullRequestChipData | null }) {
  const { chip } = props;
  if (!chip) return null;
  if (chip.state === "MERGED") {
    return (
      <span
        // oxlint-disable-next-line shadcn/no-raw-colors -- GitHub's merged purple, matching ReferenceIcons.
        className="inline-flex h-4 shrink-0 items-center rounded-full bg-violet-500/12 px-1.5 text-3xs font-medium text-violet-700 dark:bg-violet-400/15 dark:text-violet-300"
      >
        Merged
      </span>
    );
  }
  if (chip.state === "CLOSED") {
    return (
      <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-muted px-1.5 text-3xs font-medium text-muted-foreground">
        Closed
      </span>
    );
  }
  if (chip.draft) {
    return (
      <span className="inline-flex h-4 shrink-0 items-center rounded-full border border-border/70 bg-muted/40 px-1.5 text-3xs font-medium text-muted-foreground">
        Draft
      </span>
    );
  }
  if (chip.additions != null && chip.deletions != null) {
    return (
      <span className="hidden shrink-0 font-mono text-3xs tabular-nums sm:inline">
        <span className="text-success-foreground">+{chip.additions}</span>{" "}
        <span className="text-destructive-foreground">−{chip.deletions}</span>
      </span>
    );
  }
  return null;
}

/**
 * Compact horizontal thumbnail strip shown inside `PullRequestCardBody` hover cards when the PR
 * has extracted screenshots/diagrams.
 */
export function PullRequestHoverThumbnails(props: {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const visualsEnabled = useForkFeature("chatPullRequestVisuals");
  const { media } = usePullRequestMedia(props.repo, props.number, visualsEnabled);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(() => new Set());

  if (!visualsEnabled || !media || media.images.length === 0) return null;
  const images = media.images.filter((img) => !failedIds.has(img.id));
  if (images.length === 0) return null;

  const visible = images.slice(0, 3);
  const extra = Math.max(0, media.totalImages - visible.length);

  return (
    <div data-pr-hover-thumbs="" className="mt-2.5 flex items-center gap-1.5 border-t pt-2.5">
      {visible.map((img, index) => (
        <button
          key={img.id}
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (props.onImageExpand) {
              props.onImageExpand(buildPrExpandedImagePreview(images, index, props.url));
            } else {
              openOutside(props.url);
            }
          }}
          aria-label={img.alt || `Preview image ${index + 1}`}
          className="group/thumb relative h-16 min-w-0 flex-1 cursor-pointer overflow-hidden rounded-lg border border-border/50 bg-muted/40 outline-hidden transition-[border-color,transform] duration-150 hover:border-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <img
            src={img.proxyUrl}
            alt={img.alt}
            loading="lazy"
            onError={() =>
              setFailedIds((prev) => {
                const next = new Set(prev);
                next.add(img.id);
                return next;
              })
            }
            className="size-full object-cover transition-transform duration-200 ease-out group-hover/thumb:scale-[1.04] motion-reduce:transition-none"
          />
          {index === visible.length - 1 && extra > 0 ? (
            <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-xs font-semibold text-white">
              +{extra}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** Tiny gallery count pill shown on PR batch rows that have screenshots; click opens the lightbox. */
export function PullRequestRowMediaPill(props: {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const visualsEnabled = useForkFeature("chatPullRequestVisuals");
  const compareEnabled = useForkFeature("imageCompareSlider");
  const { media } = usePullRequestMedia(props.repo, props.number, visualsEnabled);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  if (!visualsEnabled || !media || media.images.length === 0) return null;

  const hasComparePair =
    compareEnabled &&
    pairBeforeAfterImages(media.images, (img) => img.alt).some((entry) => entry.kind === "compare");

  return (
    <>
      <button
        type="button"
        data-pr-row-media-pill=""
        aria-label={`View ${media.totalImages} screenshot${media.totalImages === 1 ? "" : "s"} for #${props.number}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (hasComparePair) {
            setLightboxOpen(true);
          } else if (props.onImageExpand) {
            props.onImageExpand(buildPrExpandedImagePreview(media.images, 0, props.url));
          } else {
            setLightboxOpen(true);
          }
        }}
        className="inline-flex h-4.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-foreground/6 px-1.5 text-3xs leading-none font-medium tabular-nums text-muted-foreground transition-colors hover:bg-foreground/12 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ImagesIcon aria-hidden className="size-2.5" />
        {media.totalImages}
      </button>
      {lightboxOpen ? (
        <PullRequestMediaLightbox
          open={lightboxOpen}
          onOpenChange={setLightboxOpen}
          repo={props.repo}
          number={props.number}
          url={props.url}
          images={media.images}
          totalImages={media.totalImages}
          onImageExpand={props.onImageExpand}
        />
      ) : null}
    </>
  );
}
