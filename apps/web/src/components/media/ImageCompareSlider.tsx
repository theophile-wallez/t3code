// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { mediaUrlReference } from "@t3tools/client-runtime/media-reference";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { MarkdownImageSource } from "@t3tools/shared/markdownLinks";
import {
  ChevronsLeftRightIcon,
  Columns2Icon,
  Maximize2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import {
  use,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import {
  assetMediaActionsSource,
  ChatMarkdownImage,
  ChatMarkdownImageFallback,
  WorkspaceMutationIdContext,
} from "../chat/ChatMarkdownMedia";
import type { ExpandedImageItem, ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { HostImageUrlContext } from "../chat/hostImageUrl";
import { MediaActions, type MediaActionSource } from "./MediaActions";
import { clampComparePercent } from "./imageCompare.logic";
import { resolveProtocolRelativeMediaUrl } from "./mediaContent";

export interface CompareImageInput {
  readonly alt: string;
  readonly src: string;
  readonly source: Exclude<MarkdownImageSource, { readonly _tag: "Blocked" }>;
  readonly copyMarkdown: string;
  readonly srcFragment?: string | undefined;
}

export interface ImageCompareSliderProps {
  readonly before: CompareImageInput;
  readonly after: CompareImageInput;
  readonly caption?: string | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly cwd?: string | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly maxHeightRem?: number | undefined;
  readonly className?: string | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}

interface Dimensions {
  readonly width: number;
  readonly height: number;
}

interface ResolvedCompareImage {
  readonly alt: string;
  readonly copyMarkdown: string;
  readonly url: string | null;
  readonly originalUrl?: string | undefined;
  readonly knownSize?: Dimensions | undefined;
  readonly failed: boolean;
  readonly unavailableDetail?: string | undefined;
  readonly actionsSource: MediaActionSource;
}

const DEFAULT_MAX_HEIGHT_REM = 40;

function compareHeightCap(maxHeightRem: number): string {
  return `min(${maxHeightRem}rem, 72vh)`;
}

function compareStageStyle(dimensions: Dimensions, maxHeightRem: number): CSSProperties {
  const ratio = dimensions.width / dimensions.height;
  const heightCap = compareHeightCap(maxHeightRem);
  return {
    width: dimensions.width,
    height: "auto",
    aspectRatio: `${dimensions.width} / ${dimensions.height}`,
    maxHeight: heightCap,
    maxWidth: `min(100%, calc(${heightCap} * ${ratio}))`,
  };
}

function useResolvedCompareImage(
  input: CompareImageInput,
  options: {
    readonly threadRef: ScopedThreadRef | null;
    readonly cwd: string | undefined;
    readonly workspaceMutationId: string | null | undefined;
  },
): ResolvedCompareImage {
  const hostImageUrl = use(HostImageUrlContext);
  const threadWorkspaceMutationId = use(WorkspaceMutationIdContext);
  const workspaceMutationId = options.workspaceMutationId ?? threadWorkspaceMutationId;

  const isWorkspaceFile = input.source._tag === "WorkspaceFile";
  const useEnvironmentAsset =
    isWorkspaceFile && hostImageUrl === null && options.threadRef !== null;
  const resource =
    useEnvironmentAsset && input.source._tag === "WorkspaceFile" && options.threadRef !== null
      ? {
          _tag: "media-file" as const,
          threadId: options.threadRef.threadId,
          path: input.source.path,
          ...(input.source.relative ? { hostOnly: true as const } : {}),
        }
      : null;

  const assetUrl = useAssetUrlState(
    useEnvironmentAsset && options.threadRef !== null ? options.threadRef.environmentId : null,
    resource,
    workspaceMutationId !== undefined ? workspaceMutationId : undefined,
  );

  if (input.source._tag === "Direct") {
    const url = resolveProtocolRelativeMediaUrl(input.source.uri);
    const originalUrl =
      resolveExternalWebLinkHost(input.source.uri) !== null ? input.source.uri : undefined;
    const reference = mediaUrlReference(input.source.uri);
    return {
      alt: input.alt,
      copyMarkdown: input.copyMarkdown,
      url,
      originalUrl,
      failed: false,
      actionsSource: {
        kind: "image",
        name: input.alt.trim() || "image",
        src: url,
        ...(reference ? { reference } : {}),
      },
    };
  }

  if (hostImageUrl !== null) {
    const url = hostImageUrl(input.source.path);
    return {
      alt: input.alt,
      copyMarkdown: input.copyMarkdown,
      url,
      failed: false,
      actionsSource: {
        kind: "image",
        name: input.alt.trim() || "image",
        src: url,
      },
    };
  }

  if (options.threadRef === null || resource === null) {
    return {
      alt: input.alt,
      copyMarkdown: input.copyMarkdown,
      url: null,
      failed: true,
      actionsSource: { kind: "image", name: input.alt.trim() || "image", src: null },
    };
  }

  const url = assetUrl._tag === "Success" ? assetUrl.url + (input.srcFragment ?? "") : null;
  const failed = assetUrl._tag === "Failure";
  const unavailableDetail =
    assetUrl._tag === "Failure" && assetUrl.reason === "missing-file-access"
      ? "This connection cannot read host files. Pair again with a new link to view it."
      : undefined;

  return {
    alt: input.alt,
    copyMarkdown: input.copyMarkdown,
    url,
    knownSize: assetUrl._tag === "Success" ? assetUrl.imageDimensions : undefined,
    failed,
    unavailableDetail,
    actionsSource: assetMediaActionsSource({
      environmentId: options.threadRef.environmentId,
      resource,
      kind: "image",
      name: input.alt.trim() || "image",
      src: url,
      workspaceRoot: options.cwd,
    }),
  };
}

function toExpandedItem(resolved: ResolvedCompareImage, fallbackName: string): ExpandedImageItem {
  return {
    src: resolved.url,
    name: resolved.alt.trim() || fallbackName,
    actionsSource: resolved.actionsSource,
    ...(resolved.originalUrl ? { originalUrl: resolved.originalUrl } : {}),
  };
}

const PILL_CLASS_NAME =
  "pointer-events-none rounded-full border border-white/15 bg-black/65 px-2 py-0.5 text-2xs font-medium leading-tight tracking-tight text-white/95 shadow-xs backdrop-blur-md";

export function ImageCompareSlider(props: ImageCompareSliderProps) {
  const maxHeightRem = props.maxHeightRem ?? DEFAULT_MAX_HEIGHT_REM;
  const heightCap = compareHeightCap(maxHeightRem);
  const resolveOptions = {
    threadRef: props.threadRef ?? null,
    cwd: props.cwd,
    workspaceMutationId: props.workspaceMutationId,
  };
  const before = useResolvedCompareImage(props.before, resolveOptions);
  const after = useResolvedCompareImage(props.after, resolveOptions);

  const [mode, setMode] = useState<"slider" | "side-by-side">("slider");
  const [position, setPosition] = useState(50);
  const [dragging, setDragging] = useState(false);
  const [beforeNatural, setBeforeNatural] = useState<(Dimensions & { url: string }) | null>(null);
  const [afterNatural, setAfterNatural] = useState<(Dimensions & { url: string }) | null>(null);
  const [beforeErrorUrl, setBeforeErrorUrl] = useState<string | null>(null);
  const [afterErrorUrl, setAfterErrorUrl] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const beforePillRef = useRef<HTMLSpanElement>(null);
  const afterPillRef = useRef<HTMLSpanElement>(null);
  const positionRef = useRef(50);
  const activePointerId = useRef<number | null>(null);

  const beforeFailed = before.failed || (before.url !== null && beforeErrorUrl === before.url);
  const afterFailed = after.failed || (after.url !== null && afterErrorUrl === after.url);
  const copyMarkdown = `${props.before.copyMarkdown}\n${props.after.copyMarkdown}`;

  const beforeSize =
    (beforeNatural?.url === before.url ? beforeNatural : null) ?? before.knownSize ?? null;
  const afterSize =
    (afterNatural?.url === after.url ? afterNatural : null) ?? after.knownSize ?? null;
  const stageDimensions: Dimensions | null =
    beforeSize && afterSize
      ? {
          width: Math.max(beforeSize.width, afterSize.width),
          height: Math.max(beforeSize.height, afterSize.height),
        }
      : (afterSize ?? beforeSize);
  const stageSizeStyle = stageDimensions
    ? compareStageStyle(stageDimensions, maxHeightRem)
    : undefined;

  const applyPositionToDom = (next: number) => {
    const rounded = Math.round(next);
    stageRef.current?.style.setProperty("--compare-pos", `${next}%`);
    handleRef.current?.setAttribute("aria-valuenow", String(rounded));
    handleRef.current?.setAttribute(
      "aria-valuetext",
      `${rounded}% Before, ${100 - rounded}% After`,
    );
    beforePillRef.current?.setAttribute("data-faded", next < 14 ? "true" : "false");
    afterPillRef.current?.setAttribute("data-faded", next > 86 ? "true" : "false");
  };

  const commitPosition = (next: number) => {
    const clamped = clampComparePercent(next);
    positionRef.current = clamped;
    applyPositionToDom(clamped);
    setPosition(clamped);
  };

  const updateFromClientX = (clientX: number) => {
    const stage = stageRef.current;
    if (!stage) return positionRef.current;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return positionRef.current;
    const clamped = clampComparePercent(((clientX - rect.left) / rect.width) * 100);
    positionRef.current = clamped;
    applyPositionToDom(clamped);
    return clamped;
  };

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    activePointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    updateFromClientX(event.clientX);
  };

  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== event.pointerId) return;
    updateFromClientX(event.clientX);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== event.pointerId) return;
    activePointerId.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    setPosition(positionRef.current);
  };

  const onSliderKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 1 : 5;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = positionRef.current - step;
    else if (event.key === "ArrowRight") next = positionRef.current + step;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = 100;
    else if (event.key === "Enter" || event.key === "0") next = 50;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    commitPosition(next);
  };

  const openLightbox = (index: 0 | 1) => {
    if (!props.onImageExpand) return;
    props.onImageExpand({
      images: [toExpandedItem(before, "Before"), toExpandedItem(after, "After")],
      index,
    });
  };

  const recordNaturalSize = (
    side: "before" | "after",
    url: string,
    event: SyntheticEvent<HTMLImageElement>,
  ) => {
    const img = event.currentTarget;
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
    const measured = { url, width: img.naturalWidth, height: img.naturalHeight };
    if (side === "before") {
      setBeforeNatural((current) =>
        current?.url === url &&
        current.width === measured.width &&
        current.height === measured.height
          ? current
          : measured,
      );
      setBeforeErrorUrl((current) => (current === url ? null : current));
    } else {
      setAfterNatural((current) =>
        current?.url === url &&
        current.width === measured.width &&
        current.height === measured.height
          ? current
          : measured,
      );
      setAfterErrorUrl((current) => (current === url ? null : current));
    }
  };

  const caption = props.caption?.trim() || null;

  // If either side failed, show each slot cleanly so a missing file never hides the working image.
  if (beforeFailed || afterFailed) {
    return (
      <figure
        data-image-compare-root=""
        data-markdown-copy={copyMarkdown}
        className={cn("m-0 flex w-full min-w-0 flex-col", props.className)}
      >
        <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
          {[
            { resolved: before, failed: beforeFailed, label: "Before" },
            { resolved: after, failed: afterFailed, label: "After" },
          ].map(({ resolved, failed, label }) =>
            failed ? (
              <ChatMarkdownImageFallback
                key={label}
                alt={resolved.alt || label}
                copyMarkdown={resolved.copyMarkdown}
                actionsSource={resolved.actionsSource}
                detail={resolved.unavailableDetail}
              />
            ) : (
              <ChatMarkdownImage
                key={label}
                src={resolved.url}
                alt={resolved.alt}
                copyMarkdown={resolved.copyMarkdown}
                standalone
                className="block max-h-96 max-w-full rounded-xl border border-border/50 bg-card object-contain"
                actionsSource={resolved.actionsSource}
                originalUrl={resolved.originalUrl}
                onImageExpand={props.onImageExpand}
              />
            ),
          )}
        </div>
        {caption ? (
          <figcaption className="mt-1 max-w-full px-1 text-2xs leading-snug text-muted-foreground break-words">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    );
  }

  // Waiting for signed asset URLs from the host environment.
  if (before.url === null || after.url === null) {
    return (
      <figure
        data-image-compare-root=""
        data-markdown-copy={copyMarkdown}
        className={cn(
          "m-0 flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card",
          props.className,
        )}
      >
        <div
          role="status"
          aria-label="Loading comparison"
          className="mx-auto aspect-video w-full bg-muted/60"
          style={stageSizeStyle}
        />
        {caption ? (
          <figcaption className="border-t border-border/50 px-3 py-1.5 text-2xs leading-snug text-muted-foreground break-words">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    );
  }

  return (
    <figure
      data-image-compare-root=""
      data-image-compare-mode={mode}
      data-markdown-copy={copyMarkdown}
      className={cn(
        "m-0 flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card",
        props.className,
      )}
    >
      {/* Controls live in a dedicated header bar so they never overlap pixels or collide with the divider. */}
      <div
        data-image-compare-toolbar=""
        className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/35 px-3 py-1.5"
      >
        {caption ? (
          <figcaption className="min-w-0 truncate text-xs font-medium text-muted-foreground">
            {caption}
          </figcaption>
        ) : (
          <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
            Before / After
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setMode((current) => (current === "slider" ? "side-by-side" : "slider"))}
            aria-label={mode === "slider" ? "Show side by side" : "Show compare slider"}
            aria-pressed={mode === "side-by-side"}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 text-2xs font-medium leading-none text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
          >
            {mode === "slider" ? (
              <>
                <Columns2Icon className="size-3 shrink-0" aria-hidden="true" />
                <span>Side by side</span>
              </>
            ) : (
              <>
                <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
                <span>Slider</span>
              </>
            )}
          </button>
          {props.onImageExpand ? (
            <button
              type="button"
              onClick={() => openLightbox(0)}
              aria-label="Open full-size comparison"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/60 bg-background/80 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            >
              <Maximize2Icon className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {mode === "slider" ? (
        <div className="flex w-full justify-center bg-muted/20">
          <div
            ref={stageRef}
            data-image-compare-stage=""
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => commitPosition(50)}
            style={
              {
                ...stageSizeStyle,
                maxHeight: heightCap,
                "--compare-pos": `${position}%`,
              } as CSSProperties
            }
            className="group/compare relative max-w-full cursor-ew-resize touch-none overflow-hidden bg-card select-none"
          >
            <img
              src={after.url}
              alt={after.alt || "After"}
              draggable={false}
              decoding="async"
              loading="lazy"
              onLoad={(event) => recordNaturalSize("after", after.url!, event)}
              onError={() => setAfterErrorUrl(after.url)}
              style={stageDimensions ? undefined : { maxHeight: heightCap }}
              className={
                stageDimensions
                  ? "block size-full object-contain"
                  : "block h-auto w-auto max-w-full object-contain"
              }
            />
            <div
              data-image-compare-before=""
              className={cn(
                "pointer-events-none absolute inset-0 bg-card",
                dragging
                  ? "will-change-[clip-path]"
                  : "transition-[clip-path] duration-150 ease-out motion-reduce:transition-none",
              )}
              style={{ clipPath: "inset(0 calc(100% - var(--compare-pos, 50%)) 0 0)" }}
            >
              <img
                src={before.url}
                alt={before.alt || "Before"}
                draggable={false}
                decoding="async"
                loading="lazy"
                onLoad={(event) => recordNaturalSize("before", before.url!, event)}
                onError={() => setBeforeErrorUrl(before.url)}
                className="block size-full object-contain"
              />
            </div>
            <div
              ref={handleRef}
              role="slider"
              tabIndex={0}
              aria-label="Before and after comparison"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(position)}
              aria-valuetext={`${Math.round(position)}% Before, ${100 - Math.round(position)}% After`}
              onKeyDown={onSliderKeyDown}
              className={cn(
                "absolute inset-y-0 z-10 flex w-0 -translate-x-1/2 items-center justify-center outline-hidden focus-visible:[&>[data-compare-knob]]:ring-2 focus-visible:[&>[data-compare-knob]]:ring-white focus-visible:[&>[data-compare-knob]]:ring-inset",
                !dragging &&
                  "transition-[left] duration-150 ease-out motion-reduce:transition-none",
              )}
              style={{ left: "var(--compare-pos, 50%)" }}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/95 shadow-md ring-1 ring-black/25"
              />
              <span
                data-compare-knob=""
                aria-hidden="true"
                className={cn(
                  "relative flex size-7 shrink-0 items-center justify-center rounded-full border border-white/75 bg-black/65 text-white shadow-md backdrop-blur-md transition-transform duration-120 ease-out motion-reduce:transition-none",
                  dragging ? "scale-95" : "group-hover/compare:scale-105",
                )}
              >
                <ChevronsLeftRightIcon className="size-3.5" />
              </span>
            </div>
            <span
              ref={beforePillRef}
              data-faded={position < 14 ? "true" : "false"}
              className={cn(
                PILL_CLASS_NAME,
                "absolute bottom-2 left-2 z-20 transition-opacity duration-150 motion-reduce:transition-none data-[faded=true]:opacity-0",
              )}
            >
              Before
            </span>
            <span
              ref={afterPillRef}
              data-faded={position > 86 ? "true" : "false"}
              className={cn(
                PILL_CLASS_NAME,
                "absolute right-2 bottom-2 z-20 transition-opacity duration-150 motion-reduce:transition-none data-[faded=true]:opacity-0",
              )}
            >
              After
            </span>
          </div>
        </div>
      ) : (
        <div
          data-image-compare-side-by-side=""
          className="grid w-full grid-cols-1 gap-2 bg-muted/20 p-2 sm:grid-cols-2"
        >
          {(
            [
              { resolved: before, label: "Before", index: 0 as const },
              { resolved: after, label: "After", index: 1 as const },
            ] as const
          ).map(({ resolved, label, index }) => (
            <MediaActions key={label} source={resolved.actionsSource}>
              <div className="relative flex items-center justify-center overflow-hidden rounded-lg border border-border/50 bg-card">
                <img
                  src={resolved.url!}
                  alt={resolved.alt || label}
                  decoding="async"
                  loading="lazy"
                  onClick={() => openLightbox(index)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openLightbox(index);
                    }
                  }}
                  role={props.onImageExpand ? "button" : undefined}
                  tabIndex={props.onImageExpand ? 0 : undefined}
                  aria-label={props.onImageExpand ? `Preview ${resolved.alt || label}` : undefined}
                  style={{ maxHeight: heightCap }}
                  className={cn(
                    "block h-auto w-auto max-w-full object-contain",
                    props.onImageExpand && "cursor-zoom-in",
                  )}
                />
                <span className={cn(PILL_CLASS_NAME, "absolute bottom-2 left-2 z-10")}>
                  {label}
                </span>
              </div>
            </MediaActions>
          ))}
        </div>
      )}
    </figure>
  );
}
