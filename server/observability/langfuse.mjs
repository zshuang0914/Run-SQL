const LANGFUSE_DISABLED_PATTERN = /^(0|false|no|off)$/i;

export function createLangfuseExporter({ env = process.env } = {}) {
  const enabled = isLangfuseEnabled(env);
  let clientPromise = null;
  const errors = [];

  return {
    enabled,
    status() {
      return {
        provider: "langfuse",
        enabled,
        configured: hasLangfuseCredentials(env),
        base_url: env.LANGFUSE_BASE_URL || env.LANGFUSE_HOST || "https://cloud.langfuse.com",
        errors: errors.slice(-5)
      };
    },
    async withRun({ runId, question, body = {} }, callback) {
      if (!enabled) return callback({ traceId: null });
      const traceId = traceIdForRun(runId);
      const rootId = rootObservationId(runId);
      let rootSpan = null;
      try {
        const client = await ensureClient();
        client.trace({
          id: traceId,
          name: "agent.query",
          userId: stringOrDefault(body.user_id ?? body.userId, "anonymous"),
          sessionId: stringOrDefault(body.conversation_id ?? body.conversationId, runId),
          input: { question },
          metadata: runMetadata({ runId, body, source: "agent_runtime" }),
          tags: ["run-sql", "nl2sql-agent"]
        });
        rootSpan = client.span({
          id: rootId,
          traceId,
          name: "agent.query",
          startTime: new Date(),
          input: { question },
          metadata: runMetadata({ runId, body, source: "agent_runtime" })
        });
      } catch (error) {
        rememberError(errors, error);
        return callback({ traceId: null });
      }

      const result = await callback({ traceId, rootObservationId: rootId });
      try {
        const client = await ensureClient();
        rootSpan?.end({
          output: summarizeRun(result),
          level: result?.status === "error" ? "ERROR" : "DEFAULT",
          metadata: runMetadata({ runId, body, source: "agent_runtime", status: result?.status })
        });
        client.trace({
          id: traceId,
          output: summarizeRun(result),
          metadata: runMetadata({ runId, body, source: "agent_runtime", status: result?.status })
        });
      } catch (error) {
        rememberError(errors, error);
      }
      return result;
    },
    async recordEvent(event = {}) {
      if (!enabled || !event.run_id || event.type === "llm_usage" || event.type === "run_started") return;
      try {
        const client = await ensureClient();
        const body = {
          id: observationId(event),
          traceId: traceIdForRun(event.run_id),
          parentObservationId: rootObservationId(event.run_id),
          name: observationName(event),
          startTime: eventStartTime(event),
          endTime: eventEndTime(event),
          input: event.input_summary ? { summary: event.input_summary } : compactEventInput(event),
          output: event.output_summary ? { summary: event.output_summary } : compactEventOutput(event),
          metadata: compactMetadata({
            runId: event.run_id,
            type: event.type,
            phase: event.phase,
            status: event.status || event.step?.status,
            skillName: event.skill_name,
            toolName: event.tool_name,
            stepName: event.step_name,
            elapsedMs: event.elapsed_ms ?? event.step?.duration_ms,
            observationKind: observationKind(event)
          }),
          level: levelForEvent(event),
          statusMessage: event.error || event.diagnostics?.error || undefined
        };
        if (event.type === "run_completed" || event.type === "run_failed") {
          client.event(body);
        } else {
          client.span(body);
        }
      } catch (error) {
        rememberError(errors, error);
      }
    },
    async recordUsage(entry = {}) {
      if (!enabled || !entry.run_id) return;
      try {
        const client = await ensureClient();
        client.generation({
          id: observationId({
            run_id: entry.run_id,
            type: "llm_usage",
            created_at: entry.created_at,
            feature: entry.feature,
            mode: entry.mode
          }),
          traceId: traceIdForRun(entry.run_id),
          parentObservationId: rootObservationId(entry.run_id),
          name: `llm.${entry.feature || "call"}`,
          startTime: timeBefore(entry.created_at, entry.elapsed_ms),
          endTime: dateOrNow(entry.created_at),
          model: entry.model || "",
          input: {
            feature: entry.feature,
            mode: entry.mode,
            provider: entry.provider
          },
          output: {
            status: entry.status,
            error: entry.error || undefined
          },
          usageDetails: usageDetails(entry.usage),
          costDetails: costDetails(entry.cost),
          metadata: usageMetadata(entry),
          level: entry.status === "error" ? "ERROR" : "DEFAULT",
          statusMessage: entry.error || undefined
        });
      } catch (error) {
        rememberError(errors, error);
      }
    },
    async recordFeedback(feedback = {}, derived = null) {
      if (!enabled || !feedback.agent_run_id) return;
      try {
        const client = await ensureClient();
        client.score({
          traceId: traceIdForRun(feedback.agent_run_id),
          name: "user_feedback",
          value: feedback.reaction === "up" ? 1 : 0,
          dataType: "NUMERIC",
          comment: feedbackComment(feedback),
          metadata: {
            feedbackId: feedback.id,
            reaction: feedback.reaction,
            reasons: feedback.reasons ?? [],
            auditId: feedback.audit_id ?? null,
            derivedType: derived?.type ?? null,
            suspectedFailure: derived?.suspected_failure ?? null
          }
        });
      } catch (error) {
        rememberError(errors, error);
      }
    },
    async flush() {
      if (!enabled) return;
      try {
        const client = await ensureClient();
        await client.flushAsync();
      } catch (error) {
        rememberError(errors, error);
      }
    }
  };

  async function ensureClient() {
    if (!clientPromise) {
      clientPromise = import("langfuse").then(({ Langfuse }) => {
        return new Langfuse({
          publicKey: env.LANGFUSE_PUBLIC_KEY,
          secretKey: env.LANGFUSE_SECRET_KEY,
          baseUrl: env.LANGFUSE_BASE_URL || env.LANGFUSE_HOST || "https://cloud.langfuse.com",
          environment: env.LANGFUSE_ENVIRONMENT || env.NODE_ENV || "development",
          release: env.LANGFUSE_RELEASE || undefined,
          flushAt: Number(env.LANGFUSE_FLUSH_AT ?? 10),
          flushInterval: Number(env.LANGFUSE_FLUSH_INTERVAL_MS ?? 5000),
          requestTimeout: Number(env.LANGFUSE_REQUEST_TIMEOUT_MS ?? 5000)
        });
      });
    }
    return clientPromise;
  }
}

export function traceIdForRun(runId) {
  return `${hashHex(`trace:${runId}`, 16)}${hashHex(`run-sql:${runId}`, 16)}`.slice(0, 32);
}

function rootObservationId(runId) {
  return hashHex(`root:${runId}`, 16);
}

function observationId(event) {
  return hashHex(
    [
      event.run_id,
      event.type,
      event.created_at,
      event.tool_name,
      event.skill_name,
      event.step_name,
      event.feature,
      event.mode
    ].join(":"),
    16
  );
}

function hashHex(text, length) {
  let hashA = 2166136261;
  let hashB = 16777619;
  for (let index = 0; index < String(text).length; index += 1) {
    const code = String(text).charCodeAt(index);
    hashA ^= code;
    hashA = Math.imul(hashA, 16777619);
    hashB ^= code + index;
    hashB = Math.imul(hashB, 2166136261);
  }
  return `${(hashA >>> 0).toString(16).padStart(8, "0")}${(hashB >>> 0).toString(16).padStart(8, "0")}`.slice(
    0,
    length
  );
}

function isLangfuseEnabled(env) {
  if (LANGFUSE_DISABLED_PATTERN.test(String(env.ENABLE_LANGFUSE ?? ""))) return false;
  return hasLangfuseCredentials(env);
}

function hasLangfuseCredentials(env) {
  return Boolean(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY);
}

function observationName(event) {
  if (event.type === "tool_completed" || event.type === "tool_started") return event.tool_name || event.type;
  if (event.type === "skill_completed" || event.type === "skill_started") return `skill.${event.skill_name || "unknown"}`;
  if (event.type === "step_completed") return `step.${event.step_name || event.step?.name || "unknown"}`;
  if (event.type === "memory_resolved") return "memory.resolve";
  if (event.type === "run_failed") return "run.failed";
  if (event.type === "run_completed") return "run.completed";
  return event.type || "agent.event";
}

function observationKind(event) {
  if (event.type === "tool_completed" || event.type === "tool_started") {
    const name = String(event.tool_name ?? "");
    if (/catalog|semantic|rag|search|retrieve/i.test(name)) return "retriever";
    if (/critic|guardrail|safety|validate/i.test(name)) return "guardrail";
    return "tool";
  }
  if (event.type === "skill_completed" || event.type === "skill_started") return "chain";
  return "span";
}

function compactEventInput(event) {
  if (event.type === "memory_resolved") {
    return {
      originalQuestion: event.original_question,
      effectiveQuestion: event.effective_question
    };
  }
  return undefined;
}

function compactEventOutput(event) {
  if (event.type === "memory_resolved") return event.diagnostics;
  if (event.type === "step_completed") return event.step;
  if (event.type === "run_completed") {
    return {
      status: event.status,
      elapsedMs: event.elapsed_ms,
      skillName: event.skill_name
    };
  }
  if (event.type === "run_failed") return { error: event.error };
  return event.diagnostics;
}

function levelForEvent(event) {
  const status = String(event.status ?? event.step?.status ?? "").toLowerCase();
  if (event.error || status === "error" || status === "blocked") return "ERROR";
  if (status === "warning" || status === "warn") return "WARNING";
  return "DEFAULT";
}

function eventStartTime(event) {
  return timeBefore(event.created_at, event.elapsed_ms ?? event.step?.duration_ms);
}

function eventEndTime(event) {
  return dateOrNow(event.created_at);
}

function timeBefore(timestamp, elapsedMs) {
  const end = dateOrNow(timestamp);
  const duration = Number(elapsedMs);
  if (!Number.isFinite(duration) || duration <= 0) return end;
  return new Date(end.getTime() - duration);
}

function dateOrNow(timestamp) {
  const date = new Date(timestamp || Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function usageDetails(usage) {
  if (!usage) return undefined;
  return {
    input: Number(usage.input_tokens ?? 0) || 0,
    output: Number(usage.output_tokens ?? 0) || 0,
    total: Number(usage.total_tokens ?? 0) || 0,
    cachedInput: Number(usage.cached_input_tokens ?? 0) || 0,
    reasoning: Number(usage.reasoning_tokens ?? 0) || 0
  };
}

function costDetails(cost) {
  if (!cost?.configured) return undefined;
  return {
    input: Number(cost.input ?? 0) || 0,
    output: Number(cost.output ?? 0) || 0,
    total: Number(cost.total ?? 0) || 0
  };
}

function usageMetadata(entry) {
  return compactMetadata({
    id: entry.id,
    runId: entry.run_id,
    userId: entry.user_id,
    orgId: entry.org_id,
    conversationId: entry.conversation_id,
    messageId: entry.message_id,
    provider: entry.provider,
    feature: entry.feature,
    mode: entry.mode,
    status: entry.status,
    elapsedMs: entry.elapsed_ms,
    currency: entry.cost?.currency
  });
}

function runMetadata({ runId, body = {}, source, status }) {
  return compactMetadata({
    runId,
    source,
    status,
    userId: body.user_id ?? body.userId,
    orgId: body.org_id ?? body.orgId,
    conversationId: body.conversation_id ?? body.conversationId,
    execute: body.execute,
    topKTables: body.top_k_tables,
    topKColumns: body.top_k_columns
  });
}

function summarizeRun(run) {
  if (!run || typeof run !== "object") return run;
  return {
    id: run.id,
    status: run.status,
    elapsedMs: run.elapsed_ms,
    question: run.question,
    intent: run.response?.intent,
    decision: run.response?.diagnostics?.decision,
    rowCount: run.response?.result?.row_count ?? null,
    warnings: run.response?.warnings ?? []
  };
}

function feedbackComment(feedback) {
  const reasons = (feedback.reasons ?? []).join(", ");
  const comment = feedback.comment || "";
  return [reasons, comment].filter(Boolean).join(" | ").slice(0, 1000) || feedback.reaction;
}

function compactMetadata(value) {
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined && item !== null && item !== "")
      .map(([key, item]) => [key, item])
  );
}

function stringOrDefault(value, fallback) {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function rememberError(errors, error) {
  errors.push({
    at: new Date().toISOString(),
    message: error instanceof Error ? error.message : String(error)
  });
  if (errors.length > 20) errors.splice(0, errors.length - 20);
}
