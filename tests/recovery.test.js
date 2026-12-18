import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readActions } from "../src/services/actionLogger.js";
import { DEFAULT_ORIGINAL_DIR, loadDataStore } from "../src/services/dataStore.js";
import { commitTransaction, CrashError, recoverTransaction } from "../src/services/transactionManager.js";

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-tx-"));
  const originalDir = path.join(dir, "original");
  const runtimeDir = path.join(dir, "runtime");
  await fs.cp(DEFAULT_ORIGINAL_DIR, originalDir, { recursive: true });
  const store = await loadDataStore({ originalDir, runtimeDir });
  return { dir, store, paths: store.paths };
}

function action(id, label) {
  return {
    action_id: id,
    action: "log_feedback",
    timestamp: "2026-12-21T10:00:00+05:30",
    actor_id: "ST010",
    actor_role: "teen",
    feedback_id: id,
    student_id: "ST010",
    text: label,
  };
}

async function readSessions(paths) {
  return JSON.parse(await fs.readFile(paths.sessionsPath, "utf8"));
}

async function shiftedSessions(paths) {
  const sessions = await readSessions(paths);
  const target = sessions.find((session) => session.session_id === "S005");
  target.start = "2026-12-28T17:30:00+05:30";
  return sessions;
}

describe("transaction recovery", () => {
  test("a commit updates sessions and the action log, then removes the journal", async () => {
    const { paths } = await fixture();
    const beforeOriginal = await fs.readFile(path.join(DEFAULT_ORIGINAL_DIR, "sessions.json"));
    const sessions = await shiftedSessions(paths);
    await commitTransaction(paths, {
      operation: "reschedule_session",
      sessions,
      action: action("act-1", "moved"),
    });

    const saved = await readSessions(paths);
    expect(saved.find((session) => session.session_id === "S005").start).toBe("2026-12-28T17:30:00+05:30");
    expect(await readActions(paths.actionLogPath)).toEqual([expect.objectContaining({ action_id: "act-1" })]);
    await expect(fs.access(paths.transactionPath)).rejects.toThrow();
    const temps = (await fs.readdir(path.dirname(paths.transactionPath))).filter((name) => name.endsWith(".tmp"));
    expect(temps).toEqual([]);
    const afterOriginal = await fs.readFile(path.join(DEFAULT_ORIGINAL_DIR, "sessions.json"));
    expect(Buffer.compare(beforeOriginal, afterOriginal)).toBe(0);
  });

  test.each(["journal", "sessions", "action"])("recovery finishes a crash after %s without duplicating the action", async (phase) => {
    const { paths } = await fixture();
    const sessions = await shiftedSessions(paths);
    const record = action(`act-${phase}`, phase);
    await expect(
      commitTransaction(paths, { operation: "reschedule_session", sessions, action: record }, { crashAfter: phase }),
    ).rejects.toBeInstanceOf(CrashError);

    await expect(fs.access(paths.transactionPath)).resolves.toBeUndefined();
    await recoverTransaction(paths);
    await recoverTransaction(paths);

    const saved = await readSessions(paths);
    expect(saved.find((session) => session.session_id === "S005").start).toBe("2026-12-28T17:30:00+05:30");
    const actions = await readActions(paths.actionLogPath);
    expect(actions.filter((entry) => entry.action_id === record.action_id)).toHaveLength(1);
    await expect(fs.access(paths.transactionPath)).rejects.toThrow();
  });

  test("an append-only transaction leaves sessions untouched", async () => {
    const { paths } = await fixture();
    const before = await fs.readFile(paths.sessionsPath);
    await commitTransaction(paths, { operation: "log_feedback", action: action("act-note", "note") });
    const after = await fs.readFile(paths.sessionsPath);
    expect(Buffer.compare(before, after)).toBe(0);
    expect(await readActions(paths.actionLogPath)).toHaveLength(1);
  });

  test("replaying the same action id does not append a second line", async () => {
    const { paths } = await fixture();
    const record = action("same-id", "once");
    await commitTransaction(paths, { operation: "log_feedback", action: record, transactionId: "tx-1" });
    await commitTransaction(paths, { operation: "log_feedback", action: record, transactionId: "tx-2" });
    expect(await readActions(paths.actionLogPath)).toHaveLength(1);
  });

  test("a replacement log can clear actions and restore sessions", async () => {
    const { paths, store } = await fixture();
    const original = JSON.parse(await fs.readFile(path.join(store.originalDir, "sessions.json"), "utf8"));
    await commitTransaction(paths, {
      operation: "reschedule_session",
      sessions: await shiftedSessions(paths),
      action: action("act-clear", "clear me"),
    });
    await commitTransaction(paths, {
      operation: "reset",
      sessions: original,
      actionLog: [],
    });
    const saved = await readSessions(paths);
    expect(saved.find((session) => session.session_id === "S005").start).not.toBe("2026-12-28T17:30:00+05:30");
    expect(await readActions(paths.actionLogPath)).toEqual([]);
  });

  test("an invalid journal fails recovery and stays on disk", async () => {
    const { paths } = await fixture();
    await fs.writeFile(paths.transactionPath, "{");
    await expect(recoverTransaction(paths)).rejects.toThrow("invalid JSON");
    expect(await fs.readFile(paths.transactionPath, "utf8")).toBe("{");
  });

  test("startup rolls a pending journal forward and refuses a corrupt one", async () => {
    const { dir, store, paths } = await fixture();
    const sessions = await shiftedSessions(paths);
    await expect(
      commitTransaction(
        paths,
        { operation: "reschedule_session", sessions, action: action("act-boot", "boot") },
        { crashAfter: "sessions" },
      ),
    ).rejects.toBeInstanceOf(CrashError);
    const reloaded = await loadDataStore({ originalDir: store.originalDir, runtimeDir: store.runtimeDir });
    expect(reloaded.sessionsById.get("S005").source.start).toBe("2026-12-28T17:30:00+05:30");
    expect(await readActions(reloaded.paths.actionLogPath)).toHaveLength(1);

    const brokenDir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-bad-journal-"));
    const originalDir = path.join(brokenDir, "original");
    const runtimeDir = path.join(brokenDir, "runtime");
    await fs.cp(path.join(dir, "original"), originalDir, { recursive: true });
    await fs.mkdir(runtimeDir);
    await fs.copyFile(path.join(originalDir, "sessions.json"), path.join(runtimeDir, "sessions.json"));
    const journalPath = path.join(brokenDir, "transaction.json");
    await fs.writeFile(journalPath, "{");
    await expect(loadDataStore({ originalDir, runtimeDir })).rejects.toThrow("invalid JSON");
    expect(await fs.readFile(journalPath, "utf8")).toBe("{");
  });

  test("the write lock keeps overlapping commits in order", async () => {
    const { paths } = await fixture();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let secondEntered = false;
    const first = commitTransaction(
      paths,
      { operation: "log_feedback", action: action("act-a", "a") },
      { onLocked: () => gate },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = commitTransaction(
      paths,
      { operation: "log_feedback", action: action("act-b", "b") },
      {
        onLocked: () => {
          secondEntered = true;
        },
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(secondEntered).toBe(false);
    release();
    await Promise.all([first, second]);
    expect((await readActions(paths.actionLogPath)).map((entry) => entry.action_id)).toEqual(["act-a", "act-b"]);
  });

  test("a scheduled snapshot with a bad timestamp is refused before a journal is written", async () => {
    const { paths } = await fixture();
    const sessions = await shiftedSessions(paths);
    sessions.find((session) => session.session_id === "S005").start = "tomorrow";
    await expect(
      commitTransaction(paths, { operation: "reschedule_session", sessions, action: action(randomUUID(), "bad") }),
    ).rejects.toThrow("invalid timestamp");
    await expect(fs.access(paths.transactionPath)).rejects.toThrow();
  });
});
