// Fork-only: improvement ideas from Pip's session review, one JSON object per line in
// `<dot folder>/insights/ideas.jsonl`. The review writes pending ideas; Pip's chat decides them.
// Pure, so the dev server and the app share it.

export type DotIdeaStatus = "pending" | "accepted" | "declined";
export type DotIdeaEffort = "S" | "M" | "L";
export type DotIdeaKind = "repetition" | "automation" | "rule" | "tooling";

export interface DotIdea {
  readonly id: string;
  readonly createdAt: string;
  readonly title: string;
  /** Markdown: the pattern and its evidence, with links to the threads. */
  readonly why: string;
  readonly proposal: string;
  readonly effort: DotIdeaEffort;
  readonly kind: DotIdeaKind;
  readonly status: DotIdeaStatus;
  readonly decidedAt: string | null;
  readonly note: string | null;
}

export const DOT_IDEA_NOTE_MAX_CHARS = 2_000;
const EFFORTS: Record<string, true> = { S: true, M: true, L: true };
const KINDS: Record<string, true> = {
  repetition: true,
  automation: true,
  rule: true,
  tooling: true,
};
const STATUSES: Record<string, true> = { pending: true, accepted: true, declined: true };

const text = (value: unknown) => (typeof value === "string" ? value : "");
const nullableText = (value: unknown) => (typeof value === "string" && value ? value : null);

function parseDotIdea(value: unknown): DotIdea | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id).trim();
  const title = text(raw.title).trim();
  if (!id || !title) return null;
  return {
    id,
    createdAt: text(raw.createdAt),
    title,
    why: text(raw.why),
    proposal: text(raw.proposal),
    effort: (Object.hasOwn(EFFORTS, text(raw.effort)) ? raw.effort : "M") as DotIdeaEffort,
    kind: (Object.hasOwn(KINDS, text(raw.kind)) ? raw.kind : "tooling") as DotIdeaKind,
    status: (Object.hasOwn(STATUSES, text(raw.status)) ? raw.status : "pending") as DotIdeaStatus,
    decidedAt: nullableText(raw.decidedAt),
    note: nullableText(raw.note),
  };
}

/** Every idea in the file, in file order. Lines that are not ideas are skipped, not fatal. */
export function parseDotIdeas(raw: string): ReadonlyArray<DotIdea> {
  const ideas: DotIdea[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const idea = parseDotIdea(JSON.parse(line));
      if (idea) ideas.push(idea);
    } catch {
      // A half-written or hand-edited line: leave it to the review to fix.
    }
  }
  return ideas;
}

/** An error the dev server answers with as is, under the HTTP status it carries. */
export function dotIdeaError(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

/** The HTTP status a `dotIdeaError` carries, or `fallback` for any other failure. */
export function dotIdeaErrorStatus(error: unknown, fallback: number) {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : fallback;
}

/**
 * The file with one idea decided. Other lines stay byte for byte, unparsable ones included, so a
 * decision never rewrites what the review wrote. Only a pending idea can be decided.
 */
export function decideDotIdea(
  raw: string,
  input: { readonly id: unknown; readonly status: unknown; readonly note: unknown },
  now: number,
): { readonly raw: string; readonly idea: DotIdea } {
  const id = text(input.id).trim();
  const status = text(input.status);
  if (!id) throw dotIdeaError("An idea id is required", 400);
  if (status !== "accepted" && status !== "declined") {
    throw dotIdeaError("Decide with accepted or declined", 400);
  }
  if (input.note !== undefined && input.note !== null && typeof input.note !== "string") {
    throw dotIdeaError("The note must be text", 400);
  }
  const note = text(input.note).trim();
  if (note.length > DOT_IDEA_NOTE_MAX_CHARS) throw dotIdeaError("The note is too long", 400);

  let decided: DotIdea | null = null;
  const lines = raw.split("\n").map((line) => {
    if (!line.trim() || decided) return line;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return line;
    }
    const idea = parseDotIdea(value);
    if (idea?.id !== id) return line;
    if (idea.status !== "pending") {
      throw dotIdeaError(`This idea was already ${idea.status}`, 409);
    }
    decided = {
      ...idea,
      status,
      decidedAt: new Date(now).toISOString(),
      note: note || null,
    };
    return JSON.stringify({ ...(value as object), ...decided });
  });
  if (!decided) throw dotIdeaError("No such idea", 404);
  return { raw: lines.join("\n"), idea: decided };
}
