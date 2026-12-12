import { useForkFeature } from "../../forkFeatures/forkFeatureStore";
import { useClientSettings } from "../../hooks/useSettings";
import { resolveThreadDetailsVisibility } from "./threadDetailsItems";
import type { ClientSettings } from "@t3tools/contracts";

// One selector per fork switch position: the settings store memoizes by selector.
const withForkMachineLoad = (settings: ClientSettings) =>
  resolveThreadDetailsVisibility(settings, true);
const withoutForkMachineLoad = (settings: ClientSettings) =>
  resolveThreadDetailsVisibility(settings, false);

export function useThreadDetailsVisibility() {
  const forkMachineLoad = useForkFeature("threadDetailsMachineLoad");
  return useClientSettings(forkMachineLoad ? withForkMachineLoad : withoutForkMachineLoad);
}
