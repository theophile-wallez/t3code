import { describe, expect, it } from "vite-plus/test";

import {
  findUserQuote,
  leadingUserReply,
  parseUserQuoteHref,
  userQuotesToPlainText,
} from "./userQuotes.ts";

const candidates = [
  { id: "item-2", messageId: "pip-ask:bbb", text: "also why is admin\nso slow  this morning" },
  { id: "item-1", messageId: "pip-ask:aaa", text: "Why is admin so slow? Rebase the stack too" },
];

describe("findUserQuote", () => {
  it("takes the newest message holding the words, ignoring case, spacing and quote marks", () => {
    const match = findUserQuote(candidates, { excerpt: "“Admin so slow …”", messageId: null });
    expect(match?.id).toBe("item-2");
    expect(match?.text.slice(match.start, match.end)).toBe("admin\nso slow");
  });

  it("uses a named message, by full or bare id, and needs it to exist", () => {
    const named = findUserQuote(candidates, { excerpt: "admin so slow", messageId: "aaa" });
    expect(named?.id).toBe("item-1");
    expect(named?.text.slice(named.start, named.end)).toBe("admin so slow");
    const whole = findUserQuote(candidates, { excerpt: "not there", messageId: "pip-ask:aaa" });
    expect(whole).toMatchObject({ id: "item-1", start: 0, end: candidates[1]!.text.length });
    expect(findUserQuote(candidates, { excerpt: "admin", messageId: "zzz" })).toBeNull();
  });

  it("finds nothing for words I never wrote or an empty excerpt", () => {
    expect(findUserQuote(candidates, { excerpt: "deploy to prod", messageId: null })).toBeNull();
    expect(findUserQuote(candidates, { excerpt: "“…”", messageId: null })).toBeNull();
  });
});

describe("reply and quote links", () => {
  it("reads both link forms and nothing else", () => {
    expect(parseUserQuoteHref("t3-quote:")).toEqual({ kind: "quote", messageId: null });
    expect(parseUserQuoteHref("t3-reply:pip-ask%3Aaaa")).toEqual({
      kind: "reply",
      messageId: "pip-ask:aaa",
    });
    expect(parseUserQuoteHref("t3-citation://v1/x")).toBeNull();
  });

  it("splits a reply link off the start of a paragraph only", () => {
    expect(leadingUserReply("[why is admin](t3-reply:) Cold compile.")).toEqual({
      excerpt: "why is admin",
      messageId: null,
      rest: "Cold compile.",
    });
    expect(leadingUserReply("Cold, see [why is admin](t3-reply:)")).toBeNull();
  });

  it("reads as plain text: replies vanish, quotes keep their words", () => {
    expect(
      userQuotesToPlainText("[why is admin](t3-reply:) Cold. On [slow](t3-quote:): fixed."),
    ).toBe("Cold. On “slow”: fixed.");
  });
});
