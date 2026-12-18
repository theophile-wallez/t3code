import type {
  OrchestrationV2UserInputQuestion,
  UserInputAttachmentAnswerPayload,
} from "@t3tools/contracts";
import { composerContextProviderTextForDisplay } from "./composerContextReferences.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

type AnsweredQuestion = Pick<OrchestrationV2UserInputQuestion, "id" | "options">;

export function getQuestionAnswerText(
  value: unknown,
  question?: Pick<AnsweredQuestion, "options">,
): string {
  if (typeof value === "string") {
    // Options with an explicit value were submitted as that value, not their label.
    const option = question?.options.find((candidate) => candidate.value === value);
    // Answers holding context chips are stored in provider form.
    return option ? option.label : composerContextProviderTextForDisplay(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => getQuestionAnswerText(entry, question))
      .filter(Boolean)
      .join(", ");
  }
  const nested = record(value);
  return nested ? getQuestionAnswerText(nested.answers, question) : "";
}

const ATTACHMENT_PATH_SUFFIX =
  /^("(?:[^"\\]|\\.)*")(?: \(text extracted to: "(?:[^"\\]|\\.)*"\))?$/;

// Stored files are named by the server-made attachment id, so typed text that only names the file is kept.
function isStoredAttachmentPath(quoted: string, attachmentId: string): boolean {
  let fileName: string | undefined;
  try {
    fileName = String(JSON.parse(quoted)).split(/[\\/]/).at(-1);
  } catch {
    return false;
  }
  return fileName === attachmentId || fileName?.startsWith(`${attachmentId}.`) === true;
}

type AnswerAttachment = UserInputAttachmentAnswerPayload["attachmentsByQuestionId"][string][number];

function isAttachmentPathBlock(text: string, attachments: readonly AnswerAttachment[]): boolean {
  const lines = text.split("\n");
  return (
    lines.length === attachments.length &&
    lines.every((line, index) => {
      const attachment = attachments[index];
      if (!attachment) return false;
      const prefix = `Attached ${attachment.type} ${JSON.stringify(attachment.name)}: `;
      if (!line.startsWith(prefix)) return false;
      const path = ATTACHMENT_PATH_SUFFIX.exec(line.slice(prefix.length))?.[1];
      return path !== undefined && isStoredAttachmentPath(path, attachment.id);
    })
  );
}

// Mirrors appendUserInputAttachmentPaths in apps/server/src/provider/userInputAttachments.ts.
function stripAttachmentPathLines(
  value: unknown,
  attachments: readonly AnswerAttachment[] | undefined,
): unknown {
  if (!attachments || attachments.length === 0) return value;
  if (typeof value === "string") {
    if (isAttachmentPathBlock(value, attachments)) return "";
    const lines = value.split("\n");
    const start = lines.length - attachments.length;
    return start >= 2 &&
      lines[start - 1] === "" &&
      isAttachmentPathBlock(lines.slice(start).join("\n"), attachments)
      ? lines.slice(0, start - 1).join("\n")
      : value;
  }
  if (!Array.isArray(value)) return value;
  const last = value.at(-1);
  if (typeof last !== "string" || !isAttachmentPathBlock(last, attachments)) return value;
  return value.length === 1 ? "" : value.slice(0, -1);
}

/** Each answered question as an answered question card shows it. */
export function questionAnswerEntries(
  answer: UserInputAttachmentAnswerPayload,
  questions: readonly OrchestrationV2UserInputQuestion[] | undefined,
) {
  const ids = new Set([
    ...Object.keys(answer.questionTextById ?? {}),
    ...Object.keys(answer.answers),
    ...Object.keys(answer.attachmentsByQuestionId),
  ]);
  return Array.from(ids, (id) => {
    const question = questions?.find((candidate) => candidate.id === id);
    const value = stripAttachmentPathLines(answer.answers[id], answer.attachmentsByQuestionId[id]);
    return {
      id,
      question: answer.questionTextById?.[id] || question?.question,
      text: getQuestionAnswerText(value, question),
      // Shown as translated copy, not as the answer's own text.
      noneSelected: Boolean(
        question?.multiSelect && !question.required && Array.isArray(value) && value.length === 0,
      ),
      attachments: answer.attachmentsByQuestionId[id] ?? [],
    };
  });
}

type DisplayableQuestion = Pick<
  OrchestrationV2UserInputQuestion,
  "header" | "question" | "options"
>;

const PREVIEW_MARKER = /\n\n--- (\d+)\. ([^\n]+?) preview ---\n/g;
const OPTION_LINE = /^(\d+)\. ([\s\S]+?)(?: — ([\s\S]+))?$/;
const BRACKET_HEADER = /^\[([^\]\n]{1,80})\] (?=\S)/;
const GENERIC_HEADER = "Question";

/**
 * The question text without the option previews a Pi `ask_user_question` select folds into its
 * title (`--- 1. Label preview ---` blocks). Leaves any other text as it is.
 */
export function questionTextForDisplay(text: string): string {
  PREVIEW_MARKER.lastIndex = 0;
  const first = PREVIEW_MARKER.exec(text);
  PREVIEW_MARKER.lastIndex = 0;
  return first ? text.slice(0, first.index).trimEnd() : text;
}

/**
 * A Pi `ask_user_question` select the adapter could not rebuild arrives flattened: `N. label —
 * description` options, a `[Header] ` prefix and previews in the question. Splits them back out;
 * option values stay, so answers reach the agent unchanged. Other questions return as they are.
 */
export function userInputQuestionForDisplay<Question extends DisplayableQuestion>(
  question: Question,
): Question {
  const flattenedOptions =
    question.options.length > 0 &&
    question.options.every(
      (option, index) =>
        option.value !== undefined &&
        option.value === option.label &&
        option.description === option.label &&
        option.label.startsWith(`${index + 1}. `),
    );
  const options = flattenedOptions
    ? question.options.map((option) => {
        const match = OPTION_LINE.exec(option.label);
        const label = match?.[2]?.trim() || option.label;
        const description = match?.[3]?.trim() || label;
        return { ...option, label, description };
      })
    : question.options;

  let text = question.question;
  let header = question.header;
  const bracket = header === GENERIC_HEADER ? BRACKET_HEADER.exec(text) : null;
  if (bracket) {
    header = bracket[1]!.trim();
    text = text.slice(bracket[0].length);
  }

  const markers = Array.from(text.matchAll(PREVIEW_MARKER));
  const previews = new Map<number, string>();
  const markersMatchOptions = markers.every((marker) => {
    const index = Number(marker[1]) - 1;
    return options[index]?.label === marker[2]?.trim() && !previews.has(index)
      ? (previews.set(index, ""), true)
      : false;
  });
  if (markers.length > 0 && markersMatchOptions) {
    markers.forEach((marker, position) => {
      const start = marker.index + marker[0].length;
      const end = markers[position + 1]?.index ?? text.length;
      previews.set(Number(marker[1]) - 1, text.slice(start, end).trim());
    });
    text = text.slice(0, markers[0]!.index).trimEnd();
  } else {
    previews.clear();
  }

  if (!flattenedOptions && !bracket && previews.size === 0) return question;
  return {
    ...question,
    header,
    question: text,
    options: options.map((option, index) => {
      const preview = previews.get(index);
      return preview && option.preview === undefined ? { ...option, preview } : option;
    }),
  };
}
