import { skillResult } from "./skill-result.mjs";

export function createResultAnalysisSkill({ inferChart }) {
  return {
    name: "result_analysis",
    description: "Builds user-facing result artifacts from SQL execution output.",
    canHandle() {
      return true;
    },
    async run({ question, result }) {
      const data = {
        chart: inferChart(result, question),
        row_count: result?.row_count ?? 0,
        elapsed_ms: result?.elapsed_ms ?? 0,
        has_result: Boolean(result)
      };
      return skillResult({
        status: "success",
        summary: data.has_result ? `Result contains ${data.row_count} rows.` : "No executed result.",
        data,
        diagnostics: data
      });
    }
  };
}
