import { z } from "zod";
import { parseIsoDate, parseOffsetTimestamp } from "../utils/dates.js";

const isoDate = z.string().refine((value) => parseIsoDate(value) !== null, {
  message: "must be a real YYYY-MM-DD date",
});

const offsetTimestamp = z.string().refine((value) => parseOffsetTimestamp(value) !== null, {
  message: "must be an ISO 8601 timestamp with an explicit timezone offset",
});

const requiredId = z.string().trim().min(1, "is required");
const requiredText = (max) =>
  z
    .string()
    .refine((value) => value.trim().length > 0, { message: "must not be empty" })
    .refine((value) => value.length <= max, { message: `must be at most ${max} characters` });

export const requestEnvelopeSchema = z
  .object({
    caller_id: z.string().trim().min(1, "caller_id is required"),
    role: z.enum(["teen", "parent", "coach"]),
    args: z.record(z.unknown(), { invalid_type_error: "args must be an object" }),
  })
  .strict();

export const toolSchemas = {
  list_students: z
    .object({
      name: z.string().optional(),
    })
    .strict(),
  get_roadmap: z
    .object({
      student_id: requiredId,
    })
    .strict(),
  list_sessions: z
    .object({
      student_id: requiredId,
      status: z.enum(["upcoming", "past"]).optional(),
    })
    .strict(),
  get_progress: z
    .object({
      student_id: requiredId,
      from: isoDate.optional(),
      to: isoDate.optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.from && value.to && value.from > value.to) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["from"],
          message: "from must not be after to",
        });
      }
    }),
  search_faqs: z
    .object({
      query: z.string().refine((value) => value.trim().length > 0, {
        message: "must not be empty",
      }),
    })
    .strict(),
  reschedule_session: z
    .object({
      session_id: requiredId,
      new_datetime: offsetTimestamp,
    })
    .strict(),
  escalate_to_coach: z
    .object({
      student_id: requiredId,
      reason: z.enum(["mentor_change", "scheduling_issue", "progress_concern", "other"]),
      summary: requiredText(2000),
    })
    .strict(),
  log_feedback: z
    .object({
      student_id: requiredId,
      text: requiredText(2000),
    })
    .strict(),
};

export const TOOL_NAMES = Object.keys(toolSchemas);
