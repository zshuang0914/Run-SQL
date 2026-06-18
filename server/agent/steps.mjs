export function buildAgentSteps(payload = {}, elapsedMs = 0) {
  const diagnostics = payload.diagnostics ?? {};
  const failedNode = diagnostics.failure?.status === "retryable" ? diagnostics.failure.node : "";
  const steps = [
    {
      name: "safety",
      status: diagnostics.safety_reasons?.length ? "blocked" : "completed",
      message: diagnostics.safety_reasons?.length ? "请求被安全规则拦截。" : "输入安全检查通过。",
      diagnostics: { safety_reasons: diagnostics.safety_reasons ?? [] }
    },
    {
      name: "intent",
      status: "completed",
      message: `意图判断为 ${payload.intent ?? "unknown"}。`,
      diagnostics: { decision: diagnostics.decision ?? payload.intent ?? "unknown" }
    }
  ];

  if (payload.intent === "clarify") {
    steps.push({
      name: "clarify",
      status: "completed",
      message: "问题缺少必要业务信息，已生成澄清选项。",
      diagnostics: { clarification_reasons: diagnostics.clarification_reasons ?? [] }
    });
    return stampSteps(steps, elapsedMs);
  }

  if (payload.intent === "blocked" || diagnostics.safety_reasons?.length) {
    return stampSteps(steps, elapsedMs);
  }

  if (payload.intent === "data") {
    steps.push(
      {
        name: "retrieve",
        status: failedNode === "context_resolve" ? "error" : "completed",
        message:
          failedNode === "context_resolve"
            ? `Schema 召回失败，可从 checkpoint 重试：${diagnostics.failure?.message ?? ""}`
            : `召回 ${payload.context?.tables?.length ?? 0} 张相关表。`,
        diagnostics: { context_confidence: diagnostics.context_confidence ?? 0, failure: failedNode === "context_resolve" ? diagnostics.failure : null }
      },
      {
        name: "semantic_layer",
        status: "completed",
        message: `识别 ${diagnostics.semantic_hints?.metrics?.length ?? 0} 个指标语义约束。`,
        diagnostics: { semantic_hints: diagnostics.semantic_hints ?? null }
      },
      {
        name: "generate_sql",
        status: failedNode === "sql_generate" ? "error" : payload.sql ? "completed" : "skipped",
        message:
          failedNode === "sql_generate"
            ? `SQL 生成失败，可从 checkpoint 重试：${diagnostics.failure?.message ?? ""}`
            : payload.sql
              ? "已生成候选 SQL。"
              : "未生成 SQL。",
        diagnostics: { failure: failedNode === "sql_generate" ? diagnostics.failure : null }
      },
      {
        name: "schema_validation",
        status: diagnostics.schema_validation
          ? diagnostics.schema_validation.ok === false
            ? "blocked"
            : "completed"
          : "skipped",
        message: diagnostics.schema_validation
          ? diagnostics.schema_validation.ok === false
            ? "Schema 校验未通过。"
            : "Schema 校验通过。"
          : "本次没有返回 Schema 校验详情。",
        diagnostics: diagnostics.schema_validation ?? {}
      },
      {
        name: "critic",
        status: diagnostics.sql_critic?.ok === false ? "blocked" : "completed",
        message: diagnostics.sql_critic?.ok === false ? "SQL critic 未通过。" : "SQL critic 校验通过。",
        diagnostics: { findings: diagnostics.sql_critic?.findings ?? [] }
      },
      {
        name: "execute",
        status: failedNode === "sql_execute" ? "error" : payload.result ? "completed" : payload.sql ? "skipped" : "skipped",
        message:
          failedNode === "sql_execute"
            ? `SQL 执行失败，可从 checkpoint 重试：${diagnostics.failure?.message ?? ""}`
            : payload.result
              ? `SQL 执行完成，返回 ${payload.result.row_count} 行。`
              : "本次未执行 SQL。",
        diagnostics: { elapsed_ms: payload.result?.elapsed_ms ?? 0, failure: failedNode === "sql_execute" ? diagnostics.failure : null }
      },
      {
        name: "analyze",
        status: "completed",
        message: "已整理回答、图表和后续动作。",
        diagnostics: { warnings: payload.warnings ?? [] }
      }
    );
  }

  return stampSteps(steps, elapsedMs);
}

export function mapAgentStatus(payload = {}) {
  const decision = payload.diagnostics?.decision;
  if (payload.intent === "blocked" || decision === "blocked") return "blocked";
  if (payload.intent === "clarify") return "clarify";
  if (decision === "error" || decision === "failed_retryable") return "error";
  if (payload.intent === "data" || payload.intent === "chat") return "success";
  return "unknown";
}

export function makeRunId() {
  return globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function stampSteps(steps, elapsedMs) {
  return steps.map((step, index) => ({
    ...step,
    index,
    duration_ms: index === steps.length - 1 ? elapsedMs : 0
  }));
}
