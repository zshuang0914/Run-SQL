import { skillResult } from "./skill-result.mjs";

export function createClarifySkill({ recordAudit, parseReasonList }) {
  return {
    name: "clarify",
    description: "Turns underspecified data requests into concrete clarification options.",
    canHandle({ plan }) {
      return plan?.action === "clarify";
    },
    async run({ question, plan }) {
      const audit_id = await recordAudit({
        question,
        sql: "",
        status: "clarify",
        row_count: 0,
        elapsed_ms: 0,
        payload: {
          intent: "clarify",
          suggestions: plan.suggestions ?? [],
          reason: plan.reason ?? "",
          safety_reasons: []
        }
      });

      const response = {
          intent: "clarify",
          question,
          sql: "",
          explanation: plan.clarification,
          clarification_options: plan.suggestions ?? [],
          context: { tables: [], terms: [], memories: [], confidence: 0 },
          result: null,
          chart: { type: "none", x: null, y: null, title: "" },
          audit_id,
          warnings: [],
          diagnostics: {
            decision: "clarify",
            safety_reasons: [],
            clarification_reasons: parseReasonList(plan.reason),
            context_confidence: 0,
            skill: "clarify"
          },
          created_at: new Date().toISOString()
        };
      return skillResult({
        status: "clarify",
        summary: response.explanation,
        response,
        diagnostics: response.diagnostics,
        nextActions: ["ask_user"]
      });
    }
  };
}
