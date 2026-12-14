import { describe, expect, it } from "vite-plus/test";

import {
  customStandaloneLabel,
  formatCompactSlackTime,
  parseStandaloneLinkLine,
  parseStandaloneLinks,
} from "./standaloneLink.logic";

describe("parseStandaloneLinkLine", () => {
  it("parses bare URLs and angle-bracket autolinks", () => {
    expect(
      parseStandaloneLinkLine(
        "  https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050  ",
      ),
    ).toEqual({
      url: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050",
      label: null,
      raw: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050",
    });

    expect(parseStandaloneLinkLine("<https://github.com/acme/app/pull/42>")).toEqual({
      url: "https://github.com/acme/app/pull/42",
      label: null,
      raw: "<https://github.com/acme/app/pull/42>",
    });
  });

  it("parses single Markdown links including nested brackets, balanced parens, and optional titles", () => {
    expect(
      parseStandaloneLinkLine("[[ENG-42] Fix auth flow](https://github.com/acme/app/pull/42)"),
    ).toEqual({
      url: "https://github.com/acme/app/pull/42",
      label: "[ENG-42] Fix auth flow",
      raw: "[[ENG-42] Fix auth flow](https://github.com/acme/app/pull/42)",
    });

    expect(
      parseStandaloneLinkLine(
        '[Wiki](https://en.wikipedia.org/wiki/Graph_(discrete_mathematics) "Graph")',
      ),
    ).toEqual({
      url: "https://en.wikipedia.org/wiki/Graph_(discrete_mathematics)",
      label: "Wiki",
      raw: '[Wiki](https://en.wikipedia.org/wiki/Graph_(discrete_mathematics) "Graph")',
    });

    expect(parseStandaloneLinkLine("[Docs](<https://example.com/docs/intro>)")).toEqual({
      url: "https://example.com/docs/intro",
      label: "Docs",
      raw: "[Docs](<https://example.com/docs/intro>)",
    });
  });

  it("rejects images, non-http schemes, inline code, and prose", () => {
    expect(parseStandaloneLinkLine("![screenshot](https://example.com/a.png)")).toBeNull();
    expect(parseStandaloneLinkLine("[file.ts](file:///workspace/file.ts)")).toBeNull();
    expect(parseStandaloneLinkLine("[ref](t3-context:ctx-1)")).toBeNull();
    expect(parseStandaloneLinkLine("`https://example.com`")).toBeNull();
    expect(parseStandaloneLinkLine("please check https://example.com")).toBeNull();
    expect(parseStandaloneLinkLine("https://example.com please check")).toBeNull();
    expect(parseStandaloneLinkLine("[A](https://a.com) [B](https://b.com)")).toBeNull();
    expect(parseStandaloneLinkLine("ENG-123")).toBeNull();
  });
});

describe("parseStandaloneLinks", () => {
  it("classifies Slack, GitHub PR, Linear, GitHub Issue, Buildkite, Figma, and generic links", () => {
    const slack = parseStandaloneLinks(
      "\n  https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050 \n",
    );
    expect(slack).toEqual([
      {
        kind: "slack",
        channel: "C0123ABCD",
        ts: "1700000000.000100",
        threadTs: "1700000000.000050",
        url: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050",
        label: null,
        raw: "https://acme.slack.com/archives/C0123ABCD/p1700000000000100?thread_ts=1700000000.000050",
      },
    ]);

    const pr = parseStandaloneLinks("[#42](https://github.com/acme/app/pull/42)");
    expect(pr?.[0]).toMatchObject({ kind: "pr", repo: "acme/app", number: 42, label: "#42" });

    const linear = parseStandaloneLinks("https://linear.app/acme/issue/ENG-4215/fix-tokens");
    expect(linear?.[0]).toMatchObject({ kind: "linear", id: "ENG-4215" });

    const issue = parseStandaloneLinks("https://github.com/acme/app/issues/99");
    expect(issue?.[0]).toMatchObject({ kind: "github-issue", repo: "acme/app", number: 99 });

    const bk = parseStandaloneLinks("https://buildkite.com/acme/web-ci/builds/8123#job-1");
    expect(bk?.[0]).toMatchObject({
      kind: "buildkite",
      org: "acme",
      pipeline: "web-ci",
      buildNumber: 8123,
    });

    const figma = parseStandaloneLinks(
      "https://www.figma.com/design/abc123XYZ/Checkout-Flow-v2?node-id=12-34",
    );
    expect(figma?.[0]).toMatchObject({
      kind: "figma",
      fileKind: "Design",
      fileKey: "abc123XYZ",
      title: "Checkout Flow v2",
      hasNode: true,
    });

    const generic = parseStandaloneLinks("https://www.example.com/docs/getting-started?tab=api");
    expect(generic?.[0]).toMatchObject({
      kind: "generic",
      host: "www.example.com",
      displayHost: "example.com",
      pathSummary: "/docs/getting-started?tab=api",
    });
  });

  it("supports multi-line link-only messages up to 6 links and falls back for prose or >6 links", () => {
    const two = parseStandaloneLinks(
      "https://github.com/acme/app/pull/42\n\n[ENG-12](https://linear.app/acme/issue/ENG-12)",
    );
    expect(two?.map((item) => item.kind)).toEqual(["pr", "linear"]);

    expect(
      parseStandaloneLinks("https://github.com/acme/app/pull/42\nplease review this"),
    ).toBeNull();
    expect(parseStandaloneLinks("```\nhttps://example.com\n```")).toBeNull();
    expect(parseStandaloneLinks("   \n  ")).toBeNull();

    const seven = Array.from({ length: 7 }, (_, i) => `https://example.com/${i}`).join("\n");
    expect(parseStandaloneLinks(seven)).toBeNull();
  });
});

describe("customStandaloneLabel and formatCompactSlackTime", () => {
  it("keeps meaningful custom labels and drops redundant URL/reference labels", () => {
    const barePr = parseStandaloneLinks("[#42](https://github.com/acme/app/pull/42)")![0]!;
    expect(customStandaloneLabel(barePr)).toBeNull();

    const namedPr = parseStandaloneLinks(
      "[Fix flaky auth tests](https://github.com/acme/app/pull/42)",
    )![0]!;
    expect(customStandaloneLabel(namedPr)).toBe("Fix flaky auth tests");

    const bareLinear = parseStandaloneLinks("[ENG-12](https://linear.app/acme/issue/ENG-12)")![0]!;
    expect(customStandaloneLabel(bareLinear)).toBeNull();

    const urlLabel = parseStandaloneLinks(
      "[https://example.com/docs](https://example.com/docs)",
    )![0]!;
    expect(customStandaloneLabel(urlLabel)).toBeNull();
  });

  it("formats gateway timestamps compactly", () => {
    expect(formatCompactSlackTime("2026-12-14 14:22:00 CET")).toBe("Dec 14, 14:22");
    expect(formatCompactSlackTime("2026-01-05T09:05:12Z")).toBe("Jan 5, 09:05");
    expect(formatCompactSlackTime("14:22")).toBe("14:22");
    expect(formatCompactSlackTime("")).toBeNull();
    expect(formatCompactSlackTime(null)).toBeNull();
  });
});
