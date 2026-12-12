import { createFileRoute } from "@tanstack/react-router";

import { forkFeaturePage } from "../forkFeatures/ForkFeatureGate";
import { DotPage } from "../components/dot/DotChat";

export const Route = createFileRoute("/_chat/dot")({
  component: forkFeaturePage("pip", DotPage),
});
