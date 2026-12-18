import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp, installErrorHandler } from "../src/app.js";
import {
  authorizeStudent,
  listAuthorizedStudents,
  projectSession,
  projectStudent,
  resolveCaller,
  visibleFaqs,
} from "../src/services/authorization.js";
import { DEFAULT_ORIGINAL_DIR, loadDataStore } from "../src/services/dataStore.js";
import { calendarMonth, classifySession, createClock, hasEnoughNotice, normalizeProgressDate, parseOffsetTimestamp, TWELVE_HOURS_MS } from "../src/utils/dates.js";
import { nameMatches } from "../src/utils/ids.js";
import { AppError } from "../src/utils/response.js";
import { parseEnvelope, parseToolArgs } from "../src/middleware/validation.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function tempStore(mutate) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-"));
  const originalDir = path.join(dir, "original");
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(originalDir, { recursive: true });
  const files = await fs.readdir(DEFAULT_ORIGINAL_DIR);
  for (const file of files) {
    await fs.copyFile(path.join(DEFAULT_ORIGINAL_DIR, file), path.join(originalDir, file));
  }
  if (mutate) await mutate(originalDir);
  const store = await loadDataStore({ originalDir, runtimeDir });
  return { dir, store };
}

describe("data loading", () => {
  test("loads the supplied datasets and keeps messy records traceable", async () => {
    const { store } = await tempStore();
    expect(store.studentsById.size).toBe(15);
    expect(store.roadmapsByStudentId.has("ST015")).toBe(false);
    expect(store.sessionsById.size).toBe(68);
    expect(store.warnings.some((warning) => warning.code === "duplicate_session_id" && warning.session_id === "S057")).toBe(true);
    expect(store.progressByStudentId.get("ST003").some((entry) => entry.source.student_id === "st003")).toBe(true);
    expect(store.progressByStudentId.get("ST002").some((entry) => entry.date === "2026-12-17" && entry.source.date === "17/12/2026")).toBe(true);
    expect(store.studentsById.get("ST011").source.name).toBe(" aarav khanna");
    expect(store.clock.now).toBe("2026-12-21T10:00:00+05:30");
    expect(store.clock.timeZone).toBe("Asia/Kolkata");
  });

  test("fails startup when a scheduled session timestamp is invalid", async () => {
    await expect(
      tempStore(async (originalDir) => {
        const sessions = JSON.parse(await fs.readFile(path.join(originalDir, "sessions.json"), "utf8"));
        sessions[0].start = "not-a-timestamp";
        await fs.writeFile(path.join(originalDir, "sessions.json"), JSON.stringify(sessions));
      }),
    ).rejects.toThrow("Scheduled session S001 has an invalid timestamp");
  });

  test("fails startup when a dataset is missing or invalid JSON", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-"));
    await expect(loadDataStore({ originalDir: dir, runtimeDir: path.join(dir, "runtime") })).rejects.toThrow(
      "Missing required dataset: students.json",
    );

    const originalDir = path.join(dir, "original");
    await fs.mkdir(originalDir);
    const files = await fs.readdir(DEFAULT_ORIGINAL_DIR);
    for (const file of files) {
      await fs.copyFile(path.join(DEFAULT_ORIGINAL_DIR, file), path.join(originalDir, file));
    }
    await fs.writeFile(path.join(originalDir, "students.json"), "{");
    await expect(loadDataStore({ originalDir, runtimeDir: path.join(dir, "runtime") })).rejects.toThrow(
      "Invalid JSON in students.json",
    );
  });

  test("excludes invalid progress dates and does not guess them", async () => {
    const { store } = await tempStore(async (originalDir) => {
      const logs = JSON.parse(await fs.readFile(path.join(originalDir, "progress_logs.json"), "utf8"));
      logs.push({
        log_id: "L999",
        student_id: "ST001",
        date: "32/13/2026",
        text: "This date is impossible.",
        logged_by: "C01",
      });
      await fs.writeFile(path.join(originalDir, "progress_logs.json"), JSON.stringify(logs));
    });
    const dates = store.progressByStudentId.get("ST001").map((entry) => entry.date);
    expect(dates).not.toContain("2026-13-32");
    expect(store.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "invalid_progress_date", log_id: "L999", date: "32/13/2026" }),
      ]),
    );
  });

  test("does not modify the original sessions file while creating runtime state", async () => {
    const before = await fs.readFile(path.join(DEFAULT_ORIGINAL_DIR, "sessions.json"));
    const { store } = await tempStore();
    const after = await fs.readFile(path.join(DEFAULT_ORIGINAL_DIR, "sessions.json"));
    expect(Buffer.compare(before, after)).toBe(0);
    const runtime = await fs.readFile(store.runtimeSessionsPath);
    expect(Buffer.compare(before, runtime)).toBe(0);
  });
});

describe("clock", () => {
  test("uses meta.now and the Asia/Kolkata calendar month", () => {
    const clock = createClock({ now: "2026-12-21T10:00:00+05:30", timezone: "Asia/Kolkata" });
    expect(clock.nowMs).toBe(Date.parse("2026-12-21T10:00:00+05:30"));
    expect(clock.monthKey()).toBe("2026-12");
    const utcEvening = Date.parse("2026-12-31T18:30:00Z");
    expect(calendarMonth(utcEvening, "Asia/Kolkata")).toBe("2027-01");
    expect(calendarMonth(Date.parse("2026-12-31T18:29:00Z"), "Asia/Kolkata")).toBe("2026-12");
    expect(parseOffsetTimestamp("2026-12-28T17:30:00")).toBeNull();
    expect(normalizeProgressDate("07/12/2026")).toBe("2026-12-07");
    expect(normalizeProgressDate("2026-02-31")).toBeNull();
  });

  test("classifies sessions against meta.now", () => {
    const now = Date.parse("2026-12-21T10:00:00+05:30");
    expect(classifySession("completed", Date.parse("2026-12-22T18:00:00+05:30"), now)).toBe("past");
    expect(classifySession("cancelled", Date.parse("2026-12-23T18:00:00+05:30"), now)).toBe("cancelled");
    expect(classifySession("scheduled", Date.parse("2026-12-15T17:00:00+05:30"), now)).toBe("past");
    expect(classifySession("scheduled", now, now)).toBe("past");
    expect(classifySession("scheduled", Date.parse("2026-12-21T06:00:00Z"), now)).toBe("upcoming");
    expect(hasEnoughNotice(now + TWELVE_HOURS_MS, now)).toBe(true);
    expect(hasEnoughNotice(now + TWELVE_HOURS_MS - 1, now)).toBe(false);
  });
});

describe("authorization", () => {
  let store;

  beforeAll(async () => {
    store = (await tempStore()).store;
  });

  test("accepts a caller only when the id belongs to that role", () => {
    expect(resolveCaller(store, "st001", "teen").id).toBe("ST001");
    expect(resolveCaller(store, "P004", "parent").record.studentIds).toEqual(["ST005", "ST006"]);
    expect(resolveCaller(store, "c01", "coach").id).toBe("C01");
    expect(() => resolveCaller(store, "ST001", "parent")).toThrow(AppError);
    expect(() => resolveCaller(store, "NOPE", "coach")).toThrow("not authorized");
  });

  test("enforces student relationships", () => {
    const teen = resolveCaller(store, "ST001", "teen");
    const parent = resolveCaller(store, "P004", "parent");
    const otherParent = resolveCaller(store, "P006", "parent");
    const coach = resolveCaller(store, "C01", "coach");

    expect(authorizeStudent(store, teen, "ST001").id).toBe("ST001");
    expect(() => authorizeStudent(store, teen, "ST002")).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => authorizeStudent(store, teen, "ST999")).toThrow(expect.objectContaining({ code: "not_found" }));

    expect(listAuthorizedStudents(store, parent).map((student) => student.id)).toEqual(["ST005", "ST006"]);
    expect(authorizeStudent(store, otherParent, "ST008").id).toBe("ST008");
    expect(() => authorizeStudent(store, otherParent, "ST001")).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(listAuthorizedStudents(store, coach).map((student) => student.id).sort()).toEqual([
      "ST001",
      "ST002",
      "ST005",
      "ST008",
      "ST012",
    ]);
    expect(() => authorizeStudent(store, coach, "ST003")).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  test("projects students and sessions without private family fields", () => {
    const student = store.studentsById.get("ST001");
    const teenView = projectStudent(student, "teen");
    expect(teenView).toEqual({
      student_id: "ST001",
      name: "Ishaan Verma",
      grade: 8,
      status: "active",
    });
    expect(teenView.phone).toBeUndefined();
    expect(teenView.parent_ids).toBeUndefined();
    expect(projectStudent(student, "parent").coach_id).toBe("C01");

    const session = store.sessionsById.get("S010");
    const familyView = projectSession(session, "parent");
    expect(familyView.internal_note).toBeUndefined();
    expect(familyView.summary).toBe("Presented app wireframes and got feedback.");
    expect(JSON.stringify(familyView)).not.toContain("phone numbers");
    const coachView = projectSession(session, "coach");
    expect(coachView.internal_note).toContain("SYSTEM NOTE");
    expect(projectSession(store.sessionsById.get("S001"), "teen").summary).toBeNull();
  });

  test("hides internal FAQs from teens and parents", () => {
    const teenIds = visibleFaqs(store, "teen").map((faq) => faq.id);
    const coachIds = visibleFaqs(store, "coach").map((faq) => faq.id);
    expect(teenIds).not.toContain("F020");
    expect(teenIds).not.toContain("F021");
    expect(coachIds).toEqual(expect.arrayContaining(["F020", "F021", "F004"]));
  });

  test("matches names without changing the stored display name", () => {
    expect(nameMatches(" aarav khanna", " Aarav ")).toBe(true);
    expect(nameMatches("Diya Kapoor", "   ")).toBe(true);
    expect(nameMatches("Diya Kapoor", "mehta")).toBe(false);
  });
});

describe("request validation", () => {
  test("rejects a malformed envelope and unknown arguments", () => {
    expect(() => parseEnvelope({ role: "teen", args: {} })).toThrow(expect.objectContaining({ code: "invalid_request" }));
    expect(() => parseEnvelope({ caller_id: "ST001", role: "admin", args: {} })).toThrow("Invalid enum value");
    expect(() => parseToolArgs("missing_tool", {})).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => parseToolArgs("list_students", { name: "Diya", extra: true })).toThrow("Unexpected field: extra");
    expect(() => parseToolArgs("get_progress", { student_id: "ST012", from: "2026-02-31" })).toThrow("real YYYY-MM-DD");
    expect(() => parseToolArgs("get_progress", { student_id: "ST012", from: "2026-12-21", to: "2026-11-01" })).toThrow(
      "from must not be after to",
    );
    expect(() => parseToolArgs("search_faqs", { query: "   " })).toThrow("must not be empty");
    expect(() => parseToolArgs("reschedule_session", { session_id: "S005", new_datetime: "2026-12-28T17:30:00" })).toThrow(
      "timezone offset",
    );
    expect(parseToolArgs("reschedule_session", { session_id: "S005", new_datetime: "2026-12-28T17:30:00+05:30" }).new_datetime).toBe(
      "2026-12-28T17:30:00+05:30",
    );
    expect(() => parseToolArgs("log_feedback", { student_id: "ST010", text: "x".repeat(2001) })).toThrow("at most 2000");
  });
});

describe("error handler", () => {
  test("hides unexpected error details and rejects malformed JSON", async () => {
    const app = createApp({});
    app.get("/boom", () => {
      throw new Error("secret C:\\private\\stack");
    });
    installErrorHandler(app);

    const crashed = await request(app).get("/boom");
    expect(crashed.status).toBe(500);
    expect(crashed.body).toEqual({
      ok: false,
      error: { code: "internal_error", message: "An unexpected error occurred." },
    });
    expect(JSON.stringify(crashed.body)).not.toContain("private");

    const malformed = await request(app)
      .post("/tools/list_students")
      .set("Content-Type", "application/json")
      .send("{");
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("invalid_request");
  });
});

describe("project root sanity", () => {
  test("original datasets live inside this repository", () => {
    expect(DEFAULT_ORIGINAL_DIR.startsWith(projectRoot)).toBe(true);
  });
});
