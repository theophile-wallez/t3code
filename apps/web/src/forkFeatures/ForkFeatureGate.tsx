// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";

import { isElectron } from "../env";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { FORK_FEATURES, type ForkFeatureId } from "./forkFeatures.logic";
import { useForkFeature } from "./forkFeatureStore";

/** A page of a fork feature: shown while the feature is on, a way back to its switch while off. */
export function forkFeaturePage(id: ForkFeatureId, Page: ComponentType) {
  return function ForkFeaturePage() {
    const on = useForkFeature(id);
    return on ? <Page /> : <ForkFeatureOffPage id={id} />;
  };
}

function ForkFeatureOffPage(props: { readonly id: ForkFeatureId }) {
  const title = FORK_FEATURES.find((feature) => feature.id === props.id)?.title ?? props.id;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <span className="text-sm font-medium">{title}</span>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{title} is turned off</EmptyTitle>
            <EmptyDescription>Turn it back on in Settings, under Fork features.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button render={<Link to="/settings/fork" />} size="sm">
              Open Fork features
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    </SidebarInset>
  );
}
