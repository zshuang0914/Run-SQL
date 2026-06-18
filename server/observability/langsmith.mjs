const LANGSMITH_DISABLED_PATTERN = /^(0|false|no|off)$/i;

export function createLangSmithExporter({ env = process.env } = {}) {
  const enabled = isLangSmithEnabled(env);
  let clientPromise = null;
  const errors = [];
  const rootOrders = new Map();
  const skillRuns = new Map();
  const activeSkills = new Map();
  const workflowSteps = new Map();
  const activeWorkflowSteps = new Map();
  const startedTools = new Map();

  return {
    enabled,
    status() {
      return {
        provider: "langsmith",
        enabled,
        configured: hasLangSmithCredentials(env),
        endpoint: langSmithEndpoint(env),
        project: langSmithProject(env),
        workspace_id_configured: Boolean(env.LANGSMITH_WORKSPACE_ID),
        errors: errors.slice(-5)
      };
    },
    async withRun({ runId, question, body = {} }, callback) {
      if (!enabled) return callback({ langsmithRunId: null, langsmithTraceId: null });
      const rootId = runIdFor("root", runId);
      const startedAt = new Date();
      const rootOrder = dottedOrder(startedAt, rootId);
      rootOrders.set(runId, rootOrder);
      try {
        const client = await ensureClient();
        await client.createRun({
          id: rootId,
          trace_id: rootId,
          dotted_order: rootOrder,
          name: "agent.query",
          run_type: "chain",
          project_name: langSmithProject(env),
          start_time: startedAt.toISOString(),
          inputs: { question },
          extra: {
            metadata: runMetadata({ runId, body, source: "agent_runtime" }),
            tags: ["run-sql", "nl2sql-agent", body.agent_run_type || body.run_type].filter(Boolean)
          }
        });
      } catch (error) {
        rememberError(errors, error);
        cleanupRunState(runId);
        return callback({ langsmithRunId: null, langsmithTraceId: null });
      }

      const result = await callback({ langsmithRunId: rootId, langsmithTraceId: rootId });
      try {
        const client = await ensureClient();
        await client.updateRun(rootId, {
          trace_id: rootId,
          dotted_order: rootOrder,
          end_time: new Date().toISOString(),
          outputs: summarizeRun(result),
          error: result?.status === "error" ? result?.response?.explanation || "Run failed" : undefined,
          extra: {
            metadata: runMetadata({ runId, body, source: "agent_runtime", status: result?.status })
          }
        });
      } catch (error) {
        rememberError(errors, error);
      } finally {
        cleanupRunState(runId);
      }
      return result;
    },
    async recordEvent(event = {}) {
      if (!enabled || !event.run_id || event.type === "llm_usage" || event.type === "run_started") return;
      if (event.type === "run_completed" || event.type === "run_failed") return;
      if (event.type === "skill_started") return recordSkillStarted(event);
      if (event.type === "skill_completed" || event.type === "skill_failed") return recordSkillFinished(event);
      if (event.type === "workflow_step_started") return recordWorkflowStepStarted(event);
      if (event.type === "workflow_step_completed" || event.type === "workflow_step_failed") {
        return recordWorkflowStepFinished(event);
      }
      if (event.type === "tool_started") {
        rememberStartedTool(event);
        return;
      }
      if (event.type === "step_completed") return;
      try {
        const client = await ensureClient();
        const startedEvent = event.type === "tool_completed" ? takeStartedTool(event) : null;
        const normalizedEvent = startedEvent?.input_summary ? { ...event, input_summary: startedEvent.input_summary } : event;
        const id = runIdFor("event", observationKey(normalizedEvent));
        const rootId = runIdFor("root", normalizedEvent.run_id);
        const parent = parentRunForEvent(normalizedEvent);
        const startedAt = eventStartTime(normalizedEvent);
        await client.createRun({
          id,
          trace_id: rootId,
          parent_run_id: parent.id,
          dotted_order: dottedOrder(startedAt, id, parent.dottedOrder),
          name: observationName(normalizedEvent),
          run_type: runTypeForEvent(normalizedEvent),
          project_name: langSmithProject(env),
          start_time: startedAt.toISOString(),
          end_time: eventEndTime(normalizedEvent).toISOString(),
          inputs: normalizedEvent.input_summary ? { summary: normalizedEvent.input_summary } : compactEventInput(normalizedEvent) || {},
          outputs: normalizedEvent.output_summary ? { summary: normalizedEvent.output_summary } : compactEventOutput(normalizedEvent) || {},
          error: errorForEvent(normalizedEvent),
          extra: {
            metadata: compactMetadata({
              runId: normalizedEvent.run_id,
              type: normalizedEvent.type,
              phase: normalizedEvent.phase,
              status: normalizedEvent.status || normalizedEvent.step?.status,
              skillName: normalizedEvent.skill_name,
              toolName: normalizedEvent.tool_name,
              stepName: normalizedEvent.step_name,
              elapsedMs: normalizedEvent.elapsed_ms ?? normalizedEvent.step?.duration_ms,
              observationKind: observationKind(normalizedEvent)
            })
          }
        });
      } catch (error) {
        rememberError(errors, error);
      }
    },
    async recordUsage(entry = {}) {
      if (!enabled || !entry.run_id) return;
      try {
        const client = await ensureClient();
        const id = runIdFor("usage", observationKey({
          run_id: entry.run_id,
          type: "llm_usage",
          created_at: entry.created_at,
          feature: entry.feature,
          mode: entry.mode
        }));
        const rootId = runIdFor("root", entry.run_id);
        const parent = parentRunForEvent({ run_id: entry.run_id });
        const startedAt = timeBefore(entry.created_at, entry.elapsed_ms);
        await client.createRun({
          id,
          trace_id: rootId,
          parent_run_id: parent.id,
          dotted_order: dottedOrder(startedAt, id, parent.dottedOrder),
          name: `llm.${entry.feature || "call"}`,
          run_type: "llm",
          project_name: langSmithProject(env),
          start_time: startedAt.toISOString(),
          end_time: dateOrNow(entry.created_at).toISOString(),
          inputs: {
            feature: entry.feature,
            mode: entry.mode,
            provider: entry.provider
          },
          outputs: {
            status: entry.status,
            error: entry.error || undefined
          },
          error: entry.status === "error" ? entry.error || "LLM call failed" : undefined,
          extra: {
            metadata: usageMetadata(entry),
            invocation_params: {
              provider: entry.provider,
              model: entry.model
            },
            usage_metadata: langSmithUsage(entry.usage),
            cost: entry.cost?.configured ? entry.cost : undefined
          }
        });
      } catch (error) {
        rememberError(errors, error);
      }
    },
    async recordFeedback(feedback = {}, derived = null) {
      if (!enabled || !feedback.agent_run_id) return;
      try {
        const client = await ensureClient();
        await client.createFeedback(runIdFor("root", feedback.agent_run_id), "user_feedback", {
          score: feedback.reaction === "up" ? 1 : 0,
          value: feedback.reaction,
          comment: feedbackComment(feedback),
          feedbackSourceType: "app",
          sourceInfo: {
            feedbackId: feedback.id,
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
        await client.flush();
      } catch (error) {
        rememberError(errors, error);
      }
    }
  };

  async function ensureClient() {
    if (!clientPromise) {
      clientPromise = import("langsmith").then(({ Client }) => {
        return new Client({
          apiKey: env.LANGSMITH_API_KEY,
          apiUrl: langSmithEndpoint(env),
          workspaceId: env.LANGSMITH_WORKSPACE_ID || undefined,
          timeout_ms: Number(env.LANGSMITH_TIMEOUT_MS ?? 5000)
        });
      });
    }
    return clientPromise;
  }

  async function recordWorkflowStepStarted(event) {
    try {
      const client = await ensureClient();
      const state = await ensureWorkflowStepRun(client, event, eventStartTime(event));
      activeWorkflowSteps.set(event.run_id, state);
    } catch (error) {
      rememberError(errors, error);
    }
  }

  async function recordSkillStarted(event) {
    try {
      const client = await ensureClient();
      const state = await ensureSkillRun(client, event, eventStartTime(event));
      activeSkills.set(event.run_id, state);
    } catch (error) {
      rememberError(errors, error);
    }
  }

  async function recordSkillFinished(event) {
    try {
      const client = await ensureClient();
      const state = await ensureSkillRun(client, event, eventStartTime(event));
      await client.updateRun(state.id, {
        trace_id: runIdFor("root", event.run_id),
        parent_run_id: runIdFor("root", event.run_id),
        dotted_order: state.dottedOrder,
        end_time: eventEndTime(event).toISOString(),
        outputs: event.output_summary ? { summary: event.output_summary } : compactEventOutput(event) || {},
        error: errorForEvent(event),
        extra: {
          metadata: compactMetadata({
            runId: event.run_id,
            type: event.type,
            skillName: event.skill_name,
            status: event.status,
            elapsedMs: event.elapsed_ms,
            observationKind: "skill"
          })
        }
      });
      skillRuns.delete(skillKey(event));
      const active = activeSkills.get(event.run_id);
      if (active?.id === state.id) activeSkills.delete(event.run_id);
    } catch (error) {
      rememberError(errors, error);
    }
  }

  async function ensureSkillRun(client, event, startedAt) {
    const key = skillKey(event);
    const existing = skillRuns.get(key);
    if (existing) return existing;

    const rootId = runIdFor("root", event.run_id);
    const id = runIdFor("skill", key);
    const rootOrder = rootOrders.get(event.run_id) || dottedOrder(new Date(0), rootId);
    const state = {
      id,
      dottedOrder: dottedOrder(startedAt, id, rootOrder)
    };
    skillRuns.set(key, state);
    await client.createRun({
      id,
      trace_id: rootId,
      parent_run_id: rootId,
      dotted_order: state.dottedOrder,
      name: observationName(event),
      run_type: "chain",
      project_name: langSmithProject(env),
      start_time: startedAt.toISOString(),
      inputs: event.input_summary ? { summary: event.input_summary } : {},
      extra: {
        metadata: compactMetadata({
          runId: event.run_id,
          type: event.type,
          skillName: event.skill_name,
          observationKind: "skill"
        })
      }
    });
    return state;
  }

  async function recordWorkflowStepFinished(event) {
    try {
      const client = await ensureClient();
      const startedAt = eventStartTime(event);
      const state = await ensureWorkflowStepRun(client, event, startedAt);
      const endedAt = eventEndTime(event);
      await client.updateRun(state.id, {
        trace_id: runIdFor("root", event.run_id),
        parent_run_id: state.parentId,
        dotted_order: state.dottedOrder,
        end_time: endedAt.toISOString(),
        outputs: event.output_summary ? { summary: event.output_summary } : compactEventOutput(event) || {},
        error: errorForEvent(event),
        extra: {
          metadata: workflowStepMetadata(event)
        }
      });
      workflowSteps.delete(workflowStepKey(event));
      const active = activeWorkflowSteps.get(event.run_id);
      if (active?.id === state.id) activeWorkflowSteps.delete(event.run_id);
    } catch (error) {
      rememberError(errors, error);
    }
  }

  async function ensureWorkflowStepRun(client, event, startedAt) {
    const key = workflowStepKey(event);
    const existing = workflowSteps.get(key);
    if (existing) return existing;

    const rootId = runIdFor("root", event.run_id);
    const id = runIdFor("workflow-step", key);
    const parent = parentRunForWorkflowStep(event);
    const orderTime = workflowStepOrderTime(startedAt, event.step_index);
    const state = {
      id,
      parentId: parent.id,
      dottedOrder: dottedOrder(orderTime, id, parent.dottedOrder)
    };
    workflowSteps.set(key, state);
    await client.createRun({
      id,
      trace_id: rootId,
      parent_run_id: parent.id,
      dotted_order: state.dottedOrder,
      name: observationName(event),
      run_type: "chain",
      project_name: langSmithProject(env),
      start_time: startedAt.toISOString(),
      inputs: event.input_summary ? { summary: event.input_summary } : {},
      extra: {
        metadata: workflowStepMetadata(event)
      }
    });
    return state;
  }

  function parentRunForEvent(event) {
    const rootId = runIdFor("root", event.run_id);
    const active = activeWorkflowSteps.get(event.run_id);
    if (active) return active;
    const activeSkill = activeSkills.get(event.run_id);
    if (activeSkill) return activeSkill;
    return {
      id: rootId,
      dottedOrder: rootOrders.get(event.run_id) || dottedOrder(new Date(0), rootId)
    };
  }

  function parentRunForWorkflowStep(event) {
    const rootId = runIdFor("root", event.run_id);
    const activeSkill = activeSkills.get(event.run_id);
    if (activeSkill) return activeSkill;
    return {
      id: rootId,
      dottedOrder: rootOrders.get(event.run_id) || dottedOrder(new Date(0), rootId)
    };
  }

  function rememberStartedTool(event) {
    const key = startedToolKey(event);
    const queue = startedTools.get(key) ?? [];
    queue.push(event);
    startedTools.set(key, queue);
  }

  function takeStartedTool(event) {
    const key = startedToolKey(event);
    const queue = startedTools.get(key) ?? [];
    const item = queue.shift() ?? null;
    if (queue.length) startedTools.set(key, queue);
    else startedTools.delete(key);
    return item;
  }

  function cleanupRunState(runId) {
    rootOrders.delete(runId);
    activeSkills.delete(runId);
    activeWorkflowSteps.delete(runId);
    for (const key of skillRuns.keys()) {
      if (key.startsWith(`${runId}:`)) skillRuns.delete(key);
    }
    for (const key of workflowSteps.keys()) {
      if (key.startsWith(`${runId}:`)) workflowSteps.delete(key);
    }
    for (const key of startedTools.keys()) {
      if (key.startsWith(`${runId}:`)) startedTools.delete(key);
    }
  }
}

function isLangSmithEnabled(env) {
  if (LANGSMITH_DISABLED_PATTERN.test(String(env.ENABLE_LANGSMITH ?? ""))) return false;
  return hasLangSmithCredentials(env);
}

function hasLangSmithCredentials(env) {
  return Boolean(env.LANGSMITH_API_KEY);
}

function langSmithEndpoint(env) {
  return env.LANGSMITH_ENDPOINT || "https://api.smith.langchain.com";
}

function langSmithProject(env) {
  return env.LANGSMITH_PROJECT || env.LANGCHAIN_PROJECT || "run-sql-dev";
}

function runIdFor(prefix, value) {
  return uuidFromHash(`${prefix}:${value}`);
}

function uuidFromHash(text) {
  const hex = `${hashHex(text, 16)}${hashHex(`run-sql:${text}`, 16)}`.padEnd(32, "0").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function dottedOrder(date, runId, parentOrder = "") {
  const timestamp = microsecondIso(date).replace(/[-:.]/g, "");
  const order = `${timestamp}${runId}`;
  return parentOrder ? `${parentOrder}.${order}` : order;
}

function microsecondIso(date) {
  return `${dateOrNow(date).toISOString().slice(0, -1)}001Z`;
}

function observationKey(event) {
  return [
    event.run_id,
    event.type,
    event.created_at,
    event.tool_name,
    event.skill_name,
    event.step_name,
    event.feature,
    event.mode
  ].join(":");
}

function skillKey(event) {
  return [event.run_id, event.skill_name].join(":");
}

function workflowStepKey(event) {
  return [event.run_id, event.skill_name, event.step_index ?? "", event.step_name].join(":");
}

function startedToolKey(event = {}) {
  return `${event.run_id}:${event.tool_name ?? ""}`;
}

function workflowStepOrderTime(startedAt, stepIndex) {
  const offset = Number(stepIndex);
  if (!Number.isFinite(offset)) return startedAt;
  return new Date(startedAt.getTime() + offset);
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

function observationName(event) {
  if (event.type === "tool_completed" || event.type === "tool_started") return event.tool_name || event.type;
  if (event.type === "skill_completed" || event.type === "skill_started") return `skill.${event.skill_name || "unknown"}`;
  if (event.type === "workflow_step_started" || event.type === "workflow_step_completed" || event.type === "workflow_step_failed") {
    return `workflow.${event.step_name || "unknown"}`;
  }
  if (event.type === "step_completed") return `step.${event.step_name || event.step?.name || "unknown"}`;
  if (event.type === "memory_resolved") return "memory.resolve";
  if (event.type === "run_failed") return "run.failed";
  if (event.type === "run_completed") return "run.completed";
  return event.type || "agent.event";
}

function runTypeForEvent(event) {
  if (event.type === "tool_completed" || event.type === "tool_started") {
    const name = String(event.tool_name ?? "");
    if (/catalog|semantic|rag|search|retrieve/i.test(name)) return "retriever";
    return "tool";
  }
  if (/llm|generate|summarize/i.test(observationName(event))) return "llm";
  return "chain";
}

function observationKind(event) {
  if (event.type === "tool_completed" || event.type === "tool_started") {
    const name = String(event.tool_name ?? "");
    if (/catalog|semantic|rag|search|retrieve/i.test(name)) return "retriever";
    if (/critic|guardrail|safety|validate/i.test(name)) return "guardrail";
    return "tool";
  }
  if (event.type === "skill_completed" || event.type === "skill_started") return "chain";
  if (/^workflow_step_/.test(String(event.type ?? ""))) return "workflow_step";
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
  if (event.type === "workflow_step_completed" || event.type === "workflow_step_failed") {
    return compactMetadata({
      status: event.status,
      summary: event.output_summary,
      diagnostics: event.diagnostics
    });
  }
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

function errorForEvent(event) {
  const status = String(event.status ?? event.step?.status ?? "").toLowerCase();
  if (event.error) return String(event.error);
  if (status === "error" || status === "blocked") return event.diagnostics?.error || status;
  return undefined;
}

function workflowStepMetadata(event) {
  return compactMetadata({
    runId: event.run_id,
    type: event.type,
    skillName: event.skill_name,
    stepName: event.step_name,
    stepIndex: event.step_index,
    status: event.status,
    elapsedMs: event.elapsed_ms,
    observationKind: "workflow_step"
  });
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

function langSmithUsage(usage) {
  if (!usage) return undefined;
  return {
    input_tokens: Number(usage.input_tokens ?? 0) || 0,
    output_tokens: Number(usage.output_tokens ?? 0) || 0,
    total_tokens: Number(usage.total_tokens ?? 0) || 0,
    cached_input_tokens: Number(usage.cached_input_tokens ?? 0) || 0,
    reasoning_tokens: Number(usage.reasoning_tokens ?? 0) || 0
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
    threadId: body.thread_id ?? body.langgraph_thread_id ?? body.conversation_id ?? body.conversationId,
    runType: body.agent_run_type ?? body.run_type,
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
    failure: run.response?.diagnostics?.failure ?? null,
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

function rememberError(errors, error) {
  errors.push({
    at: new Date().toISOString(),
    message: error instanceof Error ? error.message : String(error)
  });
  if (errors.length > 20) errors.splice(0, errors.length - 20);
}
