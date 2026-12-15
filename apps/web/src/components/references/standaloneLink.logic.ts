// Fork-only: detects user messages consisting solely of one or more links (bare URLs or
// Markdown links) and classifies each URL for standalone card rendering.
import { labelIsReference, parseReferenceLink, type ReferenceLink } from "./references.logic";

const MAX_STANDALONE_LINKS = 6;

const GITHUB_ISSUE_URL =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?(?:[?#]\S*)?$/;
const BUILDKITE_URL =
  /^https:\/\/buildkite\.com\/([\w.-]+)\/([\w.-]+)(?:\/builds\/(\d+))?(?:[/?#]\S*)?$/;
const FIGMA_URL =
  /^https:\/\/(?:www\.)?figma\.com\/(design|file|board|proto|slides|make)\/([\w-]+)(?:\/([^/?#]+))?(?:[/?#]\S*)?$/;

const FIGMA_KIND_LABEL: Readonly<Record<string, string>> = {
  design: "Design",
  file: "Design",
  board: "FigJam",
  proto: "Prototype",
  slides: "Slides",
  make: "Make",
};

interface StandaloneLinkBase {
  readonly url: string;
  readonly label: string | null;
  readonly raw: string;
}

export type StandaloneLinkItem =
  | (StandaloneLinkBase & {
      readonly kind: "slack";
      readonly channel: string;
      readonly ts: string;
      readonly threadTs: string | null;
    })
  | (StandaloneLinkBase & {
      readonly kind: "pr";
      readonly repo: string;
      readonly number: number;
    })
  | (StandaloneLinkBase & {
      readonly kind: "linear";
      readonly id: string;
    })
  | (StandaloneLinkBase & {
      readonly kind: "github-issue";
      readonly repo: string;
      readonly number: number;
    })
  | (StandaloneLinkBase & {
      readonly kind: "buildkite";
      readonly org: string;
      readonly pipeline: string;
      readonly buildNumber: number | null;
    })
  | (StandaloneLinkBase & {
      readonly kind: "figma";
      readonly fileKind: string;
      readonly fileKey: string;
      readonly title: string | null;
      readonly hasNode: boolean;
    })
  | (StandaloneLinkBase & {
      readonly kind: "generic";
      readonly host: string;
      readonly displayHost: string;
      readonly pathSummary: string;
    });

export interface ParsedStandaloneLinkLine {
  readonly url: string;
  readonly label: string | null;
  readonly raw: string;
}

function parseHttpUrl(candidate: string): URL | null {
  if (!/^https?:\/\//i.test(candidate) || /\s/.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseMarkdownLinkLine(trimmed: string): ParsedStandaloneLinkLine | null {
  if (!trimmed.startsWith("[")) return null;
  // Walk balanced brackets for `[label]` so titles like `[[ENG-123] Fix auth](https://...)` work.
  let depth = 0;
  let closeBracket = -1;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === "\\" && index + 1 < trimmed.length) {
      index += 1;
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        closeBracket = index;
        break;
      }
    }
  }
  if (closeBracket === -1 || trimmed[closeBracket + 1] !== "(" || !trimmed.endsWith(")")) {
    return null;
  }

  const label = trimmed
    .slice(1, closeBracket)
    .replace(/\\([[\]\\])/g, "$1")
    .trim();
  const inner = trimmed.slice(closeBracket + 2, -1).trim();
  if (!inner) return null;

  let url = "";
  let rest = "";
  if (inner.startsWith("<")) {
    const closeAngle = inner.indexOf(">");
    if (closeAngle === -1) return null;
    url = inner.slice(1, closeAngle).trim();
    rest = inner.slice(closeAngle + 1).trim();
  } else {
    // Allow balanced parentheses inside URLs (e.g. Wikipedia links).
    let parenDepth = 0;
    let end = inner.length;
    for (let index = 0; index < inner.length; index += 1) {
      const char = inner[index];
      if (char === "(") {
        parenDepth += 1;
      } else if (char === ")") {
        if (parenDepth === 0) return null;
        parenDepth -= 1;
      } else if (/\s/.test(char ?? "")) {
        end = index;
        break;
      }
    }
    if (parenDepth !== 0) return null;
    url = inner.slice(0, end);
    rest = inner.slice(end).trim();
  }

  // Optional markdown link title: `"title"`, `'title'`, or `(title)`.
  if (rest.length > 0) {
    const validTitle =
      (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) ||
      (rest.startsWith("'") && rest.endsWith("'") && rest.length >= 2) ||
      (rest.startsWith("(") && rest.endsWith(")") && rest.length >= 2);
    if (!validTitle) return null;
  }

  if (!parseHttpUrl(url)) return null;
  return { url, label: label || null, raw: trimmed };
}

/** Parses one trimmed line if and only if it is a single bare HTTP(S) URL or Markdown link. */
export function parseStandaloneLinkLine(line: string): ParsedStandaloneLinkLine | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("!")) return null;

  if (trimmed.startsWith("[")) {
    return parseMarkdownLinkLine(trimmed);
  }

  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    const inner = trimmed.slice(1, -1);
    if (!parseHttpUrl(inner)) return null;
    return { url: inner, label: null, raw: trimmed };
  }

  if (parseHttpUrl(trimmed)) {
    return { url: trimmed, label: null, raw: trimmed };
  }

  return null;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function classifyStandaloneLink(parsed: ParsedStandaloneLinkLine): StandaloneLinkItem {
  const { url, label, raw } = parsed;
  const reference = parseReferenceLink(url);
  if (reference) {
    if (reference.kind === "slack") {
      return {
        kind: "slack",
        channel: reference.channel,
        ts: reference.ts,
        threadTs: reference.threadTs,
        url,
        label,
        raw,
      };
    }
    if (reference.kind === "pr") {
      return {
        kind: "pr",
        repo: reference.repo,
        number: reference.number,
        url: reference.url,
        label,
        raw,
      };
    }
    return { kind: "linear", id: reference.id, url, label, raw };
  }

  const ghIssue = GITHUB_ISSUE_URL.exec(url);
  if (ghIssue) {
    return {
      kind: "github-issue",
      repo: ghIssue[1] ?? "",
      number: Number(ghIssue[2]),
      url,
      label,
      raw,
    };
  }

  const buildkite = BUILDKITE_URL.exec(url);
  if (buildkite) {
    return {
      kind: "buildkite",
      org: buildkite[1] ?? "",
      pipeline: buildkite[2] ?? "",
      buildNumber: buildkite[3] ? Number(buildkite[3]) : null,
      url,
      label,
      raw,
    };
  }

  const figma = FIGMA_URL.exec(url);
  if (figma) {
    const rawKind = (figma[1] ?? "design").toLowerCase();
    const rawSlug = figma[3];
    const title = rawSlug ? safeDecode(rawSlug).replace(/[-_]+/g, " ").trim() || null : null;
    const parsedUrl = parseHttpUrl(url);
    return {
      kind: "figma",
      fileKind: FIGMA_KIND_LABEL[rawKind] ?? "Design",
      fileKey: figma[2] ?? "",
      title,
      hasNode: parsedUrl?.searchParams.has("node-id") ?? false,
      url,
      label,
      raw,
    };
  }

  const parsedUrl = parseHttpUrl(url)!;
  const host = parsedUrl.hostname;
  const displayHost = host.replace(/^www\./i, "");
  const pathname = parsedUrl.pathname === "/" ? "" : safeDecode(parsedUrl.pathname);
  const pathSummary = `${pathname}${parsedUrl.search}${parsedUrl.hash}`;
  return {
    kind: "generic",
    host,
    displayHost,
    pathSummary,
    url,
    label,
    raw,
  };
}

/**
 * Returns classified links when a user message's non-empty lines are exclusively standalone links
 * (up to `MAX_STANDALONE_LINKS`); returns `null` whenever any surrounding prose or unsupported
 * content is present so normal message bubbles remain untouched.
 */
export function parseStandaloneLinks(text: string): ReadonlyArray<StandaloneLinkItem> | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0 || lines.length > MAX_STANDALONE_LINKS) return null;

  const items: Array<StandaloneLinkItem> = [];
  for (const line of lines) {
    const parsed = parseStandaloneLinkLine(line);
    if (!parsed) return null;
    items.push(classifyStandaloneLink(parsed));
  }
  return items;
}

/** Returns the Markdown label only when it adds real human text beyond the raw URL or key. */
export function customStandaloneLabel(item: StandaloneLinkItem): string | null {
  const text = item.label?.trim() ?? "";
  if (!text || text === item.url || /^https?:\/\//i.test(text)) return null;
  if (item.kind === "slack" || item.kind === "pr" || item.kind === "linear") {
    const reference: ReferenceLink =
      item.kind === "slack"
        ? {
            kind: "slack",
            channel: item.channel,
            ts: item.ts,
            threadTs: item.threadTs,
            url: item.url,
          }
        : item.kind === "pr"
          ? { kind: "pr", repo: item.repo, number: item.number, url: item.url }
          : { kind: "linear", id: item.id, url: item.url };
    if (labelIsReference(text, reference)) return null;
  }
  if (item.kind === "github-issue") {
    const issuePattern = new RegExp(
      `^(?:issue\\s*)?(?:${item.repo.replace(/[.]/g, "\\.")})?#${item.number}$`,
      "i",
    );
    if (issuePattern.test(text)) return null;
  }
  return text;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Shortens verbose Slack gateway timestamps (`2026-12-14 14:22:00 CET`) to a crisp card badge. */
export function formatCompactSlackTime(time: string | null | undefined): string | null {
  const trimmed = time?.trim() ?? "";
  if (!trimmed) return null;
  const ymd = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?/.exec(trimmed);
  if (ymd) {
    const monthIndex = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    const month = MONTHS[monthIndex];
    const hhmm = ymd[4];
    if (month && day >= 1 && day <= 31) {
      return hhmm ? `${month} ${day}, ${hhmm}` : `${month} ${day}`;
    }
  }
  if (trimmed.length <= 18) return trimmed;
  return trimmed.slice(0, 18).trimEnd();
}
