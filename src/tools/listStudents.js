import { listAuthorizedStudents, projectStudent } from "../services/authorization.js";
import { nameMatches } from "../utils/ids.js";

export function listStudents(store, caller, args) {
  const students = listAuthorizedStudents(store, caller)
    .filter((student) => nameMatches(student.source.name, args.name))
    .map((student) => projectStudent(student, caller.role));
  return { students };
}
