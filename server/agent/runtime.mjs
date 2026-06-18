import { buildAgentSteps, makeRunId, mapAgentStatus } from "./steps.mjs";

export function createAgentRuntime({ handleQuery, traceStore = null, observability = null, idFactory = makeRunId } = {}) {
  if (typeof handleQuery !== "function") throw new Error("handleQuery is required");

  return {
    async run(body = {}, { onEvent } = {}) {
      const startedAt = new Date().toISOString();
      const started = performance.now();
      const id = idFactory();
      const question = String(body.question ?? "");
      const runType = String(body.agent_run_type ?? body.run_type ?? "query");
      const conversationId = String(body.conversation_id ?? body.conversationId ?? "");
      const threadId = String(body.thread_id ?? body.langgraph_thread_id ?? body.conversation_id ?? body.conversationId ?? "");
      const traceErrors = [];
      const traceEvents = [];

      const emit = async (event) => {
        const stamped = {
          run_id: id,
          created_at: new Date().toISOString(),
          ...event
        };
        traceEvents.push(stamped);
        try {
          await traceStore?.append(stamped);
        } catch (error) {
          traceErrors.push(error instanceof Error ? error.message : String(error));
        }
        try {
          await observability?.recordEvent(stamped);
        } catch (error) {
          traceErrors.push(error instanceof Error ? error.message : String(error));
        }
        try {
          await onEvent?.(stamped);
        } catch (error) {
          traceErrors.push(error instanceof Error ? error.message : String(error));
        }
        return stamped;
      };

      const runBody = async ({ traceId: langfuseTraceId = null, langsmithTraceId = null } = {}) => {
        await emit({
          type: "run_started",
          question,
          phase: "start",
          run_type: runType,
          conversation_id: conversationId,
          thread_id: threadId,
          langfuse_trace_id: langfuseTraceId,
          langsmith_trace_id: langsmithTraceId
        });

        try {
          const response = await handleQuery(body, { trace: emit, runId: id, langfuseTraceId, langsmithTraceId });
          const elapsedMs = Math.round(performance.now() - started);
          const payload = response.body ?? {};
          const steps = buildAgentSteps(payload, elapsedMs);
          const status = mapAgentStatus(payload);
          const artifacts = response.skill_result?.artifacts ?? [];
          const failure = payload.diagnostics?.failure ?? null;

          for (const step of steps) {
            await emit({
              type: "step_completed",
              step_name: step.name,
              status: step.status,
              step
            });
          }

          const run = {
            id,
            langfuse_trace_id: langfuseTraceId,
            langsmith_trace_id: langsmithTraceId,
            status,
            phase: "done",
            run_type: runType,
            question,
            started_at: startedAt,
            completed_at: new Date().toISOString(),
            elapsed_ms: elapsedMs,
            failure,
            steps,
            artifacts,
            trace_events: traceEvents,
            trace_errors: traceErrors,
            response: payload
          };

          await emit({
            type: "run_completed",
            status,
            phase: "done",
            run_type: runType,
            elapsed_ms: elapsedMs,
            skill_name: response.skill?.name ?? payload.diagnostics?.skill ?? null,
            decision: payload.diagnostics?.decision ?? null,
            failure,
            langfuse_trace_id: langfuseTraceId,
            langsmith_trace_id: langsmithTraceId
          });
          return run;
        } catch (error) {
          const elapsedMs = Math.round(performance.now() - started);
          const message = error instanceof Error ? error.message : String(error);
          const payload = buildErrorPayload({ question, message });
          const steps = buildAgentSteps(payload, elapsedMs);
          const run = {
            id,
            langfuse_trace_id: langfuseTraceId,
            langsmith_trace_id: langsmithTraceId,
            status: "error",
            phase: "done",
            run_type: runType,
            question,
            started_at: startedAt,
            completed_at: new Date().toISOString(),
            elapsed_ms: elapsedMs,
            steps,
            artifacts: [],
            trace_events: traceEvents,
            trace_errors: traceErrors,
            response: payload
          };

          await emit({
            type: "run_failed",
            status: "error",
            phase: "done",
            run_type: runType,
            elapsed_ms: elapsedMs,
            error: message,
            langfuse_trace_id: langfuseTraceId,
            langsmith_trace_id: langsmithTraceId
          });
          return run;
        }
      };

      return observability?.withRun
        ? observability.withRun({ runId: id, question, body, runType, conversationId, threadId }, runBody)
        : runBody();
    }
  };
}

function buildErrorPayload({ question, message }) {
  return {
    intent: "data",
    question,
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
      context_confidence: 0
    },
    created_at: new Date().toISOString()
  };
}
