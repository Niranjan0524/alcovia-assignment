import { replaceRuntimeSessions } from "./dataStore.js";
import { withMutation } from "./transactionManager.js";
import { AppError } from "../utils/response.js";

export function resetAllowed() {
  return process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
}

export function resetRuntime(store) {
  if (!resetAllowed()) {
    throw new AppError("forbidden", "Reset is only available when NODE_ENV is development or test.");
  }
  const sessions = structuredClone(store.originalSessions);
  return withMutation(store.paths, async () => ({
    intent: { operation: "reset", sessions, actionLog: [] },
    after: () => replaceRuntimeSessions(store, sessions),
    result: { reset: true },
  }));
}
