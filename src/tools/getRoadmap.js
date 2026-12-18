import { authorizeStudent } from "../services/authorization.js";
import { AppError } from "../utils/response.js";

export function getRoadmap(store, caller, args) {
  const student = authorizeStudent(store, caller, args.student_id);
  const roadmap = store.roadmapsByStudentId.get(student.id);
  if (!roadmap) {
    throw new AppError("not_found", "Roadmap not found.");
  }
  return roadmap;
}
