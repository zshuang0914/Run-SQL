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
