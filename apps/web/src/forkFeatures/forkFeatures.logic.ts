// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature list, English only.
// Fork-only: every feature this fork adds, so whoever runs it can switch each one off.
// No imports: the dev server's plugins read the same registry. A key that isn't saved is on.

export type ForkFeatureGroup = "pip" | "sidebar" | "board" | "chat";

export interface ForkFeature {
  readonly id: string;
  readonly group: ForkFeatureGroup;
  readonly title: string;
  readonly description: string;
  /** Only works while this one is on too; the settings row is disabled while it is off. */
  readonly parent?: string;
}

export const FORK_FEATURE_GROUPS: ReadonlyArray<{
  readonly id: ForkFeatureGroup;
  readonly title: string;
}> = [
  { id: "pip", title: "Pip" },
  { id: "sidebar", title: "Sidebar" },
  { id: "board", title: "Board" },
  { id: "chat", title: "Chat and composer" },
];

export const FORK_FEATURES = [
  {
    id: "pip",
    group: "pip",
    title: "Pip",
    description:
      "The dot companion: its sidebar entry, chat and settings pages, and reports. Off pauses its routines until you turn it back on.",
  },
  {
    id: "pipLiveEvents",
    group: "pip",
    parent: "pip",
    title: "Live events and watches",
    description:
      "The dev server watches GitHub, Slack and Calendar and checks Pip's watches every minute.",
  },
  {
    id: "pipDictation",
    group: "pip",
    parent: "pip",
    title: "Dictation",
    description: "The microphone in Pip's composer.",
  },
  {
    id: "pipReplyToBubble",
    group: "pip",
    parent: "pip",
    title: "Reply to a bubble",
    description: "Answer one of Pip's messages, Messenger style.",
  },
  {
    id: "pipQuoteSelection",
    group: "pip",
    parent: "pip",
    title: "Quote part of a message",
    description:
      "Select text in one of Pip's messages and cite it: Pip gets that exact excerpt with your reply.",
  },
  {
    id: "pipReactToMessages",
    group: "pip",
    parent: "pip",
    title: "React to Pip's messages",
    description:
      "Put an emoji on any of Pip's messages. Pip sees your reactions with your next message.",
  },
  {
    id: "pipDrafts",
    group: "pip",
    parent: "pip",
    title: "Draft cards",
    description:
      "Slack messages and GitHub comments Pip drafts show as cards you edit and send with one click.",
  },
  {
    id: "pipIdeas",
    group: "pip",
    parent: "pip",
    title: "Improvement ideas",
    description:
      "Ideas from Pip's review of your recent sessions, floating at the bottom right of Pip's chat. Accept one and Pip starts on it; decline it and it never comes back.",
  },
  {
    id: "pipOverview",
    group: "pip",
    parent: "pip",
    title: "Overview canvas",
    description:
      "A switch in Pip's header between the chat and a canvas: Pip at the centre, each topic a branch with its threads, PRs and workers. Zoom for detail, click a node to talk to it, drag out of one to start a new branch.",
  },
  {
    id: "pipNotificationChips",
    group: "pip",
    parent: "pip",
    title: "Chips in notifications",
    description: "Pip's toasts show sessions, PRs and Linear issues as chips, not plain text.",
  },
  {
    id: "pipLiveWorkers",
    group: "pip",
    parent: "pip",
    title: "Live workers strip",
    description: "Pinned strip at the top of Pip's chat showing active and queued worker sessions.",
  },
  {
    id: "pipMessageAvatars",
    group: "pip",
    parent: "pip",
    title: "Message avatars",
    description:
      "Show Pip's avatar beside its chat messages (or only on your home network from Pip settings). Off hides message avatars everywhere.",
  },
  {
    id: "pipMessageAcks",
    group: "pip",
    parent: "pip",
    title: "Message acknowledgments",
    description: "Show delivery checkmarks and Pip's emoji reactions on your chat messages.",
  },
  {
    id: "sidebarSlackInbox",
    group: "sidebar",
    title: "Slack inbox",
    description: "Slack mentions and DMs waiting for you, at the bottom of the sidebar.",
  },
  {
    id: "sidebarNextMeeting",
    group: "sidebar",
    title: "Next meeting",
    description: "Your next calendar meeting, with its Meet link.",
  },
  {
    id: "sidebarMyPullRequests",
    group: "sidebar",
    title: "My pull requests",
    description: "Your open PRs with CI, Slack review status and their Linear issues.",
  },
  {
    id: "sidebarIntegrationsStatus",
    group: "sidebar",
    title: "Integrations status",
    description: "A warning when Slack, Calendar, GitHub or Linear can't be reached.",
  },
  {
    id: "sidebarCustomBadge",
    group: "sidebar",
    title: "Custom badge",
    description: "The badge that shows this custom frontend is loaded.",
  },
  {
    id: "sidebarNestedRows",
    group: "sidebar",
    title: "Full rows in thread groups",
    description:
      "Threads under a group use their section's row design, instead of T3's compact outline rows.",
  },
  {
    id: "sidebarGroupContext",
    group: "sidebar",
    title: "Shared group context",
    description:
      "Keep an Obsidian-ready Markdown folder for each thread group and inject its CONTEXT.md into threads in that group.",
  },
  {
    id: "sidebarTaskTracker",
    group: "sidebar",
    title: "Live task tracker",
    description:
      "Replaces the top sidebar header brand with a live horizontal task progress bar that stays visible until completed tasks are acknowledged.",
  },
  {
    id: "board",
    group: "board",
    title: "Board",
    description:
      "The page that follows each piece of work from issue to merge, with its sidebar entry, command and refreshes.",
  },
  {
    id: "chatReferenceChips",
    group: "chat",
    title: "PR, Linear and Slack chips",
    description: "Links and Linear keys in thread chat become chips with hover cards.",
  },
  {
    id: "prTracker",
    group: "chat",
    title: "PR progress tracker",
    description:
      "A live Draft → CI → Reviewable → Approved → In queue → Merged tracker, pinned in threads that own PRs and in Pip's chat for the PRs it waits on.",
  },
  {
    id: "chatPullRequestRollup",
    group: "chat",
    title: "PR batch and stack cards",
    description:
      "Keeps multi-PR mentions compact inline and renders a structured PR batch or stack card under the message in Pip and thread chat.",
  },
  {
    id: "chatPullRequestVisuals",
    group: "chat",
    title: "PR screenshots & visual cards",
    description:
      "Extracts screenshots and diagrams from GitHub PR descriptions and renders visual preview cards, before/after sliders, hover thumbnails, and gallery badges.",
  },
  {
    id: "imageCompareSlider",
    group: "chat",
    title: "Before / After image slider",
    description:
      "Consecutive Before and After images in chat become a swipeable comparison slider.",
  },
  {
    id: "composerLinearAutocomplete",
    group: "chat",
    title: "Linear autocomplete",
    description: "Typing a team key such as ENG- suggests your open Linear issues.",
  },
  {
    id: "composerLinearMentions",
    group: "chat",
    title: "Linear projects and issues in @ mentions",
    description:
      "Typing @ suggests Linear projects and issues, yours first, and attaches the one you pick as context for the agent.",
  },
  {
    id: "composerPromptTodo",
    group: "chat",
    title: "Prompt to-do",
    description: "Park a prompt for later, in a list beside the thread details.",
  },
  {
    id: "threadDetailsMachineLoad",
    group: "chat",
    title: "Machine load by default",
    description:
      "Show Machine load in the thread details card unless you hid it there. Off restores T3's default.",
  },
  {
    id: "chatProviderErrorAutoRetry",
    group: "chat",
    title: "Retry provider errors",
    description:
      "When a turn fails on a known transient gateway error (a rejected reasoning.effort parameter, or a LiteLLM 429 or 5xx), send a short continue message, up to 3 times with backoff.",
  },
] as const satisfies ReadonlyArray<ForkFeature>;

export type ForkFeatureId = (typeof FORK_FEATURES)[number]["id"];

/** What is saved: only the switches someone turned off, or back on. */
export type ForkFeatureValues = Readonly<Partial<Record<string, boolean>>>;

const BY_ID: ReadonlyMap<string, ForkFeature> = new Map(
  FORK_FEATURES.map((feature) => [feature.id, feature]),
);

/** The row's own switch: on unless saved off. */
export function forkFeatureSwitch(values: ForkFeatureValues, id: ForkFeatureId) {
  return values[id] !== false;
}

/** Whether the feature runs: its switch and every parent's are on. */
export function forkFeatureOn(values: ForkFeatureValues, id: ForkFeatureId): boolean {
  let feature = BY_ID.get(id);
  while (feature) {
    if (values[feature.id] === false) return false;
    feature = feature.parent ? BY_ID.get(feature.parent) : undefined;
  }
  return true;
}

/** Keeps only known ids with boolean values, so a stray file can't turn something off. */
export function sanitizeForkFeatureValues(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([id, on]) => BY_ID.has(id) && typeof on === "boolean") as Array<
      [string, boolean]
    >,
  );
}
