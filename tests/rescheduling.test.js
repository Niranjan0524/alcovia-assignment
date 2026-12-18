import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readActions, writeActions } from "../src/services/actionLogger.js";
import { loadDataStore } from "../src/services/dataStore.js";
import { TWELVE_HOURS_MS } from "../src/utils/dates.js";
import { callTool, createTestApp } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function reschedule(app, callerId, role, sessionId, newDatetime) {
  return callTool(app, "reschedule_session", {
    caller_id: callerId,
    role,
    args: { session_id: sessionId, new_datetime: newDatetime },
  });
}

describe("reschedule_session", () => {
  test("the sample call moves S005 and later reads show the new time", async () => {
    const { app, store, originalDir, runtimeDir } = await createTestApp();
    const samples = JSON.parse(await fs.readFile(path.join(root, "data", "original", "sample_calls.json"), "utf8"));
    const sample = samples.find((entry) => entry.tool === "reschedule_session");
    const response = await callTool(app, "reschedule_session", sample.request);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(sample.response);
    expect(response.body.data.session.internal_note).toBeUndefined();

    const listed = await callTool(app, "list_sessions", {
      caller_id: "P014",
      role: "parent",
      args: { student_id: "ST014", status: "upcoming" },
    });
    expect(listed.body.data.sessions.find((session) => session.session_id === "S005").start).toBe("2026-12-28T17:30:00+05:30");

    const reloaded = await loadDataStore({ originalDir, runtimeDir });
    expect(reloaded.sessionsById.get("S005").source.start).toBe("2026-12-28T17:30:00+05:30");
    const actions = await readActions(store.paths.actionLogPath);
    expect(actions).toEqual([
      expect.objectContaining({
        action: "reschedule_session",
        actor_id: "P014",
        actor_role: "parent",
        student_id: "ST014",
        session_id: "S005",
        previous_start: "2026-12-29T16:30:00+05:30",
        new_start: "2026-12-28T17:30:00+05:30",
        timestamp: "2026-12-21T10:00:00+05:30",
      }),
    ]);
  });

  test("an assigned coach can reschedule and receives the internal note", async () => {
    const { app } = await createTestApp();
    const response = await reschedule(app, "C02", "coach", "S005", "2027-03-10T11:00:00+05:30");
    expect(response.status).toBe(200);
    expect(response.body.data.session).toEqual(expect.objectContaining({ session_id: "S005", start: "2027-03-10T11:00:00+05:30" }));
    expect(response.body.data.session).toHaveProperty("internal_note");
  });

  test("teens, unrelated adults, missing sessions, and closed sessions are refused", async () => {
    const { app } = await createTestApp();
    const teen = await reschedule(app, "ST014", "teen", "S005", "2027-03-10T11:00:00+05:30");
    expect(teen.status).toBe(403);

    const stranger = await reschedule(app, "P001", "parent", "S005", "2027-03-10T11:00:00+05:30");
    expect(stranger.status).toBe(403);

    const missing = await reschedule(app, "P014", "parent", "S999", "2027-03-10T11:00:00+05:30");
    expect(missing.status).toBe(404);

    const cancelled = await reschedule(app, "P005", "parent", "S009", "2027-03-10T11:00:00+05:30");
    expect(cancelled.status).toBe(400);
    expect(cancelled.body.error.message).toMatch(/scheduled/i);

    const completed = await reschedule(app, "P001", "parent", "S013", "2027-03-10T11:00:00+05:30");
    expect(completed.status).toBe(400);
  });

  test("notice, future time, no-op, and offset rules are enforced", async () => {
    const { app, store } = await createTestApp();
    const tooSoon = await reschedule(app, "P008", "parent", "S007", "2027-04-01T10:00:00+05:30");
    expect(tooSoon.status).toBe(400);
    expect(tooSoon.body.error.message).toMatch(/12 hours/);

    const past = await reschedule(app, "P014", "parent", "S005", "2026-12-20T12:00:00+05:30");
    expect(past.status).toBe(400);
    expect(past.body.error.message).toMatch(/future/);

    const same = await reschedule(app, "P014", "parent", "S005", "2026-12-29T16:30:00+05:30");
    expect(same.status).toBe(400);
    expect(same.body.error.message).toMatch(/already scheduled/);

    const noOffset = await reschedule(app, "P014", "parent", "S005", "2026-12-28T17:30:00");
    expect(noOffset.status).toBe(400);

    const session = store.sessionsById.get("S005");
    session.startMs = store.clock.nowMs + TWELVE_HOURS_MS;
    session.source.start = "2026-12-21T22:00:00+05:30";
    const exact = await reschedule(app, "P014", "parent", "S005", "2027-04-02T10:00:00+05:30");
    expect(exact.status).toBe(200);
  });

  test("student and mentor overlaps are rejected and do not use a monthly slot", async () => {
    const { app, store } = await createTestApp();
    const studentClash = await reschedule(app, "P014", "parent", "S005", "2026-12-26T18:15:00+05:30");
    expect(studentClash.status).toBe(400);
    expect(studentClash.body.error.message).toMatch(/conflicts/);

    const mentorClash = await reschedule(app, "P014", "parent", "S005", "2026-12-29T17:30:00+05:30");
    expect(mentorClash.status).toBe(400);

    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
    const ok = await reschedule(app, "P014", "parent", "S005", "2026-12-28T17:30:00+05:30");
    expect(ok.status).toBe(200);
    expect(await readActions(store.paths.actionLogPath)).toHaveLength(1);
  });

  test("the monthly limit is shared by callers and follows the Asia/Kolkata month", async () => {
    const first = await createTestApp();
    const times = ["2027-05-01T10:00:00+05:30", "2027-05-02T10:00:00+05:30", "2027-05-03T10:00:00+05:30"];
    expect((await reschedule(first.app, "P014", "parent", "S005", times[0])).status).toBe(200);
    expect((await reschedule(first.app, "C02", "coach", "S005", times[1])).status).toBe(200);
    expect((await reschedule(first.app, "P014", "parent", "S005", times[2])).status).toBe(200);
    const blocked = await reschedule(first.app, "C02", "coach", "S005", "2027-05-04T10:00:00+05:30");
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toMatch(/3 times/);
    expect(await readActions(first.store.paths.actionLogPath)).toHaveLength(3);

    const decemberEdge = await createTestApp();
    await writeActions(
      decemberEdge.store.paths.actionLogPath,
      [1, 2, 3].map((index) => ({
        action_id: `dec-${index}`,
        action: "reschedule_session",
        timestamp: "2026-12-31T18:29:00Z",
        student_id: "ST014",
      })),
    );
    const stillDecember = await reschedule(decemberEdge.app, "P014", "parent", "S005", "2027-05-06T10:00:00+05:30");
    expect(stillDecember.status).toBe(400);

    const januaryEdge = await createTestApp();
    await writeActions(
      januaryEdge.store.paths.actionLogPath,
      [1, 2, 3].map((index) => ({
        action_id: `jan-${index}`,
        action: "reschedule_session",
        timestamp: "2026-12-31T18:30:00Z",
        student_id: "ST014",
      })),
    );
    const nextMonth = await reschedule(januaryEdge.app, "P014", "parent", "S005", "2027-05-07T10:00:00+05:30");
    expect(nextMonth.status).toBe(200);
  });

  test("concurrent reschedules cannot pass the monthly limit", async () => {
    const { app, store } = await createTestApp();
    expect((await reschedule(app, "P014", "parent", "S005", "2027-06-01T10:00:00+05:30")).status).toBe(200);
    expect((await reschedule(app, "P014", "parent", "S005", "2027-06-02T10:00:00+05:30")).status).toBe(200);
    const [left, right] = await Promise.all([
      reschedule(app, "P014", "parent", "S005", "2027-06-03T10:00:00+05:30"),
      reschedule(app, "C02", "coach", "S005", "2027-06-04T10:00:00+05:30"),
    ]);
    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([200, 400]);
    expect(await readActions(store.paths.actionLogPath)).toHaveLength(3);
  });
});
