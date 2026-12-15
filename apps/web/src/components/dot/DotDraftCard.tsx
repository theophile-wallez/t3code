// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  GithubIcon,
  RotateCcwIcon,
  SendIcon,
  SlackIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  draftLink,
  isEditable,
  type DotDraft,
  type DraftDestination,
} from "../../../vite/dotDraftsModel";
import { forkPost } from "../../forkFeatures/forkPost";
import { cn, isMacPlatform } from "../../lib/utils";
import { useForkConfig } from "../forkConfig";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import { openOutside } from "../references/ReferenceCards";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Kbd } from "../ui/kbd";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  draftBodyPreview,
  isDraftCollapsedByDefault,
  nextDraftCollapsedState,
} from "./dotDrafts.logic";
import { dotTextMatchesQuery } from "./dotFind.logic";

const POLL_MS = 4_000;
const SAVE_AFTER_MS = 800;

async function draftAction(
  action: "send" | "save" | "discard" | "restore",
  payload: { readonly id: string; readonly body?: string },
) {
  const response = await forkPost(`/__fork/dot-drafts/${action}`, payload);
  const contentType = response.headers.get("content-type") ?? "";
  const answer = contentType.includes("json")
    ? ((await response.json().catch(() => ({}))) as { draft?: DotDraft; error?: string })
    : {};
  if (!response.ok || !answer.draft) {
    throw new Error(
      answer.error ??
        (response.status === 404 && !contentType.includes("json")
          ? "Draft endpoint unreachable (HTTP 404). Make sure the fork Vite dev server is running and reload the window."
          : `Failed (${response.status})`),
    );
  }
  return answer.draft;
}

/** The drafts the dot wrote for me, kept by the dev server; null until the first answer. */
export function useDotDrafts(enabled: boolean) {
  const [drafts, setDrafts] = useState<ReadonlyArray<DotDraft> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drafts live in files the dot's MCP server writes; the dev server is polled for them.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const read = async () => {
      try {
        const response = await fetch("/__fork/dot-drafts.json");
        if (!response.ok || !response.headers.get("content-type")?.includes("json")) return;
        const answer = (await response.json()) as { drafts?: ReadonlyArray<DotDraft> };
        if (!cancelled) setDrafts(answer.drafts ?? []);
      } catch {
        // Offline or no dev server: keep what was shown.
      }
    };
    void read();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, POLL_MS);
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", read);
    };
  }, [enabled]);
  const replace = (draft: DotDraft) =>
    setDrafts((current) => current?.map((each) => (each.id === draft.id ? draft : each)) ?? null);
  return { drafts, replace };
}

function destinationLabel(destination: DraftDestination) {
  if (destination.kind === "slack") {
    const name = destination.channelName ?? destination.channel;
    return { action: destination.threadTs ? "Reply in a thread in" : "Message", name };
  }
  return {
    action: destination.replyToCommentId ? "Reply in a review thread on" : "Comment on",
    name: `${destination.repo}#${destination.number}`,
  };
}

/** A message the dot drafted for me: I can edit it, and only my click on Send posts it. */
export function DotDraftCard(props: {
  readonly draft: DotDraft;
  readonly environmentId: EnvironmentId;
  readonly dotThreadId: ThreadId;
  readonly avatarGutter?: boolean;
  readonly findQuery?: string | undefined;
  readonly onChange: (draft: DotDraft) => void;
}) {
  const { draft, onChange } = props;
  const { config } = useForkConfig();
  const [text, setText] = useState(draft.body);
  const [seenBody, setSeenBody] = useState(draft.body);
  const [seenStatus, setSeenStatus] = useState(draft.status);
  const [collapsed, setCollapsed] = useState(() => isDraftCollapsedByDefault(draft.status));
  const [busy, setBusy] = useState<"send" | "discard" | "restore" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pendingSave = useRef<{ timer: number; body: string } | null>(null);
  const hiddenFoldRef = useRef<HTMLDivElement | null>(null);
  // The dot rewrote it: take its new text, unless I'm in the middle of my own edit.
  if (draft.body !== seenBody) {
    setSeenBody(draft.body);
    if (text === seenBody) setText(draft.body);
  }
  if (draft.status !== seenStatus) {
    setSeenStatus(draft.status);
    setCollapsed(nextDraftCollapsedState(seenStatus, draft.status, collapsed));
  }

  const flushSave = () => {
    const pending = pendingSave.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingSave.current = null;
    void draftAction("save", { id: draft.id, body: pending.body })
      .then((saved) => {
        setSeenBody(saved.body);
        onChange(saved);
      })
      .catch(() => undefined);
  };

  const edit = (value: string) => {
    setText(value);
    if (pendingSave.current) window.clearTimeout(pendingSave.current.timer);
    if (!value.trim()) {
      pendingSave.current = null;
      return;
    }
    pendingSave.current = { timer: window.setTimeout(flushSave, SAVE_AFTER_MS), body: value };
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) flushSave();
    setCollapsed(!open);
  };

  const act = async (action: "send" | "discard" | "restore") => {
    if (busy) return;
    if (pendingSave.current) {
      window.clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    setBusy(action);
    setProblem(null);
    await draftAction(action, {
      id: draft.id,
      ...(action === "send" ? { body: text } : {}),
    }).then(
      (next) => {
        setSeenBody(next.body);
        onChange(next);
      },
      (error: unknown) => {
        setProblem(error instanceof Error ? error.message : String(error));
        setCollapsed(false);
      },
    );
    setBusy(null);
  };

  const status = busy === "send" ? "sending" : draft.status;
  const editable = isEditable(draft) && busy !== "send";
  const canSend = editable && text.trim().length > 0 && busy === null;
  const { action, name } = destinationLabel(draft.destination);
  const title = draft.destination.kind === "github" ? draft.destination.title : null;
  const preview = draftBodyPreview(editable || status === "sending" ? text : draft.body);
  const link = draftLink(draft.destination, config.slack.workspaceUrl);
  const Icon = draft.destination.kind === "slack" ? SlackIcon : GithubIcon;
  const error = problem ?? (draft.status === "failed" ? draft.error : null);
  const fromElsewhere = draft.threadId !== null && draft.threadId !== props.dotThreadId;
  const mountHiddenBody =
    collapsed &&
    !editable &&
    Boolean(props.findQuery) &&
    dotTextMatchesQuery(draft.body, props.findQuery ?? "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to DOM beforematch events dispatched by in-chat find to expand collapsed draft bodies on navigation
  useEffect(() => {
    const fold = hiddenFoldRef.current;
    if (!fold || !mountHiddenBody) return;
    const onBeforeMatch = () => setCollapsed(false);
    fold.addEventListener("beforematch", onBeforeMatch);
    return () => fold.removeEventListener("beforematch", onBeforeMatch);
  }, [mountHiddenBody]);

  return (
    <div
      data-slot="dot-draft-card"
      data-status={status}
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "min-w-0 max-w-[min(85%,44rem)] overflow-hidden rounded-xl border text-sm transition-[opacity,background-color,border-color] duration-200 motion-reduce:transition-none",
        status === "sent"
          ? "border-border/60 bg-card/65"
          : status === "discarded"
            ? "border-border/50 bg-card/45 opacity-64"
            : "border-border bg-card",
        props.avatarGutter !== false && "ml-10",
      )}
    >
      <Collapsible open={!collapsed} onOpenChange={handleOpenChange}>
        <div className="flex min-h-8.5 min-w-0 items-center gap-1.5 px-2.5 py-1.5 transition-colors hover:bg-accent/30">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-0.5 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span
              data-thread-find-text="true"
              className="min-w-0 flex-1 truncate text-xs leading-4 text-muted-foreground"
            >
              {action} <span className="font-medium text-foreground">{name}</span>
              {title ? <span> · {title}</span> : null}
              {collapsed && preview ? (
                <span
                  data-thread-find-ignore={mountHiddenBody ? "" : undefined}
                  className="text-muted-foreground/70"
                >
                  {" "}
                  · {preview}
                </span>
              ) : null}
            </span>
            <DraftStatus status={status} />
          </CollapsibleTrigger>
          {status === "sent" ? (
            <Button
              size="micro"
              variant="outline"
              aria-label="View message"
              onClick={() => openOutside(draft.sentUrl ?? link)}
            >
              <ExternalLinkIcon />
              View
            </Button>
          ) : !collapsed ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={`Open ${name}`}
              title={`Open ${name}`}
              onClick={() => openOutside(link)}
            >
              <ExternalLinkIcon />
            </Button>
          ) : null}
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand draft" : "Collapse draft"}
            onClick={() => handleOpenChange(collapsed)}
          >
            <ChevronDownIcon
              className={cn(
                "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
                collapsed && "-rotate-90",
              )}
            />
          </Button>
        </div>

        <CollapsiblePanel>
          <div
            data-slot="dot-draft-body"
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 border-t border-border/40 px-3 pt-2.5 pb-3"
          >
            {fromElsewhere ? (
              <p className="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-muted-foreground">
                Drafted in
                <MarkdownThreadLink
                  environmentId={props.environmentId}
                  link={{
                    environmentId: props.environmentId,
                    threadId: draft.threadId as ThreadId,
                  }}
                  label={null}
                />
              </p>
            ) : null}

            {editable ? (
              <Textarea
                aria-label="Draft message"
                value={text}
                size="sm"
                onChange={(event) => edit(event.target.value)}
                onBlur={flushSave}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (canSend) void act("send");
                  }
                }}
              />
            ) : (
              <p
                data-thread-find-text="true"
                className={cn(
                  "min-w-0 rounded-lg bg-foreground/4 px-3 py-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
                  status === "discarded" && "line-through decoration-muted-foreground/40",
                )}
              >
                {status === "sending" ? text : draft.body}
              </p>
            )}

            {error ? (
              <p
                data-thread-find-text="true"
                className="flex items-start gap-1.5 text-xs text-destructive-foreground"
              >
                <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{error}</span>
              </p>
            ) : null}

            {status === "sent" ? null : status === "discarded" ? (
              <div className="flex items-center justify-end">
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={busy !== null}
                  onClick={() => void act("restore")}
                >
                  <RotateCcwIcon />
                  Restore
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-1.5">
                {editable ? (
                  <span className="mr-auto flex items-center gap-1 text-2xs text-muted-foreground">
                    <Kbd>{isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl ↵"}</Kbd>
                    to send
                  </span>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={!editable || busy !== null}
                  onClick={() => void act("discard")}
                >
                  Discard
                </Button>
                <Button size="sm" disabled={!canSend} onClick={() => void act("send")}>
                  {status === "sending" ? <Spinner /> : <SendIcon />}
                  {status === "sending" ? "Sending…" : draft.status === "failed" ? "Retry" : "Send"}
                </Button>
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
      {mountHiddenBody ? (
        <div ref={hiddenFoldRef} hidden data-thread-find-fold="">
          <p data-thread-find-text="true">{draft.body}</p>
        </div>
      ) : null}
    </div>
  );
}

function DraftStatus(props: { readonly status: DotDraft["status"] }) {
  switch (props.status) {
    case "draft":
      return <span className="shrink-0 text-2xs font-medium text-muted-foreground">Draft</span>;
    case "sending":
      return <span className="shrink-0 text-2xs font-medium text-muted-foreground">Sending…</span>;
    case "sent":
      return (
        <span className="flex shrink-0 items-center gap-1 text-2xs font-medium text-success-foreground">
          <CheckIcon className="size-3" />
          Sent
        </span>
      );
    case "failed":
      return (
        <span className="shrink-0 text-2xs font-medium text-destructive-foreground">Not sent</span>
      );
    case "discarded":
      return <span className="shrink-0 text-2xs font-medium text-muted-foreground">Discarded</span>;
  }
}
