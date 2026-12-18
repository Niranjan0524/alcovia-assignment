import fs from "node:fs/promises";
import { atomicWriteFile } from "./atomicFile.js";
import { StartupError } from "../utils/response.js";

export async function readActions(actionLogPath) {
  let text;
  try {
    text = await fs.readFile(actionLogPath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw new StartupError("Unable to read the action log");
  }
  if (!text.trim()) return [];
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new StartupError(`Action log line ${index + 1} is invalid JSON`);
    }
  });
}

export async function writeActions(actionLogPath, actions) {
  const body = actions.length === 0 ? "" : `${actions.map((action) => JSON.stringify(action)).join("\n")}\n`;
  await atomicWriteFile(actionLogPath, body);
}

export function findAction(actions, actionId) {
  return actions.find((action) => action.action_id === actionId) ?? null;
}
