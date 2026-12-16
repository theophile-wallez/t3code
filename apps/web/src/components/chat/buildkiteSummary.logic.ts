import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { isObject } from "effect/Predicate";

export function isBuildkiteSummary(app: McpAppReference | undefined) {
  return (
    app?.tool === "get_build_failure_summary" &&
    app.resourceUri.startsWith("ui://buildkite/failure-summary/")
  );
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function buildTarget(pipeline: string, value: unknown, org: string) {
  const number = typeof value === "number" ? String(value) : text(value);
  if (!/^[\w-]+$/.test(pipeline) || !/^\d{1,16}$/.test(number)) return null;
  const validOrg = /^[\w-]+$/.test(org) ? org : undefined;
  const href = validOrg
    ? `https://buildkite.com/${validOrg}/${pipeline}/builds/${number}`
    : undefined;
  return { org: validOrg, pipeline, number, href };
}

export function buildkiteInputTarget(input: unknown) {
  return isObject(input)
    ? buildTarget(text(input.pipeline_slug), input.build_number, text(input.org_slug))
    : null;
}

function parseSummary(data: unknown) {
  if (!isObject(data) || !isObject(data.build)) return null;
  const build = data.build;
  const link = /^https:\/\/buildkite\.com\/([\w-]+)\/([\w-]+)\/builds\/(\d+)\/?$/.exec(
    text(build.web_url),
  );
  const target = buildTarget(text(build.pipeline_slug), build.number, link?.[1] ?? "");
  const state = text(build.state);
  if (!target || !state) return null;
  const counts = isObject(build.job_state_counts) ? build.job_state_counts : undefined;
  const total = counts?.total;
  const failed = isObject(counts?.states) ? counts.states.failed : undefined;
  const jobs = Array.isArray(data.jobs) ? data.jobs.filter(isObject) : [];
  const job = jobs.find((job) => job.state === "failed" && job.soft_failed !== true) ?? jobs[0];
  return {
    ...target,
    href: link?.[2] === target.pipeline && link[3] === target.number ? target.href : undefined,
    state,
    failures:
      typeof total === "number" &&
      Number.isSafeInteger(total) &&
      typeof failed === "number" &&
      Number.isSafeInteger(failed) &&
      failed > 0 &&
      failed <= total
        ? { failed, total }
        : null,
    job: text(job?.name) || text(job?.step_key),
  };
}

export function readBuildkiteSummary(result: unknown) {
  if (!isObject(result) || result.isError === true) return null;
  const structured = parseSummary(result.structuredContent);
  if (structured || !Array.isArray(result.content)) return structured;
  for (const block of result.content) {
    if (!isObject(block) || block.type !== "text" || typeof block.text !== "string") continue;
    let data: unknown;
    try {
      data = JSON.parse(block.text);
    } catch {
      // Text blocks can also be notices, including a server-side truncation notice.
      continue;
    }
    const summary = parseSummary(data);
    if (summary) return summary;
  }
  return null;
}
