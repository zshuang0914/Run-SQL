import assert from "node:assert/strict";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { createLangGraphCheckpointManager, resolveLangGraphThreadId } from "./agent/langgraph-checkpoint.mjs";
import { createNl2SqlSkill } from "./skills/nl2sql-skill.mjs";

test("langgraph checkpoint manager defaults to memory and resolves stable thread ids", async () => {
  const manager = createLangGraphCheckpointManager({ env: {} });
  const checkpointer = await manager.getCheckpointer();

  assert.ok(checkpointer);
  assert.equal(manager.status().provider, "memory");
  assert.equal(manager.status().active_provider, "memory");
  assert.equal(resolveLangGraphThreadId({ conversation_id: "conv-1" }, { runId: "run-1" }), "conv-1");
  assert.equal(resolveLangGraphThreadId({}, { runId: "run-1" }), "run-1");
});

test("langgraph checkpoint manager falls back to memory when postgres is not configured", async () => {
  const manager = createLangGraphCheckpointManager({ env: { LANGGRAPH_CHECKPOINT_PROVIDER: "postgres" } });
  const checkpointer = await manager.getCheckpointer();
  const status = manager.status();

  assert.ok(checkpointer);
  assert.equal(status.provider, "postgres");
  assert.equal(status.active_provider, "memory");
  assert.equal(status.configured, false);
  assert.match(status.errors[0].message, /requires LANGGRAPH_CHECKPOINT_POSTGRES_URL|DATABASE_URL/);
});

test("nl2sql skill invokes langgraph with checkpoint diagnostics", async () => {
  const checkpointer = new MemorySaver();
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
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
    },
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => ({
      provider: "memory",
      active_provider: "memory",
      enabled: true,
      configured: true,
      errors: []
    })
  });

  const result = await skill.run({
    body: { execute: false, conversation_id: "conv-checkpoint" },
    question: "最近30天GMV趋势",
    originalQuestion: "最近30天GMV趋势",
    memory: null
  });

  assert.equal(result.status, "success");
  assert.equal(result.response.diagnostics.checkpoint.enabled, true);
  assert.equal(result.response.diagnostics.checkpoint.thread_id, "conv-checkpoint");
  assert.equal(result.response.diagnostics.checkpoint.checkpoint_ns, "nl2sql");
});

test("nl2sql human review interrupts before execution and resumes after approval", async () => {
  const checkpointer = new MemorySaver();
  let executeCalls = 0;
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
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
        if (name === "sql.execute") {
          executeCalls += 1;
          return {
            ok: true,
            data: {
              columns: ["stat_date", "gmv"],
              rows: [["2026-06-14", 100]],
              row_count: 1,
              elapsed_ms: 8
            }
          };
        }
        throw new Error(`unexpected tool: ${name}`);
      }
    },
    recordAudit: async () => "audit-approve",
    resultAnalysisSkill: {
      async run({ result }) {
        return {
          data: {
            chart: { type: "none", x: null, y: null, title: "" },
            row_count: result?.row_count ?? 0,
            elapsed_ms: result?.elapsed_ms ?? 0,
            has_result: Boolean(result)
          },
          summary: result ? "Executed result." : "No executed result.",
          diagnostics: { has_result: Boolean(result) }
        };
      }
    },
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => ({
      provider: "memory",
      active_provider: "memory",
      enabled: true,
      configured: true,
      errors: []
    })
  });

  const first = await skill.run({
    body: { execute: true, conversation_id: "conv-review", require_human_review: true },
    question: "最近30天GMV趋势",
    originalQuestion: "最近30天GMV趋势",
    memory: null
  });

  assert.equal(first.status, "blocked");
  assert.equal(first.response.diagnostics.decision, "pending_review");
  assert.equal(first.response.diagnostics.human_review.status, "pending");
  assert.equal(executeCalls, 0);

  const resumed = await skill.resumeHumanReview({
    threadId: "conv-review",
    decision: "approve",
    reviewer: "dev@example.com",
    comment: "ok"
  });

  assert.equal(resumed.status, "success");
  assert.equal(resumed.response.diagnostics.human_review.status, "approved");
  assert.equal(resumed.response.result.row_count, 1);
  assert.equal(executeCalls, 1);
});

test("nl2sql retry resumes from a failed langgraph node", async () => {
  const checkpointer = new MemorySaver();
  let generateCalls = 0;
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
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
          generateCalls += 1;
          if (generateCalls === 1) throw new Error("LLM request timed out");
          return {
            ok: true,
            data: {
              sql: "SELECT stat_date, SUM(gmv) AS gmv FROM dws.dws_order_daily GROUP BY stat_date",
              explanation: "planned after retry",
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
    recordAudit: async () => "audit-retry",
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
    },
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => ({
      provider: "memory",
      active_provider: "memory",
      enabled: true,
      configured: true,
      errors: []
    }),
    failurePolicy: {
      enabled: true,
      retryableNodes: ["sql_generate"]
    },
    retryPolicy: {
      enabled: false,
      maxAttempts: 0
    }
  });

  const first = await skill.run({
    body: { execute: false, conversation_id: "conv-retry" },
    question: "最近30天GMV趋势",
    originalQuestion: "最近30天GMV趋势",
    memory: null
  });

  assert.equal(first.status, "error");
  assert.equal(first.response.diagnostics.decision, "failed_retryable");
  assert.equal(first.response.diagnostics.failure.node, "sql_generate");
  assert.deepEqual(first.next_actions, ["retry"]);
  assert.equal(generateCalls, 1);

  const retried = await skill.retryFailure({ threadId: "conv-retry" });

  assert.equal(retried.status, "success");
  assert.equal(retried.response.diagnostics.decision, "planned");
  assert.equal(retried.response.sql, "SELECT stat_date, SUM(gmv) AS gmv FROM dws.dws_order_daily GROUP BY stat_date");
  assert.equal(generateCalls, 2);
});

test("nl2sql automatically retries transient langgraph node failures", async () => {
  const checkpointer = new MemorySaver();
  const traceEvents = [];
  let generateCalls = 0;
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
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
          generateCalls += 1;
          if (generateCalls === 1) throw new Error("LLM request timed out");
          return {
            ok: true,
            data: {
              sql: "SELECT stat_date, SUM(gmv) AS gmv FROM dws.dws_order_daily GROUP BY stat_date",
              explanation: "planned after auto retry",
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
    recordAudit: async () => "audit-auto-retry",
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
    },
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => ({
      provider: "memory",
      active_provider: "memory",
      enabled: true,
      configured: true,
      errors: []
    }),
    failurePolicy: {
      enabled: true,
      retryableNodes: ["sql_generate"]
    },
    retryPolicy: {
      enabled: true,
      maxAttempts: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      jitterMs: 0,
      retryableCategories: ["timeout"]
    }
  });

  const result = await skill.run(
    {
      body: { execute: false, conversation_id: "conv-auto-retry" },
      question: "最近30天GMV趋势",
      originalQuestion: "最近30天GMV趋势",
      memory: null
    },
    {
      async trace(event) {
        traceEvents.push(event);
      }
    }
  );

  assert.equal(result.status, "success");
  assert.equal(result.response.diagnostics.decision, "planned");
  assert.equal(generateCalls, 2);
  assert.ok(traceEvents.some((event) => event.type === "workflow_retry_scheduled"));
  assert.ok(traceEvents.some((event) => event.type === "workflow_retry_recovered"));
});

test("nl2sql does not retry non-transient langgraph node failures", async () => {
  const checkpointer = new MemorySaver();
  let generateCalls = 0;
  const skill = createNl2SqlSkill({
    loadCatalog: async () => {},
    getCatalog: () => ({
      tables: [{ schema_name: "dws", table_name: "dws_order_daily", columns: [] }]
    }),
    toolRouter: {
      async call(name) {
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
          generateCalls += 1;
          throw new Error("Prompt template is invalid");
        }
        throw new Error(`unexpected tool: ${name}`);
      }
    },
    recordAudit: async () => "audit-no-retry",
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
    },
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => ({
      provider: "memory",
      active_provider: "memory",
      enabled: true,
      configured: true,
      errors: []
    }),
    failurePolicy: {
      enabled: true,
      retryableNodes: ["sql_generate"]
    },
    retryPolicy: {
      enabled: true,
      maxAttempts: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      jitterMs: 0
    }
  });

  const result = await skill.run({
    body: { execute: false, conversation_id: "conv-no-retry" },
    question: "最近30天GMV趋势",
    originalQuestion: "最近30天GMV趋势",
    memory: null
  });

  assert.equal(result.status, "error");
  assert.equal(result.response.diagnostics.decision, "error");
  assert.equal(result.response.diagnostics.failure, null);
  assert.equal(generateCalls, 1);
});
