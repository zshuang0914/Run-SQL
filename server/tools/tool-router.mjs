import { toolError } from "./tool-result.mjs";

export function createToolRouter(tools = {}) {
  const registry = new Map(Object.entries(tools));

  return {
    register(name, handler) {
      registry.set(name, handler);
    },
    has(name) {
      return registry.has(name);
    },
    async call(name, input = {}) {
      const handler = registry.get(name);
      if (!handler) {
        return toolError("tool_not_found", `Tool not found: ${name}`, { retryable: false });
      }
      try {
        return await handler(input);
      } catch (error) {
        return toolError("tool_failed", error instanceof Error ? error.message : String(error), {
          retryable: true,
          diagnostics: { tool: name }
        });
      }
    },
    list() {
      return [...registry.keys()].sort();
    }
  };
}
