import request from "supertest";
import { readActions } from "../src/services/actionLogger.js";
import { loadDataStore } from "../src/services/dataStore.js";
import { callTool, createTestApp } from "./helpers.js";

async function reload(originalDir, runtimeDir) {
  return loadDataStore({ originalDir, runtimeDir });
}

describe("persistence across restart", () => {
  test("a reschedule, escalation, and feedback record survive a new process load", async () => {
    const { app, originalDir, runtimeDir } = await createTestApp();
    const moved = await callTool(app, "reschedule_session", {
      caller_id: "P014",
      role: "parent",
      args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
    });
    const task = await callTool(app, "escalate_to_coach", {
      caller_id: "P009",
      role: "parent",
      args: { student_id: "ST009", reason: "mentor_change", summary: "Evenings only." },
    });
    const feedback = await callTool(app, "log_feedback", {
      caller_id: "ST010",
      role: "teen",
      args: { student_id: "ST010", text: "The last workshop was too fast." },
    });
    expect(moved.status).toBe(200);
    expect(task.status).toBe(200);
    expect(feedback.status).toBe(200);

    const restarted = await reload(originalDir, runtimeDir);
    expect(restarted.sessionsById.get("S005").source.start).toBe("2026-12-28T17:30:00+05:30");
    const actions = await readActions(restarted.paths.actionLogPath);
    expect(actions.map((entry) => entry.action)).toEqual(["reschedule_session", "escalate_to_coach", "log_feedback"]);

    const again = await callTool(app, "escalate_to_coach", {
      caller_id: "P009",
      role: "parent",
      args: { student_id: "ST009", reason: "mentor_change", summary: "Evenings only." },
    });
    expect(again.body.data.already_exists).toBe(true);
    expect(again.body.data.task.task_id).toBe(task.body.data.task.task_id);
    expect(await readActions(restarted.paths.actionLogPath)).toHaveLength(3);
  });

  test("reset state is what a restarted process serves", async () => {
    const { app, originalDir, runtimeDir } = await createTestApp();
    await callTool(app, "reschedule_session", {
      caller_id: "C02",
      role: "coach",
      args: { session_id: "S005", new_datetime: "2027-04-04T10:00:00+05:30" },
    });
    expect((await request(app).post("/reset")).status).toBe(200);

    const restarted = await reload(originalDir, runtimeDir);
    expect(restarted.sessionsById.get("S005").source.start).toBe("2026-12-29T16:30:00+05:30");
    expect(await readActions(restarted.paths.actionLogPath)).toEqual([]);
  });
});
