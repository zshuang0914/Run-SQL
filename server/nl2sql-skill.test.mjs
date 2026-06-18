import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createNl2SqlSkill,
  drawNl2SqlGraphMermaid,
  NL2SQL_GRAPH_SPEC,
  NL2SQL_WORKFLOW_STEPS
} from "./skills/nl2sql-skill.mjs";

test("nl2sql skill exposes a workflow contract and emits workflow step traces", async () => {
  const events = [];
  const calls = [];
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
        calls.push(name);
        if (name === "catalog.search_tables") {
          return {
            ok: true,
            data: {
              tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }],
              terms: [],
              memories: [],
              confidence: 0.9
            }
          };
        }
        if (name === "semantic.resolve_question") {
          return { ok: true, data: { metrics: [{ id: "gmv" }], dimensions: [] } };
        }
        if (name === "sql.generate") {
          return {
            ok: true,
            data: {
              sql: "SELECT stat_date, SUM(gmv) AS gmv FROM dws.dws_order_daily GROUP BY stat_date",
              explanation: "planned",
              warnings: [],
              source: "test"
            }
          };
        }
        if (name === "sql.critic") {
          return {
            ok: true,
            data: {
              ok: true,
              findings: [],
              readOnly: { ok: true, reason: "" },
              schema: { ok: true, reason: "", checked: true }
            }
          };
        }
        throw new Error(`unexpected tool: ${name}`);
      }
    },
    recordAudit: async () => "audit-1",
    resultAnalysisSkill: {
      async run() {
        return {
          data: {
            chart: { type: "none", x: null, y: null, title: "" },
            row_count: 0,
            elapsed_ms: 0,
            has_result: false
          },
          summary: "No executed result.",
          diagnostics: { has_result: false }
        };
      }
    }
  });

  const result = await skill.run(
    {
      body: { execute: false },
      question: "最近30天GMV趋势",
      originalQuestion: "最近30天GMV趋势",
      memory: null
    },
    {
      trace(event) {
        events.push(event);
      }
    }
  );

  assert.equal(skill.workflow, NL2SQL_WORKFLOW_STEPS);
  assert.equal(skill.graph, NL2SQL_GRAPH_SPEC);
  assert.equal(result.status, "success");
  assert.equal(result.response.diagnostics.workflow.length, NL2SQL_WORKFLOW_STEPS.length);
  assert.equal(result.response.diagnostics.graph.runtime, "langgraph");
  assert.ok(result.response.diagnostics.graph.edges.some((edge) => edge.from === "sql_validate" && edge.to === "sql_repair"));
  assert.deepEqual(calls, ["catalog.search_tables", "semantic.resolve_question", "sql.generate", "sql.critic"]);

  const completed = events.filter((event) => event.type === "workflow_step_completed");
  assert.deepEqual(
    completed.map((event) => event.step_name),
    [
      "context_resolve",
      "query_plan",
      "sql_generate",
      "sql_validate",
      "sql_repair",
      "human_review",
      "sql_execute",
      "result_analyze",
      "audit"
    ]
  );
  assert.equal(completed.find((event) => event.step_name === "human_review").status, "skipped");
  assert.equal(completed.find((event) => event.step_name === "sql_execute").status, "skipped");
});

test("nl2sql graph exposes a renderable Mermaid flow", async () => {
  const mermaid = await drawNl2SqlGraphMermaid();

  assert.match(mermaid, /context_resolve/);
  assert.match(mermaid, /query_plan/);
  assert.match(mermaid, /sql_generate/);
  assert.match(mermaid, /sql_validate/);
  assert.match(mermaid, /result_analyze/);
});

test("nl2sql skill hides generated SQL when execution is denied by data permissions", async () => {
  let auditSql = null;
  const permissionMessage = "当前数据账号没有执行这条 SQL 所需的库、表或列权限。";
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "run_sql_b", table_name: "permission_probe", columns: [{ name: "id" }] }]
    }),
    toolRouter: {
      async call(name) {
        if (name === "catalog.search_tables") {
          return {
            ok: true,
            data: {
              tables: [{ schema_name: "run_sql_b", table_name: "permission_probe", columns: [{ name: "id" }] }],
              terms: [],
              memories: [],
              confidence: 1
            }
          };
        }
        if (name === "semantic.resolve_question") {
          return { ok: true, data: { metrics: [], dimensions: [] } };
        }
        if (name === "sql.generate") {
          return {
            ok: true,
            data: {
              sql: "SELECT id FROM run_sql_b.permission_probe LIMIT 100",
              explanation: "planned",
              warnings: []
            }
          };
        }
        if (name === "sql.critic") {
          return {
            ok: true,
            data: {
              ok: true,
              findings: [],
              readOnly: { ok: true, reason: "" },
              schema: { ok: true, reason: "", checked: true }
            }
          };
        }
        if (name === "sql.execute") {
          return {
            ok: false,
            error: {
              code: "data_permission_denied",
              message: permissionMessage,
              retryable: false
            },
            diagnostics: { category: "permission_denied" }
          };
        }
        throw new Error(`unexpected tool: ${name}`);
      }
    },
    recordAudit: async ({ sql }) => {
      auditSql = sql;
      return "audit-permission";
    },
    resultAnalysisSkill: {
      async run() {
        return {
          data: {
            chart: { type: "none", x: null, y: null, title: "" },
            row_count: 0,
            elapsed_ms: 0,
            has_result: false
          },
          summary: "No executed result.",
          diagnostics: { has_result: false }
        };
      }
    }
  });

  const result = await skill.run({
    body: { execute: true },
    question: "查询没有权限的表",
    originalQuestion: "查询没有权限的表",
    memory: null
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.response.sql, "");
  assert.equal(auditSql, "");
  assert.match(result.response.explanation, /当前数据账号没有执行/);
  assert.match(result.response.explanation, /库：run_sql_b/);
  assert.match(result.response.explanation, /表：run_sql_b\.permission_probe/);
  assert.match(result.response.explanation, /字段：run_sql_b\.permission_probe\.id/);
  assert.ok(result.response.warnings.some((warning) => warning.includes("当前数据账号没有执行")));
  assert.deepEqual(result.response.diagnostics.permission_request.databases, ["run_sql_b"]);
  assert.deepEqual(result.response.diagnostics.permission_request.tables, ["run_sql_b.permission_probe"]);
  assert.deepEqual(result.response.diagnostics.permission_request.columns, ["run_sql_b.permission_probe.id"]);
  assert.equal(result.response.diagnostics.decision, "blocked");
});
