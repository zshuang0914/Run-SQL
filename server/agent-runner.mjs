import { createAgentRuntime } from "./agent/runtime.mjs";

export { buildAgentSteps } from "./agent/steps.mjs";

export async function runAgentQuery(body = {}, { handleQuery, traceStore, observability, onEvent } = {}) {
  const runtime = createAgentRuntime({ handleQuery, traceStore, observability });
  return runtime.run(body, { onEvent });
}
