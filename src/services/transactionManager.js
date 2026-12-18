import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { findAction, readActions, writeActions } from "./actionLogger.js";
import { atomicWriteFile, removeTempFiles } from "./atomicFile.js";
import { withWriteLock } from "./writeLock.js";
import { parseOffsetTimestamp } from "../utils/dates.js";
import { StartupError } from "../utils/response.js";

export class CrashError extends Error {
  constructor(phase) {
    super(`Simulated crash after ${phase}`);
    this.name = "CrashError";
    this.phase = phase;
  }
}

function assertSessionSnapshot(sessions) {
  if (!Array.isArray(sessions)) {
    throw new StartupError("Transaction sessions must be an array");
  }
  for (const [index, record] of sessions.entries()) {
    if (!record || typeof record !== "object" || typeof record.session_id !== "string" || record.session_id.trim() === "") {
      throw new StartupError(`Transaction session[${index}] is missing session_id`);
    }
    if (record.status === "scheduled" && parseOffsetTimestamp(record.start) == null) {
      throw new StartupError(`Scheduled session ${record.session_id} has an invalid timestamp`);
    }
  }
}

function assertJournal(journal) {
  if (!journal || typeof journal !== "object" || Array.isArray(journal)) {
    throw new StartupError("Transaction journal must be an object");
  }
  if (typeof journal.transaction_id !== "string" || journal.transaction_id.trim() === "") {
    throw new StartupError("Transaction journal is missing transaction_id");
  }
  if (typeof journal.operation !== "string" || journal.operation.trim() === "") {
    throw new StartupError("Transaction journal is missing operation");
  }
  if (!["prepared", "sessions_written", "action_written"].includes(journal.phase)) {
    throw new StartupError("Transaction journal has an unknown phase");
  }
  const hasSessions = Array.isArray(journal.sessions);
  const hasAction = journal.action && typeof journal.action === "object";
  const replacesLog = Array.isArray(journal.action_log);
  if (!hasSessions && !hasAction && !replacesLog) {
    throw new StartupError("Transaction journal has no changes to apply");
  }
  if (hasAction && replacesLog) {
    throw new StartupError("Transaction cannot both append and replace the action log");
  }
  if (hasAction && (typeof journal.action.action_id !== "string" || journal.action.action_id.trim() === "")) {
    throw new StartupError("Transaction action is missing action_id");
  }
  if (journal.sessions != null && !hasSessions) {
    throw new StartupError("Transaction sessions must be an array");
  }
  if (hasSessions) assertSessionSnapshot(journal.sessions);
}

async function readJournal(transactionPath) {
  let text;
  try {
    text = await fs.readFile(transactionPath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new StartupError("Unable to read transaction journal");
  }
  let journal;
  try {
    journal = JSON.parse(text);
  } catch {
    throw new StartupError("Transaction journal is invalid JSON");
  }
  assertJournal(journal);
  return journal;
}

async function writeJournal(transactionPath, journal) {
  await atomicWriteFile(transactionPath, `${JSON.stringify(journal)}\n`);
}

async function crashIfRequested(hooks, phase) {
  if (hooks?.crashAfter === phase) throw new CrashError(phase);
}

async function applyJournal(paths, journal, hooks) {
  if (Array.isArray(journal.sessions)) {
    await atomicWriteFile(paths.sessionsPath, `${JSON.stringify(journal.sessions, null, 2)}\n`);
    journal.phase = "sessions_written";
    await writeJournal(paths.transactionPath, journal);
    await crashIfRequested(hooks, "sessions");
  }
  if (Array.isArray(journal.action_log)) {
    await writeActions(paths.actionLogPath, journal.action_log);
    journal.phase = "action_written";
    await writeJournal(paths.transactionPath, journal);
    await crashIfRequested(hooks, "action");
    return;
  }
  if (journal.action) {
    const actions = await readActions(paths.actionLogPath);
    if (!findAction(actions, journal.action.action_id)) {
      actions.push(journal.action);
      await writeActions(paths.actionLogPath, actions);
    }
    journal.phase = "action_written";
    await writeJournal(paths.transactionPath, journal);
    await crashIfRequested(hooks, "action");
  }
}

async function recoverUnlocked(paths) {
  const journal = await readJournal(paths.transactionPath);
  if (!journal) return false;
  await applyJournal(paths, journal);
  await fs.rm(paths.transactionPath, { force: true });
  await removeTempFiles(path.dirname(paths.transactionPath));
  await removeTempFiles(path.dirname(paths.sessionsPath));
  return true;
}

async function commitUnlocked(paths, intent, hooks) {
  await recoverUnlocked(paths);
  if (hooks?.onLocked) await hooks.onLocked();
  if (intent.sessions) assertSessionSnapshot(intent.sessions);
  const journal = {
    transaction_id: intent.transactionId ?? randomUUID(),
    operation: intent.operation,
    phase: "prepared",
    sessions: intent.sessions ?? null,
    action: intent.action ?? null,
    action_log: intent.actionLog ?? null,
  };
  assertJournal(journal);
  await writeJournal(paths.transactionPath, journal);
  await crashIfRequested(hooks, "journal");
  await applyJournal(paths, journal, hooks);
  await fs.rm(paths.transactionPath, { force: true });
  await removeTempFiles(path.dirname(paths.transactionPath));
  await removeTempFiles(path.dirname(paths.sessionsPath));
  return journal;
}

export function recoverTransaction(paths) {
  return withWriteLock(() => recoverUnlocked(paths));
}

export function commitTransaction(paths, intent, hooks) {
  return withWriteLock(() => commitUnlocked(paths, intent, hooks));
}

// prepare() runs inside the lock, after any pending journal is recovered.
export function withMutation(paths, prepare) {
  return withWriteLock(async () => {
    await recoverUnlocked(paths);
    const prepared = await prepare();
    if (prepared?.intent) {
      await commitUnlocked(paths, prepared.intent, prepared.hooks);
    }
    if (prepared?.after) await prepared.after();
    return prepared?.result;
  });
}
