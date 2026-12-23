// Fork-only: what Pip receives when I accept one of its improvement ideas. The idea rides in the
// message's `t3_context` envelope, like reactions do, and the message itself starts the work.
import type { OrchestrationMessageContext } from "@t3tools/contracts";
import { ensureInlineContextReferences } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import type { DotIdea } from "../../../vite/dotIdeasModel";

const PIP_IDEA_CONTEXT_KIND = "pip-idea";

/** My acceptance as Pip's chat message: a short line, my note, and the idea as a context chip. */
export function acceptedIdeaMessage(
  idea: DotIdea,
  note: string,
): { readonly text: string; readonly context: OrchestrationMessageContext } {
  const contextId = toKindScopedComposerContextId(PIP_IDEA_CONTEXT_KIND, idea.id);
  const label = sanitizeComposerContextLabel(`Idea: ${idea.title}`, PIP_IDEA_CONTEXT_KIND);
  const trimmed = note.trim();
  const text = ensureInlineContextReferences(
    trimmed ? `Go for this idea. ${trimmed}` : "Go for this idea.",
    [{ kind: PIP_IDEA_CONTEXT_KIND, contextId, label }],
  );
  return {
    text,
    context: {
      version: 1,
      records: [
        {
          version: 1,
          kind: PIP_IDEA_CONTEXT_KIND,
          contextId,
          label,
          payload: {
            note: "I accepted this improvement idea from your session review; it is already marked accepted in your ideas file. Start the work now, under my usual rules, and tell me when it ships. `userNote` is what I added when accepting; it overrides the proposal where they differ.",
            idea: {
              id: idea.id,
              title: idea.title,
              why: idea.why,
              proposal: idea.proposal,
              effort: idea.effort,
              kind: idea.kind,
              createdAt: idea.createdAt,
            },
            userNote: trimmed || null,
          },
        },
      ],
    },
  };
}
