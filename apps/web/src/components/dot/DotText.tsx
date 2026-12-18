import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import { formatProviderSkillDisplayName, matchInlineSkills } from "@t3tools/shared/inlineSkills";
import { createContext, useContext, type ReactNode } from "react";
import ChatMarkdown from "../ChatMarkdown";
import { SkillChipIcon } from "../chat/SkillInlineText";
import { useReferenceThread } from "../references/ReferenceCards";
import { notificationMarkdown, notificationText } from "./dot.logic";

export const DotRepoContext = createContext<string | null>(null);
export const DotSkillsContext = createContext<ReadonlyArray<ProviderMentionSkill>>([]);

/** Only notifications and reply previews. A quote is already a button, so it cannot host links. */
export function DotText({ text, compact }: { text: string; compact?: boolean }) {
  const thread = useReferenceThread();
  const skills = useContext(DotSkillsContext);
  if (!compact) {
    return (
      <ChatMarkdown
        text={notificationMarkdown(text)}
        cwd={undefined}
        threadRef={thread ?? undefined}
        skills={skills}
        parseRawHtml={false}
      />
    );
  }
  const summary = notificationText(text);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, skill } of matchInlineSkills(summary, skills)) {
    nodes.push(summary.slice(cursor, start));
    nodes.push(
      <span
        key={start}
        data-skill-chip=""
        data-chip-tone="compact"
        className="inline-flex max-w-full items-center gap-[0.2em] align-baseline font-medium text-foreground [&_svg]:block [&_svg]:size-[1em] [&_svg]:shrink-0"
      >
        <SkillChipIcon />
        <span className="truncate">{formatProviderSkillDisplayName(skill)}</span>
      </span>,
    );
    cursor = end;
  }
  return (
    <>
      {nodes}
      {summary.slice(cursor)}
    </>
  );
}
