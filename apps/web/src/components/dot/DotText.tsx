/* oxlint-disable t3code/no-untranslated-copy -- fork-only Pip UI, English only */
import { markdownImageSourceFragment } from "@t3tools/client-runtime/markdown-images";
import { mediaUrlReference } from "@t3tools/client-runtime/media-reference";
import type { ServerProviderSkill } from "@t3tools/contracts";
import { parseComposerContextHref } from "@t3tools/shared/composerContextReferences";
import { formatProviderSkillDisplayName, matchInlineSkills } from "@t3tools/shared/inlineSkills";
import { createContext, useContext, type ReactNode } from "react";

import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  ChatMarkdownAssetImage,
  ChatMarkdownImage,
  ChatMarkdownImageFallback,
  ChatMarkdownVideo,
  markdownImageCopy,
} from "../chat/ChatMarkdownMedia";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { MarkdownExternalLinkContent } from "../chat/MarkdownExternalLink";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import {
  SkillChipIcon,
  SkillChipPopover,
  skillInstructionsOpener,
  skillPopoverDescription,
} from "../chat/SkillInlineText";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import { ImageCompareSlider, type CompareImageInput } from "../media/ImageCompareSlider";
import { pairBeforeAfterImages } from "../media/imageCompare.logic";
import type { MediaActionSource } from "../media/MediaActions";
import { resolveProtocolRelativeMediaUrl } from "../media/mediaContent";
import { openOutside, useReferenceThread } from "../references/ReferenceCards";
import {
  PullRequestChipMediaTrigger,
  usePhasePulseClassName,
} from "../references/PullRequestVisualCard";
import {
  CHIP_CLASS_NAME,
  COMPACT_CHIP_CLASS_NAME,
  MICRO_PR_CHIP_CLASS_NAME,
  ON_ACCENT_CHIP_CLASS_NAME,
  ON_ACCENT_MICRO_PR_CHIP_CLASS_NAME,
  ON_ACCENT_SKILL_CHIP_CLASS_NAME,
  ON_ACCENT_THREAD_CHIP_CLASS_NAME,
  LinearIssueChipFace,
  PullRequestChipFace,
  PullRequestMicroChipFace,
  ReferenceChipFace,
  ReferenceHoverCard,
  pullRequestChipLabel,
} from "../references/ReferenceChips";
import { useLinearIssue, usePullRequestChip } from "../references/referenceHooks";
import { labelIsReference, parseReferenceLink } from "../references/references.logic";
import {
  dotMediaLabel,
  dotSegments,
  type DotBubbleBlock,
  type DotImageSegment,
  type DotMediaSegment,
  type DotSegment,
} from "./dot.logic";

const EMPTY_DOT_SKILLS: ReadonlyArray<ServerProviderSkill> = [];

/** Pip's words as plain text, with links, and pull requests as chips that show their CI. */
/** The repo a chat's bare `#123`s belong to, from the PR links it has. */
export const DotRepoContext = createContext<string | null>(null);
/** Active provider skills for turning `$skill` mentions into interactive skill chips. */
export const DotSkillsContext = createContext<ReadonlyArray<ServerProviderSkill>>(EMPTY_DOT_SKILLS);

export type DotTextTone = "default" | "user";

export function DotText(props: {
  readonly text: string;
  readonly compact?: boolean;
  /** Renders PR links as compact `#123` micro-pills when a PR batch card sits below the bubble. */
  readonly compactPullRequests?: boolean;
  /** `"user"` renders inline reference chips with translucent on-accent styling for blue user bubbles. */
  readonly tone?: DotTextTone;
}) {
  const compact = props.compact === true;
  const compactPullRequests = props.compactPullRequests === true;
  const onAccent = props.tone === "user";
  const repo = useContext(DotRepoContext);
  return (
    <DotSegmentsView
      segments={dotSegments(props.text, repo)}
      compact={compact}
      compactPullRequests={compactPullRequests}
      onAccent={onAccent}
    />
  );
}

function toCompareImageInput(segment: DotImageSegment): CompareImageInput {
  return {
    alt: segment.alt,
    src: segment.src,
    source: segment.source,
    copyMarkdown: markdownImageCopy(segment.alt, segment.src, undefined),
    srcFragment: markdownImageSourceFragment(segment.src),
  };
}

export function DotBubbleContent(props: {
  readonly blocks: ReadonlyArray<DotBubbleBlock>;
  readonly cwd?: string | undefined;
  readonly compactPullRequests?: boolean;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const compareEnabled = useForkFeature("imageCompareSlider");
  const thread = useReferenceThread();
  const compactPullRequests = props.compactPullRequests === true;
  if (props.blocks.length === 0) return null;
  if (props.blocks.length === 1 && props.blocks[0]?.kind === "text") {
    return (
      <p className="min-w-0 leading-relaxed">
        <DotSegmentsView
          segments={props.blocks[0].segments}
          compact={false}
          compactPullRequests={compactPullRequests}
        />
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {props.blocks.map((block, index) => {
        if (block.kind === "text") {
          return (
            // oxlint-disable-next-line react/no-array-index-key -- ordered static segments within one bubble
            <p key={`text:${index}`} className="min-w-0 leading-relaxed">
              <DotSegmentsView
                segments={block.segments}
                compact={false}
                compactPullRequests={compactPullRequests}
              />
            </p>
          );
        }
        if (block.kind === "media") {
          return (
            <DotBubbleMedia
              // oxlint-disable-next-line react/no-array-index-key -- ordered static media blocks within one bubble
              key={`media:${index}:${block.media.src}`}
              segment={block.media}
              cwd={props.cwd}
            />
          );
        }
        const entries = compareEnabled
          ? pairBeforeAfterImages(block.images, (image) => image.alt)
          : block.images.map((item) => ({ kind: "single" as const, item }));
        const seen = new Map<string, number>();
        const keyedEntries = entries.map((entry) => {
          const base =
            entry.kind === "compare"
              ? `compare:${entry.before.src}:${entry.after.src}`
              : `single:${entry.item.src}`;
          const count = seen.get(base) ?? 0;
          seen.set(base, count + 1);
          return { key: `${base}:${count}`, entry };
        });
        return (
          // oxlint-disable-next-line react/no-array-index-key -- ordered static image groups within one bubble
          <div key={`images:${index}`} className="flex min-w-0 flex-col gap-2">
            {keyedEntries.map(({ key, entry }) =>
              entry.kind === "compare" ? (
                <ImageCompareSlider
                  key={key}
                  before={toCompareImageInput(entry.before)}
                  after={toCompareImageInput(entry.after)}
                  caption={entry.caption}
                  threadRef={thread}
                  cwd={props.cwd}
                  onImageExpand={props.onImageExpand}
                />
              ) : (
                <DotBubbleImage
                  key={key}
                  segment={entry.item}
                  cwd={props.cwd}
                  onImageExpand={props.onImageExpand}
                />
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}

function DotSegmentsView(props: {
  readonly segments: ReadonlyArray<DotSegment>;
  readonly compact: boolean;
  readonly compactPullRequests: boolean;
  readonly onAccent?: boolean;
}) {
  const onAccent = props.onAccent === true;
  return (
    <span
      className={
        props.compact ? undefined : "whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
      }
    >
      {keyed(props.segments).map(({ key, segment }, index) => (
        <DotSegmentView
          key={key}
          segment={segment}
          compact={props.compact}
          compactPullRequests={props.compactPullRequests}
          onAccent={onAccent}
          startsAfterSegment={index > 0}
        />
      ))}
    </span>
  );
}

function keyed<T extends DotSegment>(segments: ReadonlyArray<T>) {
  const seen = new Map<string, number>();
  return segments.map((segment) => {
    const base =
      segment.kind === "text"
        ? segment.text
        : segment.kind === "linear"
          ? segment.id
          : segment.kind === "image" || segment.kind === "video" || segment.kind === "audio"
            ? segment.src
            : segment.url;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: `${base}:${count}`, segment };
  });
}

function DotSegmentView(props: {
  readonly segment: DotSegment;
  readonly compact: boolean;
  readonly compactPullRequests: boolean;
  readonly onAccent: boolean;
  readonly startsAfterSegment: boolean;
}) {
  const { segment, onAccent } = props;
  const skills = useContext(DotSkillsContext);
  if (segment.kind === "text") {
    return (
      <DotInlineSkillText
        text={segment.text}
        skills={skills}
        compact={props.compact}
        onAccent={onAccent}
        startsAfterSegment={props.startsAfterSegment}
      />
    );
  }
  if (segment.kind === "image" || segment.kind === "video" || segment.kind === "audio") {
    return (
      <span className="rounded-md bg-current/10 px-1.5 py-px font-medium">
        {dotMediaLabel(segment.alt, segment.kind)}
      </span>
    );
  }
  if (segment.kind === "pr")
    return (
      <DotPullRequestChip
        segment={segment}
        compact={props.compact}
        micro={props.compactPullRequests}
        onAccent={onAccent}
      />
    );
  if (segment.kind === "linear")
    return <DotLinearChip segment={segment} compact={props.compact} onAccent={onAccent} />;
  if (segment.kind === "thread")
    return <DotThreadChip segment={segment} compact={props.compact} onAccent={onAccent} />;
  if (segment.kind === "context") {
    const contextRef = parseComposerContextHref(segment.url);
    if (contextRef?.kind === "skill") {
      const rawName = segment.label.startsWith("$") ? segment.label.slice(1) : segment.label;
      const skill = skills.find((candidate) => candidate.name === rawName);
      return (
        <DotSkillChip
          label={skill ? formatProviderSkillDisplayName(skill) : rawName || segment.label}
          description={skill ? skillPopoverDescription(skill) : null}
          copyMarkdown={segment.label}
          skillPath={skill?.path}
          compact={props.compact}
          onAccent={onAccent}
          flushStart={!props.startsAfterSegment}
        />
      );
    }
    return (
      <span className="rounded-md bg-current/12 px-1.5 py-px font-medium">{segment.label}</span>
    );
  }
  const reference = parseReferenceLink(segment.url);
  const host = resolveExternalWebLinkHost(segment.url);
  const linkClassName = onAccent
    ? "font-medium text-primary-foreground underline underline-offset-2"
    : "font-medium text-primary underline-offset-2 hover:underline";
  if (reference?.kind === "slack" && !props.compact) {
    const chip = labelIsReference(segment.label, reference);
    return (
      <ReferenceHoverCard
        reference={reference}
        trigger={
          <a
            href={segment.url}
            data-reference-chip={chip ? "" : undefined}
            data-chip-tone={chip ? (onAccent ? "on-accent" : "default") : undefined}
            onClick={(event) => {
              event.preventDefault();
              openOutside(segment.url);
            }}
            className={
              chip ? (onAccent ? ON_ACCENT_CHIP_CLASS_NAME : CHIP_CLASS_NAME) : linkClassName
            }
          >
            {chip ? <ReferenceChipFace reference={reference} onAccent={onAccent} /> : segment.label}
          </a>
        }
      />
    );
  }
  return (
    <a
      href={segment.url}
      onClick={(event) => {
        event.preventDefault();
        openOutside(segment.url);
      }}
      className={linkClassName}
    >
      {host ? (
        <MarkdownExternalLinkContent host={host} plainText={segment.label}>
          {segment.label}
        </MarkdownExternalLinkContent>
      ) : (
        segment.label
      )}
    </a>
  );
}

const DOT_IMAGE_CLASS_NAME =
  "block max-h-80 max-w-full rounded-xl border border-border/50 bg-background/60 object-contain";

function DotBubbleImage(props: {
  readonly segment: DotImageSegment;
  readonly cwd?: string | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const { segment } = props;
  const thread = useReferenceThread();
  const caption = segment.alt.trim();
  const copyMarkdown = markdownImageCopy(segment.alt, segment.src, undefined);

  let media: ReactNode;
  if (segment.source._tag === "Direct") {
    const mediaSrc = resolveProtocolRelativeMediaUrl(segment.source.uri);
    const originalUrl =
      resolveExternalWebLinkHost(segment.source.uri) !== null ? segment.source.uri : undefined;
    const reference = mediaUrlReference(segment.source.uri);
    const actionsSource: MediaActionSource = {
      kind: "image",
      name: caption || "image",
      src: mediaSrc,
      ...(reference ? { reference } : {}),
    };
    media = (
      <ChatMarkdownImage
        key={mediaSrc}
        src={mediaSrc}
        alt={segment.alt}
        copyMarkdown={copyMarkdown}
        standalone
        className={DOT_IMAGE_CLASS_NAME}
        actionsSource={actionsSource}
        originalUrl={originalUrl}
        onImageExpand={props.onImageExpand}
      />
    );
  } else if (thread !== null) {
    media = (
      <ChatMarkdownAssetImage
        environmentId={thread.environmentId}
        resource={{
          _tag: "media-file",
          threadId: thread.threadId,
          path: segment.source.path,
          ...(segment.source.relative ? { hostOnly: true as const } : {}),
        }}
        alt={segment.alt}
        copyMarkdown={copyMarkdown}
        srcFragment={markdownImageSourceFragment(segment.src)}
        standalone
        maxHeightRem={20}
        framed={false}
        className={DOT_IMAGE_CLASS_NAME}
        workspaceRoot={props.cwd}
        onImageExpand={props.onImageExpand}
      />
    );
  } else {
    media = <ChatMarkdownImageFallback alt={segment.alt} copyMarkdown={copyMarkdown} />;
  }

  return (
    <figure className="m-0 flex min-w-0 max-w-full flex-col [&_[role=alert]]:w-64 [&_[role=alert]]:max-w-full [&_[role=status]]:w-64 [&_[role=status]]:max-w-full">
      {media}
      {caption ? (
        <figcaption className="mt-1 max-w-full px-1 text-2xs leading-snug text-muted-foreground wrap-anywhere">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

function DotBubbleMedia(props: {
  readonly segment: DotMediaSegment;
  readonly cwd?: string | undefined;
}) {
  const { segment } = props;
  const thread = useReferenceThread();
  const caption = segment.alt.trim();
  const copyMarkdown = markdownImageCopy(segment.alt, segment.src, undefined);

  if (segment.kind === "audio") {
    const filePath = segment.source._tag === "WorkspaceFile" ? segment.source.path : null;
    const name =
      (filePath ?? segment.src.split(/[?#]/, 1)[0] ?? "").split(/[\\/]/).at(-1) ||
      caption ||
      "Audio";
    if (segment.source._tag === "Direct") {
      return (
        <div className="min-w-0 max-w-full">
          <InlineAudioPreview
            name={name}
            variant="bubble"
            copyMarkdown={copyMarkdown}
            src={resolveProtocolRelativeMediaUrl(segment.source.uri)}
          />
        </div>
      );
    }
    if (filePath && thread !== null) {
      return (
        <div className="min-w-0 max-w-full">
          <InlineAudioPreview
            name={name}
            variant="bubble"
            copyMarkdown={copyMarkdown}
            environmentId={thread.environmentId}
            resource={{
              _tag: "media-file",
              threadId: thread.threadId,
              path: filePath,
              ...(segment.source.relative ? { hostOnly: true as const } : {}),
            }}
            onOpen={() => useRightPanelStore.getState().openFile(thread, filePath)}
          />
        </div>
      );
    }
    return <ChatMarkdownImageFallback alt={segment.alt} copyMarkdown={copyMarkdown} kind="audio" />;
  }

  let video: ReactNode;
  if (segment.source._tag === "Direct") {
    const mediaSrc = resolveProtocolRelativeMediaUrl(segment.source.uri);
    const originalUrl =
      resolveExternalWebLinkHost(segment.source.uri) !== null ? segment.source.uri : undefined;
    const reference = mediaUrlReference(segment.source.uri);
    const actionsSource: MediaActionSource = {
      kind: "video",
      name: caption || "video",
      src: mediaSrc,
      ...(reference ? { reference } : {}),
    };
    video = (
      <ChatMarkdownVideo
        src={mediaSrc}
        alt={segment.alt}
        copyMarkdown={copyMarkdown}
        originalUrl={originalUrl}
        actionsSource={actionsSource}
      />
    );
  } else if (thread !== null) {
    video = (
      <ChatMarkdownAssetImage
        environmentId={thread.environmentId}
        kind="video"
        resource={{
          _tag: "media-file",
          threadId: thread.threadId,
          path: segment.source.path,
          ...(segment.source.relative ? { hostOnly: true as const } : {}),
        }}
        alt={segment.alt}
        copyMarkdown={copyMarkdown}
        srcFragment={markdownImageSourceFragment(segment.src)}
        workspaceRoot={props.cwd}
      />
    );
  } else {
    video = (
      <ChatMarkdownImageFallback alt={segment.alt} copyMarkdown={copyMarkdown} kind="video" />
    );
  }

  return (
    <figure className="m-0 flex w-full min-w-0 max-w-[30rem] flex-col">
      {video}
      {caption ? (
        <figcaption className="mt-1 max-w-full px-1 text-2xs leading-snug text-muted-foreground wrap-anywhere">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** Inline `$skill` mentions matched against the active provider's skill catalog, as in regular threads. */
function DotInlineSkillText(props: {
  readonly text: string;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly compact: boolean;
  readonly onAccent: boolean;
  readonly startsAfterSegment: boolean;
}) {
  if (props.skills.length === 0) return props.text;
  const nodes: Array<ReactNode> = [];
  let cursor = 0;
  for (const { start, end, skill, rawText } of matchInlineSkills(props.text, props.skills)) {
    // A token glued right onto a preceding link or chip (`[docs](url)$video`) has no leading boundary.
    if (props.startsAfterSegment && start === 0) continue;
    if (start < cursor) continue;
    if (start > cursor) {
      nodes.push(props.text.slice(cursor, start));
    }
    const flushStart =
      (!props.startsAfterSegment && start === 0) || props.text.charAt(start - 1) === "\n";
    nodes.push(
      <DotSkillChip
        key={`${start}:${skill.name}`}
        label={formatProviderSkillDisplayName(skill)}
        description={skillPopoverDescription(skill)}
        copyMarkdown={rawText}
        skillPath={skill.path}
        compact={props.compact}
        onAccent={props.onAccent}
        flushStart={flushStart}
      />,
    );
    cursor = end;
  }
  if (nodes.length === 0) return props.text;
  if (cursor < props.text.length) {
    nodes.push(props.text.slice(cursor));
  }
  return <>{nodes}</>;
}

function DotSkillChip(props: {
  readonly label: string;
  readonly description: string | null;
  readonly copyMarkdown: string;
  readonly skillPath: string | undefined;
  readonly compact: boolean;
  readonly onAccent: boolean;
  readonly flushStart?: boolean;
}) {
  const thread = useReferenceThread();
  if (props.compact) {
    return (
      <span
        data-skill-chip=""
        data-chip-tone="compact"
        data-markdown-copy={props.copyMarkdown}
        className="inline-flex max-w-full items-center gap-[0.2em] align-baseline font-medium text-foreground [&_svg]:block [&_svg]:size-[1em] [&_svg]:shrink-0"
      >
        <SkillChipIcon />
        <span className="truncate">{props.label}</span>
      </span>
    );
  }
  const chip = (
    <SkillChipPopover
      label={props.label}
      description={props.description}
      copyMarkdown={props.copyMarkdown}
      onViewInstructions={skillInstructionsOpener(
        thread,
        props.skillPath ? { path: props.skillPath } : undefined,
      )}
    />
  );
  if (props.onAccent) {
    return (
      <span
        data-skill-chip=""
        data-chip-tone="on-accent"
        className={cn(ON_ACCENT_SKILL_CHIP_CLASS_NAME, props.flushStart && "ml-0")}
      >
        {chip}
      </span>
    );
  }
  return (
    <span data-skill-chip="" data-chip-tone="default" className="contents">
      {chip}
    </span>
  );
}

/** The thread chat's own thread chip: its title and status, and a click opens it. */
function DotThreadChip(props: {
  readonly segment: Extract<DotSegment, { kind: "thread" }>;
  readonly compact: boolean;
  readonly onAccent: boolean;
}) {
  const thread = useReferenceThread();
  if (props.compact || thread === null) return props.segment.label ?? "thread";
  // No `threadRef`: Pip's own thread has no side panel to read it in, so it opens in the main view.
  const chip = (
    <MarkdownThreadLink
      environmentId={thread.environmentId}
      link={props.segment.link}
      label={props.segment.label}
    />
  );
  if (props.onAccent) {
    return (
      <span
        data-reference-chip=""
        data-chip-tone="on-accent"
        className={ON_ACCENT_THREAD_CHIP_CLASS_NAME}
      >
        {chip}
      </span>
    );
  }
  return chip;
}

/** A pill in a bubble; a micro `#123` pill when a batch card sits below; plain text+ring in a quote. */
function DotPullRequestChip(props: {
  readonly segment: Extract<DotSegment, { kind: "pr" }>;
  readonly compact: boolean;
  readonly micro: boolean;
  readonly onAccent: boolean;
}) {
  const { repo, number, url } = props.segment;
  const chip = usePullRequestChip(repo, number);
  const pulseClass = usePhasePulseClassName(repo, number);
  const baseClassName = props.compact
    ? COMPACT_CHIP_CLASS_NAME
    : props.micro
      ? props.onAccent
        ? ON_ACCENT_MICRO_PR_CHIP_CLASS_NAME
        : MICRO_PR_CHIP_CLASS_NAME
      : props.onAccent
        ? ON_ACCENT_CHIP_CLASS_NAME
        : CHIP_CLASS_NAME;
  const button = (
    <button
      type="button"
      onClick={() => openOutside(url)}
      data-reference-chip={props.micro && !props.compact ? "micro" : ""}
      data-chip-tone={props.onAccent ? "on-accent" : "default"}
      aria-label={`${pullRequestChipLabel(chip, repo, number)}. Open in the browser.`}
      className={pulseClass && !props.compact ? `${baseClassName} ${pulseClass}` : baseClassName}
    >
      {props.micro && !props.compact ? (
        <PullRequestMicroChipFace repo={repo} number={number} onAccent={props.onAccent} />
      ) : (
        <PullRequestChipFace repo={repo} number={number} onAccent={props.onAccent} />
      )}
    </button>
  );
  return props.compact ? (
    button
  ) : (
    <span className="inline-flex max-w-full items-center align-middle">
      <ReferenceHoverCard reference={{ kind: "pr", repo, number, url }} trigger={button} />
      {!props.micro ? (
        <PullRequestChipMediaTrigger
          repo={repo}
          number={number}
          url={url}
          onAccent={props.onAccent}
        />
      ) : null}
    </span>
  );
}

/** A Linear key Linear knows, as a chip; any other `ABC-12` stays the text it was. */
function DotLinearChip(props: {
  readonly segment: Extract<DotSegment, { kind: "linear" }>;
  readonly compact: boolean;
  readonly onAccent: boolean;
}) {
  const { id } = props.segment;
  const { issue } = useLinearIssue(id);
  const url = issue?.url ?? props.segment.url;
  if (!url) return id;
  const button = (
    <button
      type="button"
      onClick={() => openOutside(url)}
      data-reference-chip=""
      data-chip-tone={props.onAccent ? "on-accent" : "default"}
      aria-label={`${issue ? `${id}, ${issue.title}, ${issue.status}` : id}. Open in the browser.`}
      className={
        props.compact
          ? COMPACT_CHIP_CLASS_NAME
          : props.onAccent
            ? ON_ACCENT_CHIP_CLASS_NAME
            : CHIP_CLASS_NAME
      }
    >
      <LinearIssueChipFace id={id} onAccent={props.onAccent} />
    </button>
  );
  return props.compact ? (
    button
  ) : (
    <ReferenceHoverCard reference={{ kind: "linear", id, url }} trigger={button} />
  );
}
