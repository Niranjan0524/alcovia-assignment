import { parseEnvelope, parseToolArgs } from "../middleware/validation.js";
import { resolveCaller } from "../services/authorization.js";
import { getProgress } from "../tools/getProgress.js";
import { getRoadmap } from "../tools/getRoadmap.js";
import { listSessions } from "../tools/listSessions.js";
import { listStudents } from "../tools/listStudents.js";
import { searchFaqs } from "../tools/searchFaqs.js";
import { AppError, ok } from "../utils/response.js";

export const readTools = {
  list_students: listStudents,
  get_roadmap: getRoadmap,
  list_sessions: listSessions,
  get_progress: getProgress,
  search_faqs: searchFaqs,
};

export function registerToolRoutes(app) {
  app.post("/tools/:tool_name", (req, res, next) => {
    try {
      const envelope = parseEnvelope(req.body);
      const handler = readTools[req.params.tool_name];
      if (!handler) {
        throw new AppError("not_found", `Unknown tool: ${req.params.tool_name}`);
      }
      const args = parseToolArgs(req.params.tool_name, envelope.args);
      const caller = resolveCaller(req.app.locals.store, envelope.caller_id, envelope.role);
      const data = handler(req.app.locals.store, caller, args);
      res.status(200).json(ok(data));
    } catch (err) {
      next(err);
    }
  });
}
