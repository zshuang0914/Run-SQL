import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAgentSteps, runAgentQuery } from "./agent-runner.mjs";

test("agent runner wraps query response with ordered steps", async () => {
  const run = await runAgentQuery(
    { question: "最近30天每天GMV趋势", execute: false },
    {
      handleQuery: async () => ({
        status: 200,
        body: {
          intent: "data",
          question: "最近30天每天GMV趋势",
          sql: "SELECT stat_date, SUM(actual_amount) AS gmv FROM dws.dws_order_daily GROUP BY stat_date",
          explanation: "planned",
          context: { tables: [{ table_name: "dws_order_daily" }], confidence: 0.8 },
          result: null,
          chart: { type: "none", x: null, y: null, title: "" },
          warnings: [],
          diagnostics: {
            decision: "planned",
            safety_reasons: [],
            clarification_reasons: [],
            context_confidence: 0.8,
            semantic_hints: { metrics: [{ id: "gmv" }], dimensions: [] },
            schema_validation: { ok: true, reason: "", checked: true },
            sql_critic: { ok: true, findings: [] }
          }
        }
      })
    }
  );

  assert.equal(run.status, "success");
  assert.equal(run.phase, "done");
  assert.deepEqual(
    run.steps.map((step) => step.name),
    ["safety", "intent", "retrieve", "semantic_layer", "generate_sql", "schema_validation", "critic", "execute", "analyze"]
  );
});

test("agent steps stop at clarify state", () => {
  const steps = buildAgentSteps({
    intent: "clarify",
    diagnostics: {
      safety_reasons: [],
      clarification_reasons: ["missing_metric"],
      decision: "clarify"
    }
  });

  assert.deepEqual(
    steps.map((step) => step.name),
    ["safety", "intent", "clarify"]
  );
});
