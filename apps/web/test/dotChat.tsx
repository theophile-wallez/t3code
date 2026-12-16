import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type ComponentProps, useContext } from "react";
import { vi } from "vite-plus/test";
import {
  MessageBodyContext,
  type MessageBodyState,
} from "../src/components/chat/timelineRowContext";
import { ChatItems as PipChatItems } from "../src/components/dot/DotChat";
import { DotSkillsContext } from "../src/components/dot/DotText";

export function testBodyContext(
  props: Pick<ComponentProps<typeof PipChatItems>, "dot" | "cwd" | "onImageExpand" | "findQuery">,
): MessageBodyState {
  return {
    activeThreadEnvironmentId: props.dot.environmentId,
    threadRef: scopeThreadRef(props.dot.environmentId, props.dot.threadId),
    markdownCwd: props.cwd,
    workspaceRoot: props.cwd,
    findActive: Boolean(props.findQuery),
    onFileDownload: vi.fn(),
    onFileOpen: vi.fn(),
    onImageExpand: props.onImageExpand,
    onOpenThread: vi.fn(),
    onRunShellCommand: undefined,
    onUseArtifactTemplate: vi.fn(),
    openPullRequest: vi.fn(),
    resolvedTheme: "light",
    skills: [],
    timestampFormat: "locale",
  };
}
export function ChatItems(props: ComponentProps<typeof PipChatItems>) {
  const skills = useContext(DotSkillsContext);
  return (
    <MessageBodyContext value={{ ...testBodyContext(props), skills }}>
      <PipChatItems {...props} />
    </MessageBodyContext>
  );
}
