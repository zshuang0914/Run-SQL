const READ_ONLY_STARTERS = new Set(["select", "with", "show", "describe", "desc", "explain"]);
const MUTATING_WORDS = new Set([
  "alter",
  "analyze",
  "attach",
  "backup",
  "call",
  "create",
  "delete",
  "drop",
  "grant",
  "insert",
  "kill",
  "load",
  "optimize",
  "replace",
  "restore",
  "revoke",
  "set",
  "truncate",
  "update"
]);

export function stripSqlComments(sql) {
  return String(sql)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n\r]*/g, " ")
    .trim();
}

export function normalizeSql(sql) {
  return stripSqlComments(sql).replace(/\s+/g, " ").trim();
}

export function validateReadOnlySql(sql) {
  let normalized = normalizeSql(sql);
  if (!normalized) return { ok: false, reason: "SQL 为空" };
  if ((normalized.match(/;/g) ?? []).length > 1 || (normalized.includes(";") && !normalized.endsWith(";"))) {
    return { ok: false, reason: "禁止一次提交多条 SQL" };
  }
  normalized = normalized.replace(/;$/, "").trim();
  const lowered = normalized.toLowerCase();
  const starter = lowered.split(/\s+/, 1)[0];
  if (!READ_ONLY_STARTERS.has(starter)) {
    return { ok: false, reason: "只允许 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN" };
  }
  const tokens = lowered.match(/[a-z_]+/g) ?? [];
  const dangerous = [...new Set(tokens.filter((token) => MUTATING_WORDS.has(token)))].sort();
  if (dangerous.length > 0) {
    return { ok: false, reason: `检测到非只读关键字: ${dangerous.join(", ")}` };
  }
  return { ok: true, reason: "" };
}

export function ensureLimit(sql, limit) {
  const normalized = normalizeSql(sql).replace(/;$/, "");
  const lowered = normalized.toLowerCase();
  if (!lowered.startsWith("select") && !lowered.startsWith("with")) return normalized;
  if (/\blimit\s+\d+\b/i.test(normalized)) return normalized;
  return `${normalized}\nLIMIT ${limit}`;
}
