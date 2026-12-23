import { describe, expect, it } from "vite-plus/test";

import {
  decideDotIdea,
  dotIdeaErrorStatus,
  parseDotIdeas,
  type DotIdea,
} from "../../../vite/dotIdeasModel";
import type { DotChatItem } from "./dot.logic";
import { withIdeas } from "./dotDrafts.logic";

const line = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    createdAt: "2026-12-23T10:00:00.000Z",
    title: `Idea ${id}`,
    why: "Because.",
    proposal: "Do it.",
    effort: "S",
    kind: "rule",
    status: "pending",
    ...extra,
  });

const idea = (id: string, createdAt: number, status: DotIdea["status"] = "pending"): DotIdea =>
  parseDotIdeas(line(id, { createdAt: new Date(createdAt).toISOString(), status }))[0]!;

describe("deciding an idea", () => {
  it("rewrites only its own line, keeping the review's other lines and extra fields", () => {
    const raw = [line("a"), "{half-written", line("b", { evidence: ["t1"] }), ""].join("\n");
    const { raw: next, idea: decided } = decideDotIdea(
      raw,
      { id: "b", status: "declined", note: "  not worth it  " },
      Date.parse("2026-12-23T12:00:00.000Z"),
    );
    const lines = next.split("\n");
    expect(lines[0]).toBe(line("a"));
    expect(lines[1]).toBe("{half-written");
    expect(lines[3]).toBe("");
    expect(JSON.parse(lines[2]!)).toMatchObject({
      id: "b",
      evidence: ["t1"],
      status: "declined",
      note: "not worth it",
      decidedAt: "2026-12-23T12:00:00.000Z",
    });
    expect(decided.status).toBe("declined");
    expect(parseDotIdeas(next).map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("refuses a second decision, an unknown id and a status other than accept or decline", () => {
    const decided = line("a", { status: "accepted" });
    const status = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return dotIdeaErrorStatus(error, -1);
      }
      return 0;
    };
    expect(
      status(() => decideDotIdea(decided, { id: "a", status: "declined", note: null }, 0)),
    ).toBe(409);
    expect(
      status(() => decideDotIdea(line("a"), { id: "z", status: "accepted", note: null }, 0)),
    ).toBe(404);
    expect(
      status(() => decideDotIdea(line("a"), { id: "a", status: "pending", note: null }, 0)),
    ).toBe(400);
  });
});

describe("ideas in the chat", () => {
  const dotSays = (id: string, at: number): DotChatItem => ({
    kind: "dot",
    id,
    at,
    level: "fyi",
    bubbles: [id],
    more: null,
    source: null,
    session: null,
    response: null,
  });

  it("places one card per idea by when the review wrote it, never under the typing dots", () => {
    const items: Array<DotChatItem> = [
      dotSays("morning", 1_000_000),
      dotSays("later", 3_000_000),
      { kind: "typing", id: "typing", at: 2_000_000, since: 2_000_000 },
    ];
    const timeline = withIdeas(items, [
      idea("late", 5_000_000, "accepted"),
      idea("mid", 2_000_000),
    ]);
    expect(timeline.map((item) => item.id)).toEqual([
      "morning",
      "idea:mid",
      "later",
      "idea:late",
      "typing",
    ]);
  });

  it("leaves out ideas older than the loaded history", () => {
    const items: Array<DotChatItem> = [dotSays("latest", 2_000_000)];
    const timeline = withIdeas(items, [idea("old", 100_000), idea("new", 1_950_000)], {
      oldestLoadedAt: 1_900_000,
    });
    expect(timeline.map((item) => item.id)).toEqual(["idea:new", "latest"]);
  });
});
