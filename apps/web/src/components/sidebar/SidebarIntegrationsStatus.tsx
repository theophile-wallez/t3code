import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { SidebarMenuItem } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useDevServerJson } from "./useSlackPullRequestPosts";

// Served by the fork's Vite plugin (apps/web/vite/forkConnectorsGateway.ts); absent from builds.
const ENDPOINT = "/__fork/status.json";
const POLL_MS = 2 * 60_000;

interface IntegrationFailure {
  readonly name: string;
  readonly error: string;
}

/** Says which fork integrations (Slack, Linear, Calendar) failed their last read. */
export function SidebarIntegrationsStatus() {
  const answer = useDevServerJson<{ failures: ReadonlyArray<IntegrationFailure> }>(
    ENDPOINT,
    POLL_MS,
  );
  const failures = answer?.failures ?? [];
  if (failures.length === 0) return null;
  return <IntegrationsWarning failures={failures} />;
}

export function IntegrationsWarning({ failures }: { failures: ReadonlyArray<IntegrationFailure> }) {
  const gt = useGT();
  const label = [
    gt`Not updating, showing the last data read:`,
    ...failures.map((failure) => `${failure.name}: ${failure.error}`),
  ].join(" ");
  return (
    <SidebarMenuItem className="ml-auto flex shrink-0">
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            tabIndex={0}
            className="flex size-7 items-center justify-center rounded-md text-warning-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={label}
        side="top"
      >
        <TriangleAlertIcon aria-hidden className="size-4" />
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
}
