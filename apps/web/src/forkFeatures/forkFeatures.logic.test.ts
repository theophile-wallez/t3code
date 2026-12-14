import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveThreadDetailsVisibility } from "../components/chat/threadDetailsItems";
import { detectLinearTrigger } from "../components/references/linearComposer";
import { useForkFeatureStore } from "./forkFeatureStore";
import {
  FORK_FEATURES,
  forkFeatureOn,
  forkFeatureSwitch,
  sanitizeForkFeatureValues,
} from "./forkFeatures.logic";

describe("fork features", () => {
  afterEach(() => useForkFeatureStore.setState({ values: {}, pausedPipJobs: [] }));

  it("turns every feature on when nothing is saved, including ones added later", () => {
    for (const feature of FORK_FEATURES) expect(forkFeatureOn({}, feature.id)).toBe(true);
    expect(forkFeatureOn({ someRetiredFeature: false }, "board")).toBe(true);
  });

  it("keeps a sub-feature off while its parent is, without forgetting its own switch", () => {
    expect(forkFeatureOn({ pip: false }, "pipLiveEvents")).toBe(false);
    expect(forkFeatureOn({ pip: false }, "pipMessageAvatars")).toBe(false);
    expect(forkFeatureOn({ pip: false }, "pipMessageAcks")).toBe(false);
    expect(forkFeatureSwitch({ pip: false }, "pipLiveEvents")).toBe(true);
    expect(forkFeatureSwitch({ pip: false }, "pipMessageAvatars")).toBe(true);
    expect(forkFeatureSwitch({ pip: false }, "pipMessageAcks")).toBe(true);
    expect(forkFeatureOn({ pipLiveEvents: false }, "pip")).toBe(true);
    expect(forkFeatureOn({ pipLiveEvents: false }, "pipLiveEvents")).toBe(false);
    expect(forkFeatureOn({ pipMessageAvatars: false }, "pipMessageAvatars")).toBe(false);
    expect(forkFeatureOn({ pipMessageAcks: false }, "pipMessageAcks")).toBe(false);
  });

  it("names unique ids whose parents exist", () => {
    const ids = new Set<string>(FORK_FEATURES.map((feature) => feature.id));
    expect(ids.size).toBe(FORK_FEATURES.length);
    for (const feature of FORK_FEATURES) {
      if ("parent" in feature) expect(ids.has(feature.parent)).toBe(true);
    }
  });

  it("saves only what was turned off", () => {
    const { set } = useForkFeatureStore.getState();
    set("board", false);
    expect(useForkFeatureStore.getState().values).toEqual({ board: false });
    set("board", true);
    expect(useForkFeatureStore.getState().values).toEqual({});
  });

  it("ignores unknown ids and non-boolean values from a saved file", () => {
    expect(
      sanitizeForkFeatureValues({ board: false, pip: "no", nope: false, pipDictation: true }),
    ).toEqual({ board: false, pipDictation: true });
    expect(sanitizeForkFeatureValues(null)).toEqual({});
  });

  it("shows Machine load by default only while its fork default is on", () => {
    const settings = { threadDetailsItems: {}, threadDetailsUsageEnabled: false };
    expect(resolveThreadDetailsVisibility(settings).machineLoad).toBe(true);
    useForkFeatureStore.getState().set("threadDetailsMachineLoad", false);
    expect(resolveThreadDetailsVisibility(settings).machineLoad).toBe(false);
    expect(
      resolveThreadDetailsVisibility({ ...settings, threadDetailsItems: { machineLoad: true } })
        .machineLoad,
    ).toBe(true);
  });

  it("stops opening the Linear menu once Linear autocomplete is off", () => {
    useForkFeatureStore.getState().set("composerLinearAutocomplete", false);
    expect(detectLinearTrigger("ENG-", 4)).toBeNull();
  });
});
