import { randomUUID } from "node:crypto";
import { authorizeStudent } from "../services/authorization.js";
import { readActions } from "../services/actionLogger.js";
import { withMutation } from "../services/transactionManager.js";
import { normalizeId } from "../utils/ids.js";
import { AppError } from "../utils/response.js";

export function escalateToCoach(store, caller, args) {
  return withMutation(store.paths, async () => {
    const student = authorizeStudent(store, caller, args.student_id);
    if (!student.coachId) {
      throw new AppError("not_found", "No coach is assigned to this student.");
    }
    const actions = await readActions(store.paths.actionLogPath);
    const existing = actions.find(
      (entry) =>
        entry.action === "escalate_to_coach" &&
        entry.status === "open" &&
        normalizeId(entry.student_id) === student.id &&
        entry.reason === args.reason,
    );
    const task = {
      task_id: existing?.task_id,
      student_id: student.source.student_id,
      coach_id: student.source.coach_id,
      reason: args.reason,
    };
    if (existing) {
      return { result: { task, already_exists: true } };
    }
    task.task_id = randomUUID();
    const action = {
      action_id: randomUUID(),
      action: "escalate_to_coach",
      timestamp: store.clock.now,
      actor_id: caller.id,
      actor_role: caller.role,
      task_id: task.task_id,
      student_id: student.source.student_id,
      coach_id: student.source.coach_id,
      reason: args.reason,
      summary: args.summary,
      status: "open",
    };
    return {
      intent: { operation: "escalate_to_coach", action },
      result: { task },
    };
  });
}
