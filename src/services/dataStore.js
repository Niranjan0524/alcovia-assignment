import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClock, normalizeProgressDate, parseOffsetTimestamp } from "../utils/dates.js";
import { normalizeId } from "../utils/ids.js";
import { StartupError } from "../utils/response.js";
import { recoverTransaction } from "./transactionManager.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const DEFAULT_ORIGINAL_DIR = path.join(projectRoot, "data", "original");
export const DEFAULT_RUNTIME_DIR = path.join(projectRoot, "data", "runtime");

const REQUIRED_FILES = [
  "students.json",
  "parents.json",
  "coaches.json",
  "roadmaps.json",
  "sessions.json",
  "progress_logs.json",
  "faqs.json",
  "meta.json",
];

async function readJson(filePath) {
  const label = path.basename(filePath);
  let text;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new StartupError(`Missing required dataset: ${label}`);
    }
    throw new StartupError(`Unable to read dataset: ${label}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new StartupError(`Invalid JSON in ${label}`);
  }
}

function requireArray(value, fileName) {
  if (!Array.isArray(value)) {
    throw new StartupError(`${fileName} must be a JSON array`);
  }
}

function requireObject(value, fileName) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new StartupError(`${fileName} must be a JSON object`);
  }
}

function requireRecord(record, fileName, index) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new StartupError(`${fileName}[${index}] must be an object`);
  }
}

function requireIdentifier(record, field, fileName, index) {
  requireRecord(record, fileName, index);
  if (typeof record[field] !== "string" || record[field].trim() === "") {
    throw new StartupError(`${fileName}[${index}] is missing ${field}`);
  }
  return normalizeId(record[field]);
}

function assertUnique(id, seen, fileName) {
  if (seen.has(id)) {
    throw new StartupError(`Duplicate id ${id} in ${fileName}`);
  }
  seen.add(id);
}

export function replaceRuntimeSessions(store, records) {
  store.sessionsById = indexSessions(records, []);
}

function indexSessions(records, warnings) {
  const sessionsById = new Map();
  for (const [index, record] of records.entries()) {
    const id = requireIdentifier(record, "session_id", "sessions.json", index);
    requireIdentifier(record, "student_id", "sessions.json", index);
    if (typeof record.status !== "string" || record.status.trim() === "") {
      throw new StartupError(`sessions.json[${index}] is missing status`);
    }
    const startMs = parseOffsetTimestamp(record.start);
    if (record.status === "scheduled" && startMs == null) {
      throw new StartupError(`Scheduled session ${record.session_id} has an invalid timestamp`);
    }
    if (startMs == null && record.start != null && record.start !== "") {
      warnings.push({
        code: "invalid_session_timestamp",
        session_id: record.session_id,
        start: record.start,
      });
    }
    const existing = sessionsById.get(id);
    if (existing) {
      if (JSON.stringify(existing.source) !== JSON.stringify(record)) {
        throw new StartupError(`Duplicate session ${record.session_id} has conflicting records`);
      }
      warnings.push({ code: "duplicate_session_id", session_id: record.session_id });
      continue;
    }
    sessionsById.set(id, {
      id,
      studentId: normalizeId(record.student_id),
      mentorId: normalizeId(record.mentor_id),
      startMs,
      source: record,
    });
  }
  return sessionsById;
}

function indexPeople(records, fileName, idField) {
  requireArray(records, fileName);
  const byId = new Map();
  const seen = new Set();
  for (const [index, record] of records.entries()) {
    const id = requireIdentifier(record, idField, fileName, index);
    assertUnique(id, seen, fileName);
    byId.set(id, record);
  }
  return byId;
}

export async function loadDataStore(options = {}) {
  const originalDir = options.originalDir ?? DEFAULT_ORIGINAL_DIR;
  const runtimeDir = options.runtimeDir ?? DEFAULT_RUNTIME_DIR;
  const warnings = [];

  for (const fileName of REQUIRED_FILES) {
    const filePath = path.join(originalDir, fileName);
    try {
      await fs.access(filePath);
    } catch {
      throw new StartupError(`Missing required dataset: ${fileName}`);
    }
  }

  const studentsRaw = await readJson(path.join(originalDir, "students.json"));
  const parentsRaw = await readJson(path.join(originalDir, "parents.json"));
  const coachesRaw = await readJson(path.join(originalDir, "coaches.json"));
  const roadmapsRaw = await readJson(path.join(originalDir, "roadmaps.json"));
  const sessionsRaw = await readJson(path.join(originalDir, "sessions.json"));
  const progressRaw = await readJson(path.join(originalDir, "progress_logs.json"));
  const faqsRaw = await readJson(path.join(originalDir, "faqs.json"));
  const metaRaw = await readJson(path.join(originalDir, "meta.json"));

  requireObject(metaRaw, "meta.json");
  let clock;
  try {
    clock = createClock(metaRaw);
  } catch (err) {
    throw new StartupError(err.message);
  }

  const studentRecords = indexPeople(studentsRaw, "students.json", "student_id");
  const studentsById = new Map();
  for (const [id, source] of studentRecords) {
    if (typeof source.name !== "string") {
      throw new StartupError(`Student ${source.student_id} is missing name`);
    }
    studentsById.set(id, {
      id,
      coachId: source.coach_id ? normalizeId(source.coach_id) : null,
      parentIds: Array.isArray(source.parent_ids) ? source.parent_ids.map(normalizeId) : [],
      source,
    });
  }

  const parentRecords = indexPeople(parentsRaw, "parents.json", "parent_id");
  const parentsById = new Map();
  for (const [id, source] of parentRecords) {
    if (!Array.isArray(source.student_ids)) {
      throw new StartupError(`Parent ${source.parent_id} is missing student_ids`);
    }
    parentsById.set(id, {
      id,
      studentIds: source.student_ids.map(normalizeId),
      source,
    });
  }

  const coachRecords = indexPeople(coachesRaw, "coaches.json", "coach_id");
  const coachesById = new Map();
  for (const [id, source] of coachRecords) {
    coachesById.set(id, {
      id,
      studentIds: Array.isArray(source.student_ids) ? source.student_ids.map(normalizeId) : [],
      source,
    });
  }

  requireArray(roadmapsRaw, "roadmaps.json");
  const roadmapsByStudentId = new Map();
  const roadmapIds = new Set();
  for (const [index, source] of roadmapsRaw.entries()) {
    const id = requireIdentifier(source, "student_id", "roadmaps.json", index);
    assertUnique(id, roadmapIds, "roadmaps.json");
    roadmapsByStudentId.set(id, source);
  }

  requireArray(sessionsRaw, "sessions.json");
  const originalSessionsById = indexSessions(sessionsRaw, []);

  await fs.mkdir(runtimeDir, { recursive: true });
  const runtimeSessionsPath = path.join(runtimeDir, "sessions.json");
  const dataDir = path.dirname(runtimeDir);
  const paths = {
    sessionsPath: runtimeSessionsPath,
    actionLogPath: path.join(dataDir, "actions_log.jsonl"),
    transactionPath: path.join(dataDir, "transaction.json"),
  };
  try {
    await fs.access(runtimeSessionsPath);
  } catch {
    await fs.copyFile(path.join(originalDir, "sessions.json"), runtimeSessionsPath);
  }
  await recoverTransaction(paths);
  const runtimeSessionsRaw = await readJson(runtimeSessionsPath);
  requireArray(runtimeSessionsRaw, "sessions.json");
  const runtimeWarnings = [];
  const sessionsById = indexSessions(runtimeSessionsRaw, runtimeWarnings);
  for (const warning of runtimeWarnings) {
    if (warning.code === "duplicate_session_id" || warning.code === "invalid_session_timestamp") {
      warnings.push(warning);
    }
  }

  requireArray(progressRaw, "progress_logs.json");
  const progressByStudentId = new Map();
  const progressIds = new Set();
  for (const [index, source] of progressRaw.entries()) {
    const logId = requireIdentifier(source, "log_id", "progress_logs.json", index);
    assertUnique(logId, progressIds, "progress_logs.json");
    const studentId = requireIdentifier(source, "student_id", "progress_logs.json", index);
    const date = normalizeProgressDate(source.date);
    if (!date) {
      warnings.push({
        code: "invalid_progress_date",
        log_id: source.log_id,
        student_id: source.student_id,
        date: source.date ?? null,
      });
      continue;
    }
    if (!studentsById.has(studentId)) {
      warnings.push({
        code: "unknown_progress_student",
        log_id: source.log_id,
        student_id: source.student_id,
      });
      continue;
    }
    const entry = { logId, studentId, date, source };
    const list = progressByStudentId.get(studentId) ?? [];
    list.push(entry);
    progressByStudentId.set(studentId, list);
  }
  for (const entries of progressByStudentId.values()) {
    entries.sort((a, b) => a.date.localeCompare(b.date) || a.logId.localeCompare(b.logId));
  }

  requireArray(faqsRaw, "faqs.json");
  const faqs = [];
  const faqIds = new Set();
  for (const [index, source] of faqsRaw.entries()) {
    const id = requireIdentifier(source, "faq_id", "faqs.json", index);
    assertUnique(id, faqIds, "faqs.json");
    if (source.audience !== "all" && source.audience !== "internal") {
      throw new StartupError(`FAQ ${source.faq_id} has an invalid audience`);
    }
    faqs.push({
      id,
      audience: source.audience,
      updatedAt: typeof source.updated_at === "string" ? source.updated_at : "",
      source,
    });
  }

  for (const warning of warnings) {
    console.warn(`startup warning: ${JSON.stringify(warning)}`);
  }

  return {
    warnings,
    clock,
    meta: metaRaw,
    studentsById,
    parentsById,
    coachesById,
    roadmapsByStudentId,
    originalSessions: structuredClone(sessionsRaw),
    originalSessionsById,
    sessionsById,
    progressByStudentId,
    faqs,
    originalDir,
    runtimeDir,
    runtimeSessionsPath,
    paths,
  };
}
