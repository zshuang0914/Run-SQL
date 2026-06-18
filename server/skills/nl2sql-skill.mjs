import {
  buildNl2SqlArtifacts,
  createInitialNl2SqlState,
  createNl2SqlGraph,
  createWorkflowStepRunner,
  defaultFailurePolicy,
  NL2SQL_GRAPH_SPEC,
  NL2SQL_WORKFLOW_STEPS
} from "./nl2sql-graph.mjs";
import { skillResult } from "./skill-result.mjs";
import { Command } from "@langchain/langgraph";
import { setTimeout as sleep } from "node:timers/promises";

export { drawNl2SqlGraphMermaid, NL2SQL_GRAPH_SPEC, NL2SQL_WORKFLOW_STEPS } from "./nl2sql-graph.mjs";

export function createNl2SqlSkill({
  loadCatalog,
  getCatalog,
  toolRouter,
  recordAudit,
  resultAnalysisSkill,
  getLangGraphCheckpointer,
  getLangGraphCheckpointStatus,
  humanReviewPolicy,
  failurePolicy = defaultFailurePolicy(),
  retryPolicy = defaultRetryPolicy()
}) {
  return {
    name: "nl2sql",
    description: "Plans, generates, critiques, and optionally executes read-only analytical SQL.",
    workflow: NL2SQL_WORKFLOW_STEPS,
    graph: NL2SQL_GRAPH_SPEC,
    canHandle({ plan }) {
      return plan?.action === "data_query";
    },
    async run(input, runtimeContext = {}) {
      const { body = {}, question = "", originalQuestion = "", memory = {} } = input;
      const safeMemory = memory ?? {};
      const checkpointStatus = getLangGraphCheckpointStatus?.() ?? { enabled: false, provider: "none", active_provider: "none", errors: [] };
      const langGraphThreadId =
        runtimeContext.langGraphThreadId ||
        body.langgraph_thread_id ||
        body.thread_id ||
        body.conversation_id ||
        body.conversationId ||
        runtimeContext.runId ||
        body.message_id ||
        body.messageId ||
        null;
      const checkpointer = await getLangGraphCheckpointer?.();
      const runStep = createWorkflowStepRunner({
        skillName: "nl2sql",
        workflow: NL2SQL_WORKFLOW_STEPS,
        trace: runtimeContext.trace
      });
      const state = createInitialNl2SqlState({ body, question, originalQuestion, memory: safeMemory });
      const invokeConfig =
        checkpointer && langGraphThreadId ? { configurable: { thread_id: String(langGraphThreadId), checkpoint_ns: "nl2sql" } } : undefined;
      const graph = createNl2SqlGraph({
        loadCatalog,
        getCatalog,
        toolRouter,
        recordAudit,
        resultAnalysisSkill,
        runStep,
        checkpointer,
        humanReviewPolicy,
        failurePolicy: effectiveFailurePolicy(failurePolicy, { checkpointer, langGraphThreadId })
      });
      const invocation = await invokeGraphWithRetry({
        graph,
        input: state,
        invokeConfig,
        fallbackState: state,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: invokeConfig?.configurable?.checkpoint_ns ?? null,
        retryPolicy: effectiveRetryPolicy(retryPolicy, { checkpointer, langGraphThreadId }),
        trace: runtimeContext.trace,
        mode: "query"
      });
      if (invocation.result) return invocation.result;
      return buildSkillResult({
        finalState: invocation.finalState,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: invokeConfig?.configurable?.checkpoint_ns ?? null
      });
    },
    async resumeHumanReview({ threadId, decision = "approve", reviewer = "", comment = "" } = {}, runtimeContext = {}) {
      const langGraphThreadId = String(threadId ?? "").trim();
      if (!langGraphThreadId) {
        return skillResult({
          status: "error",
          summary: "LangGraph thread_id is required to resume a human review.",
          response: buildErrorResponse("LangGraph thread_id is required to resume a human review."),
          diagnostics: { decision: "error" },
          nextActions: ["block"]
        });
      }

      const checkpointStatus = getLangGraphCheckpointStatus?.() ?? { enabled: false, provider: "none", active_provider: "none", errors: [] };
      const checkpointer = await getLangGraphCheckpointer?.();
      if (!checkpointer) {
        return skillResult({
          status: "error",
          summary: "LangGraph checkpointer is required to resume a human review.",
          response: buildErrorResponse("LangGraph checkpointer is required to resume a human review."),
          diagnostics: { decision: "error" },
          nextActions: ["block"]
        });
      }
      const runStep = createWorkflowStepRunner({
        skillName: "nl2sql",
        workflow: NL2SQL_WORKFLOW_STEPS,
        trace: runtimeContext.trace
      });
      const graph = createNl2SqlGraph({
        loadCatalog,
        getCatalog,
        toolRouter,
        recordAudit,
        resultAnalysisSkill,
        runStep,
        checkpointer,
        humanReviewPolicy,
        failurePolicy: effectiveFailurePolicy(failurePolicy, { checkpointer, langGraphThreadId })
      });
      const invokeConfig = { configurable: { thread_id: langGraphThreadId, checkpoint_ns: "nl2sql" } };
      const fallbackState = createInitialNl2SqlState({ body: {}, question: "", originalQuestion: "", memory: {} });
      const invocation = await invokeGraphWithRetry({
        graph,
        input: new Command({
          resume: {
            action: decision,
            reviewer,
            comment
          }
        }),
        invokeConfig,
        fallbackState,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: "nl2sql",
        retryPolicy: effectiveRetryPolicy(retryPolicy, { checkpointer, langGraphThreadId }),
        trace: runtimeContext.trace,
        mode: "human_review_resume"
      });
      if (invocation.result) return invocation.result;
      return buildSkillResult({
        finalState: invocation.finalState,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: "nl2sql"
      });
    },
    async retryFailure({ threadId } = {}, runtimeContext = {}) {
      const langGraphThreadId = String(threadId ?? "").trim();
      if (!langGraphThreadId) {
        return skillResult({
          status: "error",
          summary: "LangGraph thread_id is required to retry a failed node.",
          response: buildErrorResponse("LangGraph thread_id is required to retry a failed node."),
          diagnostics: { decision: "error" },
          nextActions: ["block"]
        });
      }

      const checkpointStatus = getLangGraphCheckpointStatus?.() ?? { enabled: false, provider: "none", active_provider: "none", errors: [] };
      const checkpointer = await getLangGraphCheckpointer?.();
      if (!checkpointer) {
        return skillResult({
          status: "error",
          summary: "LangGraph checkpointer is required to retry a failed node.",
          response: buildErrorResponse("LangGraph checkpointer is required to retry a failed node."),
          diagnostics: { decision: "error" },
          nextActions: ["block"]
        });
      }
      const runStep = createWorkflowStepRunner({
        skillName: "nl2sql",
        workflow: NL2SQL_WORKFLOW_STEPS,
        trace: runtimeContext.trace
      });
      const graph = createNl2SqlGraph({
        loadCatalog,
        getCatalog,
        toolRouter,
        recordAudit,
        resultAnalysisSkill,
        runStep,
        checkpointer,
        humanReviewPolicy,
        failurePolicy: effectiveFailurePolicy(failurePolicy, { checkpointer, langGraphThreadId })
      });
      const invokeConfig = { configurable: { thread_id: langGraphThreadId, checkpoint_ns: "nl2sql" } };
      const fallbackState = createInitialNl2SqlState({ body: {}, question: "", originalQuestion: "", memory: {} });
      const invocation = await invokeGraphWithRetry({
        graph,
        input: null,
        invokeConfig,
        fallbackState,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: "nl2sql",
        retryPolicy: effectiveRetryPolicy(retryPolicy, { checkpointer, langGraphThreadId }),
        trace: runtimeContext.trace,
        mode: "manual_retry"
      });
      if (invocation.result) return invocation.result;
      return buildSkillResult({
        finalState: invocation.finalState,
        checkpointStatus,
        checkpointer,
        langGraphThreadId,
        checkpointNs: "nl2sql"
      });
    }
  };
}

async function invokeGraphWithRetry({
  graph,
  input,
  invokeConfig,
  fallbackState,
  checkpointStatus,
  checkpointer,
  langGraphThreadId,
  checkpointNs,
  retryPolicy,
  trace,
  mode
}) {
  let attempt = 0;
  let nextInput = input;
  while (true) {
    try {
      const finalState = await graph.invoke(nextInput, invokeConfig);
      if (attempt > 0) {
        await emitRetryTrace(trace, {
          type: "workflow_retry_recovered",
          status: "completed",
          mode,
          attempts: attempt,
          thread_id: langGraphThreadId,
          checkpoint_ns: checkpointNs
        });
      }
      return { finalState };
    } catch (error) {
      if (!isRetryableFailureError(error)) throw error;
      const failureState = await buildRetryableFailureState({
        graph,
        invokeConfig,
        error,
        fallbackState,
        langGraphThreadId,
        checkpointNs,
        retry: {
          attempts: attempt,
          max_attempts: retryPolicy.maxAttempts,
          exhausted: attempt >= retryPolicy.maxAttempts
        }
      });
      if (!shouldAutoRetryFailure(failureState.failure, retryPolicy, attempt)) {
        return {
          result: buildSkillResult({
            finalState: failureState,
            checkpointStatus,
            checkpointer,
            langGraphThreadId,
            checkpointNs
          })
        };
      }

      attempt += 1;
      const delayMs = retryDelayMs(retryPolicy, attempt);
      await emitRetryTrace(trace, {
        type: "workflow_retry_scheduled",
        status: "retrying",
        mode,
        attempt,
        delay_ms: delayMs,
        node: failureState.failure?.node,
        category: failureState.failure?.category,
        message: failureState.failure?.message,
        thread_id: langGraphThreadId,
        checkpoint_ns: checkpointNs
      });
      if (delayMs > 0) await sleep(delayMs);
      await emitRetryTrace(trace, {
        type: "workflow_retry_started",
        status: "retrying",
        mode,
        attempt,
        node: failureState.failure?.node,
        thread_id: langGraphThreadId,
        checkpoint_ns: checkpointNs
      });
      nextInput = null;
    }
  }
}

function buildSkillResult({ finalState, checkpointStatus, checkpointer, langGraphThreadId, checkpointNs }) {
  const interrupt = extractInterrupt(finalState);
  const failure = finalState.failure ?? null;
  const decision = interrupt ? "pending_review" : failure?.status === "retryable" ? "failed_retryable" : finalState.status;
  const humanReview = interrupt
    ? {
        ...(finalState.humanReview ?? {}),
        required: true,
        status: "pending",
        interrupt_id: interrupt.id,
        request: interrupt.value,
        thread_id: langGraphThreadId
      }
    : finalState.humanReview;
  const response = {
    intent: "data",
    question: finalState.question,
    sql: finalState.sql,
    explanation: interrupt
      ? "SQL 已生成并通过基础校验，等待人工审批后执行。"
      : failure?.status === "retryable"
        ? `流程在 ${failure.node} 节点失败，已保留 checkpoint，可重试该节点。`
        : finalState.explanation,
    context: finalState.context,
    result: finalState.result,
    chart: finalState.analysisData?.chart ?? { type: "none", x: null, y: null, title: "" },
    audit_id: finalState.audit_id,
    warnings: interrupt ? [...(finalState.warnings ?? []), "SQL execution is waiting for human approval."] : finalState.warnings,
    diagnostics: {
      decision,
      safety_reasons: [],
      clarification_reasons: [],
      context_confidence: finalState.context?.confidence ?? 0,
      original_question: finalState.originalQuestion || finalState.question,
      semantic_hints: finalState.semanticHints,
      query_plan: finalState.queryPlan,
      schema_validation: finalState.schemaValidation,
      sql_critic: {
        ok: finalState.sqlCritic?.ok,
        findings: finalState.sqlCritic?.findings ?? []
      },
      repair: finalState.repair,
      human_review: humanReview,
      permission_request: finalState.permissionRequest,
      failure,
      workflow: NL2SQL_WORKFLOW_STEPS,
      graph: NL2SQL_GRAPH_SPEC,
      checkpoint: {
        ...checkpointStatus,
        enabled: Boolean(checkpointer),
        thread_id: langGraphThreadId,
        checkpoint_ns: checkpointNs
      },
      runtime: "langgraph",
      skill: "nl2sql"
    },
    created_at: new Date().toISOString()
  };
  const status = interrupt
    ? "blocked"
    : failure?.status === "retryable"
      ? "error"
      : finalState.status === "blocked"
        ? "blocked"
        : finalState.status === "error"
          ? "error"
          : "success";
  return skillResult({
    status,
    summary: interrupt
      ? "SQL execution is waiting for human approval."
      : failure?.message
        ? `NL2SQL stopped at ${failure.node}: ${failure.message}`
        : finalState.explanation || finalState.warnings?.[0] || "NL2SQL run completed.",
    response,
    artifacts: buildNl2SqlArtifacts(response),
    diagnostics: response.diagnostics,
    nextActions: interrupt
      ? ["human_review"]
      : failure?.status === "retryable"
        ? ["retry"]
        : finalState.status === "blocked" || finalState.status === "error"
          ? ["block"]
          : ["final_answer"]
  });
}

async function buildRetryableFailureState({
  graph,
  invokeConfig,
  error,
  fallbackState,
  langGraphThreadId,
  checkpointNs,
  retry = {}
}) {
  const checkpointState = invokeConfig ? await safeGetGraphState(graph, invokeConfig) : null;
  const values = checkpointState?.values && typeof checkpointState.values === "object" ? checkpointState.values : fallbackState;
  const next = Array.isArray(checkpointState?.next) ? checkpointState.next : [];
  const tasks = Array.isArray(checkpointState?.tasks) ? checkpointState.tasks : [];
  const node = error?.retryableNode || next[0] || tasks.find((task) => task?.error)?.name || "unknown";
  const message = error instanceof Error ? error.message : String(error);
  const warning = `LangGraph node ${node} failed and can be retried from checkpoint: ${message}`;
  const failure = {
    status: "retryable",
    node,
    message,
    name: error?.name ?? "Error",
    category: error?.category ?? "unknown",
    code: error?.code ?? null,
    thread_id: langGraphThreadId,
    checkpoint_ns: checkpointNs,
    next,
    retry: {
      attempts: Number(retry.attempts ?? 0),
      max_attempts: Number(retry.max_attempts ?? 0),
      exhausted: Boolean(retry.exhausted)
    }
  };
  return {
    ...fallbackState,
    ...values,
    status: "error",
    failure,
    warnings: uniqueStrings([...(values?.warnings ?? fallbackState?.warnings ?? []), warning])
  };
}

async function safeGetGraphState(graph, invokeConfig) {
  try {
    return await graph.getState(invokeConfig);
  } catch {
    return null;
  }
}

function effectiveFailurePolicy(policy = defaultFailurePolicy(), { checkpointer, langGraphThreadId } = {}) {
  const base = {
    ...defaultFailurePolicy(),
    ...(policy ?? {})
  };
  return {
    ...base,
    enabled: Boolean(base.enabled && checkpointer && langGraphThreadId)
  };
}

function effectiveRetryPolicy(policy = defaultRetryPolicy(), { checkpointer, langGraphThreadId } = {}) {
  const base = {
    ...defaultRetryPolicy(),
    ...(policy ?? {})
  };
  return {
    ...base,
    enabled: Boolean(base.enabled && checkpointer && langGraphThreadId),
    maxAttempts: Math.max(0, Number(base.maxAttempts ?? 0) || 0),
    initialDelayMs: Math.max(0, Number(base.initialDelayMs ?? 0) || 0),
    maxDelayMs: Math.max(0, Number(base.maxDelayMs ?? 0) || 0),
    backoffMultiplier: Math.max(1, Number(base.backoffMultiplier ?? 1) || 1),
    jitterMs: Math.max(0, Number(base.jitterMs ?? 0) || 0),
    retryableCategories: new Set(base.retryableCategories ?? defaultRetryPolicy().retryableCategories)
  };
}

function shouldAutoRetryFailure(failure, policy, attempt) {
  if (!policy?.enabled || attempt >= policy.maxAttempts) return false;
  if (!failure?.node || failure.status !== "retryable") return false;
  if (policy.retryableCategories?.size && !policy.retryableCategories.has(failure.category)) return false;
  return true;
}

function retryDelayMs(policy, attempt) {
  const base = policy.initialDelayMs * Math.pow(policy.backoffMultiplier, Math.max(0, attempt - 1));
  const capped = Math.min(base, policy.maxDelayMs || base);
  const jitter = policy.jitterMs ? Math.floor(Math.random() * (policy.jitterMs + 1)) : 0;
  return Math.round(capped + jitter);
}

async function emitRetryTrace(trace, event) {
  try {
    await trace?.({
      phase: "retry",
      skill_name: "nl2sql",
      ...event
    });
  } catch {
    // Retry tracing must not affect recovery.
  }
}

function uniqueStrings(items) {
  return [...new Set(items.map((item) => String(item ?? "").trim()).filter(Boolean))];
}

function isRetryableFailureError(error) {
  return Boolean(error?.retryable || error?.retryableNode);
}

export function defaultRetryPolicy() {
  return {
    enabled: true,
    maxAttempts: 2,
    initialDelayMs: 250,
    maxDelayMs: 2000,
    backoffMultiplier: 2,
    jitterMs: 100,
    retryableCategories: ["timeout", "network", "rate_limit", "service_unavailable", "db_transient"]
  };
}

function extractInterrupt(finalState = {}) {
  const interrupts = Array.isArray(finalState.__interrupt__) ? finalState.__interrupt__ : [];
  const item = interrupts[0];
  if (!item) return null;
  return {
    id: item.id,
    value: item.value ?? null
  };
}

function buildErrorResponse(message) {
  return {
    intent: "data",
    question: "",
    sql: "",
    explanation: message,
    context: { tables: [], terms: [], memories: [], confidence: 0 },
    result: null,
    chart: { type: "none", x: null, y: null, title: "" },
    audit_id: null,
    warnings: [message],
    diagnostics: {
      decision: "error",
      safety_reasons: [],
      clarification_reasons: [],
      context_confidence: 0,
      runtime: "langgraph",
      skill: "nl2sql"
    },
    created_at: new Date().toISOString()
  };
}
