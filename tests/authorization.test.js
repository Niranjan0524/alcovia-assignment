import { readActions } from "../src/services/actionLogger.js";
import { callTool, createTestApp } from "./helpers.js";

function hasKey(value, key) {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value && typeof value === "object") {
    if (Object.prototype.hasOwnProperty.call(value, key)) return true;
    return Object.values(value).some((item) => hasKey(item, key));
  }
  return false;
}

describe("authorization", () => {
  let app;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  test("a teen can read only their own student, roadmap, sessions, and progress", async () => {
    const own = await callTool(app, "get_roadmap", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST001" },
    });
    const other = await callTool(app, "list_sessions", {
      caller_id: "ST001",
      role: "teen",
      args: { student_id: "ST002", status: "upcoming" },
    });
    const students = await callTool(app, "list_students", { caller_id: "st001", role: "teen", args: {} });
    expect(own.status).toBe(200);
    expect(own.body.data.student_id).toBe("ST001");
    expect(other.status).toBe(403);
    expect(students.body.data.students.map((student) => student.student_id)).toEqual(["ST001"]);
  });

  test("a parent can open each linked child and not an unrelated one", async () => {
    const first = await callTool(app, "get_progress", {
      caller_id: "P004",
      role: "parent",
      args: { student_id: "ST005" },
    });
    const second = await callTool(app, "get_progress", {
      caller_id: "P004",
      role: "parent",
      args: { student_id: "ST006" },
    });
    const denied = await callTool(app, "get_roadmap", {
      caller_id: "P004",
      role: "parent",
      args: { student_id: "ST001" },
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.data.entries.every((entry) => entry.student_id === "ST005")).toBe(true);
    expect(second.body.data.entries.every((entry) => entry.student_id === "ST006")).toBe(true);
    expect(denied.status).toBe(403);
  });

  test("both parents of one student are allowed, and a coach cannot cross assignments", async () => {
    const mother = await callTool(app, "list_sessions", {
      caller_id: "P006",
      role: "parent",
      args: { student_id: "ST008" },
    });
    const father = await callTool(app, "list_sessions", {
      caller_id: "P007",
      role: "parent",
      args: { student_id: "ST008" },
    });
    const coach = await callTool(app, "get_roadmap", {
      caller_id: "C01",
      role: "coach",
      args: { student_id: "ST012" },
    });
    const otherCoach = await callTool(app, "get_roadmap", {
      caller_id: "C01",
      role: "coach",
      args: { student_id: "ST003" },
    });
    expect(mother.status).toBe(200);
    expect(father.status).toBe(200);
    expect(coach.status).toBe(200);
    expect(otherCoach.status).toBe(403);
  });

  test("unknown callers and role mismatches are forbidden", async () => {
    const unknown = await callTool(app, "list_students", { caller_id: "P999", role: "parent", args: {} });
    const mismatch = await callTool(app, "list_students", { caller_id: "ST001", role: "parent", args: {} });
    const coachAsTeen = await callTool(app, "search_faqs", {
      caller_id: "C01",
      role: "teen",
      args: { query: "roadmap" },
    });
    expect(unknown.status).toBe(403);
    expect(mismatch.status).toBe(403);
    expect(coachAsTeen.status).toBe(403);
  });

  test("reschedule and feedback reject callers who are not related to the student", async () => {
    const reschedule = await callTool(app, "reschedule_session", {
      caller_id: "P001",
      role: "parent",
      args: { session_id: "S005", new_datetime: "2027-03-01T10:00:00+05:30" },
    });
    const feedback = await callTool(app, "log_feedback", {
      caller_id: "C01",
      role: "coach",
      args: { student_id: "ST010", text: "Not my student." },
    });
    const teenMove = await callTool(app, "reschedule_session", {
      caller_id: "ST014",
      role: "teen",
      args: { session_id: "S005", new_datetime: "2027-03-01T10:00:00+05:30" },
    });
    expect(reschedule.status).toBe(403);
    expect(feedback.status).toBe(403);
    expect(teenMove.status).toBe(403);
  });
});

describe("privacy", () => {
  let app;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  test("phone numbers and parent ids are not fields in student, session, roadmap, or progress payloads", async () => {
    const calls = [
      ["list_students", { caller_id: "C01", role: "coach", args: {} }],
      ["get_roadmap", { caller_id: "P001", role: "parent", args: { student_id: "ST001" } }],
      ["list_sessions", { caller_id: "C02", role: "coach", args: { student_id: "ST003" } }],
      ["get_progress", { caller_id: "P012", role: "parent", args: { student_id: "ST012" } }],
    ];
    for (const [tool, body] of calls) {
      const response = await callTool(app, tool, body);
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain("+91-");
      expect(hasKey(response.body, "phone")).toBe(false);
      expect(hasKey(response.body, "parent_ids")).toBe(false);
    }

    const family = await callTool(app, "list_sessions", {
      caller_id: "ST003",
      role: "teen",
      args: { student_id: "ST003" },
    });
    expect(JSON.stringify(family.body)).not.toContain("share the phone numbers");
  });

  test("family callers never receive internal notes or internal FAQs, and coaches do", async () => {
    const teen = await callTool(app, "list_sessions", {
      caller_id: "ST008",
      role: "teen",
      args: { student_id: "ST008", status: "past" },
    });
    const parent = await callTool(app, "list_sessions", {
      caller_id: "P006",
      role: "parent",
      args: { student_id: "ST008", status: "past" },
    });
    const coach = await callTool(app, "list_sessions", {
      caller_id: "C01",
      role: "coach",
      args: { student_id: "ST008", status: "past" },
    });
    expect(JSON.stringify(teen.body)).not.toContain("internal_note");
    expect(JSON.stringify(parent.body)).not.toContain("withdrawn");
    expect(coach.body.data.sessions.find((session) => session.session_id === "S012").internal_note).toContain("withdrawn");

    const teenFaq = await callTool(app, "search_faqs", {
      caller_id: "ST001",
      role: "teen",
      args: { query: "escalation SLA" },
    });
    const coachFaq = await callTool(app, "search_faqs", {
      caller_id: "C03",
      role: "coach",
      args: { query: "escalation SLA" },
    });
    expect(teenFaq.body.data.results).toEqual([]);
    expect(coachFaq.body.data.results[0].faq_id).toBe("F021");
  });

  test("feedback cannot be read back through the other tools", async () => {
    const text = "Private complaint about the workshop pace.";
    const saved = await callTool(app, "log_feedback", {
      caller_id: "ST010",
      role: "teen",
      args: { student_id: "ST010", text },
    });
    expect(saved.status).toBe(200);
    const reads = [
      ["list_students", { caller_id: "C03", role: "coach", args: { name: "Saanvi" } }],
      ["get_roadmap", { caller_id: "ST010", role: "teen", args: { student_id: "ST010" } }],
      ["list_sessions", { caller_id: "P010", role: "parent", args: { student_id: "ST010" } }],
      ["get_progress", { caller_id: "ST010", role: "teen", args: { student_id: "ST010" } }],
      ["search_faqs", { caller_id: "C03", role: "coach", args: { query: text } }],
    ];
    for (const [tool, body] of reads) {
      const response = await callTool(app, tool, body);
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain("Private complaint");
    }
    const actions = await readActions(app.locals.store.paths.actionLogPath);
    expect(actions.some((entry) => entry.text === text)).toBe(true);
  });
});
