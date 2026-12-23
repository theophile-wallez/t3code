// Agents point at the user's words with plain links other renderers still show as text:
// `[exact words](t3-quote:)` quotes them; `[first words](t3-reply:)` opening a paragraph replies
// to that message. `t3-quote:<messageId>` names the message when the words are ambiguous.

export type UserQuoteKind = "quote" | "reply";

export interface UserQuoteHref {
  readonly kind: UserQuoteKind;
  readonly messageId: string | null;
}

const HREF = /^t3-(quote|reply):([^\s]*)$/;

export function parseUserQuoteHref(href: string): UserQuoteHref | null {
  const match = HREF.exec(href);
  if (!match) return null;
  let messageId = match[2]!;
  try {
    messageId = decodeURIComponent(messageId);
  } catch {
    // A malformed escape is still an id to compare as written.
  }
  return { kind: match[1] as UserQuoteKind, messageId: messageId || null };
}

const LEADING_REPLY = /^[ \t]*\[([^\]\n]+)\]\((t3-reply:[^\s)]*)\)[ \t]*(?:\r?\n)?/;

/** A paragraph that opens with a reply link: what it replies to, and the paragraph without it. */
export function leadingUserReply(
  paragraph: string,
): { readonly excerpt: string; readonly messageId: string | null; readonly rest: string } | null {
  const match = LEADING_REPLY.exec(paragraph);
  const href = match ? parseUserQuoteHref(match[2]!) : null;
  if (!match || !href) return null;
  return {
    excerpt: match[1]!.trim(),
    messageId: href.messageId,
    rest: paragraph.slice(match[0].length).trimStart(),
  };
}

const ANY_LINK = /\[([^\]\n]+)\]\(t3-(quote|reply):[^\s)]*\)[ \t]*/g;

/** For notifications and previews: replies vanish, quotes read as “words”. */
export function userQuotesToPlainText(text: string): string {
  if (!text.includes("](t3-")) return text;
  return text.replace(ANY_LINK, (source, label: string, kind: string) =>
    kind === "reply" ? "" : `“${label.trim()}”${source.endsWith(" ") ? " " : ""}`,
  );
}

const QUOTE_MARKS = /^["“”'‘’«»\s]+|["“”'‘’«»\s]+$/g;

function normalize(text: string) {
  return text.replace(/\s+/g, " ").toLowerCase();
}

/** The words to look for: no wrapping quote marks, no trailing ellipsis. */
function needle(excerpt: string) {
  return normalize(
    excerpt
      .replace(QUOTE_MARKS, "")
      .replace(/(?:…|\.\.\.)$/, "")
      .replace(QUOTE_MARKS, ""),
  ).trim();
}

/** Maps an offset in the whitespace-collapsed text back to the original. */
function originalOffset(text: string, collapsedOffset: number) {
  let collapsed = 0;
  for (let index = 0; index < text.length; index++) {
    if (collapsed === collapsedOffset) return index;
    const space = /\s/.test(text[index]!);
    if (space) {
      while (index + 1 < text.length && /\s/.test(text[index + 1]!)) index++;
    }
    collapsed++;
  }
  return text.length;
}

export interface UserQuoteCandidate {
  readonly id: string;
  readonly messageId?: string | undefined;
  readonly text: string;
}

export interface UserQuoteMatch {
  readonly id: string;
  readonly text: string;
  /** Where the quoted words sit in `text`; the whole text when only the message matched. */
  readonly start: number;
  readonly end: number;
}

function matchIn(candidate: UserQuoteCandidate, words: string): UserQuoteMatch | null {
  if (!words) return null;
  const at = normalize(candidate.text).indexOf(words);
  if (at === -1) return null;
  return {
    id: candidate.id,
    text: candidate.text,
    start: originalOffset(candidate.text, at),
    end: originalOffset(candidate.text, at + words.length),
  };
}

/**
 * Finds the user's message an agent quotes. `candidates` run newest first, so the latest message
 * holding the words wins. A named message must exist; its words then only place the highlight.
 */
export function findUserQuote(
  candidates: ReadonlyArray<UserQuoteCandidate>,
  target: { readonly excerpt: string; readonly messageId: string | null },
): UserQuoteMatch | null {
  const words = needle(target.excerpt);
  const messageId = target.messageId;
  if (messageId) {
    // Pip's asks are `pip-ask:<uuid>`; the bare uuid names them too.
    const named = candidates.find(
      ({ id, messageId: own = id }) => own === messageId || own.endsWith(`:${messageId}`),
    );
    if (!named) return null;
    return (
      matchIn(named, words) ?? { id: named.id, text: named.text, start: 0, end: named.text.length }
    );
  }
  for (const candidate of candidates) {
    const match = matchIn(candidate, words);
    if (match) return match;
  }
  return null;
}
