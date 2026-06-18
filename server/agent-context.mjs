const AGENT_MEMORY_TYPES = new Set(["user_preference", "business_definition", "semantic_correction", "task_state", "verified_query"]);

export function resolveAgentMemoryNamespace({ body = {}, runtimeContext = {} } = {}) {
  const workspaceId =
    stringOrEmpty(body.workspace_id ?? body.workspaceId ?? runtimeContext.workspace_id ?? runtimeContext.org_id ?? runtimeContext.auth?.workspace?.id) ||
    "run-sql-default";
  const userId = stringOrEmpty(body.user_id ?? body.userId ?? runtimeContext.user_id ?? runtimeContext.auth?.user?.id);
  const threadId = stringOrEmpty(
    body.thread_id ??
      body.threadId ??
      body.conversation_id ??
      body.conversationId ??
      runtimeContext.thread_id ??
      runtimeContext.conversation_id
  );
  return { workspace_id: workspaceId, user_id: userId, thread_id: threadId };
}

export async function buildAgentContext({ question = "", body = {}, runtimeContext = {}, memoryStore, memory = {} } = {}) {
  const namespace = resolveAgentMemoryNamespace({ body, runtimeContext });
  if (!memoryStore) {
    return emptyAgentContext(namespace, question, memory.effective_question || question);
  }

  const query = stringOrEmpty(memory.effective_question || question);
  const [userPreferences, threadTaskStates, searched] = await Promise.all([
    namespace.user_id
      ? memoryStore
          .listAgentMemoryItems({
            workspaceId: namespace.workspace_id,
            namespaceType: "user",
            namespaceId: namespace.user_id,
            memoryType: "user_preference",
            status: "approved",
            limit: 20
          })
          .catch(() => [])
      : [],
    namespace.thread_id
      ? memoryStore
          .listAgentMemoryItems({
            workspaceId: namespace.workspace_id,
            namespaceType: "thread",
            namespaceId: namespace.thread_id,
            memoryType: "task_state",
            status: "approved",
            limit: 10
          })
          .catch(() => [])
      : [],
    memoryStore
      .searchAgentMemoryItems(query, {
        workspaceId: namespace.workspace_id,
        userId: namespace.user_id,
        threadId: namespace.thread_id,
        memoryTypes: ["business_definition", "semantic_correction"],
        statuses: ["approved"],
        topK: Number(body.agent_memory_top_k ?? runtimeContext.agent_memory_top_k ?? process.env.AGENT_MEMORY_TOP_K ?? 8) || 8
      })
      .catch(() => [])
  ]);

  const memories = dedupeMemories([...threadTaskStates, ...userPreferences, ...searched])
    .filter((item) => AGENT_MEMORY_TYPES.has(item.memory_type))
    .slice(0, 24);
  if (memories.length) {
    await memoryStore.markAgentMemoryUsed(memories.map((item) => item.id)).catch(() => null);
  }
  const effectiveQuestion = resolveEffectiveQuestionFromAgentContext(query, memories);
  return {
    namespace,
    original_question: stringOrEmpty(question),
    input_question: query,
    effective_question: effectiveQuestion,
    used_agent_memory: Boolean(effectiveQuestion && effectiveQuestion !== query) || memories.length > 0,
    memories,
    by_type: groupByType(memories),
    prompt: renderAgentContextForPlanner({ memories, namespace })
  };
}

export function agentContextEvidence(agentContext = {}) {
  return (agentContext.memories ?? []).map((item) => ({
    id: item.id,
    kind: `agent_memory:${item.memory_type}`,
    title: memoryTypeLabel(item.memory_type),
    score: Number(item.score ?? item.confidence ?? 1) || 1,
    text: renderAgentMemoryItem(item),
    metadata: {
      source: "agent_memory",
      memory_type: item.memory_type,
      namespace_type: item.namespace_type,
      namespace_id: item.namespace_id,
      status: item.status,
      confidence: item.confidence
    }
  }));
}

export function agentContextDiagnostics(agentContext = {}) {
  const byType = {};
  for (const item of agentContext.memories ?? []) {
    byType[item.memory_type] = (byType[item.memory_type] ?? 0) + 1;
  }
  return {
    namespace: agentContext.namespace ?? {},
    used_agent_memory: Boolean(agentContext.used_agent_memory),
    original_question: agentContext.original_question ?? "",
    input_question: agentContext.input_question ?? "",
    effective_question: agentContext.effective_question ?? agentContext.input_question ?? "",
    total: agentContext.memories?.length ?? 0,
    by_type: byType,
    memory_ids: (agentContext.memories ?? []).map((item) => item.id).filter(Boolean)
  };
}

export function renderAgentContextForPlanner(agentContext = {}) {
  const memories = agentContext.memories ?? [];
  if (!memories.length) return "";
  return [
    "## Agent 上下文记忆",
    "这些是经过治理的上下文事实，只能用于理解用户意图和业务口径；不能绕过权限、只读校验或 schema 校验。",
    ...memories.map((item) => {
      const scope = [item.namespace_type, item.memory_type].filter(Boolean).join("/");
      return `- [${scope}] ${item.title || memoryTypeLabel(item.memory_type)}: ${truncate(item.text, 700)}`;
    })
  ].join("\n");
}

export function renderAgentContextForAssistant(agentContext = {}) {
  const memories = (agentContext.memories ?? []).filter((item) =>
    ["user_preference", "business_definition", "task_state"].includes(item.memory_type)
  );
  if (!memories.length) return "";
  return [
    "## 已批准的上下文记忆",
    "这些记忆只用于理解用户偏好、业务口径和当前任务；不要把候选记忆当事实。",
    ...memories.map((item) => {
      const scope = [item.namespace_type, item.memory_type].filter(Boolean).join("/");
      return `- [${scope}] ${item.title || memoryTypeLabel(item.memory_type)}: ${truncate(renderAgentMemoryItem(item), 700)}`;
    })
  ].join("\n");
}

export function assistantNameFromAgentContext(agentContext = {}) {
  for (const item of agentContext.by_type?.user_preference ?? []) {
    const name = stringOrEmpty(item.payload?.assistant_name);
    if (item.payload?.preference_key === "assistant_name" && name) return name;
  }
  return "";
}

export function agentContextResolvesAmbiguity(agentContext = {}) {
  const taskStates = agentContext.by_type?.task_state ?? [];
  if (!taskStates.length) return false;
  const text = `${agentContext.effective_question ?? ""}\n${taskStates.map((item) => `${item.title}\n${item.text}`).join("\n")}`;
  return hasMetric(text) || hasAnalysisGoal(text);
}

function resolveEffectiveQuestionFromAgentContext(question, memories) {
  let effective = stringOrEmpty(question);
  if (!effective) return "";
  effective = applyTaskState(effective, memories.filter((item) => item.memory_type === "task_state"));
  effective = applyUserPreferences(effective, memories.filter((item) => item.memory_type === "user_preference"));
  effective = applySemanticCorrections(effective, memories.filter((item) => item.memory_type === "semantic_correction"));
  return truncate(effective, 1000);
}

function applyTaskState(question, taskStates) {
  if (!taskStates.length || !isVagueFollowUp(question)) return question;
  const state = taskStates[0];
  const payload = state.payload ?? {};
  const remembered =
    stringOrEmpty(payload.effective_question) ||
    stringOrEmpty(payload.current_question) ||
    stringOrEmpty(payload.analysis_goal) ||
    stringOrEmpty(payload.focus) ||
    extractQuotedQuestion(state.text) ||
    "";
  if (!remembered) return question;
  if (/继续|接着|然后|再|分析|报告|总结/.test(question)) return remembered;
  return `${remembered}，继续：${question}`;
}

function applyUserPreferences(question, preferences) {
  let next = question;
  const text = preferences.map((item) => `${item.title}\n${item.text}\n${JSON.stringify(item.payload ?? {})}`).join("\n");
  const defaultTime = detectDefaultTime(text);
  if (defaultTime && hasMetric(next) && !hasTime(next)) next = `${defaultTime}${next}`;
  return next;
}

function applySemanticCorrections(question, corrections) {
  let next = question;
  for (const item of corrections) {
    const payload = item.payload ?? {};
    const triggers = Array.isArray(payload.trigger_terms) ? payload.trigger_terms.map(String).filter(Boolean) : [];
    const rewrite = stringOrEmpty(payload.rewrite_question || payload.preferred_phrase);
    if (rewrite && triggers.some((trigger) => next.includes(trigger))) {
      next = rewrite.includes("{question}") ? rewrite.replaceAll("{question}", next) : rewrite;
    }
    const text = `${item.title}\n${item.text}\n${JSON.stringify(payload)}`;
    if (/渠道.*退款率/.test(next) && /支付渠道|pay_channel/i.test(text) && !/支付渠道|pay_channel/i.test(next)) {
      next = next.replace("渠道", "支付渠道");
    }
  }
  return next;
}

function dedupeMemories(memories) {
  const byId = new Map();
  for (const item of memories) {
    if (!item?.id) continue;
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => {
    const scopeScore = scopePriority(b) - scopePriority(a);
    if (scopeScore) return scopeScore;
    return Number(b.score ?? b.confidence ?? 0) - Number(a.score ?? a.confidence ?? 0);
  });
}

function scopePriority(item) {
  if (item.namespace_type === "thread") return 3;
  if (item.namespace_type === "user") return 2;
  if (item.namespace_type === "workspace") return 1;
  return 0;
}

function groupByType(memories) {
  const grouped = {};
  for (const item of memories) {
    grouped[item.memory_type] = grouped[item.memory_type] ?? [];
    grouped[item.memory_type].push(item);
  }
  return grouped;
}

function renderAgentMemoryItem(item) {
  const parts = [
    item.text,
    item.payload && Object.keys(item.payload).length ? `结构化内容: ${JSON.stringify(item.payload)}` : "",
    item.tags?.length ? `标签: ${item.tags.join(", ")}` : ""
  ].filter(Boolean);
  return truncate(parts.join("\n"), 1800);
}

function memoryTypeLabel(type) {
  if (type === "user_preference") return "用户偏好";
  if (type === "business_definition") return "业务定义";
  if (type === "semantic_correction") return "语义修正";
  if (type === "task_state") return "任务状态";
  if (type === "verified_query") return "历史已验证查询";
  return "Agent 记忆";
}

function detectDefaultTime(text) {
  const match = String(text).match(/(?:默认|优先|通常|无特殊说明).{0,20}((?:最近|近|过去)\s*\d+\s*天|本周|本月|上月|昨天|今天)/);
  const value = match?.[1]?.replace(/\s+/g, "") ?? "";
  return value.startsWith("近") ? `最近${value.slice(1)}` : value;
}

function hasTime(text) {
  return /(?:最近|近|过去)\s*\d+\s*天|今天|昨天|本周|上周|本月|上月|今年|去年|\d{4}-\d{1,2}-\d{1,2}/.test(text);
}

function hasMetric(text) {
  return /gmv|交易额|成交额|销售额|实付|订单金额|支付金额|退款率|转化率|客单价|复购率|roi|订单数|用户数|活跃|新增/i.test(text);
}

function hasAnalysisGoal(text) {
  return /趋势|排名|分布|占比|异常|归因|报告|分析|总结|洞察/.test(text);
}

function isVagueFollowUp(text) {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (value.length <= 30 && /继续|接着|然后|再|分析|报告|总结|看一下|按这个|同口径/.test(value)) return true;
  return /^(继续|接着|然后|再|按这个|同口径)/.test(value);
}

function extractQuotedQuestion(text) {
  return String(text ?? "").match(/「([^」]{2,200})」/)?.[1] ?? "";
}

function emptyAgentContext(namespace, originalQuestion, effectiveQuestion) {
  return {
    namespace,
    original_question: stringOrEmpty(originalQuestion),
    input_question: stringOrEmpty(effectiveQuestion),
    effective_question: stringOrEmpty(effectiveQuestion),
    used_agent_memory: false,
    memories: [],
    by_type: {},
    prompt: ""
  };
}

function truncate(value, maxLength) {
  const text = String(value ?? "");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
