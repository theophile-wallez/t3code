import { createFileRoute } from "@tanstack/react-router";

import { forkFeaturePage } from "../forkFeatures/ForkFeatureGate";
import { BoardPage } from "../components/board/BoardPage";

export const Route = createFileRoute("/_chat/board")({
  component: forkFeaturePage("board", BoardPage),
});
