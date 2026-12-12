import { createFileRoute } from "@tanstack/react-router";

import { forkFeaturePage } from "../forkFeatures/ForkFeatureGate";
import { DotSettingsPage } from "../components/dot/DotSettings";

export const Route = createFileRoute("/_chat/dot-settings")({
  component: forkFeaturePage("pip", DotSettingsPage),
});
