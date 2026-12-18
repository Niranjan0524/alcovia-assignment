export function normalizeId(value) {
  if (typeof value !== "string") return "";
  return value.trim().toUpperCase();
}

export function normalizeName(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

export function nameMatches(displayName, query) {
  const needle = normalizeName(query);
  if (!needle) return true;
  return normalizeName(displayName).includes(needle);
}
