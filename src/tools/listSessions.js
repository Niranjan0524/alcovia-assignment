import { authorizeStudent, projectSession } from "../services/authorization.js";
import { classifySession } from "../utils/dates.js";

export function listSessions(store, caller, args) {
  const student = authorizeStudent(store, caller, args.student_id);
  const sessions = [...store.sessionsById.values()]
    .filter((session) => session.studentId === student.id)
    .filter((session) => {
      const bucket = classifySession(session.source.status, session.startMs, store.clock.nowMs);
      if (bucket === "cancelled" || bucket === "invalid") return false;
      if (!args.status) return true;
      return bucket === args.status;
    })
    .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))
    .map((session) => projectSession(session, caller.role));
  return { sessions };
}
