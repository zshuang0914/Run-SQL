export function buildRequestMemory({
  question,
  conversationHistory = [],
  learningCandidates = [],
  verifiedQueries = [],
  enableQueryPatternMemory = false
} = {}) {
  const currentQuestion = truncate(String(question ?? "").trim(), 1000);
  const history = normalizeConversationHistory(conversationHistory);
  const lastDataResponse = findLastDataResponse(history);
  const lastClarifyResponse = findLastClarifyResponse(history);
  const effectiveQuestion = resolveEffectiveQuestion(currentQuestion, lastDataResponse, lastClarifyResponse);
  const approvedPatterns = enableQueryPatternMemory
    ? matchLearningCandidates(effectiveQuestion || currentQuestion, learningCandidates)
    : [];
  const verifiedQueryMemories = normalizeVerifiedQueries(verifiedQueries);

  return {
    original_question: currentQuestion,
    effective_question: effectiveQuestion,
    used_conversation_memory: Boolean(effectiveQuestion && effectiveQuestion !== currentQuestion),
    recent_messages: history.slice(-8),
    last_data_response: lastDataResponse,
    last_clarify_response: lastClarifyResponse,
    approved_patterns: approvedPatterns,
    verified_queries: verifiedQueryMemories
  };
}

export function memoryEvidence(memory = {}) {
  const evidence = [];
  if (memory.last_data_response && memory.used_conversation_memory) {
    evidence.push({
      id: "conversation:last_data_response",
      kind: "conversation_memory",
      title: "上一轮数据问题",
      score: 1,
      text: renderLastDataResponse(memory.last_data_response),
      metadata: { source: "conversation_history" }
    });
  }

  for (const item of memory.approved_patterns ?? []) {
    evidence.push({
      id: item.id,
      kind: "approved_query_pattern_candidate",
      title: "用户点赞过的查询模式",
      score: item.score,
      text: renderLearningPattern(item),
      metadata: {
        source: "feedback_learning",
        preferred_tables: item.preferred_tables ?? [],
        preferred_columns: item.preferred_columns ?? []
      }
    });
  }

  for (const item of memory.verified_queries ?? []) {
    evidence.push({
      id: item.id,
      kind: "verified_query_memory",
      title: "已验证查询",
      score: item.score ?? 1,
      text: renderVerifiedQuery(item),
      metadata: {
        source: "verified_query_memory",
        status: item.status,
        preferred_tables: item.preferred_tables ?? [],
        preferred_columns: item.preferred_columns ?? []
      }
    });
  }
  return evidence;
}

export function memoryDiagnostics(memory = {}) {
  return {
    original_question: memory.original_question ?? "",
    effective_question: memory.effective_question ?? memory.original_question ?? "",
    used_conversation_memory: Boolean(memory.used_conversation_memory),
    recent_messages: memory.recent_messages?.length ?? 0,
    approved_patterns: memory.approved_patterns?.length ?? 0,
    verified_queries: memory.verified_queries?.length ?? 0,
    verified_query_ids: (memory.verified_queries ?? []).map((item) => item.id).filter(Boolean),
    last_data_question: memory.last_data_response?.question ?? "",
    last_clarify_question: memory.last_clarify_response?.question ?? ""
  };
}

export function chatHistoryMessages(memory = {}) {
  return (memory.recent_messages ?? [])
    .filter((item) => item.role === "user" || item.role === "assistant")
    .map((item) => ({
      role: item.role,
      content: item.role === "assistant" && item.response ? `${item.content}\n\n${renderResponseSummary(item.response)}` : item.content
    }))
    .filter((item) => item.content);
}

function normalizeConversationHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(normalizeHistoryMessage)
    .filter(Boolean)
    .slice(-12);
}

function normalizeHistoryMessage(message) {
  if (!message || typeof message !== "object") return null;
  const role = message.role === "assistant" || message.role === "user" ? message.role : "";
  if (!role) return null;
  const content = truncate(String(message.content ?? "").trim(), 2000);
  const response = normalizeHistoryResponse(message.response);
  if (!content && !response) return null;
  return { role, content, ...(response ? { response } : {}) };
}

function normalizeHistoryResponse(response) {
  if (!response || typeof response !== "object") return null;
  const intent = String(response.intent ?? "");
  if (!intent) return null;
  const result = response.result && typeof response.result === "object" ? response.result : null;
  return {
    intent,
    question: truncate(String(response.question ?? ""), 1000),
    sql: truncate(String(response.sql ?? ""), 5000),
    explanation: truncate(String(response.explanation ?? ""), 1000),
    clarification_options: Array.isArray(response.clarification_options)
      ? response.clarification_options.map(String).filter(Boolean).slice(0, 8)
      : [],
    result: result
      ? {
          row_count: Number(result.row_count ?? 0) || 0,
          columns: Array.isArray(result.columns) ? result.columns.map(String).slice(0, 24) : [],
          sample_rows: Array.isArray(result.rows) ? result.rows.slice(0, 3) : []
        }
      : null,
    diagnostics: response.diagnostics && typeof response.diagnostics === "object"
      ? {
          decision: String(response.diagnostics.decision ?? ""),
          semantic_hints: response.diagnostics.semantic_hints ?? null
        }
      : null
  };
}

function findLastDataResponse(history) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const response = history[index].response;
    if (response?.intent === "data" && (response.question || response.sql)) return response;
  }
  return null;
}

function findLastClarifyResponse(history) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const response = history[index].response;
    if (response?.intent === "clarify" && (response.question || response.explanation || response.clarification_options?.length)) {
      return response;
    }
  }
  return null;
}

function resolveEffectiveQuestion(question, lastDataResponse, lastClarifyResponse = null) {
  if (!question) return question;
  if (lastClarifyResponse && isLikelyClarificationAnswer(question)) {
    const clarified = rewriteClarificationAnswer(question, lastClarifyResponse);
    if (clarified) return clarified;
  }
  if (!lastDataResponse) return question;
  if (!isLikelyDataFollowUp(question)) return question;
  if (isStandaloneDataQuestion(question)) return question;
  const rewritten = rewriteDataFollowUpQuestion(question, lastDataResponse.question);
  if (rewritten) return rewritten;
  const previous = lastDataResponse.question || lastDataResponse.explanation || "上一轮数据问题";
  return `基于上一个数据问题「${truncate(previous, 180)}」，继续分析：${question}`;
}

function rewriteClarificationAnswer(answer, clarifyResponse = {}) {
  const previousQuestion = clarifyResponse.question || clarifyResponse.explanation || "";
  const time = detectTime(answer) || detectTime(previousQuestion);
  const metric = detectMetric(answer) || detectMetric(previousQuestion);
  const dimension = detectDimension(answer) || detectDimension(previousQuestion);
  const shape = detectShape(answer) || detectShape(previousQuestion);
  if (!time && !metric && !dimension) return "";
  return [time, metric, dimension ? `按${dimension}` : "", shape].filter(Boolean).join("");
}

function rewriteDataFollowUpQuestion(question, previousQuestion = "") {
  const metric = detectMetric(previousQuestion);
  const time = detectTime(previousQuestion) || "最近30天";
  if (!metric) return "";
  const dimension = detectDimension(question);
  if (dimension) {
    const shape = /排名|排行|top|最高|最低|最多|最少/.test(question) ? "排名" : "拆分";
    return `${time}${metric}按${dimension}${shape}`;
  }
  if (/趋势|按天|每天|每日|看趋势/.test(question)) return `${time}${metric}趋势`;
  if (/明细|样本|详情/.test(question)) return `${time}${metric}明细`;
  return "";
}

function detectMetric(text) {
  if (/gmv|交易额|成交额|销售额|实付金额/i.test(text)) return "GMV";
  if (/订单金额|下单金额|支付金额|收入|营收/i.test(text)) return "订单金额";
  if (/退款率/i.test(text)) return "退款率";
  if (/转化率/i.test(text)) return "转化率";
  if (/客单价|aov/i.test(text)) return "客单价";
  if (/复购率/i.test(text)) return "复购率";
  if (/roi/i.test(text)) return "ROI";
  if (/订单数|支付单量|销量|件数/i.test(text)) return "订单数";
  if (/用户数|活跃用户|新增用户/i.test(text)) return "用户数";
  return "";
}

function detectTime(text) {
  const datePrefix = String(text).match(/今天是\s*\d{1,2}\s*月\s*\d{1,2}\s*(?:日|号)?/);
  const recentDays = String(text).match(/(?:最近|近|过去)\s*\d+\s*天/);
  const relative = String(text).match(/今天|昨天|本周|上周|本月|上月|今年|去年/);
  const time = recentDays?.[0] ?? relative?.[0] ?? "";
  return [datePrefix?.[0], time].filter(Boolean).join("，");
}

function detectDimension(text) {
  if (/支付渠道|pay_channel/i.test(text)) return "支付渠道";
  if (/渠道|channel/i.test(text)) return "渠道";
  if (/品类|类目|分类|category/i.test(text)) return "品类";
  if (/品牌|brand/i.test(text)) return "品牌";
  if (/城市|city/i.test(text)) return "城市";
  if (/省份|地区|province|region/i.test(text)) return "地区";
  if (/门店|店铺|store/i.test(text)) return "门店";
  if (/用户分层|会员等级|segment|level/i.test(text)) return "用户分层";
  return "";
}

function detectShape(text) {
  if (/报告|总结|洞察|分析/i.test(text)) return "分析";
  if (/趋势|按天|每天|每日|看趋势/.test(text)) return "趋势";
  if (/排名|排行|top|最高|最低|最多|最少/.test(text)) return "排名";
  if (/分布|占比|比例|结构/.test(text)) return "分布";
  return "";
}

function isLikelyClarificationAnswer(question) {
  const text = String(question ?? "").trim();
  if (!text) return false;
  if (/^(你好|您好|hello|hi|hey|谢谢|多谢|感谢|在吗|嗨)[!！。.\s]*$/i.test(text)) return false;
  return text.length <= 80 || /看|分析|统计|查|要|按|维度|指标|gmv|roi|退款|订单|用户|渠道|品类|趋势|排名|分布/i.test(text);
}

function isLikelyDataFollowUp(question) {
  const text = question.trim();
  if (/^(你好|您好|hello|hi|hey|谢谢|多谢|感谢|在吗|嗨)[!！。.\s]*$/i.test(text)) return false;
  return /^(那|这个|那个|刚才|上面|上一条|继续|再|另外|同时|按|拆|下钻|换成|改成|看趋势|看排名|排名|排行|趋势|明细|对比)/i.test(text)
    || /它|其|这个结果|刚才的|上次的|上一轮|同口径|同样口径|拆一下|看一下趋势|继续下钻/.test(text);
}

function isStandaloneDataQuestion(question) {
  const text = question.toLowerCase();
  const hasMetric = /gmv|交易额|成交额|销售额|订单金额|支付金额|退款率|转化率|客单价|复购率|roi|订单数|用户数|新增|活跃/.test(text);
  const hasScope = /最近|近\s*\d+|今天|昨天|本周|本月|按|各|趋势|排名|排行|分布|渠道|品类|品牌|城市|省份|地区/.test(text);
  return hasMetric && hasScope;
}

function matchLearningCandidates(question, candidates = []) {
  const qTokens = new Set(tokenizeForMemory(question));
  if (!qTokens.size) return [];
  return candidates
    .filter((item) => item?.type === "approved_query_pattern_candidate" && ["approved", "evaluated"].includes(item.status))
    .map((item) => {
      const text = [
        item.question_pattern,
        item.original_question,
        item.intent,
        item.metric,
        ...(item.dimensions ?? []),
        ...(item.preferred_tables ?? []),
        ...(item.preferred_columns ?? [])
      ]
        .filter(Boolean)
        .join(" ");
      const tokens = tokenizeForMemory(text);
      const overlap = tokens.filter((token) => qTokens.has(token)).length;
      const score = tokens.length ? overlap / Math.sqrt(tokens.length) : 0;
      return { ...item, score: Number(score.toFixed(4)) };
    })
    .filter((item) => item.score > 0.1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

function normalizeVerifiedQueries(items = []) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item?.status === "approved")
    .map((item) => ({
      id: String(item.id ?? ""),
      status: String(item.status ?? ""),
      score: Number(item.score ?? 1) || 1,
      question: truncate(String(item.question ?? ""), 1000),
      question_pattern: truncate(String(item.question_pattern ?? item.question ?? ""), 1000),
      intent: String(item.intent ?? ""),
      metric: String(item.metric ?? ""),
      dimensions: Array.isArray(item.dimensions) ? item.dimensions.map(String).slice(0, 12) : [],
      preferred_tables: Array.isArray(item.preferred_tables) ? item.preferred_tables.map(String).slice(0, 20) : [],
      preferred_columns: Array.isArray(item.preferred_columns) ? item.preferred_columns.map(String).slice(0, 50) : [],
      sql_pattern: truncate(String(item.sql_pattern ?? item.sql ?? ""), 5000)
    }))
    .slice(0, 5);
}

function renderLastDataResponse(response) {
  const parts = [
    `问题: ${response.question}`,
    response.sql ? `SQL: ${response.sql}` : "",
    response.result ? `结果: ${response.result.row_count} 行，字段 ${response.result.columns.join(", ")}` : "",
    response.explanation ? `说明: ${response.explanation}` : ""
  ].filter(Boolean);
  return truncate(parts.join("\n"), 1800);
}

function renderLearningPattern(item) {
  const parts = [
    `问题模式: ${item.question_pattern ?? item.original_question ?? ""}`,
    `意图: ${item.intent ?? ""}`,
    item.metric ? `指标: ${item.metric}` : "",
    item.dimensions?.length ? `维度: ${item.dimensions.join(", ")}` : "",
    item.preferred_tables?.length ? `偏好表: ${item.preferred_tables.join(", ")}` : "",
    item.preferred_columns?.length ? `偏好字段: ${item.preferred_columns.join(", ")}` : "",
    item.sql_pattern ? `SQL 模式: ${item.sql_pattern}` : ""
  ].filter(Boolean);
  return truncate(parts.join("\n"), 1800);
}

function renderVerifiedQuery(item) {
  const parts = [
    `问题模式: ${item.question_pattern || item.question}`,
    item.intent ? `意图: ${item.intent}` : "",
    item.metric ? `指标: ${item.metric}` : "",
    item.dimensions?.length ? `维度: ${item.dimensions.join(", ")}` : "",
    item.preferred_tables?.length ? `已验证表: ${item.preferred_tables.join(", ")}` : "",
    item.preferred_columns?.length ? `已验证字段: ${item.preferred_columns.join(", ")}` : "",
    item.sql_pattern ? `已验证 SQL 模式: ${item.sql_pattern}` : ""
  ].filter(Boolean);
  return truncate(parts.join("\n"), 2000);
}

function renderResponseSummary(response) {
  if (response.intent !== "data") return "";
  return [
    "上一条数据回答摘要:",
    response.question ? `问题: ${response.question}` : "",
    response.sql ? `SQL: ${truncate(response.sql, 700)}` : "",
    response.result ? `结果: ${response.result.row_count} 行` : ""
  ]
    .filter(Boolean)
    .join("\n");
}

function tokenizeForMemory(text) {
  const lowered = String(text ?? "").toLowerCase();
  const english = lowered.match(/[a-z0-9_]+/g) ?? [];
  const chinese = lowered.match(/[\u4e00-\u9fff]/g) ?? [];
  const grams = [];
  for (let index = 0; index < lowered.length - 1; index += 1) {
    const gram = lowered.slice(index, index + 2);
    if (/^[\u4e00-\u9fff]{2}$/.test(gram)) grams.push(gram);
  }
  return [...english, ...chinese, ...grams];
}

function truncate(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}
