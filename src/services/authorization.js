import { normalizeId } from "../utils/ids.js";
import { AppError, MESSAGES } from "../utils/response.js";

function deny() {
  throw new AppError("forbidden", MESSAGES.forbidden);
}

export function resolveCaller(store, callerId, role) {
  const id = normalizeId(callerId);
  if (role === "teen") {
    const student = store.studentsById.get(id);
    if (!student) deny();
    return { role, id, record: student };
  }
  if (role === "parent") {
    const parent = store.parentsById.get(id);
    if (!parent) deny();
    return { role, id, record: parent };
  }
  if (role === "coach") {
    const coach = store.coachesById.get(id);
    if (!coach) deny();
    return { role, id, record: coach };
  }
  deny();
}

export function callerCanAccessStudent(caller, student) {
  if (caller.role === "teen") return caller.id === student.id;
  if (caller.role === "parent") return caller.record.studentIds.includes(student.id);
  if (caller.role === "coach") return student.coachId === caller.id;
  return false;
}

export function authorizeStudent(store, caller, studentId) {
  const id = normalizeId(studentId);
  const student = store.studentsById.get(id);
  if (!student) {
    throw new AppError("not_found", "Student not found.");
  }
  if (!callerCanAccessStudent(caller, student)) deny();
  return student;
}

export function listAuthorizedStudents(store, caller) {
  if (caller.role === "teen") {
    const student = store.studentsById.get(caller.id);
    return student ? [student] : [];
  }
  if (caller.role === "parent") {
    return caller.record.studentIds
      .map((id) => store.studentsById.get(id))
      .filter(Boolean);
  }
  if (caller.role === "coach") {
    return [...store.studentsById.values()].filter((student) => student.coachId === caller.id);
  }
  return [];
}

export function canReschedule(caller, student) {
  if (caller.role === "parent") return caller.record.studentIds.includes(student.id);
  if (caller.role === "coach") return student.coachId === caller.id;
  return false;
}

export function projectStudent(student, role) {
  const projected = {
    student_id: student.source.student_id,
    name: student.source.name,
    grade: student.source.grade,
    status: student.source.status,
  };
  if (role === "parent" || role === "coach") {
    projected.coach_id = student.source.coach_id ?? null;
  }
  return projected;
}

export function projectSession(session, role) {
  const summary = session.source.summary_for_family;
  const projected = {
    session_id: session.source.session_id,
    student_id: session.source.student_id,
    type: session.source.type,
    mentor_name: session.source.mentor_name,
    start: session.source.start,
    duration_min: session.source.duration_min,
    status: session.source.status,
    summary: summary === undefined || summary === "" ? null : summary,
  };
  if (role === "coach") {
    projected.internal_note = session.source.internal_note ?? null;
  }
  return projected;
}

export function visibleFaqs(store, role) {
  return store.faqs.filter((faq) => {
    if (role === "coach") return faq.audience === "all" || faq.audience === "internal";
    return faq.audience === "all";
  });
}
