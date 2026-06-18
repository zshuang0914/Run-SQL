import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAgentRuntime } from "./agent/runtime.mjs";
import { buildAgentSteps, mapAgentStatus } from "./agent/steps.mjs";
import { createMemoryTraceStore, createTraceStore } from "./agent/trace-store.mjs";

test("agent runtime records run, skill, tool, and step events", async () => {
  const traceStore = createMemoryTraceStore();
  const streamed = [];
  const runtime = createAgentRuntime({
    traceStore,
    idFactory: () => "run-test",
    handleQuery: async (_body, context) => {
      await context.trace({
        type: "skill_started",
        skill_name: "nl2sql",
        input_summary: "data_query"
      });
      await context.trace({
        type: "tool_completed",
        tool_name: "catalog.search_tables",
        status: "completed",
        ok: true,
        elapsed_ms: 1,
        output_summary: "tables=1"
      });
      await context.trace({
        type: "skill_completed",
        skill_name: "nl2sql",
        status: "success",
        elapsed_ms: 2,
        output_summary: "planned"
      });
      return {
        status: 200,
        body: {
          intent: "data",
          question: "最近30天每天GMV趋势",
          sql: "SELECT stat_date, SUM(actual_amount) AS gmv FROM dws.dws_order_daily GROUP BY stat_date",
          explanation: "planned",
          context: { tables: [{ table_name: "dws_order_daily" }] },
          result: null,
          chart: { type: "none", x: null, y: null, title: "" },
          warnings: [],
          diagnostics: {
            decision: "planned",
            safety_reasons: [],
            clarification_reasons: [],
            context_confidence: 0.8,
            semantic_hints: { metrics: [{ id: "gmv" }], dimensions: [] },
            sql_critic: { ok: true, findings: [] },
            skill: "nl2sql"
          }
        },
        skill_result: {
          artifacts: [{ id: "sql", kind: "sql", title: "SQL", data: "SELECT 1" }]
        },
        skill: { name: "nl2sql", elapsed_ms: 2 }
      };
    }
  });

  const run = await runtime.run(
    { question: "最近30天每天GMV趋势", execute: false },
    {
      onEvent(event) {
        streamed.push(event);
      }
    }
  );

  assert.equal(run.id, "run-test");
  assert.equal(run.status, "success");
  assert.equal(run.artifacts.length, 1);
  assert.equal(run.trace_events.length, 14);
  assert.equal(run.trace_events[0].type, "run_started");
  assert.equal(run.trace_events.at(-1).type, "run_completed");
  assert.deepEqual(
    run.steps.map((step) => step.name),
    ["safety", "intent", "retrieve", "semantic_layer", "generate_sql", "schema_validation", "critic", "execute", "analyze"]
  );

  const eventTypes = traceStore.events.map((event) => event.type);
  assert.deepEqual(eventTypes, [
    "run_started",
    "skill_started",
    "tool_completed",
    "skill_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "step_completed",
    "run_completed"
  ]);
  assert.equal(streamed[0].type, "run_started");
  assert.equal(streamed.at(-1).type, "run_completed");
});

test("trace store persists jsonl events and lists newest first", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-traces-"));
  const store = createTraceStore({ tracePath: path.join(dir, "agent-runs.jsonl") });

  await store.append({ run_id: "run-1", type: "run_started" });
  await store.append({ run_id: "run-2", type: "run_completed" });

  assert.deepEqual(await store.list({ limit: 1 }), [{ run_id: "run-2", type: "run_completed" }]);
  assert.deepEqual(await store.list({ limit: 10, runId: "run-1" }), [{ run_id: "run-1", type: "run_started" }]);
});

test("trace store aggregates events into runs with steps", async () => {
  const traceStore = createMemoryTraceStore();
  await traceStore.append({
    run_id: "run-1",
    created_at: "2026-06-13T10:00:00.000Z",
    type: "run_started",
    question: "最近30天各支付渠道退款率排名"
  });
  await traceStore.append({
    run_id: "run-1",
    created_at: "2026-06-13T10:00:01.000Z",
    type: "step_completed",
    step_name: "safety",
    status: "completed",
    step: { index: 0, name: "safety", status: "completed", message: "ok", duration_ms: 0 }
  });
  await traceStore.append({
    run_id: "run-1",
    created_at: "2026-06-13T10:00:02.000Z",
    type: "run_completed",
    status: "success",
    elapsed_ms: 2000,
    skill_name: "nl2sql",
    langfuse_trace_id: "trace-1"
  });

  const runs = await traceStore.listRuns({ limit: 10 });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, "run-1");
  assert.equal(runs[0].question, "最近30天各支付渠道退款率排名");
  assert.equal(runs[0].steps[0].name, "safety");
  assert.equal(runs[0].elapsed_ms, 2000);
  assert.equal(runs[0].langfuse_trace_id, "trace-1");
});

test("trace store lists failed retryable runs", async () => {
  const traceStore = createMemoryTraceStore();
  await traceStore.append({
    run_id: "run-failed",
    created_at: "2026-06-13T10:00:00.000Z",
    type: "run_started",
    question: "最近30天GMV趋势",
    run_type: "query",
    conversation_id: "conv-failed"
  });
  await traceStore.append({
    run_id: "run-failed",
    created_at: "2026-06-13T10:00:01.000Z",
    type: "step_completed",
    step_name: "generate_sql",
    status: "error",
    step: {
      index: 4,
      name: "generate_sql",
      status: "error",
      message: "SQL 生成失败",
      diagnostics: {
        failure: {
          status: "retryable",
          node: "sql_generate",
          category: "timeout",
          message: "LLM request timed out"
        }
      }
    }
  });
  await traceStore.append({
    run_id: "run-failed",
    created_at: "2026-06-13T10:00:02.000Z",
    type: "run_completed",
    status: "error",
    decision: "failed_retryable",
    elapsed_ms: 2000
  });

  const failures = await traceStore.listFailures({ limit: 10 });

  assert.equal(failures.length, 1);
  assert.equal(failures[0].id, "run-failed");
  assert.equal(failures[0].failure.node, "sql_generate");
});

test("agent runtime calls external observability without depending on it", async () => {
  const observedEvents = [];
  const runtime = createAgentRuntime({
    idFactory: () => "run-observed",
    observability: {
      async withRun(context, callback) {
        assert.equal(context.runId, "run-observed");
        return callback({
          traceId: "abcdef1234567890abcdef1234567890",
          langsmithTraceId: "12345678-1234-1234-1234-123456789abc"
        });
      },
      async recordEvent(event) {
        observedEvents.push(event);
      }
    },
    handleQuery: async () => ({
      status: 200,
      body: {
        intent: "chat",
        question: "你好",
        sql: "",
        explanation: "你好。",
        context: { tables: [], terms: [], confidence: 0 },
        result: null,
        chart: { type: "none", x: null, y: null, title: "" },
        warnings: [],
        diagnostics: { decision: "chat", safety_reasons: [], clarification_reasons: [], context_confidence: 0 }
      },
      skill_result: { artifacts: [] },
      skill: { name: "chat", elapsed_ms: 1 }
    })
  });

  const run = await runtime.run({ question: "你好" });

  assert.equal(run.langfuse_trace_id, "abcdef1234567890abcdef1234567890");
  assert.equal(run.langsmith_trace_id, "12345678-1234-1234-1234-123456789abc");
  assert.equal(observedEvents[0].langsmith_trace_id, "12345678-1234-1234-1234-123456789abc");
  assert.ok(observedEvents.some((event) => event.type === "run_started"));
  assert.ok(observedEvents.some((event) => event.type === "run_completed"));
});

test("agent runtime records retry run metadata", async () => {
  const traceStore = createMemoryTraceStore();
  const runtime = createAgentRuntime({
    traceStore,
    idFactory: () => "run-retry",
    handleQuery: async () => ({
      status: 200,
      body: {
        intent: "data",
        question: "Retry NL2SQL thread conv-1",
        sql: "SELECT 1",
        explanation: "retried",
        context: { tables: [], terms: [], confidence: 0 },
        result: null,
        chart: { type: "none", x: null, y: null, title: "" },
        warnings: [],
        diagnostics: {
          decision: "planned",
          safety_reasons: [],
          clarification_reasons: [],
          context_confidence: 0,
          semantic_hints: { metrics: [] },
          sql_critic: { ok: true, findings: [] }
        }
      },
      skill_result: { artifacts: [] },
      skill: { name: "nl2sql", elapsed_ms: 1 }
    })
  });

  const run = await runtime.run({ question: "Retry NL2SQL thread conv-1", conversation_id: "conv-1", agent_run_type: "nl2sql_retry" });
  const started = traceStore.events.find((event) => event.type === "run_started");

  assert.equal(run.run_type, "nl2sql_retry");
  assert.equal(started.run_type, "nl2sql_retry");
  assert.equal(started.thread_id, "conv-1");
});

test("agent steps mark retryable langgraph failures as errors", () => {
  const payload = {
    intent: "data",
    question: "最近30天GMV趋势",
    sql: "",
    context: { tables: [{ schema_name: "dws", table_name: "dws_order_daily" }] },
    diagnostics: {
      decision: "failed_retryable",
      safety_reasons: [],
      clarification_reasons: [],
      context_confidence: 0.9,
      semantic_hints: { metrics: [{ id: "gmv" }] },
      schema_validation: null,
      sql_critic: null,
      failure: {
        status: "retryable",
        node: "sql_generate",
        message: "LLM request timed out"
      }
    }
  };

  const steps = buildAgentSteps(payload, 1200);

  assert.equal(mapAgentStatus(payload), "error");
  assert.equal(steps.find((step) => step.name === "generate_sql")?.status, "error");
});
