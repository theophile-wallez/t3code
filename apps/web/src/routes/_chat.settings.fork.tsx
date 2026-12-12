import { createFileRoute } from "@tanstack/react-router";

import { ForkFeaturesSettingsPanel } from "../forkFeatures/ForkFeaturesSettingsPanel";

export const Route = createFileRoute("/_chat/settings/fork")({
  component: ForkFeaturesSettingsPanel,
});
