import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readActions } from "../src/services/actionLogger.js";
import { callTool, createTestApp } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("escalate_to_coach", () => {
  test("the sample call opens a task for the assigned coach", async () => {
    const { app, store } = await createTestApp();
    const samples = JSON.parse(await fs.readFile(path.join(root, "data", "original", "sample_calls.json"), "utf8"));
    const sample = samples.find((entry) => entry.tool === "escalate_to_coach");
    const response = await callTool(app, "escalate_to_coach", sample.request);
    expect(response.status).toBe(200);
    expect(response.body.data.task).toEqual({
      task_id: expect.any(String),
      student_id: "ST009",
      coach_id: "C02",
      reason: "mentor_change",
    });
    expect(response.body.data.already_exists).toBeUndefined();
    const actions = await readActions(store.paths.actionLogPath);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual(
      expect.objectContaining({
        action: "escalate_to_coach",
        actor_id: "P009",
        student_id: "ST009",
        coach_id: "C02",
        reason: "mentor_change",
        status: "open",
        timestamp: "2026-12-21T10:00:00+05:30",
        task_id: response.body.data.task.task_id,
      }),
    );
  });

  test("a duplicate open escalation returns the same task and does not append", async () => {
    const { app, store } = await createTestApp();
    const body = {
      caller_id: "ST009",
      role: "teen",
      args: { student_id: "ST009", reason: "progress_concern", summary: "Needs a check-in." },
    };
    const first = await callTool(app, "escalate_to_coach", body);
    const second = await callTool(app, "escalate_to_coach", body);
    expect(second.status).toBe(200);
    expect(second.body.data.already_exists).toBe(true);
    expect(second.body.data.task.task_id).toBe(first.body.data.task.task_id);
    expect(await readActions(store.paths.actionLogPath)).toHaveLength(1);
  });

  test("a different reason can still be opened", async () => {
    const { app, store } = await createTestApp();
    await callTool(app, "escalate_to_coach", {
      caller_id: "C02",
      role: "coach",
      args: { student_id: "ST009", reason: "scheduling_issue", summary: "Evenings only." },
    });
    const other = await callTool(app, "escalate_to_coach", {
      caller_id: "P009",
      role: "parent",
      args: { student_id: "ST009", reason: "other", summary: "Please call." },
    });
    expect(other.status).toBe(200);
    expect(other.body.data.already_exists).toBeUndefined();
    expect(await readActions(store.paths.actionLogPath)).toHaveLength(2);
  });

  test("missing coaches, bad reasons, long summaries, and strangers are refused", async () => {
    const { app, store } = await createTestApp();
    store.studentsById.get("ST015").coachId = null;
    store.studentsById.get("ST015").source.coach_id = null;
    const missingCoach = await callTool(app, "escalate_to_coach", {
      caller_id: "P015",
      role: "parent",
      args: { student_id: "ST015", reason: "other", summary: "Who is the coach?" },
    });
    expect(missingCoach.status).toBe(404);

    const badReason = await callTool(app, "escalate_to_coach", {
      caller_id: "P009",
      role: "parent",
      args: { student_id: "ST009", reason: "urgent", summary: "Now." },
    });
    expect(badReason.status).toBe(400);

    const longSummary = await callTool(app, "escalate_to_coach", {
      caller_id: "P009",
      role: "parent",
      args: { student_id: "ST009", reason: "other", summary: "x".repeat(2001) },
    });
    expect(longSummary.status).toBe(400);

    const stranger = await callTool(app, "escalate_to_coach", {
      caller_id: "P001",
      role: "parent",
      args: { student_id: "ST009", reason: "other", summary: "Not my child." },
    });
    expect(stranger.status).toBe(403);
    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
  });
});

describe("log_feedback", () => {
  test("the sample call records feedback for the teen", async () => {
    const { app, store } = await createTestApp();
    const samples = JSON.parse(await fs.readFile(path.join(root, "data", "original", "sample_calls.json"), "utf8"));
    const sample = samples.find((entry) => entry.tool === "log_feedback");
    const response = await callTool(app, "log_feedback", sample.request);
    expect(response.status).toBe(200);
    expect(response.body.data.feedback).toEqual({
      feedback_id: expect.any(String),
      student_id: "ST010",
    });
    const progress = await callTool(app, "get_progress", {
      caller_id: "ST010",
      role: "teen",
      args: { student_id: "ST010" },
    });
    expect(JSON.stringify(progress.body)).not.toContain("too fast");
    const actions = await readActions(store.paths.actionLogPath);
    expect(actions[0]).toEqual(
      expect.objectContaining({
        action: "log_feedback",
        actor_id: "ST010",
        actor_role: "teen",
        text: sample.request.args.text,
        timestamp: "2026-12-21T10:00:00+05:30",
      }),
    );
  });

  test("parents and assigned coaches can log feedback for their student", async () => {
    const { app } = await createTestApp();
    const parent = await callTool(app, "log_feedback", {
      caller_id: "P010",
      role: "parent",
      args: { student_id: "ST010", text: "Please slow down." },
    });
    const coach = await callTool(app, "log_feedback", {
      caller_id: "C03",
      role: "coach",
      args: { student_id: "ST010", text: "I will adjust the pace." },
    });
    expect(parent.status).toBe(200);
    expect(coach.status).toBe(200);
    expect(parent.body.data.feedback.feedback_id).not.toBe(coach.body.data.feedback.feedback_id);
  });

  test("unrelated callers and empty or oversized text are rejected", async () => {
    const { app, store } = await createTestApp();
    const stranger = await callTool(app, "log_feedback", {
      caller_id: "P001",
      role: "parent",
      args: { student_id: "ST010", text: "Not my child." },
    });
    expect(stranger.status).toBe(403);

    const empty = await callTool(app, "log_feedback", {
      caller_id: "ST010",
      role: "teen",
      args: { student_id: "ST010", text: "   " },
    });
    expect(empty.status).toBe(400);

    const huge = await callTool(app, "log_feedback", {
      caller_id: "ST010",
      role: "teen",
      args: { student_id: "ST010", text: "y".repeat(2001) },
    });
    expect(huge.status).toBe(400);
    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
  });
});
