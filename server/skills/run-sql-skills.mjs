import { createChatSkill } from "./chat-skill.mjs";
import { createClarifySkill } from "./clarify-skill.mjs";
import { createGuardrailSkill } from "./guardrail-skill.mjs";
import { createNl2SqlSkill } from "./nl2sql-skill.mjs";
import { createResultAnalysisSkill } from "./result-analysis-skill.mjs";
import { createSkillRegistry } from "./skill-registry.mjs";

export function createRunSqlSkillRegistry(capabilities) {
  const resultAnalysisSkill = createResultAnalysisSkill({
    inferChart: capabilities.inferChart
  });

  return createSkillRegistry([
    createGuardrailSkill({
      recordAudit: capabilities.recordAudit
    }),
    createChatSkill({
      recordAudit: capabilities.recordAudit,
      callChatCompletion: capabilities.callChatCompletion,
      callChatCompletionStream: capabilities.callChatCompletionStream
    }),
    createClarifySkill({
      recordAudit: capabilities.recordAudit,
      parseReasonList: capabilities.parseReasonList
    }),
    createRunSqlNl2SqlSkill({ ...capabilities, resultAnalysisSkill })
  ]);
}

export function createRunSqlNl2SqlSkill(capabilities) {
  const resultAnalysisSkill =
    capabilities.resultAnalysisSkill ??
    createResultAnalysisSkill({
      inferChart: capabilities.inferChart
    });

  return createNl2SqlSkill({
    loadCatalog: capabilities.loadCatalog,
    getCatalog: capabilities.getCatalog,
    toolRouter: capabilities.toolRouter,
    recordAudit: capabilities.recordAudit,
    getLangGraphCheckpointer: capabilities.getLangGraphCheckpointer,
    getLangGraphCheckpointStatus: capabilities.getLangGraphCheckpointStatus,
    humanReviewPolicy: capabilities.humanReviewPolicy,
    failurePolicy: capabilities.failurePolicy,
    retryPolicy: capabilities.retryPolicy,
    resultAnalysisSkill
  });
}
