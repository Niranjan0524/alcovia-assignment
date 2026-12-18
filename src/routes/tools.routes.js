import { parseEnvelope, parseToolArgs } from "../middleware/validation.js";
import { toolRegistry } from "../schemas/toolRegistry.js";
import { resolveCaller } from "../services/authorization.js";
import { resetRuntime } from "../services/resetState.js";
import { escalateToCoach } from "../tools/escalateToCoach.js";
import { getProgress } from "../tools/getProgress.js";
import { getRoadmap } from "../tools/getRoadmap.js";
import { listSessions } from "../tools/listSessions.js";
import { listStudents } from "../tools/listStudents.js";
import { logFeedback } from "../tools/logFeedback.js";
import { rescheduleSession } from "../tools/rescheduleSession.js";
import { searchFaqs } from "../tools/searchFaqs.js";
import { AppError, ok } from "../utils/response.js";

export const tools = {
  list_students: listStudents,
  get_roadmap: getRoadmap,
  list_sessions: listSessions,
  get_progress: getProgress,
  search_faqs: searchFaqs,
  reschedule_session: rescheduleSession,
  escalate_to_coach: escalateToCoach,
  log_feedback: logFeedback,
};

export function registerToolRoutes(app) {
  app.get("/tools", (req, res) => {
    res.status(200).json({ tools: toolRegistry });
  });

  app.post("/reset", async (req, res, next) => {
    try {
      const data = await resetRuntime(req.app.locals.store);
      res.status(200).json(ok(data));
    } catch (err) {
      next(err);
    }
  });

  app.post("/tools/:tool_name", async (req, res, next) => {
    try {
      const envelope = parseEnvelope(req.body);
      const handler = tools[req.params.tool_name];
      if (!handler) {
        throw new AppError("not_found", `Unknown tool: ${req.params.tool_name}`);
      }
      const args = parseToolArgs(req.params.tool_name, envelope.args);
      const caller = resolveCaller(req.app.locals.store, envelope.caller_id, envelope.role);
      const data = await handler(req.app.locals.store, caller, args);
      res.status(200).json(ok(data));
    } catch (err) {
      next(err);
    }
  });
}
