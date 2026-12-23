import { showBootError } from "./lib/bootError";
import { onNextGoodUpdate } from "./lib/hmrGuardChannel";
import {
  chunkLoadState,
  clearBootModuleRetry,
  handleChunkLoadErrors,
  scheduleBootModuleReload,
} from "./lib/chunkReloadGuard";

handleChunkLoadErrors();

// Safari has no Symbol.dispose, so a lowered `using` finds no disposer there and throws.
for (const name of ["dispose", "asyncDispose"] as const) {
  if (!(name in Symbol)) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = import("./main")
  .then(({ startup }) => startup)
  .then(() => {
    if (!chunkLoadState.reloadScheduled) clearBootModuleRetry();
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) return;
    if (scheduleBootModuleReload(error)) return;
    showBootError(error);
    // In dev, an edit can break boot; the next valid update fixes it, so start again then.
    if (import.meta.hot) onNextGoodUpdate(import.meta.hot, () => window.location.reload());
  });
