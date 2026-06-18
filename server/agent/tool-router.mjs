export function createTracingToolRouter(toolRouter, trace) {
  return {
    register(name, handler) {
      return toolRouter.register(name, handler);
    },
    has(name) {
      return toolRouter.has(name);
    },
    list() {
      return toolRouter.list();
    },
    async call(name, input = {}) {
      const started = performance.now();
      await trace?.({
        type: "tool_started",
        tool_name: name,
        input_summary: summarizeToolInput(input)
      });

      const result = await toolRouter.call(name, input);
      const elapsedMs = Math.round(performance.now() - started);
      await trace?.({
        type: "tool_completed",
        tool_name: name,
        status: result?.ok ? "completed" : "error",
        ok: result?.ok === true,
        elapsed_ms: elapsedMs,
        output_summary: summarizeToolResult(result),
        diagnostics: result?.ok ? result?.diagnostics ?? {} : { error: result?.error ?? null }
      });
      return result;
    }
  };
}

function summarizeToolInput(input) {
  if (!input || typeof input !== "object") return truncate(String(input ?? ""));
  if (input.sql) return `sql=${truncate(input.sql, 180)}`;
  if (input.question) return `question=${truncate(input.question, 120)} keys=${Object.keys(input).join(",")}`;
  return `keys=${Object.keys(input).join(",")}`;
}

function summarizeToolResult(result) {
  if (!result?.ok) return `error=${result?.error?.code ?? "unknown"}`;
  const data = result.data;
  if (!data || typeof data !== "object") return "ok";
  if (Array.isArray(data.tables)) return `tables=${data.tables.length}`;
  if (Array.isArray(data.rows)) return `rows=${data.rows.length}`;
  if (data.sql) return `sql=${truncate(data.sql, 180)}`;
  if (Array.isArray(data.metrics) || Array.isArray(data.dimensions)) {
    return `metrics=${data.metrics?.length ?? 0} dimensions=${data.dimensions?.length ?? 0}`;
  }
  return `keys=${Object.keys(data).join(",")}`;
}

function truncate(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}
