import { MemorySaver } from "@langchain/langgraph";

const DISABLED_PATTERN = /^(0|false|no|off|none|disabled)$/i;

export function createLangGraphCheckpointManager({ env = process.env } = {}) {
  const requestedProvider = normalizeProvider(env.LANGGRAPH_CHECKPOINT_PROVIDER ?? "memory");
  let activeProvider = requestedProvider;
  let checkpointerPromise = null;
  const errors = [];

  return {
    async getCheckpointer() {
      if (requestedProvider === "none") return null;
      if (!checkpointerPromise) {
        checkpointerPromise = createCheckpointer({ provider: requestedProvider, env })
          .then((checkpointer) => {
            activeProvider = requestedProvider;
            return checkpointer;
          })
          .catch((error) => {
            rememberError(errors, error);
            activeProvider = "memory";
            return new MemorySaver();
          });
      }
      return checkpointerPromise;
    },
    status() {
      return {
        provider: requestedProvider,
        active_provider: activeProvider,
        enabled: requestedProvider !== "none",
        configured: isConfigured(requestedProvider, env),
        errors: errors.slice(-5)
      };
    }
  };
}

export function resolveLangGraphThreadId(body = {}, runtimeContext = {}) {
  return (
    stringOrEmpty(body.langgraph_thread_id) ||
    stringOrEmpty(body.thread_id) ||
    stringOrEmpty(body.conversation_id ?? body.conversationId) ||
    stringOrEmpty(runtimeContext.conversation_id ?? runtimeContext.conversationId) ||
    stringOrEmpty(runtimeContext.runId ?? runtimeContext.run_id) ||
    stringOrEmpty(body.message_id ?? body.messageId) ||
    `adhoc:${Date.now().toString(36)}:${Math.random().toString(16).slice(2, 10)}`
  );
}

async function createCheckpointer({ provider, env }) {
  if (provider === "memory") return new MemorySaver();
  if (provider === "postgres") return createPostgresCheckpointer(env);
  throw new Error(`Unsupported LangGraph checkpoint provider: ${provider}`);
}

async function createPostgresCheckpointer(env) {
  const connectionString = stringOrEmpty(
    env.LANGGRAPH_CHECKPOINT_POSTGRES_URL || env.LANGGRAPH_POSTGRES_URL || env.DATABASE_URL || env.POSTGRES_URL
  );
  if (!connectionString) {
    throw new Error("LANGGRAPH_CHECKPOINT_PROVIDER=postgres requires LANGGRAPH_CHECKPOINT_POSTGRES_URL or DATABASE_URL.");
  }
  const { PostgresSaver } = await import("@langchain/langgraph-checkpoint-postgres");
  const saver = PostgresSaver.fromConnString(connectionString);
  await saver.setup();
  return saver;
}

function normalizeProvider(value) {
  const normalized = stringOrEmpty(value).toLowerCase();
  if (!normalized || DISABLED_PATTERN.test(normalized)) return "none";
  if (normalized === "inmemory") return "memory";
  if (normalized === "pg") return "postgres";
  return normalized;
}

function isConfigured(provider, env) {
  if (provider === "none") return true;
  if (provider === "memory") return true;
  if (provider === "postgres") {
    return Boolean(stringOrEmpty(env.LANGGRAPH_CHECKPOINT_POSTGRES_URL || env.LANGGRAPH_POSTGRES_URL || env.DATABASE_URL || env.POSTGRES_URL));
  }
  return false;
}

function rememberError(errors, error) {
  errors.push({
    message: error instanceof Error ? error.message : String(error),
    at: new Date().toISOString()
  });
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
