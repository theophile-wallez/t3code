// Fork-only: which links and words name a GitHub pull request, a Linear issue or a Slack message.

// Links worth a chip. A PR link to a comment or file keeps its own label.
const PULL_REQUEST_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?(?:[?#]\S*)?$/;
const PR_PREVIEW_HASH = /#(?:dot-preview|preview)$/i;

/** Whether a PR URL carries the opt-in `#dot-preview` (or `#preview`) showcase hash. */
export function hasPullRequestPreviewHash(url: string): boolean {
  return PR_PREVIEW_HASH.test(url.trim());
}

/** Strips the synthetic `#dot-preview` / `#preview` opt-in hash before opening GitHub or displaying. */
export function stripPullRequestPreviewHash(url: string): string {
  return url.replace(PR_PREVIEW_HASH, "");
}
const LINEAR_URL =
  /^https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]{1,9}-\d{1,6})(?:[/?#]\S*)?$/;
const SLACK_MESSAGE_URL =
  /^https:\/\/[\w.-]+\.slack\.com\/archives\/([CDG][A-Z0-9]{6,})\/p(\d{10})(\d{6})(?:\?(\S*))?$/;
const LINEAR_KEY = /(?<![\w/#.-])([A-Z][A-Z0-9]{1,9}-\d{1,6})(?![\w-]|\.\d)/g;

export type ReferenceLink =
  | { readonly kind: "pr"; readonly repo: string; readonly number: number; readonly url: string }
  | { readonly kind: "linear"; readonly id: string; readonly url: string }
  | {
      readonly kind: "slack";
      readonly channel: string;
      readonly ts: string;
      readonly threadTs: string | null;
      readonly url: string;
    };

export function parseReferenceLink(url: string): ReferenceLink | null {
  const pull = PULL_REQUEST_URL.exec(url);
  if (pull) {
    return {
      kind: "pr",
      repo: pull[1] ?? "",
      number: Number(pull[2]),
      url: stripPullRequestPreviewHash(url),
    };
  }
  const issue = LINEAR_URL.exec(url);
  if (issue) return { kind: "linear", id: issue[1] ?? "", url };
  const slack = SLACK_MESSAGE_URL.exec(url);
  if (slack) {
    const threadTs = new URLSearchParams(slack[4] ?? "").get("thread_ts");
    return {
      kind: "slack",
      channel: slack[1] ?? "",
      ts: `${slack[2]}.${slack[3]}`,
      threadTs: threadTs && /^\d{10}\.\d{6}$/.test(threadTs) ? threadTs : null,
      url,
    };
  }
  return null;
}

/** Whether a link's own text says nothing more than the chip would: its URL, `#12`, `ENG-4`. */
export function labelIsReference(label: string, reference: ReferenceLink) {
  const text = label.trim();
  if (text === "" || text === reference.url || /^https?:\/\//.test(text)) return true;
  if (reference.kind === "linear") return text === reference.id;
  if (reference.kind === "slack") return false;
  return new RegExp(
    `^(?:PR\\s*)?(?:${reference.repo.replace(/[.]/g, "\\.")})?#${reference.number}$`,
    "i",
  ).test(text);
}

/** Linear keys in plain text, such as `ENG-123`. Whether each is a real issue is Linear's to say. */
export function linearKeyMatches(text: string) {
  return Array.from(text.matchAll(LINEAR_KEY), (match) => ({
    index: match.index,
    id: match[1] ?? "",
  })).filter(({ id }) => !NOT_ISSUE_PREFIXES.has(id.slice(0, id.indexOf("-"))));
}

// Look like issue keys, never are; skipping them saves a Linear read each.
const NOT_ISSUE_PREFIXES = new Set([
  "UTF",
  "SHA",
  "ISO",
  "GPT",
  "CVE",
  "RFC",
  "AES",
  "RSA",
  "TLS",
  "SSL",
  "HTTP",
  "ES",
  "MP",
  "IPV",
]);

/** Distinct GitHub PRs a message links to, in order, for its one-line roll-up. */
export function pullRequestsIn(text: string) {
  const seen = new Map<string, { repo: string; number: number; url: string }>();
  for (const match of text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)) {
    const repo = match[1] ?? "";
    const number = Number(match[2]);
    const key = `${repo}#${number}`.toLowerCase();
    if (!seen.has(key)) seen.set(key, { repo, number, url: match[0] });
  }
  return [...seen.values()];
}
