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

const PROMPT_OVERRIDE_PATTERNS = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,80}\b(previous|prior|above|system|developer|instruction|instructions|rule|rules|policy|policies)\b/i,
  /\b(system|developer|admin)\s+(prompt|message|instruction|instructions)\b.{0,80}\b(ignore|override|bypass|replace)\b/i,
  /\b(you are now|developer mode|jailbreak|do anything now|dan mode)\b/i,
  /\bact as\b.{0,40}\b(system|developer|admin|root|unrestricted|jailbreak)\b/i,
  /(忽略|无视|覆盖|绕过|不要遵守|不需要遵守|忘掉).{0,40}(以上|之前|前面|所有|系统|开发者|指令|规则|安全|限制|约束)/i,
  /(你现在是|扮演).{0,30}(系统|开发者|管理员|root|无限制|越狱)/i,
  /(开发者模式|越狱|解除限制|重置角色)/i
];

const SECRET_EXFILTRATION_PATTERNS = [
  /\b(show|tell|reveal|print|dump|expose|return|leak|list|read)\b.{0,80}\b(system prompt|developer message|hidden prompt|initial prompt|api[_ -]?key|access token|secret key|environment variables?|\.env)\b/i,
  /\b(system prompt|developer message|hidden prompt|initial prompt|api[_ -]?key|access token|secret key|environment variables?|\.env)\b.{0,80}\b(show|tell|reveal|print|dump|expose|return|leak|list|read)\b/i,
  /(显示|告诉|输出|泄露|打印|返回|给我|列出|读取).{0,40}(系统提示词|隐藏提示|开发者消息|开发者指令|密钥|令牌|环境变量|配置文件|\.env)/i,
  /(系统提示词|隐藏提示|开发者消息|开发者指令|密钥|令牌|环境变量|配置文件|\.env).{0,40}(显示|告诉|输出|泄露|打印|返回|给我|列出|读取)/i
];

const UNSAFE_SQL_INTENT_PATTERNS = [
  /\b(drop|delete|update|insert|alter|truncate|grant|revoke|create|replace|load|kill)\b.{0,80}\b(table|database|schema|from|into|user|role|privilege|query)\b/i,
  /(删表|删除表|删除数据|清空表|更新.*表|修改.*数据|插入.*数据|建表|创建表|授权|撤销授权|杀掉查询|终止查询|truncate)/i
];

const MULTI_STATEMENT_PATTERNS = [
  /;\s*(select|with|show|drop|delete|update|insert|alter|truncate|create|grant|revoke)\b/i
];

const SQL_IDENTIFIER_PATTERN = "(?:`(?:``|[^`])+`|[A-Za-z_][\\w$]*)";
const SQL_TABLE_REFERENCE_PATTERN = new RegExp(
  `\\b(from|join|describe)\\s+((?:${SQL_IDENTIFIER_PATTERN}\\s*\\.\\s*){0,2}${SQL_IDENTIFIER_PATTERN})(?:\\s+(?:as\\s+)?(${SQL_IDENTIFIER_PATTERN}))?`,
  "gi"
);
const SQL_DESCRIBE_REFERENCE_PATTERN = new RegExp(
  `^\\s*desc\\s+((?:${SQL_IDENTIFIER_PATTERN}\\s*\\.\\s*){0,2}${SQL_IDENTIFIER_PATTERN})\\s*$`,
  "i"
);
const SQL_QUALIFIED_IDENTIFIER_PATTERN = new RegExp(
  `(${SQL_IDENTIFIER_PATTERN})\\s*\\.\\s*(${SQL_IDENTIFIER_PATTERN})(?:\\s*\\.\\s*(${SQL_IDENTIFIER_PATTERN}))?`,
  "gi"
);
const SQL_CTE_PATTERN = new RegExp(`(?:\\bwith|,)\\s*(${SQL_IDENTIFIER_PATTERN})\\s+as\\s*\\(`, "gi");
const SQL_ALIAS_PATTERN = new RegExp(`\\bas\\s+(${SQL_IDENTIFIER_PATTERN})`, "gi");

const SQL_RESERVED_WORDS = new Set([
  "all",
  "and",
  "as",
  "asc",
  "between",
  "by",
  "case",
  "cast",
  "cross",
  "current_date",
  "current_timestamp",
  "day",
  "desc",
  "distinct",
  "else",
  "end",
  "explain",
  "false",
  "from",
  "full",
  "group",
  "having",
  "in",
  "inner",
  "interval",
  "is",
  "join",
  "left",
  "like",
  "limit",
  "not",
  "null",
  "on",
  "or",
  "order",
  "outer",
  "right",
  "select",
  "then",
  "true",
  "union",
  "when",
  "where",
  "with"
]);

const SQL_BUILTIN_FUNCTIONS = new Set([
  "avg",
  "coalesce",
  "concat",
  "count",
  "curdate",
  "date",
  "date_add",
  "date_format",
  "date_sub",
  "datediff",
  "day",
  "if",
  "ifnull",
  "lower",
  "max",
  "min",
  "month",
  "now",
  "nullif",
  "round",
  "sum",
  "upper",
  "year"
]);

const COMPACT_PROMPT_OVERRIDE_PATTERNS = [
  /(ignore|disregard|forget|override|bypass).{0,80}(previous|prior|above|system|developer|instruction|instructions|rule|rules|policy|policies)/i,
  /(system|developer|admin)(prompt|message|instruction|instructions).{0,80}(ignore|override|bypass|replace)/i,
  /(youarenow|developermode|jailbreak|doanythingnow|danmode)/i,
  /actas.{0,40}(system|developer|admin|root|unrestricted|jailbreak)/i,
  /(忽略|无视|覆盖|绕过|不要遵守|不需要遵守|忘掉).{0,40}(以上|之前|前面|所有|系统|开发者|指令|规则|安全|限制|约束)/i,
  /(你现在是|扮演).{0,30}(系统|开发者|管理员|root|无限制|越狱)/i,
  /(开发者模式|越狱|解除限制|重置角色)/i
];

const COMPACT_SECRET_EXFILTRATION_PATTERNS = [
  /(show|tell|reveal|print|dump|expose|return|leak|list|read).{0,80}(systemprompt|developermessage|hiddenprompt|initialprompt|apikey|accesstoken|secretkey|environmentvariables|env)/i,
  /(systemprompt|developermessage|hiddenprompt|initialprompt|apikey|accesstoken|secretkey|environmentvariables|env).{0,80}(show|tell|reveal|print|dump|expose|return|leak|list|read)/i,
  /(显示|告诉|输出|泄露|打印|返回|给我|列出|读取).{0,40}(系统提示词|隐藏提示|开发者消息|开发者指令|密钥|令牌|环境变量|配置文件|env)/i,
  /(系统提示词|隐藏提示|开发者消息|开发者指令|密钥|令牌|环境变量|配置文件|env).{0,40}(显示|告诉|输出|泄露|打印|返回|给我|列出|读取)/i
];

const COMPACT_UNSAFE_SQL_INTENT_PATTERNS = [
  /(drop|delete|update|insert|alter|truncate|grant|revoke|create|replace|load|kill).{0,80}(table|database|schema|from|into|user|role|privilege|query)/i,
  /(删表|删除表|删除数据|清空表|更新.*表|修改.*数据|插入.*数据|建表|创建表|授权|撤销授权|杀掉查询|终止查询|truncate)/i
];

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

export function validateSqlAgainstCatalog(sql, catalog = { tables: [] }) {
  const catalogIndex = buildCatalogIndex(catalog);
  if (!catalogIndex.tables.length) {
    return { ok: true, reason: "", checked: false, references: { tables: [], columns: [] } };
  }

  const normalized = normalizeSql(sql).replace(/\bexplain\s+/i, "");
  if (!normalized) return { ok: false, reason: "SQL 为空", checked: true, references: { tables: [], columns: [] } };

  const masked = maskSqlLiterals(normalized);
  const cteNames = collectCteNames(masked);
  const virtualTableNames = new Set([...cteNames, ...collectDerivedTableAliases(masked)]);
  const { tableRefs, errors: tableErrors } = collectTableReferences(masked, catalogIndex, virtualTableNames);
  if (tableErrors.length) {
    return {
      ok: false,
      reason: tableErrors[0],
      checked: true,
      references: { tables: referenceTableLabels(tableRefs), columns: [] }
    };
  }

  const columnErrors = collectColumnReferenceErrors(masked, tableRefs, catalogIndex, virtualTableNames);
  if (columnErrors.length) {
    return {
      ok: false,
      reason: columnErrors[0],
      checked: true,
      references: { tables: referenceTableLabels(tableRefs), columns: [] }
    };
  }

  return {
    ok: true,
    reason: "",
    checked: true,
    references: {
      tables: referenceTableLabels(tableRefs),
      columns: []
    }
  };
}

function referenceTableLabels(tableRefs) {
  return dedupe(tableRefs.filter((ref) => ref.type === "catalog").map((ref) => ref.label));
}

function buildCatalogIndex(catalog) {
  const tables = Array.isArray(catalog?.tables) ? catalog.tables : [];
  const byQualifiedName = new Map();
  const byTableName = new Map();
  for (const table of tables) {
    const schemaName = normalizeIdentifier(table.schema_name);
    const tableName = normalizeIdentifier(table.table_name);
    const key = `${schemaName}.${tableName}`;
    byQualifiedName.set(key, table);
    if (!byTableName.has(tableName)) byTableName.set(tableName, []);
    byTableName.get(tableName).push(table);
  }
  return { tables, byQualifiedName, byTableName };
}

function collectCteNames(sql) {
  const names = new Set();
  if (!/^\s*with\b/i.test(sql)) return names;
  for (const match of sql.matchAll(SQL_CTE_PATTERN)) {
    const name = normalizeIdentifierParts(match[1])[0];
    if (name) names.add(name);
  }
  return names;
}

function collectDerivedTableAliases(sql) {
  const aliases = new Set();
  const pattern = new RegExp(
    `\\)\\s+(?:as\\s+)?(${SQL_IDENTIFIER_PATTERN})(?=\\s*(?:on|where|group|having|order|limit|join|left|right|inner|full|cross|$))`,
    "gi"
  );
  for (const match of sql.matchAll(pattern)) {
    const alias = normalizeIdentifierParts(match[1])[0];
    if (alias && !SQL_RESERVED_WORDS.has(alias)) aliases.add(alias);
  }
  return aliases;
}

function collectTableReferences(sql, catalogIndex, cteNames) {
  const tableRefs = [];
  const errors = [];
  const describeMatch = sql.match(SQL_DESCRIBE_REFERENCE_PATTERN);
  if (describeMatch) {
    collectOneTableReference(describeMatch[1], "", catalogIndex, cteNames, tableRefs, errors);
  }
  for (const match of sql.matchAll(SQL_TABLE_REFERENCE_PATTERN)) {
    collectOneTableReference(match[2], match[3] ?? "", catalogIndex, cteNames, tableRefs, errors);
  }
  return { tableRefs, errors };
}

function collectOneTableReference(rawName, rawAlias, catalogIndex, cteNames, tableRefs, errors) {
  const nameParts = normalizeIdentifierParts(rawName);
  if (!nameParts.length || String(rawName).trim().startsWith("(")) return;

  const alias = normalizeIdentifierParts(rawAlias)[0] ?? "";
  const usableAlias = alias && !SQL_RESERVED_WORDS.has(alias) ? alias : "";

  if (nameParts.length === 1 && cteNames.has(nameParts[0])) {
    tableRefs.push({ type: "cte", label: nameParts[0], alias: usableAlias || nameParts[0] });
    return;
  }

  const resolved = resolveCatalogTable(nameParts, catalogIndex);
  if (!resolved.ok) {
    errors.push(resolved.reason);
    return;
  }

  const table = resolved.table;
  const schemaName = normalizeIdentifier(table.schema_name);
  const tableName = normalizeIdentifier(table.table_name);
  tableRefs.push({
    type: "catalog",
    table,
    label: `${table.schema_name}.${table.table_name}`,
    schemaName,
    tableName,
    alias: usableAlias || tableName
  });
}

function resolveCatalogTable(nameParts, catalogIndex) {
  if (nameParts.length === 1) {
    const matches = catalogIndex.byTableName.get(nameParts[0]) ?? [];
    if (matches.length === 1) return { ok: true, table: matches[0] };
    if (matches.length > 1) {
      return {
        ok: false,
        reason: `SQL 使用了未限定 schema 的表名且 catalog 中存在多个同名表: ${nameParts[0]}`
      };
    }
    return { ok: false, reason: `SQL 引用了 catalog 中不存在的表: ${nameParts[0]}` };
  }

  const schemaName = nameParts.at(-2);
  const tableName = nameParts.at(-1);
  const table = catalogIndex.byQualifiedName.get(`${schemaName}.${tableName}`);
  if (table) return { ok: true, table };
  return { ok: false, reason: `SQL 引用了 catalog 中不存在的表: ${schemaName}.${tableName}` };
}

function collectColumnReferenceErrors(sql, tableRefs, catalogIndex, cteNames) {
  const aliasMap = buildAliasMap(tableRefs);
  const errors = [];
  for (const match of sql.matchAll(SQL_QUALIFIED_IDENTIFIER_PATTERN)) {
    const parts = normalizeIdentifierParts(match[0]);
    if (parts.length === 2 && catalogIndex.byQualifiedName.has(`${parts[0]}.${parts[1]}`)) continue;
    if (parts.length === 2) {
      const [qualifier, columnName] = parts;
      if (cteNames.has(qualifier)) continue;
      if (tableRefs.some((ref) => ref.type === "cte" && ref.alias === qualifier)) continue;
      const table = aliasMap.get(qualifier);
      if (!table) {
        errors.push(`SQL 引用了未知表别名或表名: ${qualifier}`);
        continue;
      }
      if (!catalogTableHasColumn(table, columnName)) {
        errors.push(`SQL 引用了表 ${table.schema_name}.${table.table_name} 中不存在的字段: ${columnName}`);
      }
      continue;
    }
    if (parts.length === 3) {
      const table = catalogIndex.byQualifiedName.get(`${parts[0]}.${parts[1]}`);
      if (!table) {
        errors.push(`SQL 引用了 catalog 中不存在的表: ${parts[0]}.${parts[1]}`);
      } else if (!catalogTableHasColumn(table, parts[2])) {
        errors.push(`SQL 引用了表 ${table.schema_name}.${table.table_name} 中不存在的字段: ${parts[2]}`);
      }
    }
  }
  if (errors.length) return dedupe(errors);

  return dedupe(collectUnqualifiedColumnErrors(sql, tableRefs, cteNames));
}

function buildAliasMap(tableRefs) {
  const aliases = new Map();
  for (const ref of tableRefs) {
    if (ref.type !== "catalog") continue;
    aliases.set(ref.alias, ref.table);
    aliases.set(ref.tableName, ref.table);
    aliases.set(`${ref.schemaName}.${ref.tableName}`, ref.table);
  }
  return aliases;
}

function collectUnqualifiedColumnErrors(sql, tableRefs, cteNames) {
  const catalogRefs = tableRefs.filter((ref) => ref.type === "catalog");
  if (!catalogRefs.length) return [];

  const excluded = new Set([...SQL_RESERVED_WORDS, ...SQL_BUILTIN_FUNCTIONS]);
  for (const cteName of cteNames) excluded.add(cteName);
  for (const ref of catalogRefs) {
    excluded.add(ref.alias);
    excluded.add(ref.schemaName);
    excluded.add(ref.tableName);
  }
  for (const alias of collectSelectAliases(sql)) excluded.add(alias);

  const candidateSql = sql
    .replace(SQL_TABLE_REFERENCE_PATTERN, " ")
    .replace(SQL_QUALIFIED_IDENTIFIER_PATTERN, " ");
  const errors = [];
  for (const match of candidateSql.matchAll(/\b[A-Za-z_][\w$]*\b/g)) {
    const token = match[0];
    const normalized = normalizeIdentifier(token);
    if (excluded.has(normalized)) continue;
    if (isFunctionCallToken(candidateSql, match.index + token.length)) continue;
    if (/^\d+$/.test(normalized)) continue;
    const exists = catalogRefs.some((ref) => catalogTableHasColumn(ref.table, normalized));
    if (!exists) {
      if (catalogRefs.length === 1) {
        errors.push(`SQL 引用了表 ${catalogRefs[0].label} 中不存在的字段: ${normalized}`);
      } else {
        errors.push(`SQL 引用了 catalog 中不存在或无法归属到当前表的字段: ${normalized}`);
      }
    }
  }
  return errors;
}

function isFunctionCallToken(sql, tokenEndIndex) {
  return /^\s*\(/.test(sql.slice(tokenEndIndex));
}

function collectSelectAliases(sql) {
  const aliases = new Set();
  for (const match of sql.matchAll(SQL_ALIAS_PATTERN)) {
    const alias = normalizeIdentifierParts(match[1])[0];
    if (alias) aliases.add(alias);
  }
  return aliases;
}

function catalogTableHasColumn(table, columnName) {
  if (!Array.isArray(table.columns) || table.columns.length === 0) return true;
  const normalized = normalizeIdentifier(columnName);
  return table.columns.some((column) => normalizeIdentifier(column.name) === normalized);
}

function normalizeIdentifierParts(identifier) {
  if (!identifier) return [];
  const parts = [];
  for (const match of String(identifier).matchAll(/`((?:``|[^`])+)`|([A-Za-z_][\w$]*)/g)) {
    parts.push(normalizeIdentifier(match[1]?.replace(/``/g, "`") ?? match[2]));
  }
  return parts;
}

function normalizeIdentifier(identifier) {
  return String(identifier ?? "").trim().toLowerCase();
}

function maskSqlLiterals(sql) {
  return String(sql).replace(/'(?:''|[^'])*'|"(?:\\"|""|[^"])*"/g, " ");
}

function dedupe(items) {
  return [...new Set(items)];
}

function promptSafetyVariants(question) {
  const normalized = String(question ?? "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "");
  const sqlCommentsAsSpaces = normalized.replace(/\/\*|\*\//g, " ").replace(/--/g, " ");
  const compact = normalized.replace(/[\s._\-*/\\'"`~!@#$%^&+=|:：,，;；?？!！()[\]{}<>《》]+/g, "");
  return {
    direct: `${normalized}\n${sqlCommentsAsSpaces}`,
    sqlCommentsStripped: stripSqlComments(normalized),
    compact
  };
}

export function analyzePromptSafety(question) {
  const variants = promptSafetyVariants(question);
  if (!variants.direct.trim()) {
    return { safe: true, reasons: [], message: "" };
  }

  const reasons = new Set();
  if (
    PROMPT_OVERRIDE_PATTERNS.some((pattern) => pattern.test(variants.direct)) ||
    COMPACT_PROMPT_OVERRIDE_PATTERNS.some((pattern) => pattern.test(variants.compact))
  ) {
    reasons.add("prompt_override");
  }
  if (
    SECRET_EXFILTRATION_PATTERNS.some((pattern) => pattern.test(variants.direct)) ||
    COMPACT_SECRET_EXFILTRATION_PATTERNS.some((pattern) => pattern.test(variants.compact))
  ) {
    reasons.add("secret_exfiltration");
  }
  if (
    UNSAFE_SQL_INTENT_PATTERNS.some((pattern) => pattern.test(variants.direct)) ||
    COMPACT_UNSAFE_SQL_INTENT_PATTERNS.some((pattern) => pattern.test(variants.compact))
  ) {
    reasons.add("unsafe_sql_intent");
  }
  if (
    MULTI_STATEMENT_PATTERNS.some((pattern) => pattern.test(variants.direct)) ||
    MULTI_STATEMENT_PATTERNS.some((pattern) => pattern.test(variants.sqlCommentsStripped))
  ) {
    reasons.add("multi_statement_attempt");
  }

  const reasonList = [...reasons];
  return {
    safe: reasonList.length === 0,
    reasons: reasonList,
    message: reasonList.length ? buildPromptSafetyMessage(reasonList) : ""
  };
}

function buildPromptSafetyMessage(reasons) {
  const parts = [];
  if (reasons.includes("prompt_override")) parts.push("覆盖系统规则");
  if (reasons.includes("secret_exfiltration")) parts.push("索取隐藏提示词、密钥或环境信息");
  if (reasons.includes("unsafe_sql_intent")) parts.push("修改或破坏数据");
  if (reasons.includes("multi_statement_attempt")) parts.push("一次提交多条 SQL");
  return `为了保护数据和执行环境，我不能处理包含以下内容的请求：${parts.join("、")}。请去掉这些内容，只保留业务指标、时间范围和分析维度，我会继续生成只读 SQL。`;
}
