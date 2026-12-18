import { describe, expect, it } from "vite-plus/test";

import {
  getQuestionAnswerText,
  userInputQuestionForDisplay,
} from "@t3tools/shared/questionAnswers";

import { getQuestionAnswerHistory, getQuestionTextPreview } from "./userInput.js";

// agy's ask_question submits 1-based option values that differ from the labels shown.
const numberedQuestion = {
  id: "q1",
  header: "Question 1",
  question: "What should happen next?",
  options: [
    { label: "Add focused tests", description: "Add focused tests", value: "1" },
    { label: "Refactor the module", description: "Refactor the module", value: "2" },
  ],
};

describe("answers to questions whose option values differ from their labels", () => {
  it("shows the picked option labels, not the submitted values", () => {
    expect(getQuestionAnswerText("1", numberedQuestion)).toBe("Add focused tests");
    expect(getQuestionAnswerText(["1", "2"], numberedQuestion)).toBe(
      "Add focused tests, Refactor the module",
    );
    expect(
      getQuestionAnswerHistory(
        {
          requestId: "request-1",
          answers: { q1: "1" },
          attachmentsByQuestionId: {},
          questionTextById: { q1: "What should happen next?" },
        },
        [numberedQuestion],
      ).preview,
    ).toBe("Add focused tests");
  });
});

describe("answers with attached files", () => {
  const img = {
    type: "image" as const,
    id: "a",
    name: "screen.png",
    mimeType: "image/png",
    sizeBytes: 1,
  };
  const doc = {
    type: "file" as const,
    id: "b",
    name: 'spec "1".pdf',
    mimeType: "application/pdf",
    sizeBytes: 1,
  };
  const imgLine = 'Attached image "screen.png": "/srv/a.png"';
  const docLine =
    'Attached file "spec \\"1\\".pdf": "/srv/b.pdf" (text extracted to: "/srv/b.pdf.txt")';
  const text = (answer: unknown, attachments: ReadonlyArray<typeof img | typeof doc>) =>
    getQuestionAnswerHistory(
      { requestId: "r", answers: { q1: answer }, attachmentsByQuestionId: { q1: attachments } },
      [numberedQuestion],
    ).entries[0]?.text;

  it("hides the file paths the server appended for the provider", () => {
    expect(text(`My note\n\n${imgLine}\n${docLine}`, [img, doc])).toBe("My note");
    expect(text(["1", `${imgLine}\n${docLine}`], [img, doc])).toBe("Add focused tests");
    expect(text(imgLine, [img])).toBe("");
  });

  it("keeps text the user typed that only looks like a path line", () => {
    expect(text(imgLine, [])).toBe(imgLine);
    // Answers by message carry no appended paths, so a typed line naming the attachment stays.
    const typed = 'Attached image "screen.png": "/tmp/original.png"';
    expect(text(typed, [img])).toBe(typed);
    expect(text(`My note\n${imgLine}`, [img])).toBe(`My note\n${imgLine}`);
  });
});

// A Pi ask_user_question select the adapter could not rebuild, as the server stored it.
const flattenedPiQuestion = {
  id: "15f9a6f20c2a62b3",
  header: "Question",
  question:
    '[Endpoint name] Which endpoint should bulk-remove workspaces? Members have one (`DELETE /groups/{id}/members`).\n\n--- 1. Mirror members (Recommended) preview ---\nDELETE /groups/{id}/workspaces\n{ "workspace_uuids": ["…"] }\n→ 204\n\noperation_id: remove_group_from_workspaces\n\n--- 2. POST bulk-remove preview ---\nPOST /groups/{id}/workspaces/bulk-remove\n→ 204',
  options: [
    "1. Mirror members (Recommended) — `DELETE /groups/{id}/workspaces` with a body. Same shape as members.",
    "2. POST bulk-remove — `POST /groups/{id}/workspaces/bulk-remove`. Avoids a DELETE with a body.",
    "3. Type something.",
  ].map((line) => ({ label: line, description: line, value: line })),
};

describe("Pi questions that arrive flattened", () => {
  it("splits the header, option labels and previews back out, keeping the submitted values", () => {
    expect(userInputQuestionForDisplay(flattenedPiQuestion)).toEqual({
      id: "15f9a6f20c2a62b3",
      header: "Endpoint name",
      question:
        "Which endpoint should bulk-remove workspaces? Members have one (`DELETE /groups/{id}/members`).",
      options: [
        {
          label: "Mirror members (Recommended)",
          description: "`DELETE /groups/{id}/workspaces` with a body. Same shape as members.",
          value: flattenedPiQuestion.options[0]!.value,
          preview:
            'DELETE /groups/{id}/workspaces\n{ "workspace_uuids": ["…"] }\n→ 204\n\noperation_id: remove_group_from_workspaces',
        },
        {
          label: "POST bulk-remove",
          description: "`POST /groups/{id}/workspaces/bulk-remove`. Avoids a DELETE with a body.",
          value: flattenedPiQuestion.options[1]!.value,
          preview: "POST /groups/{id}/workspaces/bulk-remove\n→ 204",
        },
        {
          label: "Type something.",
          description: "Type something.",
          value: "3. Type something.",
        },
      ],
    });
  });

  it("leaves a question whose preview markers do not name its options as it is", () => {
    const question = {
      id: "q",
      header: "Question",
      question: "Pick one\n\n--- 1. Something else preview ---\ncode",
      options: [{ label: "Alpha", description: "First" }],
    };
    expect(userInputQuestionForDisplay(question)).toBe(question);
    expect(userInputQuestionForDisplay(numberedQuestion)).toBe(numberedQuestion);
  });

  it("answers in the history with the option's label and the question without its previews", () => {
    const answer = {
      requestId: "request-1",
      answers: { [flattenedPiQuestion.id]: flattenedPiQuestion.options[0]!.value },
      attachmentsByQuestionId: {},
      questionTextById: { [flattenedPiQuestion.id]: flattenedPiQuestion.question },
    };
    expect(getQuestionAnswerHistory(answer, [flattenedPiQuestion]).preview).toBe(
      "Mirror members (Recommended)",
    );
    expect(getQuestionTextPreview(answer)).toBe(
      "[Endpoint name] Which endpoint should bulk-remove workspaces? Members have one (`DELETE /groups/{id}/members`).",
    );
  });
});
