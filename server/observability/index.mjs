import { createLangfuseExporter } from "./langfuse.mjs";
import { createLangSmithExporter } from "./langsmith.mjs";

export function createObservability({ env = process.env, paths = {} } = {}) {
  const langfuse = createLangfuseExporter({ env });
  const langsmith = createLangSmithExporter({ env });
  const exporters = [langfuse, langsmith];

  return {
    status() {
      return {
        local_jsonl: {
          enabled: true,
          traces: paths.traces || "server/data/agent-runs.jsonl",
          usage: paths.usage || "server/data/usage.jsonl",
          feedback: paths.feedback || "server/data/feedback.jsonl"
        },
        exporters: exporters.map((exporter) => exporter.status())
      };
    },
    async withRun(context, callback) {
      return runWithExporters(exporters, context, callback);
    },
    async recordEvent(event) {
      await fanOut(exporters, "recordEvent", event);
    },
    async recordUsage(entry) {
      await fanOut(exporters, "recordUsage", entry);
    },
    async recordFeedback(feedback, derived) {
      await fanOut(exporters, "recordFeedback", feedback, derived);
    },
    async flush() {
      await fanOut(exporters, "flush");
    }
  };
}

async function fanOut(exporters, method, ...args) {
  await Promise.allSettled(
    exporters.map(async (exporter) => {
      if (typeof exporter[method] === "function") await exporter[method](...args);
    })
  );
}

function runWithExporters(exporters, context, callback) {
  const enabled = exporters.filter((exporter) => exporter.enabled && typeof exporter.withRun === "function");
  const invoke = (index, runContext) => {
    if (index >= enabled.length) return callback(runContext);
    return enabled[index].withRun(context, (nextContext = {}) => invoke(index + 1, { ...runContext, ...nextContext }));
  };
  return invoke(0, {});
}
