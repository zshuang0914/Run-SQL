import { resolveAgentMemoryNamespace } from "./agent-context.mjs";

const DEFAULT_TASK_TTL_HOURS = 24 * 7;

export async function writeAgentMemoriesForRun({
  question = "",
  effectiveQuestion = "",
  response = {},
  body = {},
  runtimeContext = {},
  memoryStore,
  now = () => new Date(),
  env = process.env
} = {}) {
  if (!memoryWriterEnabled(env) || !memoryStore) return emptyWriteResult();
  const namespace = resolveAgentMemoryNamespace({ body, runtimeContext });
  const candidates = [
    ...extractExplicitMemoryCandidates(question, {
      namespace,
      source: {
        kind: "user_request",
        request_question: stringOrEmpty(question)
      }
    }),
    ...buildTaskStateCandidate({
      question,
      effectiveQuestion,
      response,
      body,
      runtimeContext,
      namespace,
      now,
      env
    })
  ];
  return persistAgentMemoryCandidates(candidates, { memoryStore, now });
}

export async function writeAgentMemoriesForFeedback({ feedback = {}, response = {}, memoryStore, now = () => new Date(), env = process.env } = {}) {
  if (!memoryWriterEnabled(env) || !memoryStore) return emptyWriteResult();
  const namespace = {
    workspace_id: stringOrEmpty(feedback.workspace_id || feedback.org_id) || "run-sql-default",
    user_id: stringOrEmpty(feedback.user_id),
    thread_id: stringOrEmpty(feedback.conversation_id)
  };
  const text = [feedback.comment, ...(feedback.reasons ?? [])].filter(Boolean).join("。");
  const candidates = extractExplicitMemoryCandidates(text, {
    namespace,
    source: {
      kind: "feedback",
      feedback_id: feedback.id,
      audit_id: feedback.audit_id,
      reaction: feedback.reaction,
      question: feedback.question || response.question || ""
    },
    feedback,
    response
  });

  if (feedback.reaction === "down" && text && !candidates.some((item) => item.memory_type === "semantic_correction")) {
    const correction = buildSemanticCorrectionCandidate(text, {
      namespace,
      title: "用户反馈语义修正候选",
      triggerTerms: deriveTriggerTerms(feedback.question || response.question || text),
      source: {
        kind: "feedback",
        feedback_id: feedback.id,
        audit_id: feedback.audit_id,
        reaction: feedback.reaction,
        question: feedback.question || response.question || ""
      },
      confidence: 0.62
    });
    if (correction) candidates.push(correction);
  }

  return persistAgentMemoryCandidates(candidates, { memoryStore, now });
}

export async function extractAndPreviewAgentMemoryCandidates({ text = "", body = {}, runtimeContext = {}, memoryStore = null } = {}) {
  const namespace = resolveAgentMemoryNamespace({ body, runtimeContext });
  const candidates = extractExplicitMemoryCandidates(text, {
    namespace,
    source: { kind: "manual_preview" }
  });
  if (!memoryStore) return { candidates };
  const governed = [];
  for (const candidate of candidates) {
    governed.push(await applyMemoryGovernance(candidate, { memoryStore }));
  }
  return { candidates: governed };
}

export function agentMemoryWriteDiagnostics(result = {}) {
  const saved = result.saved ?? [];
  const errors = result.errors ?? [];
  const byType = {};
  const byStatus = {};
  for (const item of saved) {
    byType[item.memory_type] = (byType[item.memory_type] ?? 0) + 1;
    byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
  }
  return {
    attempted: Number(result.attempted ?? 0) || 0,
    saved: saved.length,
    errors: errors.length,
    by_type: byType,
    by_status: byStatus,
    items: saved.map((item) => ({
      id: item.id,
      memory_type: item.memory_type,
      namespace_type: item.namespace_type,
      namespace_id: item.namespace_id,
      status: item.status,
      risk_level: item.risk_level,
      title: item.title,
      conflict_count: item.conflict_count ?? 0
    }))
  };
}

async function persistAgentMemoryCandidates(candidates, { memoryStore, now }) {
  const uniqueCandidates = dedupeCandidates(candidates);
  const saved = [];
  const errors = [];
  for (const candidate of uniqueCandidates) {
    try {
      const governed = await applyMemoryGovernance(candidate, { memoryStore, now });
      const item = await memoryStore.saveAgentMemoryItem(governed);
      saved.push({
        id: item.id,
        memory_type: item.memory_type,
        namespace_type: item.namespace_type,
        namespace_id: item.namespace_id,
        status: item.status,
        risk_level: item.risk_level,
        title: item.title,
        conflict_count: governed.source?.governance?.conflicts?.length ?? 0
      });
    } catch (error) {
      errors.push({
        memory_type: candidate.memory_type,
        title: candidate.title,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return {
    attempted: uniqueCandidates.length,
    saved,
    errors
  };
}

async function applyMemoryGovernance(candidate, { memoryStore }) {
  const conflicts = await findMemoryConflicts(candidate, { memoryStore });
  const hasConflict = conflicts.length > 0;
  const status = hasConflict ? "candidate" : candidate.status;
  const risk = hasConflict ? promoteRisk(candidate.risk_level) : candidate.risk_level;
  return {
    ...candidate,
    status,
    risk_level: risk,
    source: {
      ...(candidate.source ?? {}),
      governance: {
        policy: "agent_memory_writer_v1",
        auto_approved: status === "approved",
        requires_review: status !== "approved",
        conflicts
      }
    }
  };
}

async function findMemoryConflicts(candidate, { memoryStore }) {
  if (!memoryStore || candidate.status !== "approved") return [];
  const existing = await memoryStore
    .listAgentMemoryItems({
      workspaceId: candidate.workspace_id,
      namespaceType: candidate.namespace_type,
      namespaceId: candidate.namespace_id,
      memoryType: candidate.memory_type,
      status: "approved",
      limit: 50
    })
    .catch(() => []);

  if (candidate.memory_type === "user_preference" && candidate.payload?.preference_key === "default_time_range") {
    const nextRange = stringOrEmpty(candidate.payload.default_time_range);
    return existing
      .filter((item) => item.payload?.preference_key === "default_time_range")
      .filter((item) => stringOrEmpty(item.payload?.default_time_range) && stringOrEmpty(item.payload?.default_time_range) !== nextRange)
      .map(conflictSummary);
  }

  if (candidate.memory_type === "user_preference" && candidate.payload?.preference_key === "assistant_name") {
    const nextName = stringOrEmpty(candidate.payload.assistant_name);
    return existing
      .filter((item) => item.payload?.preference_key === "assistant_name")
      .filter((item) => stringOrEmpty(item.payload?.assistant_name) && stringOrEmpty(item.payload?.assistant_name) !== nextName)
      .map(conflictSummary);
  }

  return [];
}

function extractExplicitMemoryCandidates(text, { namespace, source = {}, feedback = null, response = null } = {}) {
  const value = stringOrEmpty(text);
  if (!value) return [];
  return [
    ...extractAssistantNamePreferences(value, { namespace, source }),
    ...extractDefaultTimePreferences(value, { namespace, source }),
    ...extractBusinessDefinitions(value, { namespace, source, feedback, response }),
    ...extractSemanticCorrections(value, { namespace, source, feedback, response })
  ];
}

function extractAssistantNamePreferences(text, { namespace, source }) {
  if (!namespace.user_id) return [];
  const match =
    text.match(/(?:从现在开始|以后|后续|下次|记住).{0,12}(?:你|助手)(?:就)?(?:叫|名字叫|名字是)\s*([A-Za-z0-9_\-\u4e00-\u9fff]{1,20})/) ||
    text.match(/(?:以后|后续|下次|记住).{0,12}(?:叫你|称呼你为)\s*([A-Za-z0-9_\-\u4e00-\u9fff]{1,20})/);
  const assistantName = cleanName(match?.[1] ?? "");
  if (!assistantName) return [];
  return [
    {
      workspace_id: namespace.workspace_id,
      namespace_type: "user",
      namespace_id: namespace.user_id,
      user_id: namespace.user_id,
      memory_type: "user_preference",
      status: "approved",
      title: "助手称呼偏好",
      text: `用户希望助手在当前上下文中使用「${assistantName}」这个称呼。`,
      payload: {
        preference_key: "assistant_name",
        assistant_name: assistantName
      },
      source,
      tags: ["assistant_name", "preference"],
      confidence: 0.9,
      risk_level: "low"
    }
  ];
}

function extractDefaultTimePreferences(text, { namespace, source }) {
  if (!namespace.user_id) return [];
  const match = text.match(
    /(?:记住|以后|后续|下次|默认|无特殊说明|没有说明|没说|不说).{0,28}((?:最近|近|过去)\s*\d+\s*天|本周|本月|上月|昨天|今天)/
  );
  const defaultTimeRange = normalizeTimeRange(match?.[1] ?? "");
  if (!defaultTimeRange) return [];
  return [
    {
      workspace_id: namespace.workspace_id,
      namespace_type: "user",
      namespace_id: namespace.user_id,
      user_id: namespace.user_id,
      memory_type: "user_preference",
      status: "approved",
      title: "默认时间范围",
      text: `用户没有说明时间范围时，默认使用${defaultTimeRange}。`,
      payload: {
        preference_key: "default_time_range",
        default_time_range: defaultTimeRange,
        trigger: "missing_time_range"
      },
      source,
      tags: ["time_range", "preference"],
      confidence: 0.88,
      risk_level: "low"
    }
  ];
}

function extractBusinessDefinitions(text, { namespace, source, feedback, response }) {
  const definitions = [];
  const patterns = [
    /([A-Za-z0-9_\-\u4e00-\u9fff]{2,24})(?:的)?(?:口径|定义|含义|计算方式)(?:是|为|按|用|使用)\s*([^。；\n]{2,120})/g,
    /(?:以后|后续|默认|记住).{0,16}([A-Za-z0-9_\-\u4e00-\u9fff]{2,24})(?:用|使用|按)\s*([^。；\n]{2,120})/g
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const term = cleanTerm(match[1]);
      const definition = cleanSentence(match[2]);
      if (!term || !definition || isPreferenceTerm(term)) continue;
      definitions.push({
        workspace_id: namespace.workspace_id,
        namespace_type: "workspace",
        namespace_id: namespace.workspace_id,
        user_id: namespace.user_id,
        thread_id: namespace.thread_id,
        memory_type: "business_definition",
        status: "candidate",
        title: `${term} 业务定义候选`,
        text: `${term} 的业务定义候选：${definition}`,
        payload: {
          term,
          definition,
          question: feedback?.question || response?.question || ""
        },
        source,
        tags: uniqueStrings(["business_definition", term, ...deriveTriggerTerms(term)]),
        confidence: 0.7,
        risk_level: "high"
      });
    }
  }
  return definitions;
}

function extractSemanticCorrections(text, { namespace, source, feedback, response }) {
  const candidates = [];
  const correctionPatterns = [
    /(?:不是|不能用|不要用)\s*([^，。；\n]{1,60})\s*(?:，|,)?\s*(?:是|应该用|要用|改成|而是)\s*([^。；\n]{1,90})/g,
    /([^。；\n]{1,70})(?:不能|不应该|不要)\s*(?:代替|替代|当成)\s*([^。；\n]{1,90})/g
  ];
  for (const pattern of correctionPatterns) {
    for (const match of text.matchAll(pattern)) {
      const rejected = cleanSentence(match[1]);
      const preferred = cleanSentence(match[2]);
      if (!rejected || !preferred) continue;
      candidates.push(
        buildSemanticCorrectionCandidate(text, {
          namespace,
          title: "语义修正候选",
          rejected,
          preferred,
          triggerTerms: deriveTriggerTerms(feedback?.question || response?.question || text),
          source,
          confidence: 0.68
        })
      );
    }
  }
  return candidates.filter(Boolean);
}

function buildSemanticCorrectionCandidate(text, { namespace, title, rejected = "", preferred = "", triggerTerms = [], source, confidence = 0.62 }) {
  const body = cleanSentence(text);
  if (!body) return null;
  return {
    workspace_id: namespace.workspace_id,
    namespace_type: "workspace",
    namespace_id: namespace.workspace_id,
    user_id: namespace.user_id,
    thread_id: namespace.thread_id,
    memory_type: "semantic_correction",
    status: "candidate",
    title,
    text: rejected && preferred ? `语义修正候选：不要使用「${rejected}」，应使用「${preferred}」。原始说明：${body}` : `语义修正候选：${body}`,
    payload: {
      rejected,
      preferred,
      trigger_terms: triggerTerms.slice(0, 8)
    },
    source,
    tags: uniqueStrings(["semantic_correction", ...triggerTerms]),
    confidence,
    risk_level: "high"
  };
}

function buildTaskStateCandidate({ question, effectiveQuestion, response, body, runtimeContext, namespace, now, env }) {
  const durableThreadId = explicitThreadId(body, runtimeContext);
  if (!durableThreadId || response?.intent !== "data") return [];
  const resolvedQuestion = stringOrEmpty(effectiveQuestion || response.question || question);
  if (!resolvedQuestion || !hasDataSignal(resolvedQuestion)) return [];
  const ttlHours = Math.max(1, Number(env.AGENT_MEMORY_TASK_TTL_HOURS ?? DEFAULT_TASK_TTL_HOURS) || DEFAULT_TASK_TTL_HOURS);
  const expiresAt = new Date(now().getTime() + ttlHours * 60 * 60 * 1000).toISOString();
  const columns = Array.isArray(response.result?.columns) ? response.result.columns.map(String).slice(0, 24) : [];
  return [
    {
      workspace_id: namespace.workspace_id,
      namespace_type: "thread",
      namespace_id: durableThreadId,
      user_id: namespace.user_id,
      thread_id: durableThreadId,
      memory_type: "task_state",
      status: "approved",
      title: "当前数据任务",
      text: `当前线程最近一次数据任务是「${truncate(resolvedQuestion, 240)}」。`,
      payload: {
        effective_question: resolvedQuestion,
        original_question: stringOrEmpty(question),
        response_question: stringOrEmpty(response.question),
        audit_id: response.audit_id ?? null,
        decision: response.diagnostics?.decision ?? "",
        row_count: Number(response.result?.row_count ?? 0) || 0,
        result_columns: columns
      },
      source: {
        kind: "query_response",
        audit_id: response.audit_id ?? null
      },
      tags: uniqueStrings(["task_state", "data_query", ...deriveTriggerTerms(resolvedQuestion)]),
      confidence: 0.92,
      risk_level: "low",
      expires_at: expiresAt
    }
  ];
}

function explicitThreadId(body = {}, runtimeContext = {}) {
  return stringOrEmpty(
    body.thread_id ??
      body.threadId ??
      body.conversation_id ??
      body.conversationId ??
      body.langgraph_thread_id ??
      runtimeContext.thread_id ??
      runtimeContext.conversation_id ??
      runtimeContext.conversationId
  );
}

function conflictSummary(item) {
  return {
    id: item.id,
    memory_type: item.memory_type,
    namespace_type: item.namespace_type,
    namespace_id: item.namespace_id,
    title: item.title,
    text: truncate(item.text, 240)
  };
}

function dedupeCandidates(candidates) {
  const seen = new Set();
  const result = [];
  for (const candidate of candidates.filter(Boolean)) {
    const key = [
      candidate.workspace_id,
      candidate.namespace_type,
      candidate.namespace_id,
      candidate.memory_type,
      candidate.title,
      candidate.text,
      JSON.stringify(candidate.payload ?? {})
    ].join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

function memoryWriterEnabled(env) {
  return !/^(0|false|no|off|disabled)$/i.test(String(env.AGENT_MEMORY_AUTO_WRITE ?? "true").trim());
}

function hasDataSignal(text) {
  return /gmv|交易额|成交额|销售额|实付|支付金额|订单金额|退款|退款率|roi|订单|用户|转化|客单价|复购|趋势|排名|分布|占比|分析|报告/i.test(
    text
  );
}

function deriveTriggerTerms(text) {
  const value = stringOrEmpty(text);
  const terms = [];
  if (/支付渠道|pay_channel/i.test(value)) terms.push("支付渠道", "pay_channel");
  if (/渠道退款率/.test(value)) terms.push("渠道退款率");
  if (/退款率/.test(value)) terms.push("退款率");
  if (/GMV|gmv|交易额|成交额/.test(value)) terms.push("GMV");
  if (/ROI|roi/.test(value)) terms.push("ROI");
  if (/客单价|AOV|aov/.test(value)) terms.push("客单价");
  if (/品类|类目|category/i.test(value)) terms.push("品类");
  if (/渠道|channel/i.test(value)) terms.push("渠道");
  return uniqueStrings(terms);
}

function isPreferenceTerm(term) {
  return /默认|以后|后续|下次|记住|用户|你|助手/.test(term);
}

function promoteRisk(value) {
  const risk = stringOrEmpty(value).toLowerCase();
  if (risk === "high") return "high";
  if (risk === "medium") return "high";
  return "medium";
}

function normalizeTimeRange(value) {
  const text = stringOrEmpty(value).replace(/\s+/g, "");
  if (!text) return "";
  if (text.startsWith("近")) return `最近${text.slice(1)}`;
  return text;
}

function cleanName(value) {
  return stringOrEmpty(value).replace(/[，。！？,.!?；;].*$/, "").slice(0, 20);
}

function cleanTerm(value) {
  return stringOrEmpty(value).replace(/[，。！？,.!?；;].*$/, "").slice(0, 40);
}

function cleanSentence(value) {
  return stringOrEmpty(value).replace(/\s+/g, " ").replace(/[。；;]+$/, "").slice(0, 240);
}

function uniqueStrings(items) {
  return [...new Set(items.map((item) => stringOrEmpty(item)).filter(Boolean))];
}

function emptyWriteResult() {
  return { attempted: 0, saved: [], errors: [] };
}

function truncate(value, maxLength) {
  const text = stringOrEmpty(value);
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
