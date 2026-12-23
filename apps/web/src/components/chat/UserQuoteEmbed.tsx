// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { createContext, use } from "react";
import {
  findUserQuote,
  type UserQuoteCandidate,
  type UserQuoteHref,
} from "@t3tools/shared/userQuotes";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { citationCardClassName } from "./AssistantCitationChip";

/** The user's messages an agent message may quote, newest first, and how to go to one. */
export interface UserQuoteSource {
  readonly candidates: ReadonlyArray<UserQuoteCandidate>;
  readonly jump: (id: string) => void;
}

export const UserQuoteContext = createContext<UserQuoteSource | null>(null);

const CONTEXT_CHARS = 48;
const flat = (text: string) => text.replace(/\s+/g, " ");

/** Up to `CONTEXT_CHARS` around the quote, cut between words. */
function around(text: string, start: number, end: number) {
  let before = text.slice(Math.max(0, start - CONTEXT_CHARS), start);
  if (start > CONTEXT_CHARS) before = before.replace(/^\S*\s/, "");
  let after = text.slice(end, end + CONTEXT_CHARS);
  if (end + CONTEXT_CHARS < text.length) after = after.replace(/\s\S*$/, "");
  return {
    before: flat(before).trimStart(),
    after: flat(after).trimEnd(),
    clippedStart: start - before.length > 0,
    clippedEnd: end + after.length < text.length,
  };
}

/**
 * The user's own words in an agent's message. Found, it shows like the user's quotes of the agent:
 * a card when it starts its paragraph, a chip inside a sentence; either goes to the message.
 * Not found, the words stay plain text.
 */
export function UserQuoteEmbed({
  href,
  label,
  leading,
  trailing,
}: {
  href: UserQuoteHref;
  label: string;
  leading: boolean;
  trailing: boolean;
}) {
  const source = use(UserQuoteContext);
  const match = source
    ? findUserQuote(source.candidates, { excerpt: label, messageId: href.messageId })
    : null;
  if (!source || !match) {
    return <span data-user-quote="unresolved">{href.kind === "quote" ? `“${label}”` : label}</span>;
  }
  const wholeMessage = match.start === 0 && match.end === match.text.length;
  const quoted = flat(match.text.slice(match.start, match.end));
  const copy = `[${label}](t3-${href.kind}:${href.messageId ?? ""})`;
  if (!leading) {
    return (
      <button
        type="button"
        data-user-quote={href.kind}
        data-markdown-copy={copy}
        data-thread-find-ignore=""
        aria-label="Go to your message"
        onClick={() => source.jump(match.id)}
        className="inline cursor-pointer rounded-md bg-black/10 px-0.5 py-px text-start text-foreground/85 box-decoration-clone outline-hidden hover:bg-black/14 focus-visible:outline-2 focus-visible:outline-ring dark:bg-black/35 dark:hover:bg-black/50"
      >
        “{quoted}”
      </button>
    );
  }
  const context = wholeMessage ? null : around(match.text, match.start, match.end);
  return (
    <span className={cn("block", !trailing && "mb-[0.65rem]")}>
      <button
        type="button"
        data-user-quote={href.kind}
        data-markdown-copy={copy}
        data-thread-find-ignore=""
        aria-label="Go to your message"
        onClick={() => source.jump(match.id)}
        className={cn(citationCardClassName, "w-full cursor-pointer")}
      >
        <span className="line-clamp-2" dir={textDirection(match.text)}>
          {context === null ? (
            quoted
          ) : (
            <>
              {context.clippedStart ? "…" : null}
              {context.before}
              <mark className="rounded-sm bg-foreground/12 px-0.5 text-foreground">{quoted}</mark>
              {context.after}
              {context.clippedEnd ? "…" : null}
            </>
          )}
        </span>
      </button>
    </span>
  );
}
