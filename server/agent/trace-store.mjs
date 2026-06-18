import fs from "node:fs/promises";
import path from "node:path";

export function createTraceStore({ tracePath }) {
  if (!tracePath) throw new Error("tracePath is required");

  return {
    tracePath,
    async append(event) {
      await fs.mkdir(path.dirname(tracePath), { recursive: true });
      await fs.appendFile(tracePath, `${JSON.stringify(event)}\n`, "utf8");
      return event;
    },
    async list({ limit = 50, runId = "" } = {}) {
      const normalizedLimit = normalizeLimit(limit);
      const normalizedRunId = String(runId ?? "").trim();
      try {
        const lines = (await fs.readFile(tracePath, "utf8")).split("\n").filter(Boolean);
        const events = lines
          .map(parseTraceLine)
          .filter(Boolean);
        const filtered = normalizedRunId ? events.filter((event) => event.run_id === normalizedRunId) : events;
        return filtered.slice(-normalizedLimit).reverse();
      } catch {
        return [];
      }
    },
    async listRuns({ limit = 30, runId = "" } = {}) {
      const events = await this.list({ limit: 1000, runId });
      return aggregateRuns(events).slice(0, normalizeLimit(limit));
    },
    async listFailures({ limit = 30 } = {}) {
      const events = await this.list({ limit: 1000 });
      return aggregateRuns(events).filter(isFailedRun).slice(0, normalizeLimit(limit));
    }
  };
}

export function createMemoryTraceStore() {
  const events = [];
  return {
    events,
    async append(event) {
      const stored = cloneJson(event);
      events.push(stored);
      return stored;
    },
    async list({ limit = 50, runId = "" } = {}) {
      const normalizedRunId = String(runId ?? "").trim();
      const filtered = normalizedRunId ? events.filter((event) => event.run_id === normalizedRunId) : events;
      return filtered.slice(-normalizeLimit(limit)).map(cloneJson).reverse();
    },
    async listRuns({ limit = 30, runId = "" } = {}) {
      const listed = await this.list({ limit: 1000, runId });
      return aggregateRuns(listed).slice(0, normalizeLimit(limit));
    },
    async listFailures({ limit = 30 } = {}) {
      const listed = await this.list({ limit: 1000 });
      return aggregateRuns(listed).filter(isFailedRun).slice(0, normalizeLimit(limit));
    }
  };
}

export function aggregateRuns(events = []) {
  const byRunId = new Map();
  const chronological = [...events].reverse();
  for (const event of chronological) {
    const runId = event?.run_id;
    if (!runId) continue;
    if (!byRunId.has(runId)) {
      byRunId.set(runId, {
        id: runId,
        question: "",
        status: "running",
        phase: "",
        run_type: "query",
        started_at: "",
        completed_at: "",
        elapsed_ms: 0,
        skill_name: "",
        decision: "",
        failure: null,
        langfuse_trace_id: null,
        langsmith_trace_id: null,
        steps: [],
        trace_events: []
      });
    }
    const run = byRunId.get(runId);
    run.trace_events.push(event);
    if (!run.started_at || event.created_at < run.started_at) run.started_at = event.created_at;
    if (event.type === "run_started") {
      run.question = event.question ?? run.question;
      run.phase = event.phase ?? run.phase;
      run.run_type = event.run_type ?? run.run_type;
      run.conversation_id = event.conversation_id ?? run.conversation_id;
      run.thread_id = event.thread_id ?? run.thread_id;
      run.langfuse_trace_id = event.langfuse_trace_id ?? run.langfuse_trace_id;
      run.langsmith_trace_id = event.langsmith_trace_id ?? run.langsmith_trace_id;
    }
    if (event.type === "step_completed" && event.step) {
      run.steps.push(event.step);
    }
    if (event.type === "run_completed" || event.type === "run_failed") {
      run.status = event.status ?? (event.type === "run_failed" ? "error" : run.status);
      run.phase = event.phase ?? run.phase;
      run.completed_at = event.created_at ?? run.completed_at;
      run.elapsed_ms = Number(event.elapsed_ms ?? run.elapsed_ms) || 0;
      run.skill_name = event.skill_name ?? run.skill_name;
      run.run_type = event.run_type ?? run.run_type;
      run.decision = event.decision ?? run.decision;
      run.failure = event.failure ?? run.failure;
      run.langfuse_trace_id = event.langfuse_trace_id ?? run.langfuse_trace_id;
      run.langsmith_trace_id = event.langsmith_trace_id ?? run.langsmith_trace_id;
    }
  }
  return [...byRunId.values()]
    .map((run) => ({
      ...run,
      steps: dedupeSteps(run.steps),
      failure: run.failure ?? failureFromSteps(run.steps),
      trace_events: run.trace_events.sort(compareCreatedAt)
    }))
    .sort((a, b) => String(b.completed_at || b.started_at).localeCompare(String(a.completed_at || a.started_at)));
}

function isFailedRun(run) {
  return run.status === "error" || Boolean(run.failure) || run.steps?.some((step) => step.status === "error");
}

function failureFromSteps(steps = []) {
  return steps.find((step) => step.diagnostics?.failure)?.diagnostics.failure ?? null;
}

function dedupeSteps(steps = []) {
  const byName = new Map();
  for (const step of steps) byName.set(step.name, step);
  return [...byName.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

function compareCreatedAt(a, b) {
  return String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""));
}

function normalizeLimit(limit) {
  return Math.min(Math.max(Number(limit) || 50, 1), 1000);
}

function parseTraceLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}
