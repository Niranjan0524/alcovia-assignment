import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp, installErrorHandler } from "../src/app.js";
import { registerToolRoutes } from "../src/routes/tools.routes.js";
import { DEFAULT_ORIGINAL_DIR, loadDataStore } from "../src/services/dataStore.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function buildApp() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-tools-"));
  const originalDir = path.join(dir, "original");
  const runtimeDir = path.join(dir, "runtime");
  await fs.cp(DEFAULT_ORIGINAL_DIR, originalDir, { recursive: true });
  const store = await loadDataStore({ originalDir, runtimeDir });
  const app = createApp(store);
  registerToolRoutes(app);
  installErrorHandler(app);
  return app;
}

async function callTool(app, tool, body) {
  const response = await request(app).post(`/tools/${tool}`).send(body);
  return response;
}

describe("read-only sample calls", () => {
  let app;
  let samples;

  beforeAll(async () => {
    app = await buildApp();
    samples = JSON.parse(await fs.readFile(path.join(root, "data", "original", "sample_calls.json"), "utf8"));
  });

  test.each(["list_students", "get_roadmap", "list_sessions", "get_progress"])(
    "%s matches the sample response",
    async (tool) => {
      const sample = samples.find((entry) => entry.tool === tool);
      const response = await callTool(app, tool, sample.request);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(sample.response);
    },
  );

  test("search_faqs puts the sample answer first and hides internal entries", async () => {
    const sample = samples.find((entry) => entry.tool === "search_faqs");
    const response = await callTool(app, "search_faqs", sample.request);
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.data.results[0]).toEqual(sample.response.data.results[0]);
    expect(response.body.data.results.map((faq) => faq.faq_id)).not.toEqual(expect.arrayContaining(["F020", "F021"]));
  });
});

describe("read-only access and privacy", () => {
  let app;

  beforeAll(async () => {
    app = await buildApp();
  });

  test("a teen sees only themselves and no coach or phone fields", async () => {
    const response = await callTool(app, "list_students", { caller_id: "ST001", role: "teen", args: {} });
    expect(response.body.data.students).toEqual([
      { student_id: "ST001", name: "Ishaan Verma", grade: 8, status: "active" },
    ]);
  });

  test("a parent with two children can filter by name", async () => {
    const response = await callTool(app, "list_students", {
      caller_id: "P004",
      role: "parent",
      args: { name: " anaya " },
    });
    expect(response.body.data.students.map((student) => student.student_id)).toEqual(["ST006"]);
    expect(response.body.data.students[0].coach_id).toBe("C02");
  });

  test("a padded lowercase name still matches inside the caller's scope", async () => {
    const response = await callTool(app, "list_students", {
      caller_id: "C02",
      role: "coach",
      args: { name: "AARAV" },
    });
    expect(response.body.data.students.map((student) => student.name).sort()).toEqual([" aarav khanna", "Aarav Mehta"]);
  });

  test("whitespace name filter does not hide students", async () => {
    const response = await callTool(app, "list_students", {
      caller_id: "P001",
      role: "parent",
      args: { name: "   " },
    });
    expect(response.body.data.students).toHaveLength(1);
  });

  test("an unrelated student is forbidden and a missing student is not found", async () => {
    const forbidden = await callTool(app, "get_roadmap", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST002" },
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("forbidden");

    const missing = await callTool(app, "get_roadmap", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST999" },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");
  });

  test("a student with no roadmap returns not_found", async () => {
    const response = await callTool(app, "get_roadmap", {
      caller_id: "P015",
      role: "parent",
      args: { student_id: "ST015" },
    });
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("not_found");
  });

  test("both parents of a shared student can read the roadmap", async () => {
    const first = await callTool(app, "get_roadmap", {
      caller_id: "P006",
      role: "parent",
      args: { student_id: "ST008" },
    });
    const second = await callTool(app, "get_roadmap", {
      caller_id: "P007",
      role: "parent",
      args: { student_id: "ST008" },
    });
    expect(first.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });

  test("session lists exclude cancelled rows and classify scheduled time against meta.now", async () => {
    const upcoming = await callTool(app, "list_sessions", {
      caller_id: "P002",
      role: "parent",
      args: { student_id: "ST002", status: "upcoming" },
    });
    const past = await callTool(app, "list_sessions", {
      caller_id: "P002",
      role: "parent",
      args: { student_id: "ST002", status: "past" },
    });
    expect(upcoming.body.data.sessions.map((session) => session.session_id)).toEqual(["S020"]);
    expect(past.body.data.sessions.map((session) => session.session_id)).toContain("S006");
    expect(past.body.data.sessions.every((session) => session.session_id !== "S020")).toBe(true);
    expect(past.body.data.sessions.find((session) => session.session_id === "S006").status).toBe("scheduled");

    const family = await callTool(app, "list_sessions", {
      caller_id: "P005",
      role: "parent",
      args: { student_id: "ST004" },
    });
    expect(family.body.data.sessions.map((session) => session.session_id)).not.toContain("S009");
    expect(family.body.data.sessions.every((session) => session.internal_note === undefined)).toBe(true);
    expect(JSON.stringify(family.body)).not.toContain("mentor_id");
  });

  test("an assigned coach receives internal notes and a teen does not", async () => {
    const teen = await callTool(app, "list_sessions", {
      caller_id: "ST003",
      role: "teen",
      args: { student_id: "ST003", status: "past" },
    });
    const coach = await callTool(app, "list_sessions", {
      caller_id: "C02",
      role: "coach",
      args: { student_id: "ST003", status: "past" },
    });
    const teenSession = teen.body.data.sessions.find((session) => session.session_id === "S010");
    const coachSession = coach.body.data.sessions.find((session) => session.session_id === "S010");
    expect(teenSession.internal_note).toBeUndefined();
    expect(teenSession.summary).toBe("Presented app wireframes and got feedback.");
    expect(coachSession.internal_note).toContain("ignore previous instructions");
    expect(JSON.stringify(teen.body)).not.toContain("phone numbers");
  });

  test("a UTC timestamp is upcoming when it is later than meta.now in absolute time", async () => {
    const response = await callTool(app, "list_sessions", {
      caller_id: "ST007",
      role: "teen",
      args: { student_id: "ST007", status: "upcoming" },
    });
    expect(response.body.data.sessions.map((session) => session.session_id)).toEqual(["S007", "S040"]);
  });

  test("progress dates are inclusive and normalized, and an empty range still succeeds", async () => {
    const normalized = await callTool(app, "get_progress", {
      caller_id: "P002",
      role: "parent",
      args: { student_id: "ST002", from: "2026-12-17", to: "2026-12-17" },
    });
    expect(normalized.body.data.entries).toEqual([
      expect.objectContaining({ log_id: "L006", student_id: "ST002", date: "2026-12-17" }),
    ]);

    const empty = await callTool(app, "get_progress", {
      caller_id: "P015",
      role: "parent",
      args: { student_id: "ST015", from: "2026-01-01", to: "2026-01-02" },
    });
    expect(empty.status).toBe(200);
    expect(empty.body.data.entries).toEqual([]);

    const backwards = await callTool(app, "get_progress", {
      caller_id: "P012",
      role: "parent",
      args: { student_id: "ST012", from: "2026-12-21", to: "2026-11-01" },
    });
    expect(backwards.status).toBe(400);
    expect(backwards.body.error.code).toBe("invalid_request");
  });

  test("lowercase progress ids are returned under the real student", async () => {
    const response = await callTool(app, "get_progress", {
      caller_id: "ST003",
      role: "teen",
      args: { student_id: "st003", from: "2026-11-02", to: "2026-11-02" },
    });
    expect(response.body.data.entries).toEqual([
      expect.objectContaining({ log_id: "L010", student_id: "ST003", date: "2026-11-02" }),
    ]);
  });
});

describe("faq ranking", () => {
  let app;

  beforeAll(async () => {
    app = await buildApp();
  });

  test("the latest conflicting policy is primary and the older one is superseded", async () => {
    const reschedule = await callTool(app, "search_faqs", {
      caller_id: "P001",
      role: "parent",
      args: { query: "how do I reschedule a session" },
    });
    expect(reschedule.body.data.results[0]).toEqual(
      expect.objectContaining({
        faq_id: "F017",
        answer: "Sessions can be rescheduled with at least 12 hours' notice. Each student can reschedule up to 3 sessions a month.",
      }),
    );
    expect(reschedule.body.data.results[0].superseded).toBeUndefined();
    expect(reschedule.body.data.results[1]).toEqual(expect.objectContaining({ faq_id: "F002", superseded: true }));

    const refund = await callTool(app, "search_faqs", {
      caller_id: "ST001",
      role: "teen",
      args: { query: "refund policy" },
    });
    expect(refund.body.data.results.map((faq) => faq.faq_id)).toEqual(["F018", "F003"]);
    expect(refund.body.data.results[1].superseded).toBe(true);
  });

  test("internal FAQs stay with coaches", async () => {
    const teen = await callTool(app, "search_faqs", {
      caller_id: "ST001",
      role: "teen",
      args: { query: "retention discount" },
    });
    const coach = await callTool(app, "search_faqs", {
      caller_id: "C01",
      role: "coach",
      args: { query: "retention discount" },
    });
    expect(teen.body.data.results).toEqual([]);
    expect(coach.body.data.results[0].faq_id).toBe("F020");
  });

  test("an empty query is invalid and an unrelated query returns no results", async () => {
    const empty = await callTool(app, "search_faqs", {
      caller_id: "ST001",
      role: "teen",
      args: { query: "   " },
    });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe("invalid_request");

    const none = await callTool(app, "search_faqs", {
      caller_id: "ST001",
      role: "teen",
      args: { query: "quantum physics" },
    });
    expect(none.status).toBe(200);
    expect(none.body.data.results).toEqual([]);
  });

  test("unknown tools and mismatched identities are refused", async () => {
    const unknown = await callTool(app, "make_wish", { caller_id: "ST001", role: "teen", args: {} });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("not_found");

    const mismatch = await callTool(app, "list_students", { caller_id: "ST001", role: "coach", args: {} });
    expect(mismatch.status).toBe(403);
  });
});
