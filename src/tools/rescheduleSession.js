import { randomUUID } from "node:crypto";
import { canReschedule, projectSession } from "../services/authorization.js";
import { readActions } from "../services/actionLogger.js";
import { replaceRuntimeSessions } from "../services/dataStore.js";
import { withMutation } from "../services/transactionManager.js";
import { hasEnoughNotice, parseOffsetTimestamp } from "../utils/dates.js";
import { normalizeId } from "../utils/ids.js";
import { AppError, MESSAGES } from "../utils/response.js";

const MONTHLY_LIMIT = 3;

function reschedulesThisMonth(actions, studentId, month, clock) {
  return actions.filter((entry) => {
    if (entry.action !== "reschedule_session") return false;
    if (normalizeId(entry.student_id) !== studentId) return false;
    const at = parseOffsetTimestamp(entry.timestamp);
    if (at == null) return false;
    return clock.monthKey(at) === month;
  }).length;
}

function intervalsOverlap(start, end, otherStart, otherEnd) {
  return start < otherEnd && otherStart < end;
}

export function rescheduleSession(store, caller, args) {
  return withMutation(store.paths, async () => {
    const session = store.sessionsById.get(normalizeId(args.session_id));
    if (!session) throw new AppError("not_found", "Session not found.");
    const student = store.studentsById.get(session.studentId);
    if (!student) throw new AppError("not_found", "Student not found.");
    if (!canReschedule(caller, student)) throw new AppError("forbidden", MESSAGES.forbidden);
    if (session.source.status !== "scheduled") {
      throw new AppError("invalid_request", "Only scheduled sessions can be rescheduled.");
    }
    if (session.startMs == null || !hasEnoughNotice(session.startMs, store.clock.nowMs)) {
      throw new AppError("invalid_request", "Sessions need at least 12 hours' notice to be rescheduled.");
    }

    const newMs = parseOffsetTimestamp(args.new_datetime);
    if (newMs == null) {
      throw new AppError("invalid_request", "new_datetime must be an ISO 8601 timestamp with an explicit timezone offset.");
    }
    if (newMs <= store.clock.nowMs) {
      throw new AppError("invalid_request", "The new time must be in the future.");
    }
    if (newMs === session.startMs) {
      throw new AppError("invalid_request", "The session is already scheduled at that time.");
    }

    const actions = await readActions(store.paths.actionLogPath);
    if (reschedulesThisMonth(actions, student.id, store.clock.monthKey(), store.clock) >= MONTHLY_LIMIT) {
      throw new AppError("invalid_request", "This student has already been rescheduled 3 times this month.");
    }

    const durationMin = Number(session.source.duration_min);
    if (!Number.isFinite(durationMin) || durationMin <= 0) {
      throw new AppError("invalid_request", "Session duration is missing.");
    }
    const newEnd = newMs + durationMin * 60 * 1000;
    for (const other of store.sessionsById.values()) {
      if (other.id === session.id || other.source.status !== "scheduled" || other.startMs == null) continue;
      const sameStudent = other.studentId === session.studentId;
      const sameMentor = other.mentorId !== "" && other.mentorId === session.mentorId;
      if (!sameStudent && !sameMentor) continue;
      const otherDuration = Number(other.source.duration_min);
      if (!Number.isFinite(otherDuration) || otherDuration <= 0) {
        throw new AppError("invalid_request", "Cannot check the new time against another session with no duration.");
      }
      const otherEnd = other.startMs + otherDuration * 60 * 1000;
      if (intervalsOverlap(newMs, newEnd, other.startMs, otherEnd)) {
        throw new AppError("invalid_request", "The new time conflicts with another scheduled session.");
      }
    }

    const updated = { ...session.source, start: args.new_datetime };
    const sessions = [...store.sessionsById.values()].map((item) => (item.id === session.id ? updated : item.source));
    const action = {
      action_id: randomUUID(),
      action: "reschedule_session",
      timestamp: store.clock.now,
      actor_id: caller.id,
      actor_role: caller.role,
      student_id: student.source.student_id,
      session_id: session.source.session_id,
      previous_start: session.source.start,
      new_start: args.new_datetime,
    };
    return {
      intent: { operation: "reschedule_session", sessions, action },
      after: () => replaceRuntimeSessions(store, sessions),
      result: { session: projectSession({ ...session, source: updated }, caller.role) },
    };
  });
}
