// Messages between the dev server's HMR guard (vite/hmrGuard.ts) and the app. The guard holds
// hot updates while the edited module graph would not link, so a half-applied multi-file edit
// never reaches the page.
export const HMR_GUARD_EVENT = "t3code:hmr-guard";
export const HMR_GUARD_SYNC_EVENT = "t3code:hmr-guard:sync";
export const HMR_GUARD_FORCE_EVENT = "t3code:hmr-guard:force";

export type HmrGuardStatus =
  | {
      readonly state: "held";
      readonly files: readonly string[];
      readonly problems: readonly string[];
      readonly heldSince: number;
    }
  // `released` marks the status sent right after held updates went out.
  | { readonly state: "clear"; readonly released: boolean };

type HotChannel = Pick<NonNullable<ImportMeta["hot"]>, "on" | "off">;

/** Calls `recover` once the dev server sends an update it considers valid. */
export function onNextGoodUpdate(hot: HotChannel, recover: () => void): () => void {
  const onUpdate = () => {
    stop();
    recover();
  };
  const onStatus = (status: HmrGuardStatus) => {
    if (status.state === "clear" && status.released) onUpdate();
  };
  const stop = () => {
    hot.off("vite:afterUpdate", onUpdate);
    hot.off(HMR_GUARD_EVENT, onStatus);
  };
  hot.on("vite:afterUpdate", onUpdate);
  hot.on(HMR_GUARD_EVENT, onStatus);
  return stop;
}
