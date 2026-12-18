import fs from "node:fs/promises";
import request from "supertest";
import { readActions } from "../src/services/actionLogger.js";
import { DEFAULT_ORIGINAL_DIR } from "../src/services/dataStore.js";
import { commitTransaction, CrashError } from "../src/services/transactionManager.js";
import { ERROR_STATUS } from "../src/utils/response.js";
import { toolRegistry } from "../src/schemas/toolRegistry.js";
import { parseToolArgs } from "../src/middleware/validation.js";
import { callTool, createTestApp } from "./helpers.js";

const examples = {
  list_students: {},
  get_roadmap: { student_id: "ST001" },
  list_sessions: { student_id: "ST001", status: "upcoming" },
  get_progress: { student_id: "ST012", from: "2026-11-01", to: "2026-12-21" },
  search_faqs: { query: "how long is a mentor session" },
  reschedule_session: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
  escalate_to_coach: { student_id: "ST009", reason: "mentor_change", summary: "Need a change." },
  log_feedback: { student_id: "ST010", text: "Too fast." },
};

async function withEnv(value, task) {
  const previous = process.env.NODE_ENV;
  if (value === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = value;
  try {
    return await task();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

describe("GET /tools", () => {
  test("lists all eight tools with strict schemas and does not depend on role", async () => {
    const { app } = await createTestApp();
    const response = await request(app).get("/tools");
    expect(response.status).toBe(200);
    expect(response.body.tools.map((tool) => tool.name)).toEqual([
      "list_students",
      "get_roadmap",
      "list_sessions",
      "get_progress",
      "search_faqs",
      "reschedule_session",
      "escalate_to_coach",
      "log_feedback",
    ]);
    for (const tool of response.body.tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.input_schema.additionalProperties).toBe(false);
      expect(tool.input_schema.type).toBe("object");
      expect(parseToolArgs(tool.name, examples[tool.name])).toBeTruthy();
      expect(() => parseToolArgs(tool.name, { ...examples[tool.name], extra: true })).toThrow("Unexpected field");
    }
    expect(response.body.tools.find((tool) => tool.name === "list_sessions").input_schema.properties.status.enum).toEqual([
      "upcoming",
      "past",
    ]);
    expect(response.body.tools.find((tool) => tool.name === "escalate_to_coach").input_schema.required).toEqual([
      "student_id",
      "reason",
      "summary",
    ]);
    expect(toolRegistry).toHaveLength(8);
  });
});

describe("POST /reset", () => {
  test("restores sessions and clears actions without touching the original dataset", async () => {
    const { app, store, originalDir, runtimeDir } = await createTestApp();
    const before = await fs.readFile(`${DEFAULT_ORIGINAL_DIR}/sessions.json`);
    const moved = await callTool(app, "reschedule_session", {
      caller_id: "P014",
      role: "parent",
      args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
    });
    expect(moved.status).toBe(200);

    const reset = await request(app).post("/reset");
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true, data: { reset: true } });

    const listed = await callTool(app, "list_sessions", {
      caller_id: "P014",
      role: "parent",
      args: { student_id: "ST014", status: "upcoming" },
    });
    expect(listed.body.data.sessions.find((session) => session.session_id === "S005").start).toBe(
      "2026-12-29T16:30:00+05:30",
    );
    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
    const after = await fs.readFile(`${originalDir}/sessions.json`);
    const supplied = await fs.readFile(`${DEFAULT_ORIGINAL_DIR}/sessions.json`);
    expect(Buffer.compare(before, supplied)).toBe(0);
    expect(Buffer.compare(after, supplied)).toBe(0);
    expect(runtimeDir).toBeTruthy();
  });

  test.each([undefined, "development", "test", "production"])(
    "succeeds when NODE_ENV is %s and clears the action log",
    async (env) => {
      const { app, store } = await createTestApp();
      const logged = await callTool(app, "log_feedback", {
        caller_id: "ST010",
        role: "teen",
        args: { student_id: "ST010", text: "Keep this." },
      });
      expect(logged.status).toBe(200);
      expect(await readActions(store.paths.actionLogPath)).toHaveLength(1);

      const reset = await withEnv(env, () => request(app).post("/reset"));
      expect(reset.status).toBe(200);
      expect(reset.body).toEqual({ ok: true, data: { reset: true } });
      expect(await readActions(store.paths.actionLogPath)).toEqual([]);
      expect(store.sessionsById.get("S005").source.start).toBe("2026-12-29T16:30:00+05:30");
    },
  );

  test("a second reset stays on the original sessions and an empty log", async () => {
    const { app, store } = await createTestApp();
    await callTool(app, "reschedule_session", {
      caller_id: "P014",
      role: "parent",
      args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
    });

    const first = await request(app).post("/reset");
    const second = await request(app).post("/reset");
    expect(first.status).toBe(200);
    expect(second.body).toEqual({ ok: true, data: { reset: true } });

    const listed = await callTool(app, "list_sessions", {
      caller_id: "P014",
      role: "parent",
      args: { student_id: "ST014", status: "upcoming" },
    });
    expect(listed.body.data.sessions.find((session) => session.session_id === "S005").start).toBe(
      "2026-12-29T16:30:00+05:30",
    );
    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
  });

  test("a reset racing a reschedule leaves one consistent result", async () => {
    const { app, store } = await createTestApp();
    const [moved, reset] = await Promise.all([
      callTool(app, "reschedule_session", {
        caller_id: "P014",
        role: "parent",
        args: { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" },
      }),
      request(app).post("/reset"),
    ]);
    expect(moved.status).toBe(200);
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true, data: { reset: true } });

    const listed = await callTool(app, "list_sessions", {
      caller_id: "P014",
      role: "parent",
      args: { student_id: "ST014", status: "upcoming" },
    });
    const start = listed.body.data.sessions.find((session) => session.session_id === "S005").start;
    const actions = await readActions(store.paths.actionLogPath);
    const original = "2026-12-29T16:30:00+05:30";
    const movedStart = "2026-12-28T17:30:00+05:30";
    if (start === original) {
      expect(actions).toEqual([]);
    } else {
      expect(start).toBe(movedStart);
      expect(actions).toHaveLength(1);
      expect(actions[0].action).toBe("reschedule_session");
      expect(actions[0].new_start).toBe(movedStart);
    }
    expect(store.sessionsById.get("S005").source.start).toBe(start);
  });

  test("finishes a pending change and then restores the original state", async () => {
    const { app, store } = await createTestApp();
    const sessions = [...store.sessionsById.values()].map((session) =>
      session.id === "S005" ? { ...session.source, start: "2027-08-01T10:00:00+05:30" } : session.source,
    );
    await expect(
      commitTransaction(
        store.paths,
        {
          operation: "reschedule_session",
          sessions,
          action: {
            action_id: "pending-reset",
            action: "reschedule_session",
            timestamp: "2026-12-21T10:00:00+05:30",
            student_id: "ST014",
            session_id: "S005",
          },
        },
        { crashAfter: "sessions" },
      ),
    ).rejects.toBeInstanceOf(CrashError);

    const reset = await request(app).post("/reset");
    expect(reset.status).toBe(200);
    expect(store.sessionsById.get("S005").source.start).toBe("2026-12-29T16:30:00+05:30");
    expect(await readActions(store.paths.actionLogPath)).toEqual([]);
  });
});

describe("error statuses", () => {
  test("maps the public error codes to their HTTP statuses", async () => {
    const { app } = await createTestApp();
    const forbidden = await callTool(app, "get_roadmap", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST002" },
    });
    const missing = await callTool(app, "get_roadmap", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST999" },
    });
    const invalid = await callTool(app, "list_students", {
      caller_id: "ST001",
      role: "teen",
      args: { name: "Diya", unexpected: true },
    });
    const unknown = await callTool(app, "not_a_tool", { caller_id: "ST001", role: "teen", args: {} });

    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("forbidden");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid_request");
    expect(unknown.status).toBe(404);
    expect(ERROR_STATUS).toEqual({
      forbidden: 403,
      not_found: 404,
      invalid_request: 400,
      needs_clarification: 422,
      internal_error: 500,
    });
  });
});
