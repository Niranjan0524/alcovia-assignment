import { replaceRuntimeSessions } from "./dataStore.js";
import { withMutation } from "./transactionManager.js";

export function resetRuntime(store) {
  const sessions = structuredClone(store.originalSessions);
  return withMutation(store.paths, async () => ({
    intent: { operation: "reset", sessions, actionLog: [] },
    after: () => replaceRuntimeSessions(store, sessions),
    result: { reset: true },
  }));
}
