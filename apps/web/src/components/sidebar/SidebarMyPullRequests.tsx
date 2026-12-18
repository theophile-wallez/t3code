import type { EnvironmentId, ProjectId, PullRequestListInput } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockAlertIcon,
  EyeIcon,
  HashIcon,
  MessageCircleIcon,
  TagIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { getSourceControlPresentationForKind } from "../../sourceControlPresentation";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { usePullRequestList } from "../../state/pullRequests";
import { Badge } from "../ui/badge";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useSidebarMobile } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  PullRequestStateGlyph,
  pullRequestChecksStatePresentation,
} from "../pullRequest/pullRequestPresentation";
import { useForkConfig } from "../forkConfig";
import {
  REVIEW_WAIT_WARNING_MS,
  formatPeople,
  formatWaitDuration,
  groupMyPullRequests,
  isNamedReviewReaction,
  isOwnedRepository,
  linearIssueKeys,
  partitionInReview,
  prefixRuns,
  slackReviewers,
  splitTitlePrefix,
  themeLonePullRequests,
  type MyPullRequestGroup,
} from "./sidebarMyPullRequests.logic";
import {
  slackEmoji,
  slackPostKey,
  useSlackPullRequestPosts,
  type SlackPullRequestPost,
  type SlackPullRequestPosts,
} from "./useSlackPullRequestPosts";
import { useLinearIssues, type LinearIssue } from "./useLinearIssues";

const SECTION_KEY = "section";
const IN_REVIEW_KEY = "in-review";
const COLLAPSED_STORAGE_KEY = "t3code:fork:sidebar-my-pull-requests:collapsed";
const CollapsedKeys = Schema.Array(Schema.String);
const LIST_LIMIT = 50;
const FOCUS_REFRESH_INTERVAL_MS = 60_000;
const EMPTY: ReadonlyArray<string> = [];

/** Open PRs the viewer authored in configured orgs (or all projects when none are set). */
function useMyPullRequestTargets(orgs: ReadonlyArray<string>, ready: boolean) {
  const { environments } = useEnvironments();
  const projects = useProjects();
  if (!ready) return [];
  const capable = new Set(
    environments
      .filter((environment) => environment.serverConfig !== null)
      .map((environment) => environment.environmentId),
  );
  const byEnvironment = new Map<EnvironmentId, Map<string, ProjectId>>();
  for (const project of projects) {
    const identity = project.repositoryIdentity;
    if (project.isScratch || !identity || !capable.has(project.environmentId)) continue;
    const repository = (identity.origin?.canonicalKey ?? identity.canonicalKey).toLowerCase();
    const owner = identity.owner?.toLowerCase();
    if (orgs.length > 0 && !orgs.some((org) => owner === org || repository.includes(`/${org}/`))) {
      continue;
    }
    const repositories = byEnvironment.get(project.environmentId) ?? new Map();
    // One checkout per repository is enough; worktrees would repeat the same read.
    if (!repositories.has(repository)) repositories.set(repository, project.id);
    byEnvironment.set(project.environmentId, repositories);
  }
  return [...byEnvironment.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([environmentId, repositories]) => ({
      environmentId,
      input: {
        state: "open",
        involvement: "authored",
        limit: LIST_LIMIT,
        projectIds: [...repositories.values()].toSorted(),
      } satisfies PullRequestListInput,
    }));
}

export function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- review waits and message ages are read against the wall clock, which only a timer can follow.
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}

export function SidebarMyPullRequests() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { config: forkConfig, loaded: forkConfigLoaded } = useForkConfig();
  const orgs = forkConfig.github.orgs;
  const targets = useMyPullRequestTargets(orgs, forkConfigLoaded);
  const list = usePullRequestList(targets);
  const now = useMinuteClock();
  const [collapsed, setCollapsed] = useLocalStorage(COLLAPSED_STORAGE_KEY, EMPTY, CollapsedKeys);
  const selectedKey = useLocation({
    select: (location) => {
      if (location.pathname !== "/pull-requests") return null;
      const search = location.search as { repository?: string; number?: number };
      return search.repository && search.number
        ? `${search.repository.toLowerCase()}#${search.number}`
        : null;
    },
  });

  const lastRefreshAt = useRef(0);
  const refresh = list.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- PRs opened outside T3 (gh, the browser) only show up after a re-read; window focus is the cue.
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastRefreshAt.current < FOCUS_REFRESH_INTERVAL_MS) return;
      lastRefreshAt.current = Date.now();
      refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const entries = (list.data?.entries ?? []).filter(
    (entry) => entry.state === "open" && isOwnedRepository(entry.repository, orgs),
  );
  const groups = groupMyPullRequests(entries);
  const slack = useSlackPullRequestPosts(
    entries
      .map((entry) => slackPostKey(entry.repository, entry.number))
      .toSorted()
      .join(","),
  );
  const linear = useLinearIssues(
    [...new Set(entries.flatMap(linearIssueKeys))].toSorted().join(","),
  );
  if (targets.length === 0 || (groups.length === 0 && list.data === null)) return null;

  const setOpen = (key: string, open: boolean) =>
    setCollapsed((current) =>
      open ? current.filter((held) => held !== key) : [...new Set([...current, key])],
    );
  const openPullRequest = (entry: EnvironmentPullRequestEntry) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/pull-requests",
      search: {
        ...readPullRequestListPreferences(),
        repository: entry.repository,
        number: entry.number,
        selectedHost: entry.host,
        selectedProjectId: entry.projectId,
        selectedEnvironmentId: entry.environmentId,
      },
    });
  };

  return (
    <MyPullRequestsSection
      entries={entries}
      groups={groups}
      slack={slack}
      linear={linear}
      selectedKey={selectedKey}
      collapsed={collapsed}
      now={now}
      onOpenChange={setOpen}
      onOpenPullRequest={openPullRequest}
      emptyLabel={list.isPending ? gt`Loading` : gt`No open pull requests`}
    />
  );
}

export function MyPullRequestsSection({
  entries,
  groups,
  slack,
  linear,
  selectedKey,
  collapsed,
  now,
  onOpenChange,
  onOpenPullRequest,
  emptyLabel,
}: {
  entries: ReadonlyArray<EnvironmentPullRequestEntry>;
  groups: ReadonlyArray<MyPullRequestGroup>;
  slack: SlackPullRequestPosts | null;
  linear: Readonly<Record<string, LinearIssue>> | null;
  selectedKey: string | null;
  collapsed: ReadonlyArray<string>;
  now: number;
  onOpenChange: (key: string, open: boolean) => void;
  onOpenPullRequest: (entry: EnvironmentPullRequestEntry) => void;
  emptyLabel: string;
}) {
  const gt = useGT();
  const isOpen = (key: string) => !collapsed.includes(key);
  const postFor = (entry: EnvironmentPullRequestEntry) =>
    slack?.posts[slackPostKey(entry.repository, entry.number)] ?? null;
  const postedAt = (entry: EnvironmentPullRequestEntry) => {
    const post = postFor(entry);
    return post === null ? null : Number(post.ts) * 1000;
  };
  const { inReview, rest } = partitionInReview(groups, postedAt);

  const row = (entry: EnvironmentPullRequestEntry, waitingSince: number | null, themed = false) => (
    <MyPullRequestRow
      key={slackPostKey(entry.repository, entry.number)}
      entry={entry}
      active={selectedKey === slackPostKey(entry.repository, entry.number)}
      slackChannel={slack?.channel ?? null}
      slackPost={postFor(entry)}
      linearIssues={linearIssueKeys(entry).flatMap((key) => linear?.[key] ?? [])}
      waitedMs={waitingSince === null ? null : now - waitingSince}
      themed={themed}
      onOpen={onOpenPullRequest}
    />
  );
  const renderGroup = (group: MyPullRequestGroup) => {
    if (group.kind === "single") return row(group.entry, null);
    return (
      <li key={group.key}>
        <SidebarSubGroup
          open={isOpen(group.key)}
          onOpenChange={(open) => onOpenChange(group.key, open)}
          icon={<PullRequestGlyph.stack aria-hidden className="size-4 shrink-0" />}
          label={group.layers.at(-1)!.title}
          count={group.layers.length}
        >
          <ul className="ms-4 flex flex-col gap-px *:shrink-0 border-s border-sidebar-border ps-1.5">
            {prefixRuns(group.layers).flatMap((run) =>
              run.prefix !== null && run.entries.length > 1
                ? [
                    <li
                      key={`theme:${run.entries[0]!.number}`}
                      className="flex h-6 items-end gap-1.5 px-2 pb-0.5 text-2xs text-sidebar-muted-foreground"
                    >
                      <span className="truncate">{run.prefix}</span>
                      <span className="tabular-nums">{run.entries.length}</span>
                    </li>,
                    ...run.entries.map((entry) => row(entry, null, true)),
                  ]
                : run.entries.map((entry) => row(entry, null)),
            )}
          </ul>
          <p className="ms-4 truncate ps-3 pt-0.5 pb-1.5 text-2xs text-sidebar-muted-foreground">
            ↳ {group.base}
          </p>
        </SidebarSubGroup>
      </li>
    );
  };
  const longestWait = inReview.length === 0 ? 0 : now - inReview[0]!.since;
  const overdue = longestWait >= REVIEW_WAIT_WARNING_MS;

  return (
    <Collapsible
      open={isOpen(SECTION_KEY)}
      onOpenChange={(open) => onOpenChange(SECTION_KEY, open)}
      className="-mx-1 flex min-h-0 flex-col"
    >
      <CollapsibleTrigger
        render={
          <CollapsibleSectionHeader
            expanded={isOpen(SECTION_KEY)}
            accessory={
              <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">
                {entries.length}
              </span>
            }
          />
        }
      >
        {gt({ context: "sidebar section listing the user's open pull requests" })`My pull requests`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="flex max-h-120 flex-col gap-px overflow-y-auto *:shrink-0">
          {groups.length === 0 ? (
            <li className="px-2 py-1.5 text-sm text-sidebar-muted-foreground">{emptyLabel}</li>
          ) : null}
          {inReview.length > 0 ? (
            <li>
              <SidebarSubGroup
                open={isOpen(IN_REVIEW_KEY)}
                onOpenChange={(open) => onOpenChange(IN_REVIEW_KEY, open)}
                icon={<EyeIcon aria-hidden className="size-4 shrink-0" />}
                label={gt({
                  context: "sidebar group of pull requests posted for review",
                })`In review`}
                count={inReview.length}
                tone={overdue ? "warning" : "default"}
                accessory={<ReviewWait waitedMs={longestWait} />}
              >
                <ul className="mb-1 flex flex-col gap-px *:shrink-0 border-b border-sidebar-border/60 pb-1">
                  {inReview.map(({ entry, since }) => row(entry, since))}
                </ul>
              </SidebarSubGroup>
            </li>
          ) : null}
          {themeLonePullRequests(rest).map((item) =>
            item.kind === "group" ? (
              renderGroup(item.group)
            ) : (
              <li key={`theme:${item.prefix}`}>
                <SidebarSubGroup
                  open={isOpen(`theme:${item.prefix}`)}
                  onOpenChange={(open) => onOpenChange(`theme:${item.prefix}`, open)}
                  icon={<TagIcon aria-hidden className="size-4 shrink-0" />}
                  label={item.prefix}
                  count={item.entries.length}
                >
                  <ul className="ms-4 flex flex-col gap-px *:shrink-0 border-s border-sidebar-border pb-1 ps-1.5">
                    {item.entries.map((entry) => row(entry, null, true))}
                  </ul>
                </SidebarSubGroup>
              </li>
            ),
          )}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function SidebarSubGroup({
  open,
  onOpenChange,
  icon,
  label,
  count,
  tone = "default",
  accessory,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: ReactNode;
  label: string;
  count: number;
  tone?: "default" | "warning";
  accessory?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger
        className={cn(
          "group/subgroup flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-sidebar-muted-foreground outline-hidden hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          tone === "warning" && "text-warning-foreground",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {accessory}
        <span className="shrink-0 text-xs tabular-nums">{count}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 -rotate-90 transition-transform duration-200 group-data-[panel-open]/subgroup:rotate-0 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  );
}

function ReviewWait({ waitedMs }: { waitedMs: number }) {
  const gt = useGT();
  const overdue = waitedMs >= REVIEW_WAIT_WARNING_MS;
  const duration = formatWaitDuration(waitedMs);
  return (
    <SharedTooltipTrigger
      render={<Badge variant={overdue ? "warning" : "secondary"} />}
      label={
        overdue
          ? gt`Waiting for review for ${duration}, more than 15 hours`
          : gt`Waiting for review for ${duration}`
      }
      side="right"
    >
      {overdue ? <ClockAlertIcon aria-hidden /> : null}
      {duration}
    </SharedTooltipTrigger>
  );
}

function MyPullRequestRow({
  entry,
  active,
  slackChannel,
  slackPost,
  linearIssues,
  waitedMs,
  themed,
  onOpen,
}: {
  entry: EnvironmentPullRequestEntry;
  active: boolean;
  slackChannel: string | null;
  slackPost: SlackPullRequestPost | null;
  linearIssues: ReadonlyArray<LinearIssue>;
  waitedMs: number | null;
  /** Under a theme label that already shows the title prefix. */
  themed: boolean;
  onOpen: (entry: EnvironmentPullRequestEntry) => void;
}) {
  const m = useMessages();
  const { prefix, rest } = splitTitlePrefix(entry.title);
  const checks =
    entry.checksState === undefined
      ? null
      : pullRequestChecksStatePresentation(entry.checksState, m);
  const host = getSourceControlPresentationForKind(entry.provider);
  const checksIcon = checks ? (
    <SharedTooltipTrigger render={<span className="inline-flex shrink-0" />} label={checks.label}>
      <checks.Icon aria-hidden className={cn("size-3.5", checks.toneClassName)} />
    </SharedTooltipTrigger>
  ) : null;
  const title = (
    <SharedTooltipTrigger
      render={<span className="min-w-0 flex-1 truncate" />}
      label={`${entry.repository}#${entry.number} · ${entry.title}`}
      side="right"
    >
      {prefix !== null && !themed ? (
        <span className="text-sidebar-muted-foreground">{prefix}: </span>
      ) : null}
      {rest}
    </SharedTooltipTrigger>
  );
  const inReview = waitedMs !== null;
  return (
    <li
      data-active={active}
      className={cn(
        "flex items-center rounded-md text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        "data-[active=true]:bg-sidebar-row-selected data-[active=true]:text-sidebar-foreground",
        inReview ? "min-h-14" : "h-9",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className={cn(
          "flex min-w-0 flex-1 self-stretch rounded-md ps-2 pe-1 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          inReview ? "flex-col justify-center gap-1 py-1.5" : "items-center gap-2",
        )}
      >
        {inReview ? (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <PullRequestStateGlyph state={entry.state} isDraft={entry.isDraft} />
              {title}
              {checksIcon}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 ps-6 text-xs text-sidebar-muted-foreground">
              <ReviewWait waitedMs={waitedMs} />
              <ReviewPeople entry={entry} post={slackPost} />
            </span>
          </>
        ) : (
          <>
            <PullRequestStateGlyph state={entry.state} isDraft={entry.isDraft} />
            {title}
            {checksIcon}
          </>
        )}
      </button>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={`${entry.repository}#${entry.number} on ${host.providerName}`}
            onClick={() => openExternal(entry.url)}
            className="flex size-6 shrink-0 items-center justify-center rounded text-sidebar-muted-foreground outline-hidden hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={`${entry.repository}#${entry.number} on ${host.providerName}`}
        side="right"
      >
        <host.Icon className="size-3.5" />
      </SharedTooltipTrigger>
      {linearIssues.length > 0 ? <LinearIssueButton issues={linearIssues} /> : null}
      {slackPost && slackChannel ? (
        <SlackPostBadge
          channel={slackChannel}
          post={slackPost}
          shownReactions={
            inReview
              ? slackPost.reactions.filter((reaction) => !isNamedReviewReaction(reaction))
              : slackPost.reactions
          }
        />
      ) : (
        <span aria-hidden className="w-1 shrink-0" />
      )}
    </li>
  );
}

/** Who is on a PR in review: GitHub's changes requested first, then Slack's 👀 and ✅. */
function ReviewPeople({
  entry,
  post,
}: {
  entry: EnvironmentPullRequestEntry;
  post: SlackPullRequestPost | null;
}) {
  const gt = useGT();
  if (entry.reviewDecision === "changes-requested") {
    return (
      <span className="min-w-0 truncate text-destructive-foreground">
        {gt({ context: "a pull request's review status" })`Changes requested`}
      </span>
    );
  }
  const { reviewing, approved } = post ? slackReviewers(post) : { reviewing: [], approved: [] };
  if (reviewing.length === 0 && approved.length === 0) {
    return (
      <span className="min-w-0 truncate">
        {gt({ context: "a pull request posted for review that nobody picked up" })`No reviewer yet`}
      </span>
    );
  }
  const label = [
    reviewing.length > 0 ? gt`Reviewing: ${reviewing.join(", ")}` : "",
    approved.length > 0 ? gt`Approved in Slack: ${approved.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SharedTooltipTrigger
      render={<span className="flex min-w-0 items-center gap-1.5" />}
      label={label}
      side="right"
    >
      {reviewing.length > 0 ? (
        <span className="flex min-w-0 items-center gap-1 text-info-foreground">
          <EyeIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{formatPeople(reviewing)}</span>
        </span>
      ) : null}
      {approved.length > 0 ? (
        <span className="flex min-w-0 items-center gap-1 text-success-foreground">
          <CheckIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{formatPeople(approved)}</span>
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

export function openExternal(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url);
  else window.open(url, "_blank", "noopener");
}

/** The PR's Linear issue as its status icon; more linked issues are listed in the tooltip. */
function LinearIssueButton({ issues }: { issues: ReadonlyArray<LinearIssue> }) {
  const issue = issues[0]!;
  const label = issues
    .map((each) => {
      const where = [each.project, each.milestone].filter(Boolean).join(" › ");
      return `${each.id} (${each.status}): ${each.title}${where ? ` · ${where}` : ""}`;
    })
    .join("  |  ");
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          onClick={() => openExternal(issue.url)}
          className="flex size-6 shrink-0 items-center justify-center rounded outline-hidden hover:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={label}
      side="right"
    >
      <LinearStatusIcon status={issue.status} statusType={issue.statusType} />
    </SharedTooltipTrigger>
  );
}

/** Linear's status glyphs: dashed backlog, empty todo, half-filled in progress, filled done. */
function LinearStatusIcon({ status, statusType }: { status: string; statusType: string }) {
  const inReview = statusType === "started" && /review/i.test(status);
  const tone =
    statusType === "completed"
      ? "text-info-foreground"
      : statusType === "started"
        ? inReview
          ? "text-success-foreground"
          : "text-warning-foreground"
        : "text-sidebar-muted-foreground";
  return (
    <svg aria-hidden viewBox="0 0 14 14" className={cn("size-3.5", tone)}>
      {statusType === "completed" || statusType === "canceled" ? (
        <>
          <circle cx="7" cy="7" r="6" fill="currentColor" />
          <path
            d={statusType === "completed" ? "M4.5 7.2 6.2 8.8 9.5 5.4" : "M5 5l4 4M9 5l-4 4"}
            fill="none"
            stroke="var(--sidebar)"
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

function SlackPostBadge({
  channel,
  post,
  shownReactions,
}: {
  channel: string;
  post: SlackPullRequestPost;
  shownReactions: SlackPullRequestPost["reactions"];
}) {
  const gt = useGT();
  const shown = shownReactions.flatMap((reaction) => {
    const emoji = slackEmoji(reaction.name);
    return emoji === null ? [] : [{ ...reaction, emoji }];
  });
  const otherCount = shownReactions.length - shown.length;
  const reactionList = post.reactions
    .map((reaction) => `${slackEmoji(reaction.name) ?? `:${reaction.name}:`} ${reaction.count}`)
    .join("  ");
  const label = [
    gt`Posted in #${post.channelName ?? channel} by ${post.authorName}`,
    reactionList,
    post.replies > 0 ? gt`${post.replies} thread replies` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          onClick={() => openExternal(post.url)}
          className="me-1 flex h-6 shrink-0 items-center gap-1 rounded px-1 text-xs tabular-nums text-sidebar-muted-foreground outline-hidden hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={label}
      side="right"
    >
      {shown.length === 0 && otherCount === 0 && post.replies === 0 ? (
        <HashIcon aria-hidden className="size-3.5" />
      ) : null}
      {shown.slice(0, 2).map((reaction) => (
        <span key={reaction.name} className="flex items-center leading-none">
          <span className="text-xs">{reaction.emoji}</span>
          {reaction.count > 1 ? reaction.count : null}
        </span>
      ))}
      {otherCount + Math.max(0, shown.length - 2) > 0 ? (
        <span>+{otherCount + Math.max(0, shown.length - 2)}</span>
      ) : null}
      {post.replies > 0 ? (
        <span className="flex items-center gap-0.5">
          <MessageCircleIcon aria-hidden className="size-3.5" />
          {post.replies}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}
