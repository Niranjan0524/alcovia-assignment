import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { callTool, createTestApp } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mutating = new Set(["reschedule_session", "escalate_to_coach", "log_feedback"]);

describe("sample calls", () => {
  let app;
  let samples;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    samples = JSON.parse(await fs.readFile(path.join(root, "data", "original", "sample_calls.json"), "utf8"));
  });

  test("covers all eight tools", () => {
    expect(samples.map((sample) => sample.tool)).toEqual([
      "list_students",
      "get_roadmap",
      "list_sessions",
      "get_progress",
      "search_faqs",
      "reschedule_session",
      "escalate_to_coach",
      "log_feedback",
    ]);
  });

  test("read-only samples match and the FAQ sample leads with the expected answer", async () => {
    for (const sample of samples.filter((entry) => !mutating.has(entry.tool) && entry.tool !== "search_faqs")) {
      const response = await callTool(app, sample.tool, sample.request);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(sample.response);
    }
    const faq = samples.find((entry) => entry.tool === "search_faqs");
    const response = await callTool(app, faq.tool, faq.request);
    expect(response.body.data.results[0]).toEqual(faq.response.data.results[0]);
    expect(response.body.data.results.some((entry) => entry.faq_id === "F020" || entry.faq_id === "F021")).toBe(false);
  });

  test("mutating samples match after a clean reset", async () => {
    for (const sample of samples.filter((entry) => mutating.has(entry.tool))) {
      const reset = await request(app).post("/reset");
      expect(reset.status).toBe(200);
      const response = await callTool(app, sample.tool, sample.request);
      expect(response.status).toBe(200);
      if (sample.tool === "reschedule_session") {
        expect(response.body).toEqual(sample.response);
      } else {
        const key = sample.tool === "escalate_to_coach" ? "task" : "feedback";
        const actual = response.body.data[key];
        const expected = sample.response.data[key];
        expect(actual.student_id).toBe(expected.student_id);
        expect(actual[key === "task" ? "task_id" : "feedback_id"]).toEqual(expect.any(String));
        if (key === "task") {
          expect(actual.coach_id).toBe(expected.coach_id);
          expect(actual.reason).toBe(expected.reason);
        }
      }
    }
  });
});
