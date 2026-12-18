import { randomUUID } from "node:crypto";
import { authorizeStudent } from "../services/authorization.js";
import { withMutation } from "../services/transactionManager.js";

export function logFeedback(store, caller, args) {
  return withMutation(store.paths, async () => {
    const student = authorizeStudent(store, caller, args.student_id);
    const feedbackId = randomUUID();
    const action = {
      action_id: randomUUID(),
      action: "log_feedback",
      timestamp: store.clock.now,
      actor_id: caller.id,
      actor_role: caller.role,
      feedback_id: feedbackId,
      student_id: student.source.student_id,
      text: args.text,
    };
    return {
      intent: { operation: "log_feedback", action },
      result: { feedback: { feedback_id: feedbackId, student_id: student.source.student_id } },
    };
  });
}
