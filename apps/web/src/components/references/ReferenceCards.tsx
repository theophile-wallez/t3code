// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import {
  CopyIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  RotateCwIcon,
  SquarePenIcon,
  UserPlusIcon,
  WrenchIcon,
} from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { newInteractiveMessageId } from "../dot/dotStore";
import { readLocalApi } from "../../localApi";
import { useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { RelativeTime } from "../RelativeTime";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { PullRequestHoverThumbnails } from "./PullRequestVisualCard";
import {
  linearIssueUrl,
  pullRequestReview,
  refreshPullRequest,
  useLinearIssue,
  useLinearStatuses,
  usePullRequestChip,
  useSlackMessage,
} from "./referenceHooks";
import { CheckRing, GithubAvatar, LinearStatusIcon } from "./ReferenceIcons";
import { refreshReference, postForkAction } from "./referenceStore";
import { parseReferenceLink } from "./references.logic";

/** The thread a chip sits in, so its card can act there (fix CI, start a thread from an issue). */
export interface ReferenceThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export const ReferenceThreadContext = createContext<ReferenceThread | null>(null);

export const ReferenceImageExpandContext = createContext<
  ((preview: ExpandedImagePreview) => void) | undefined
>(undefined);

export function useReferenceImageExpand() {
  return useContext(ReferenceImageExpandContext);
}

export function openOutside(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function failure(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

/** Sends `text` to the chip's thread as the composer would: now, or after the current turn. */
function useSendToThread(thread: ReferenceThread | null) {
  const shell = useThreadShell(
    thread ? scopeThreadRef(thread.environmentId, thread.threadId) : null,
  );
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  if (!thread || !shell) return null;
  return async (text: string) => {
    const result = await startTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.threadId,
        message: {
          messageId: newInteractiveMessageId(thread.environmentId, thread.threadId),
          role: "user",
          text,
          attachments: [],
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        dispatchMode: "auto",
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") throw new Error("The thread didn't take the message");
  };
}

function CardActions(props: { readonly children: ReactNode }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t pt-2.5">{props.children}</div>
  );
}

function Action(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void | Promise<void>;
  readonly disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={busy || props.disabled}
      onClick={() => {
        setBusy(true);
        void Promise.resolve(props.onClick()).finally(() => setBusy(false));
      }}
    >
      {props.icon}
      {props.label}
    </Button>
  );
}

const REVIEW_TONE: Record<string, string> = {
  APPROVED: "ring-success",
  CHANGES_REQUESTED: "ring-destructive",
  COMMENTED: "ring-muted-foreground/40",
  PENDING: "ring-warning opacity-60",
};
const REVIEW_LABEL: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "requested changes",
  COMMENTED: "commented",
  PENDING: "review pending",
  DISMISSED: "dismissed",
};

export function PullRequestCardBody(props: {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly thread: ReferenceThread | null;
}) {
  const messages = useMessages();
  const chip = usePullRequestChip(props.repo, props.number);
  const send = useSendToThread(props.thread);
  const onImageExpand = useReferenceImageExpand();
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
  const { total = 0, done = 0, failing = [], running = [], links = {} } = chip?.checks ?? {};
  const people = (chip?.reviewers ?? []).filter((reviewer) => !reviewer.login.startsWith("team:"));
  const teams = (chip?.reviewers ?? []).filter((reviewer) => reviewer.login.startsWith("team:"));
  const open = chip?.state === "OPEN";
  const review = pullRequestReview(chip);
  return (
    <div className="min-w-0 p-3">
      <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="min-w-0 truncate">{props.repo}</span>
        <span className="shrink-0">#{props.number}</span>
        {state === null ? null : (
          <>
            <span aria-hidden>·</span>
            <span className="inline-flex shrink-0 items-center gap-1">
              <state.Icon aria-hidden className={cn("size-3", state.toneClassName)} />
              {state.label}
            </span>
          </>
        )}
        {open && chip?.queuePosition ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-info-foreground">
            <PullRequestGlyph.merged className="size-3" />
            queue #{chip.queuePosition}
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-sm leading-snug font-medium text-pretty text-foreground">
        {chip?.title ?? "Loading…"}
      </p>
      {chip?.author ? (
        <div className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <GithubAvatar login={chip.author} />
          <span className="min-w-0 truncate">{chip.author}</span>
          {chip.createdAt ? (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0">
                opened <RelativeTime timestamp={chip.createdAt} />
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
      {chip?.head && chip.base ? (
        <div className="mt-1 truncate font-mono text-2xs text-muted-foreground">
          {chip.head} → {chip.base}
        </div>
      ) : null}
      {open && (people.length > 0 || teams.length > 0 || (chip?.unresolvedThreads ?? 0) > 0) ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {people.map((reviewer) => (
            <GithubAvatar
              key={reviewer.login}
              login={reviewer.login}
              className={cn("size-5 ring-2", REVIEW_TONE[reviewer.state] ?? "ring-transparent")}
            />
          ))}
          <span className="sr-only">
            {people
              .map((reviewer) => `${reviewer.login} ${REVIEW_LABEL[reviewer.state] ?? ""}`)
              .join(", ")}
          </span>
          {teams.length > 0 ? (
            <span className="truncate">
              {teams.map((team) => `@${team.login.slice(5)}`).join(", ")} pending
            </span>
          ) : null}
          {(chip?.unresolvedThreads ?? 0) > 0 ? (
            <span className="ms-auto inline-flex shrink-0 items-center gap-1">
              <MessageSquareIcon className="size-3" />
              {chip?.unresolvedThreads} unresolved
            </span>
          ) : null}
        </div>
      ) : null}
      <PullRequestHoverThumbnails
        repo={props.repo}
        number={props.number}
        url={props.url}
        onImageExpand={onImageExpand}
      />
      {open ? (
        <div className="mt-2.5 space-y-1 border-t pt-2.5 text-xs">
          <div className="flex items-center gap-1.5">
            <CheckRing chip={chip} />
            <span className="text-foreground">
              {total === 0
                ? "No checks"
                : done === total
                  ? failing.length > 0
                    ? `${failing.length} of ${total} checks failed`
                    : `All ${total} checks passed`
                  : `${done} of ${total} checks done`}
            </span>
            {chip?.mergeable === "CONFLICTING" ? (
              <span className="ms-auto shrink-0 text-destructive-foreground">Conflicts</span>
            ) : review?.kind === "approved" ? (
              <span className="ms-auto shrink-0 text-success-foreground">Approved</span>
            ) : review?.kind === "partial" ? (
              <span className="ms-auto shrink-0 tabular-nums text-success-foreground">
                {review.met}/{review.total} approved
              </span>
            ) : review?.kind === "changes" ? (
              <span className="ms-auto shrink-0 text-destructive-foreground">
                Changes requested
              </span>
            ) : review?.kind === "review" ? (
              <span className="ms-auto shrink-0 text-muted-foreground">Review required</span>
            ) : null}
          </div>
          {(review?.kind === "partial" || review?.kind === "review") && review.hint ? (
            <p className="text-muted-foreground">{review.hint}</p>
          ) : null}
          {failing.map((name) => (
            <CheckLine key={`failing:${name}`} name={name} url={links[name]} failed />
          ))}
          {running.map((name) => (
            <CheckLine key={`running:${name}`} name={name} url={links[name]} failed={false} />
          ))}
        </div>
      ) : null}
      {(chip?.linear ?? []).length > 0 ? (
        <div className="mt-2.5 space-y-1 border-t pt-2.5">
          {chip?.linear?.map((id) => (
            <LinearIssueRow key={id} id={id} />
          ))}
        </div>
      ) : null}
      {chip ? (
        <CardActions>
          {open && failing.length > 0 && send ? (
            <Action
              icon={<WrenchIcon />}
              label="Fix CI here"
              onClick={() =>
                send(
                  `CI is failing on ${props.url} (${chip.head ?? "its branch"}): ${failing.join(", ")}. Read the failing checks' logs, find the cause and fix it.`,
                ).catch((error: unknown) => failure("Could not send to the thread", error))
              }
            />
          ) : null}
          {open && failing.length > 0 ? (
            <Action
              icon={<RotateCwIcon />}
              label="Re-run failed"
              onClick={() =>
                postForkAction(
                  `/__fork/pr-rerun.json?repo=${encodeURIComponent(props.repo)}&number=${props.number}`,
                )
                  .then((answer) => {
                    const rerun = (answer as { rerun?: number }).rerun ?? 0;
                    toastManager.add(
                      rerun > 0
                        ? {
                            type: "success",
                            title: `Re-running ${rerun} GitHub Actions run${rerun === 1 ? "" : "s"}`,
                          }
                        : {
                            type: "info",
                            title: "Nothing to re-run from here",
                            description:
                              "Only GitHub Actions checks can be re-run; open the others.",
                          },
                    );
                    refreshPullRequest(props.repo, props.number);
                  })
                  .catch((error: unknown) => failure("Could not re-run the checks", error))
              }
            />
          ) : null}
          {chip.head ? (
            <Action
              icon={<CopyIcon />}
              label="Copy branch"
              onClick={() =>
                navigator.clipboard
                  .writeText(chip.head ?? "")
                  .then(() => {
                    toastManager.add({ type: "success", title: "Branch copied" });
                  })
                  .catch((error: unknown) => failure("Could not copy the branch", error))
              }
            />
          ) : null}
          <Action
            icon={<ExternalLinkIcon />}
            label="GitHub"
            onClick={() => openOutside(props.url)}
          />
        </CardActions>
      ) : null}
    </div>
  );
}

function CheckLine(props: {
  readonly name: string;
  readonly url: string | undefined;
  readonly failed: boolean;
}) {
  const content = (
    <>
      <span
        aria-hidden
        className={cn(
          "w-3 shrink-0 text-center",
          props.failed ? "text-destructive-foreground" : "text-warning-foreground",
        )}
      >
        {props.failed ? "✕" : "◌"}
      </span>
      <span className="min-w-0 truncate">{props.name}</span>
    </>
  );
  return props.url ? (
    <button
      type="button"
      onClick={() => openOutside(props.url ?? "")}
      aria-label={`Open ${props.name}`}
      className="flex w-full min-w-0 items-center gap-1.5 rounded ps-0.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {content}
    </button>
  ) : (
    <div className="flex min-w-0 items-center gap-1.5 ps-0.5 text-muted-foreground">{content}</div>
  );
}

/** One linked Linear issue in a PR card. */
function LinearIssueRow(props: { readonly id: string }) {
  const { issue } = useLinearIssue(props.id);
  if (!issue) return null;
  return (
    <button
      type="button"
      onClick={() => openOutside(issue.url)}
      className="flex w-full min-w-0 items-center gap-1.5 rounded text-left text-xs hover:bg-accent"
    >
      <LinearStatusIcon
        status={issue.status}
        statusType={issue.statusType}
        cutout="var(--popover)"
      />
      <span className="shrink-0 font-medium text-foreground">{issue.id}</span>
      <span className="min-w-0 truncate text-muted-foreground">{issue.title}</span>
    </button>
  );
}

/** One PR attached to a Linear issue, with its CI. */
function PullRequestRow(props: { readonly url: string }) {
  const reference = parseReferenceLink(props.url);
  if (reference?.kind !== "pr") return null;
  return <PullRequestRowFor repo={reference.repo} number={reference.number} url={props.url} />;
}

function PullRequestRowFor(props: {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
}) {
  const chip = usePullRequestChip(props.repo, props.number);
  return (
    <button
      type="button"
      onClick={() => openOutside(props.url)}
      className="flex w-full min-w-0 items-center gap-1.5 rounded text-left text-xs hover:bg-accent"
    >
      <CheckRing chip={chip} />
      <span className="shrink-0 text-muted-foreground">#{props.number}</span>
      <span className="min-w-0 truncate text-foreground">{chip?.title ?? props.repo}</span>
    </button>
  );
}

export function LinearCardBody(props: {
  readonly id: string;
  readonly thread: ReferenceThread | null;
}) {
  const { issue, loaded, unreachable } = useLinearIssue(props.id);
  const [picking, setPicking] = useState(false);
  const team = props.id.slice(0, props.id.indexOf("-"));
  const statuses = useLinearStatuses(picking ? team : null);
  const shell = useThreadShell(
    props.thread ? scopeThreadRef(props.thread.environmentId, props.thread.threadId) : null,
  );
  const handleNewThread = useNewThreadHandler();
  const act = (body: { action: string; status?: string }, done: string) =>
    postForkAction(`/__fork/linear-action.json?${new URLSearchParams({ id: props.id })}`, body)
      .then(() => {
        toastManager.add({ type: "success", title: done });
        refreshReference(linearIssueUrl(props.id));
      })
      .catch((error: unknown) => failure("Linear didn't take the change", error));
  return (
    <div className="min-w-0 p-3">
      <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="shrink-0">Linear</span>
        <span className="shrink-0">{props.id}</span>
        {issue ? (
          <>
            <span aria-hidden>·</span>
            <span className="inline-flex min-w-0 items-center gap-1">
              <LinearStatusIcon
                status={issue.status}
                statusType={issue.statusType}
                cutout="var(--popover)"
              />
              <span className="truncate">{issue.status}</span>
            </span>
            {issue.priority ? (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0">{issue.priority}</span>
              </>
            ) : null}
          </>
        ) : null}
      </div>
      <p className="mt-1 text-sm leading-snug font-medium text-pretty text-foreground">
        {issue?.title ??
          (!loaded ? "Loading…" : unreachable ? "Couldn't reach Linear" : "Not found in Linear")}
      </p>
      {!issue && unreachable ? (
        <p className="mt-0.5 text-xs text-muted-foreground">{unreachable}</p>
      ) : null}
      {issue?.description ? (
        <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          {issue.description}
        </p>
      ) : null}
      {issue ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          <span className="shrink-0">{issue.assignee ?? "Unassigned"}</span>
          {[issue.project, issue.milestone].filter(Boolean).length > 0 ? (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate">
                {[issue.project, issue.milestone].filter(Boolean).join(" · ")}
              </span>
            </>
          ) : null}
          {(issue.labels ?? []).map((label) => (
            <span key={label} className="rounded-full bg-muted px-1.5 text-2xs">
              {label}
            </span>
          ))}
        </div>
      ) : null}
      {(issue?.pullRequests ?? []).length > 0 ? (
        <div className="mt-2.5 space-y-1 border-t pt-2.5">
          {issue?.pullRequests?.map((url) => (
            <PullRequestRow key={url} url={url} />
          ))}
        </div>
      ) : null}
      {picking ? (
        <div className="mt-2.5 flex flex-wrap gap-1 border-t pt-2.5">
          {statuses === null ? (
            <span className="text-xs text-muted-foreground">Loading statuses…</span>
          ) : (
            statuses.map((status) => (
              <button
                key={status.name}
                type="button"
                disabled={status.name === issue?.status}
                onClick={() => {
                  setPicking(false);
                  void act(
                    { action: "status", status: status.name },
                    `${props.id} → ${status.name}`,
                  );
                }}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ring-1 ring-border hover:bg-accent disabled:opacity-50"
              >
                <LinearStatusIcon
                  status={status.name}
                  statusType={status.type}
                  cutout="var(--popover)"
                />
                {status.name}
              </button>
            ))
          )}
        </div>
      ) : null}
      {issue ? (
        <CardActions>
          <Action
            icon={
              <LinearStatusIcon
                status={issue.status}
                statusType={issue.statusType}
                cutout="var(--background)"
              />
            }
            label="Status"
            onClick={() => setPicking((value) => !value)}
          />
          {issue.assignee ? null : (
            <Action
              icon={<UserPlusIcon />}
              label="Assign to me"
              onClick={() => act({ action: "assign-me" }, `${props.id} assigned to you`)}
            />
          )}
          {shell?.projectId && props.thread ? (
            <Action
              icon={<SquarePenIcon />}
              label="New thread"
              onClick={() =>
                handleNewThread(scopeProjectRef(props.thread!.environmentId, shell.projectId), {
                  prompt: `Work on [${issue.id}](${issue.url}): ${issue.title}${issue.description ? `\n\n${issue.description}` : ""}`,
                })
                  .then(() => undefined)
                  .catch((error: unknown) => failure("Could not open a thread", error))
              }
            />
          ) : null}
          <Action
            icon={<ExternalLinkIcon />}
            label="Linear"
            onClick={() => openOutside(issue.url)}
          />
        </CardActions>
      ) : null}
    </div>
  );
}

export function SlackCardBody(props: {
  readonly channel: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly url: string;
}) {
  const { message, loaded } = useSlackMessage(props.channel, props.ts, props.threadTs);
  return (
    <div className="min-w-0 p-3">
      <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="shrink-0">Slack</span>
        {message?.channel ? <span className="min-w-0 truncate">{message.channel}</span> : null}
        {message?.time ? (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{message.time}</span>
          </>
        ) : null}
      </div>
      {message ? (
        <>
          <p className="mt-1 text-sm font-medium text-foreground">{message.author}</p>
          <p className="mt-1 line-clamp-6 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
            {message.text}
          </p>
          {message.replies > 0 ? (
            <p className="mt-1.5 text-2xs text-muted-foreground">
              {message.replies} {message.replies === 1 ? "reply" : "replies"}
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          {loaded ? "Couldn't read this message." : "Loading…"}
        </p>
      )}
      <CardActions>
        <Action icon={<ExternalLinkIcon />} label="Slack" onClick={() => openOutside(props.url)} />
      </CardActions>
    </div>
  );
}

export function useReferenceThread() {
  return useContext(ReferenceThreadContext);
}
