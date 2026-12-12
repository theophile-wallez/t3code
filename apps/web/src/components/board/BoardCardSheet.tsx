// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useNavigate } from "@tanstack/react-router";
import {
  EyeOffIcon,
  ExternalLinkIcon,
  LinkIcon,
  MessagesSquareIcon,
  Trash2Icon,
  UnlinkIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useForkConfig } from "../forkConfig";
import { openOutside } from "../references/ReferenceCards";
import { LinearStatusIcon } from "../references/ReferenceIcons";
import { slackEmoji } from "../sidebar/useSlackPullRequestPosts";
import { formatWaitDuration } from "../sidebar/sidebarMyPullRequests.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSearchInput, MenuTrigger } from "../ui/menu";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import {
  BOARD_STAGE_LABELS,
  type BoardCard,
  type BoardPullRequestRow,
  type BoardThread,
  type TaskStage,
} from "./board.logic";
import { CiDot, shortTeam } from "./BoardCard";
import { useBoardStore } from "./boardStore";

const MENU_LIMIT = 30;
const TASK_STAGES: ReadonlyArray<TaskStage> = ["backlog", "in_progress", "done"];

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t px-6 py-4">
      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

/** A searchable menu of things to attach; `items` are already filtered to what makes sense. */
function AttachMenu<T extends { readonly key: string; readonly label: string }>(props: {
  readonly label: string;
  readonly items: ReadonlyArray<T>;
  readonly onPick: (item: T) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = props.items
    .filter((item) => needle === "" || item.label.toLowerCase().includes(needle))
    .slice(0, MENU_LIMIT);
  return (
    <Menu onOpenChange={(open) => (open ? null : setQuery(""))}>
      <MenuTrigger render={<Button size="xs" variant="outline" />}>
        <LinkIcon />
        {props.label}
      </MenuTrigger>
      <MenuPopup align="start" className="w-80">
        <MenuSearchInput
          placeholder="Search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        {shown.length === 0 ? (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">Nothing matches</div>
        ) : (
          shown.map((item) => (
            <MenuItem key={item.key} onClick={() => props.onPick(item)}>
              <span className="truncate">{item.label}</span>
            </MenuItem>
          ))
        )}
      </MenuPopup>
    </Menu>
  );
}

function PullRequestDetails(props: {
  readonly row: BoardPullRequestRow;
  readonly now: number;
  readonly manual: boolean;
  readonly onDetach: () => void;
}) {
  const { row, now } = props;
  const { pr, post, review, stack } = row;
  const { config: forkConfig } = useForkConfig();
  const teamAliases = forkConfig.github.teamAliases;
  const hasReviewChannels = forkConfig.slack.reviewChannels.length > 0;
  const posts = post ? [post, ...(post.elsewhere ?? [])] : [];
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
      <div className="flex items-start gap-2">
        <a
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            event.preventDefault();
            openOutside(pr.url);
          }}
          className="min-w-0 flex-1 font-medium hover:underline"
        >
          {pr.title}
        </a>
        {props.manual ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Detach this PR"
            title="Detach this PR"
            onClick={props.onDetach}
          >
            <UnlinkIcon />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {pr.repository}#{pr.number}
        </span>
        <Badge size="sm" variant="outline">
          {BOARD_STAGE_LABELS[row.stage]}
        </Badge>
        {pr.draft && pr.state === "OPEN" ? (
          <Badge size="sm" variant="secondary">
            Draft
          </Badge>
        ) : null}
        {stack ? (
          <span>
            Stack layer {stack.position} of {stack.size}
            {stack.below ? `, on #${stack.below.split("#")[1]}` : ""}
          </span>
        ) : null}
      </div>
      {pr.state === "OPEN" ? (
        <div className="flex items-center gap-1.5 text-xs">
          <CiDot state={pr.ci.state} />
          {pr.ci.url ? (
            <a
              href={pr.ci.url}
              onClick={(event) => {
                event.preventDefault();
                openOutside(pr.ci.url!);
              }}
              className="hover:underline"
            >
              CI {pr.ci.state}
            </a>
          ) : (
            <span>CI {pr.ci.state}</span>
          )}
          <span className="text-muted-foreground tabular-nums">
            · {pr.checks.done}/{pr.checks.total} checks done
          </span>
        </div>
      ) : pr.mergedAt ? (
        <div className="text-xs text-muted-foreground">
          Merged {formatWaitDuration(now - Date.parse(pr.mergedAt))} ago
        </div>
      ) : null}
      {pr.checks.failing.length > 0 ? (
        <div className="text-xs text-destructive-foreground">
          Failing: {pr.checks.failing.join(", ")}
        </div>
      ) : null}
      {pr.state === "OPEN" && pr.lgtm.state !== "none" ? (
        <div className="text-xs">
          lgtm:{" "}
          {pr.lgtm.missing.length > 0 ? (
            <span className="text-warning-foreground">
              waiting for {pr.lgtm.missing.map((slug) => shortTeam(slug, teamAliases)).join(", ")}
            </span>
          ) : (
            <span className="text-muted-foreground">{pr.lgtm.state}</span>
          )}
        </div>
      ) : null}
      {pr.queue ? (
        <div className="text-xs text-info-foreground">
          Merge queue position {pr.queue.position} ({pr.queue.state.toLowerCase()})
        </div>
      ) : pr.autoMerge && pr.state === "OPEN" ? (
        <div className="text-xs text-info-foreground">Auto-merge on</div>
      ) : null}
      {pr.reviewRequests.length > 0 && pr.state === "OPEN" ? (
        <div className="text-xs text-muted-foreground">
          Requested:{" "}
          {pr.reviewRequests
            .map((who) => (who.startsWith("team:") ? shortTeam(who.slice(5), teamAliases) : who))
            .join(", ")}
        </div>
      ) : null}
      {pr.reviews.length > 0 ? (
        <div className="text-xs text-muted-foreground">
          GitHub:{" "}
          {pr.reviews
            .map((each) => `${each.login} ${each.state.toLowerCase().replace("_", " ")}`)
            .join(", ")}
        </div>
      ) : null}
      {posts.map((each) => (
        <div key={`${each.channelId}-${each.ts}`} className="flex flex-col gap-0.5 text-xs">
          <a
            href={each.url}
            onClick={(event) => {
              event.preventDefault();
              openOutside(each.url);
            }}
            className="hover:underline"
          >
            #{each.channelName ?? "slack"} by {each.authorName},{" "}
            {formatWaitDuration(now - Number(each.ts) * 1000)} ago
            {each.replies > 0 ? ` · ${each.replies} replies` : ""}
          </a>
          {each.reactions.length > 0 ? (
            <span className="text-muted-foreground">
              {each.reactions
                .map(
                  (reaction) =>
                    `${slackEmoji(reaction.name) ?? `:${reaction.name}:`} ${
                      reaction.users?.join(", ") ?? reaction.count
                    }`,
                )
                .join("  ")}
            </span>
          ) : null}
        </div>
      ))}
      {hasReviewChannels && pr.state === "OPEN" && !pr.draft && posts.length === 0 ? (
        <div className="text-xs text-warning-foreground">Not posted in a review channel</div>
      ) : null}
      {review.slackOnlyApproval && pr.lgtm.missing.length > 0 ? (
        <div className="text-xs text-warning-foreground">
          Approved on Slack; GitHub still waits for{" "}
          {pr.lgtm.missing.map((slug) => shortTeam(slug, teamAliases)).join(", ")}
        </div>
      ) : null}
    </div>
  );
}

export function BoardCardSheet(props: {
  readonly card: BoardCard | null;
  readonly cards: ReadonlyArray<BoardCard>;
  readonly threads: ReadonlyArray<BoardThread>;
  readonly now: number;
  readonly onClose: () => void;
}) {
  const { card } = props;
  return (
    <Sheet open={card !== null} onOpenChange={(open) => (open ? null : props.onClose())}>
      <SheetPopup side="right" className="max-w-lg">
        {card ? <SheetBody key={card.key} {...props} card={card} /> : null}
      </SheetPopup>
    </Sheet>
  );
}

function SheetBody(props: {
  readonly card: BoardCard;
  readonly cards: ReadonlyArray<BoardCard>;
  readonly threads: ReadonlyArray<BoardThread>;
  readonly now: number;
  readonly onClose: () => void;
}) {
  const { card, now } = props;
  const navigate = useNavigate();
  const store = useBoardStore();
  const [title, setTitle] = useState(card.task?.title ?? "");
  const targets = props.cards
    .filter((each) => each.kind !== "pr" && each.key !== card.key)
    .map((each) => ({
      key: each.key,
      label: each.kind === "issue" ? `${each.key.slice(6)} ${each.title}` : `Task: ${each.title}`,
    }));
  const onCard = new Set(card.threads.map((thread) => thread.key));
  const threadChoices = props.threads
    .filter((thread) => !onCard.has(thread.key))
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((thread) => ({ key: thread.key, label: thread.title, thread }));
  const openUrl = card.url;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SheetHeader>
        <div className="flex flex-col gap-1.5 pe-8">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {card.issue ? (
              <>
                <LinearStatusIcon status={card.issue.status} statusType={card.issue.statusType} />
                <span className="font-medium text-foreground/80">{card.key.slice(6)}</span>
                <span>Linear: {card.issue.status}</span>
                {card.issue.project ? <span>· {card.issue.project}</span> : null}
              </>
            ) : card.kind === "issue" ? (
              <span className="font-medium text-foreground/80">{card.key.slice(6)}</span>
            ) : (
              <span>{card.kind === "task" ? "Local task" : "PR without an issue"}</span>
            )}
            <Badge size="sm" variant="outline" className="ml-1">
              {BOARD_STAGE_LABELS[card.stage]}
            </Badge>
          </div>
          <SheetTitle>{card.title}</SheetTitle>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {openUrl ? (
              <Button size="xs" variant="outline" onClick={() => openOutside(openUrl)}>
                <ExternalLinkIcon />
                {card.issue ? "Open in Linear" : "Open on GitHub"}
              </Button>
            ) : null}
            {card.kind === "pr" ? (
              <AttachMenu
                label="Attach to issue or task"
                items={targets}
                onPick={(target) => {
                  for (const row of card.prs) store.link(`pr:${row.pr.key}`, target.key);
                  props.onClose();
                }}
              />
            ) : null}
            {card.kind !== "task" ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  store.hide(card.key);
                  props.onClose();
                }}
              >
                <EyeOffIcon />
                Hide
              </Button>
            ) : null}
          </div>
        </div>
      </SheetHeader>

      {card.task ? (
        <Section title="Task">
          <Input
            size="sm"
            value={title}
            aria-label="Task title"
            onChange={(event) => setTitle(event.currentTarget.value)}
            onBlur={() => {
              const next = title.trim();
              if (next && next !== card.task!.title) store.renameTask(card.task!.id, next);
            }}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {TASK_STAGES.map((stage) => (
              <Button
                key={stage}
                size="xs"
                variant={card.task!.stage === stage ? "default" : "outline"}
                onClick={() => store.setTaskStage(card.task!.id, stage)}
              >
                {BOARD_STAGE_LABELS[stage]}
              </Button>
            ))}
            <Button
              size="xs"
              variant="destructive-outline"
              className="ml-auto"
              onClick={() => {
                store.removeTask(card.task!.id);
                props.onClose();
              }}
            >
              <Trash2Icon />
              Delete
            </Button>
          </div>
          {card.prs.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              With PRs attached, the task follows them; its own stage counts once they merge.
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section title={`Pull requests (${card.prs.length})`}>
        {card.prs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No PR yet. PRs join this card when their branch or title names the issue, when Linear
            links them, or when you attach them from their own card.
          </p>
        ) : (
          card.prs.map((row) => {
            const manual = store.links[`pr:${row.pr.key}`] === card.key;
            return (
              <PullRequestDetails
                key={row.pr.key}
                row={row}
                now={now}
                manual={manual}
                onDetach={() => store.unlink(`pr:${row.pr.key}`)}
              />
            );
          })
        )}
      </Section>

      <Section title={`Threads (${card.threads.length})`}>
        {card.threads.map((thread) => {
          const manual = store.links[`thread:${thread.key}`] === card.key;
          return (
            <div key={thread.key} className="flex items-center gap-2 text-sm">
              <MessagesSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer truncate text-left hover:underline"
                onClick={() => {
                  props.onClose();
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId: thread.environmentId, threadId: thread.threadId },
                  });
                }}
              >
                {thread.title}
              </button>
              {manual ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Detach this thread"
                  title="Detach this thread"
                  onClick={() => store.unlink(`thread:${thread.key}`)}
                >
                  <UnlinkIcon />
                </Button>
              ) : null}
            </div>
          );
        })}
        <div>
          <AttachMenu
            label="Attach a thread"
            items={threadChoices}
            onPick={(choice) => store.link(`thread:${choice.key}`, card.key)}
          />
        </div>
      </Section>
    </div>
  );
}
