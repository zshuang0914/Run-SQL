import { skillResult } from "./skill-result.mjs";

export function createGuardrailSkill({ recordAudit }) {
  return {
    name: "guardrail",
    description: "Blocks unsafe or non-read-only user intent before NL2SQL planning.",
    canHandle({ plan }) {
      return plan?.action === "blocked";
    },
    async run({ question, plan }) {
      const audit_id = await recordAudit({
        question,
        sql: "",
        status: "blocked",
        row_count: 0,
        elapsed_ms: 0,
        payload: {
          intent: "blocked",
          suggestions: [],
          reason: plan.reason ?? "",
          safety_reasons: plan.safety?.reasons ?? []
        }
      });

      const response = {
          intent: "blocked",
          question,
          sql: "",
          explanation: plan.answer,
          clarification_options: [],
          context: { tables: [], terms: [], memories: [], confidence: 0 },
          result: null,
          chart: { type: "none", x: null, y: null, title: "" },
          audit_id,
          warnings: ["请求包含越权或非只读意图，已在进入 NL2SQL 生成前拦截。"],
          diagnostics: {
            decision: "blocked",
            safety_reasons: plan.safety?.reasons ?? [],
            clarification_reasons: [],
            context_confidence: 0,
            skill: "guardrail"
          },
          created_at: new Date().toISOString()
        };
      return skillResult({
        status: "blocked",
        summary: response.explanation,
        response,
        diagnostics: response.diagnostics
      });
    }
  };
}
