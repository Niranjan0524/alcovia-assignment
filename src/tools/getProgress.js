import { authorizeStudent } from "../services/authorization.js";

export function getProgress(store, caller, args) {
  const student = authorizeStudent(store, caller, args.student_id);
  const entries = (store.progressByStudentId.get(student.id) ?? [])
    .filter((entry) => {
      if (args.from && entry.date < args.from) return false;
      if (args.to && entry.date > args.to) return false;
      return true;
    })
    .map((entry) => ({
      log_id: entry.source.log_id,
      student_id: student.source.student_id,
      date: entry.date,
      text: entry.source.text,
    }));
  return { entries };
}
