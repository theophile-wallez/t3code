import { useState } from "react";

import { useDot } from "../components/dot/useDot";
import { useDotActions } from "../components/dot/useDotActions";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import {
  FORK_FEATURE_GROUPS,
  FORK_FEATURES,
  forkFeatureOn,
  forkFeatureSwitch,
  type ForkFeature,
  type ForkFeatureId,
} from "./forkFeatures.logic";
import { useForkFeatureStore } from "./forkFeatureStore";

/** Every feature the fork adds, each with its own switch. All of them start on. */
export function ForkFeaturesSettingsPanel() {
  return (
    <SettingsPageContainer>
      {FORK_FEATURE_GROUPS.map((group) => (
        <SettingsSection key={group.id} id={`fork-${group.id}`} title={group.title}>
          {FORK_FEATURES.filter(
            (feature: ForkFeature) => feature.group === group.id && !feature.parent,
          ).map((feature) =>
            feature.id === "pip" ? (
              <PipFeatureRow key={feature.id} />
            ) : (
              <ForkFeatureRow key={feature.id} id={feature.id} />
            ),
          )}
        </SettingsSection>
      ))}
    </SettingsPageContainer>
  );
}

function ForkFeatureRow(props: {
  readonly id: ForkFeatureId;
  readonly busy?: boolean;
  readonly onChange?: (on: boolean) => void;
  readonly nested?: boolean;
}) {
  const feature: ForkFeature = FORK_FEATURES.find((each) => each.id === props.id)!;
  const values = useForkFeatureStore((state) => state.values);
  const set = useForkFeatureStore((state) => state.set);
  const checked = forkFeatureSwitch(values, props.id);
  const parentOff = feature.parent
    ? !forkFeatureOn(values, feature.parent as ForkFeatureId)
    : false;
  const children = FORK_FEATURES.filter((each: ForkFeature) => each.parent === props.id);
  return (
    <SettingsRow
      id={`fork-${props.id}`}
      title={feature.title}
      description={feature.description}
      devicePreference
      {...(props.nested ? { className: "px-0 py-2 sm:px-0" } : {})}
      control={
        <Switch
          checked={checked}
          disabled={parentOff || props.busy === true}
          onCheckedChange={(on) => (props.onChange ?? ((next) => set(props.id, next)))(Boolean(on))}
          aria-label={feature.title}
        />
      }
    >
      {children.length > 0 ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          {children.map((child) => (
            <ForkFeatureRow key={child.id} id={child.id} nested />
          ))}
        </div>
      ) : null}
    </SettingsRow>
  );
}

/** Off also pauses the dot's enabled jobs on its server; on resumes exactly those. */
function PipFeatureRow() {
  const { dot, jobs, jobsLoaded } = useDot();
  const actions = useDotActions();
  const [busy, setBusy] = useState(false);
  const pause = async () => {
    const store = useForkFeatureStore.getState();
    store.set("pip", false);
    if (!dot) return;
    const paused: Array<string> = [];
    for (const job of jobs.filter((each) => each.enabled)) {
      if (await actions.toggleJob(dot, job.id, false)) paused.push(job.id);
    }
    store.setPausedPipJobs([...new Set([...store.pausedPipJobs, ...paused])]);
  };
  const resume = async () => {
    const store = useForkFeatureStore.getState();
    store.set("pip", true);
    if (!dot) return store.setPausedPipJobs([]);
    const kept: Array<string> = [];
    for (const id of store.pausedPipJobs) {
      const job = jobs.find((each) => each.id === id);
      if (!job || job.enabled) continue;
      if (!(await actions.toggleJob(dot, job.id, true))) kept.push(id);
    }
    store.setPausedPipJobs(kept);
  };
  const change = (on: boolean) => {
    setBusy(true);
    void (on ? resume() : pause()).finally(() => setBusy(false));
  };
  return <ForkFeatureRow id="pip" busy={busy || (dot !== null && !jobsLoaded)} onChange={change} />;
}
