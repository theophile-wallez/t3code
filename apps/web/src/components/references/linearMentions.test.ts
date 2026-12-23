import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { describe, expect, it } from "vite-plus/test";

import {
  rankLinearIssues,
  rankLinearProjects,
  type LinearMentionIssue,
  type LinearProject,
  type MineProject,
} from "../../../vite/linearMentionsModel";
import {
  linearIssueReference,
  linearMentionContextRecords,
  linearProjectReference,
} from "./linearMentionComposer";

const project = (name: string, updatedAt: string, statusType = "started"): LinearProject => ({
  id: `id-${name}`,
  name,
  slug: `${name.toLowerCase().replaceAll(" ", "-")}-abc123`,
  url: `https://linear.app/acme/project/${name.toLowerCase().replaceAll(" ", "-")}-abc123`,
  identifier: `P-${name}`,
  status: "In Progress",
  statusType,
  updatedAt,
});

const mine = (
  name: string,
  updatedAt: string,
  role: "lead" | "member" | null,
  openIssues = 0,
): MineProject => ({ ...project(name, updatedAt), reason: { role, openIssues } });

const issue = (key: string, title: string, updatedAt: string): LinearMentionIssue => ({
  key,
  title,
  url: `https://linear.app/acme/issue/${key}`,
  status: "In Progress",
  statusType: "started",
  project: null,
  updatedAt,
});

const names = (list: ReadonlyArray<{ readonly name: string }>) => list.map((item) => item.name);
const keys = (list: ReadonlyArray<{ readonly key: string }>) => list.map((item) => item.key);

describe("rankLinearProjects", () => {
  const projects = {
    mine: [
      mine("Docs cleanup", "2026-12-21", null, 1),
      mine("Groups", "2026-12-14", "lead", 46),
      mine("Gateway", "2026-12-20", "member"),
      mine("Grafana", "2026-12-01", "lead"),
    ],
    workspace: [
      project("Growth", "2026-12-22"),
      project("Graveyard", "2026-12-23", "completed"),
      project("Groups", "2026-12-14"),
    ],
  };

  it("lists only mine on a bare @: led first, then the rest, each newest first", () => {
    expect(names(rankLinearProjects(projects, ""))).toEqual([
      "Groups",
      "Grafana",
      "Docs cleanup",
      "Gateway",
    ]);
  });

  it("puts the workspace's matches after mine, open before finished", () => {
    expect(names(rankLinearProjects(projects, "gr"))).toEqual([
      "Groups",
      "Grafana",
      "Growth",
      "Graveyard",
    ]);
  });
});

describe("rankLinearIssues", () => {
  const myIssues = {
    assigned: [
      issue("ENG-10", "Old task", "2026-12-01"),
      issue("ENG-12", "Fresh task", "2026-12-20"),
    ],
    inMyProjects: [
      issue("ENG-12", "Fresh task", "2026-12-20"),
      issue("ENG-30", "Teammate task", "2026-12-22"),
    ],
  };

  it("lists my assigned issues, then my projects' issues, each newest first", () => {
    expect(keys(rankLinearIssues(myIssues, [], ""))).toEqual(["ENG-12", "ENG-10", "ENG-30"]);
  });

  it("matches titles and keys, mine before the workspace's search hits", () => {
    const hits = [issue("OPS-5", "Another task", "2026-12-23"), issue("ENG-10", "Old task", "")];
    expect(keys(rankLinearIssues(myIssues, hits, "task"))).toEqual([
      "ENG-12",
      "ENG-10",
      "ENG-30",
      "OPS-5",
    ]);
    expect(keys(rankLinearIssues(myIssues, [], "eng-1"))).toEqual(["ENG-12", "ENG-10"]);
    expect(keys(rankLinearIssues(myIssues, [], "task teammate"))).toEqual(["ENG-30"]);
  });

  it("puts an exact key first, even from the workspace's search", () => {
    const hits = [issue("ENG-1", "Somebody else's", "2026-11-01")];
    expect(keys(rankLinearIssues(myIssues, hits, "ENG-1"))).toEqual(["ENG-1", "ENG-12", "ENG-10"]);
  });
});

describe("linearMentionContextRecords", () => {
  it("rebuilds each chip's context from the message text, once per chip", () => {
    const projectChip = formatInlineContextReference(
      linearProjectReference({ ...project("Billing Revamp", "2026-12-14"), mine: null }),
    );
    const issueChip = formatInlineContextReference(
      linearIssueReference({
        ...issue("ENG-4242", "Invoice export", "2026-12-23"),
        tier: "assigned",
      }),
    );
    const records = linearMentionContextRecords(
      `What's left on ${projectChip} and ${issueChip}, and ${issueChip} again?`,
    );
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      kind: "linear-project",
      label: "Billing Revamp",
      payload: { name: "Billing Revamp", slug: "billing-revamp-abc123" },
    });
    expect(records[1]).toMatchObject({
      kind: "linear-issue",
      label: "ENG-4242 Invoice export",
      payload: {
        key: "ENG-4242",
        title: "Invoice export",
        url: expect.stringMatching(/\/issue\/ENG-4242$/),
      },
    });
  });

  it("rebuilds an issue chip it never saw picked, as after a reload", () => {
    const records = linearMentionContextRecords(
      "See [ENG-9 Fix the login](t3-context://v1/linear-issue/linear-issue_ENG-9)",
    );
    expect(records).toEqual([
      expect.objectContaining({
        kind: "linear-issue",
        payload: expect.objectContaining({
          key: "ENG-9",
          title: "Fix the login",
          url: expect.stringMatching(/\/issue\/ENG-9$/),
        }),
      }),
    ]);
  });

  it("adds nothing for a message without Linear chips", () => {
    expect(linearMentionContextRecords("Plain text mentioning ENG-4242")).toEqual([]);
  });
});
