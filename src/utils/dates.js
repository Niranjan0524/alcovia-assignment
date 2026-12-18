const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_PATTERN = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const OFFSET_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

export function isRealDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseIsoDate(value) {
  if (typeof value !== "string") return null;
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isRealDate(year, month, day)) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

// Valid DD/MM/YYYY becomes YYYY-MM-DD. Anything else, including impossible days, is rejected.
export function normalizeProgressDate(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const iso = parseIsoDate(trimmed);
  if (iso) return iso;
  const dmy = DMY_PATTERN.exec(trimmed);
  if (!dmy) return null;
  const day = Number(dmy[1]);
  const month = Number(dmy[2]);
  const year = Number(dmy[3]);
  if (!isRealDate(year, month, day)) return null;
  return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
}

export function parseOffsetTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = OFFSET_TIMESTAMP_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (!isRealDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return ms;
}

export function calendarMonth(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) {
    throw new Error(`Unable to resolve calendar month in ${timeZone}`);
  }
  return `${year}-${month}`;
}

export function createClock(meta) {
  const nowMs = parseOffsetTimestamp(meta?.now);
  if (nowMs == null) {
    const shown = meta?.now === undefined ? "(missing)" : JSON.stringify(meta.now);
    throw new Error(`meta.now is not a valid offset timestamp: ${shown}`);
  }
  const timeZone = typeof meta.timezone === "string" && meta.timezone.trim() ? meta.timezone.trim() : "Asia/Kolkata";
  return {
    now: meta.now,
    nowMs,
    timeZone,
    monthKey(atMs = nowMs) {
      return calendarMonth(atMs, timeZone);
    },
  };
}

export function hasEnoughNotice(startMs, nowMs) {
  return startMs - nowMs >= TWELVE_HOURS_MS;
}

// Completed sessions are always past. Scheduled sessions at or before now are past.
export function classifySession(status, startMs, nowMs) {
  if (status === "cancelled") return "cancelled";
  if (status === "completed") return "past";
  if (status === "scheduled") {
    if (startMs == null) return "invalid";
    return startMs <= nowMs ? "past" : "upcoming";
  }
  return status;
}
