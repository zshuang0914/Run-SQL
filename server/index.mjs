import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import mysql from "mysql2/promise";
import "dotenv/config";
import { runAgentQuery } from "./agent-runner.mjs";
import {
  agentContextDiagnostics,
  agentContextResolvesAmbiguity,
  buildAgentContext,
  renderAgentContextForPlanner
} from "./agent-context.mjs";
import { createLangGraphCheckpointManager, resolveLangGraphThreadId } from "./agent/langgraph-checkpoint.mjs";
import { createTraceStore } from "./agent/trace-store.mjs";
import { createTracingToolRouter } from "./agent/tool-router.mjs";
import {
  applyAuthToBody,
  clearSessionCookie,
  createAuthService,
  createAuthorizedToolRouter,
  hasPermission,
  parseAuthCookie,
  sessionCookie
} from "./auth.mjs";
import { analyzeQuestionAmbiguity } from "./clarify.mjs";
import { decryptSecret, encryptSecret } from "./control-plane-secrets.mjs";
import { classifyUserIntentFallback } from "./intent.mjs";
import { buildRequestMemory, memoryDiagnostics } from "./memory.mjs";
import { createMemoryStore } from "./memory-store.mjs";
import {
  agentMemoryWriteDiagnostics,
  extractAndPreviewAgentMemoryCandidates,
  writeAgentMemoriesForFeedback,
  writeAgentMemoriesForRun
} from "./memory-writer.mjs";
import { createObservability } from "./observability/index.mjs";
import { createPlanner } from "./planner.mjs";
import { createEmbeddingProvider } from "./rag/embedding.mjs";
import { createQdrantRag } from "./rag/qdrant-rag.mjs";
import { createVectorRag } from "./rag/vector-rag.mjs";
import { createRunSqlRepositories } from "./repositories.mjs";
import { analyzePromptSafety, ensureLimit, validateReadOnlySql, validateSqlAgainstCatalog } from "./security.mjs";
import { publicStarRocksPrincipal, resolveStarRocksPrincipal } from "./db-principal.mjs";
import { analyzeSemanticQuestion, renderSemanticHintsForPrompt } from "./semantic-layer.mjs";
import { createRunSqlNl2SqlSkill, createRunSqlSkillRegistry } from "./skills/run-sql-skills.mjs";
import { drawNl2SqlGraphMermaid, NL2SQL_GRAPH_SPEC, NL2SQL_WORKFLOW_STEPS } from "./skills/nl2sql-skill.mjs";
import { critiqueSql } from "./sql-critic.mjs";
import { createCatalogTool, tableDocument } from "./tools/catalog.mjs";
import { createRunSqlToolRouter } from "./tools/run-sql-tool-router.mjs";
import { createSqlExecutorTool } from "./tools/sql-executor.mjs";
import { createSqlGeneratorTool } from "./tools/sql-generator.mjs";
import {
  activeUsageContext,
  calculateUsageCost,
  createUsageLedger,
  filterUsageItems,
  groupUsageItems,
  normalizeTokenUsage,
  resolveModelPricing,
  summarizeUsageItems,
  withUsageContext
} from "./usage-ledger.mjs";
import { createWarehouseLineage, defaultWarehouseLineagePath } from "./warehouse-lineage.mjs";

export const app = express();
const port = Number(process.env.API_PORT ?? 8001);
const dataDir = process.env.NL2SQL_DATA_DIR ?? path.join(process.cwd(), "server", "data");
const repositories = createRunSqlRepositories({ dataDir });
const catalogPath = path.join(dataDir, "catalog.json");
const agentTracePath = path.join(dataDir, "agent-runs.jsonl");
const ragIndexPath = path.join(dataDir, "rag-index.json");
const memoryStorePath = path.join(dataDir, "memory-store.jsonl");
const usagePath = repositories.paths.usage;
const auditRepository = repositories.audit;
const feedbackRepository = repositories.feedback;
const learningRepository = repositories.learning;
const reflectionQueueRepository = repositories.reflectionQueue;
const maxResultRows = Number(process.env.MAX_RESULT_ROWS ?? 500);
const defaultLlmTimeoutMs = 5 * 60 * 1000;
function deterministicPlannerEnabled() {
  return /^(1|true|yes)$/i.test(process.env.ENABLE_DETERMINISTIC_SQL_PLANNER ?? "");
}

function verifiedQueryMemoryEnabled(env = process.env) {
  return envFlag(env.ENABLE_VERIFIED_QUERY_MEMORY, false);
}

function legacyQueryPatternMemoryEnabled(env = process.env) {
  return envFlag(env.ENABLE_LEGACY_QUERY_PATTERN_MEMORY, false);
}

function langGraphHumanReviewPolicy(env = process.env) {
  return {
    mode: String(env.LANGGRAPH_HITL_SQL_REVIEW ?? "off").trim().toLowerCase() || "off",
    minConfidence: Number(env.LANGGRAPH_HITL_MIN_CONFIDENCE ?? 0.75)
  };
}

function langGraphFailurePolicy(env = process.env) {
  const rawEnabled = String(env.LANGGRAPH_RETRY_ON_FAILURE ?? "true").trim().toLowerCase();
  const enabled = !["0", "false", "off", "no"].includes(rawEnabled);
  const retryableNodes = String(env.LANGGRAPH_RETRYABLE_NODES ?? "context_resolve,sql_generate,sql_execute")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return { enabled, retryableNodes };
}

function langGraphRetryPolicy(env = process.env) {
  const rawEnabled = String(env.LANGGRAPH_AUTO_RETRY ?? "true").trim().toLowerCase();
  const enabled = !["0", "false", "off", "no"].includes(rawEnabled);
  const retryableCategories = String(env.LANGGRAPH_RETRYABLE_CATEGORIES ?? "timeout,network,rate_limit,service_unavailable,db_transient")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return {
    enabled,
    maxAttempts: Number(env.LANGGRAPH_RETRY_MAX_ATTEMPTS ?? 2),
    initialDelayMs: Number(env.LANGGRAPH_RETRY_INITIAL_DELAY_MS ?? 250),
    maxDelayMs: Number(env.LANGGRAPH_RETRY_MAX_DELAY_MS ?? 2000),
    backoffMultiplier: Number(env.LANGGRAPH_RETRY_BACKOFF_MULTIPLIER ?? 2),
    jitterMs: Number(env.LANGGRAPH_RETRY_JITTER_MS ?? 100),
    retryableCategories
  };
}

const defaultTerms = [
  "GMV: 商品交易总额，默认优先使用实付金额求和，例如 SUM(actual_amount)；只有缺少实付字段时才退回订单金额。",
  "客单价: 平均每单消费金额，明细表通常是 SUM(actual_amount) / COUNT(DISTINCT order_id)，汇总表使用 SUM(actual_amount 或 GMV) / SUM(paid_order_count 或 order_count)。",
  "日活: 每日活跃用户数，通常按日期 COUNT(DISTINCT user_id)。",
  "转化率: 目标事件用户数或订单数 / 基础访问用户数。",
  "退款率: 默认金额退款率使用 SUM(refund_amount) / SUM(actual_amount 或 GMV)；用户明确询问订单退款率时使用退款订单数 / 总订单数。"
];

function llmConfig() {
  const apiKey = process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY || process.env.OPENAI_API_KEY || "";
  const baseUrl =
    process.env.QWEN_BASE_URL ||
    process.env.DASHSCOPE_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = process.env.QWEN_MODEL || process.env.DASHSCOPE_MODEL || process.env.OPENAI_MODEL || "qwen3.7-plus";
  const timeoutMs = Number(process.env.NL2SQL_LLM_TIMEOUT_MS ?? process.env.LLM_TIMEOUT_MS ?? defaultLlmTimeoutMs);
  return createLlmConfig({ apiKey, baseUrl, model, timeoutMs, role: "primary", attempt: 1 });
}

function createLlmConfig({ apiKey, baseUrl, model, timeoutMs, role = "primary", attempt = 1 }) {
  const disableThinking = /dashscope|qwen/i.test(baseUrl) || /^qwen/i.test(model);
  const provider = inferLlmProvider(baseUrl, model);
  return { apiKey, baseUrl, model, timeoutMs, disableThinking, provider, role, attempt };
}

function llmCandidateConfigs() {
  const primary = llmConfig();
  const candidates = [primary];
  const seen = new Set([primary.model]);
  for (const model of llmFallbackModels()) {
    if (!model || seen.has(model)) continue;
    seen.add(model);
    candidates.push(createFallbackLlmConfig({ model, primary, env: process.env, attempt: candidates.length + 1 }));
  }
  return candidates.map((candidate, index) => ({
    ...candidate,
    attempt: index + 1,
    role: index === 0 ? "primary" : "fallback"
  }));
}

function llmFallbackModels(env = process.env) {
  const configured =
    env.LLM_FALLBACK_MODELS ??
    env.QWEN_FALLBACK_MODELS ??
    env.DASHSCOPE_FALLBACK_MODELS ??
    env.QWEN_FALLBACK_MODEL ??
    env.DASHSCOPE_FALLBACK_MODEL;
  const raw = configured === undefined ? "deepseek-v4-flash" : configured;
  return String(raw)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function createFallbackLlmConfig({ model, primary, env = process.env, attempt = 2 }) {
  if (/^deepseek/i.test(model)) {
    return createLlmConfig({
      apiKey: env.DEEPSEEK_API_KEY || env.LLM_FALLBACK_API_KEY || "",
      baseUrl: env.DEEPSEEK_BASE_URL || env.LLM_FALLBACK_BASE_URL || "https://api.deepseek.com/v1",
      model,
      timeoutMs: Number(env.DEEPSEEK_TIMEOUT_MS ?? env.LLM_FALLBACK_TIMEOUT_MS ?? primary.timeoutMs),
      role: "fallback",
      attempt
    });
  }
  return createLlmConfig({
    ...primary,
    model,
    role: "fallback",
    attempt
  });
}

function inferLlmProvider(baseUrl = "", model = "") {
  const text = `${baseUrl} ${model}`.toLowerCase();
  if (/deepseek/.test(text)) return "deepseek";
  if (/dashscope|aliyuncs|qwen/.test(text)) return "dashscope";
  if (/openai/.test(text)) return "openai";
  return "openai_compatible";
}

function embeddingConfig() {
  const apiKey =
    process.env.RAG_EMBEDDING_API_KEY ||
    process.env.EMBEDDING_API_KEY ||
    process.env.DASHSCOPE_API_KEY ||
    process.env.QWEN_API_KEY ||
    process.env.OPENAI_API_KEY ||
    "";
  const baseUrl =
    process.env.RAG_EMBEDDING_BASE_URL ||
    process.env.EMBEDDING_BASE_URL ||
    process.env.QWEN_BASE_URL ||
    process.env.DASHSCOPE_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = process.env.RAG_EMBEDDING_MODEL || process.env.EMBEDDING_MODEL || "text-embedding-v4";
  const provider = process.env.RAG_EMBEDDING_PROVIDER || "";
  const timeoutMs = Number(process.env.RAG_EMBEDDING_TIMEOUT_MS ?? process.env.EMBEDDING_TIMEOUT_MS ?? 2500);
  return { apiKey, baseUrl, model, provider, timeoutMs };
}

function vectorDbConfig() {
  const provider = String(process.env.VECTOR_DB_PROVIDER || "qdrant").toLowerCase();
  return {
    provider,
    qdrant: {
      url: process.env.QDRANT_URL || "http://127.0.0.1:6333",
      apiKey: process.env.QDRANT_API_KEY || "",
      collection: process.env.QDRANT_COLLECTION || "run_sql_knowledge",
      workspaceId: process.env.QDRANT_WORKSPACE_ID || process.env.RUNSQL_WORKSPACE_ID || "run-sql-default"
    }
  };
}

function warehouseLineageConfig() {
  return {
    enabled: !/^(0|false|no|off)$/i.test(process.env.WAREHOUSE_LINEAGE_ENABLED ?? "true"),
    artifactPath:
      process.env.WAREHOUSE_LINEAGE_PATH ||
      process.env.RUN_SQL_WAREHOUSE_LINEAGE_PATH ||
      defaultWarehouseLineagePath(process.cwd())
  };
}

function createRagStore({ getCatalog, embeddingProvider, tableDocument, getExtraDocuments = null }) {
  const config = vectorDbConfig();
  if (config.provider === "local") {
    return createVectorRag({
      getCatalog,
      indexPath: ragIndexPath,
      embeddingProvider,
      tableDocument,
      getExtraDocuments
    });
  }
  if (config.provider !== "qdrant") {
    throw new Error(`Unsupported VECTOR_DB_PROVIDER=${config.provider}`);
  }
  return createQdrantRag({
    getCatalog,
    embeddingProvider,
    tableDocument,
    getExtraDocuments,
    url: config.qdrant.url,
    apiKey: config.qdrant.apiKey,
    collection: config.qdrant.collection,
    workspaceId: config.qdrant.workspaceId
  });
}

async function callChatCompletion(
  messages,
  { json = false, temperature = 0.1, timeoutMs = null, feature = "chat_completion" } = {}
) {
  const candidates = llmCandidateConfigs();
  if (!candidates.some((candidate) => candidate.apiKey)) return null;
  const failures = [];
  for (const llm of candidates) {
    if (!llm.apiKey) continue;
    try {
      return await callChatCompletionAttempt(llm, messages, { json, temperature, timeoutMs, feature });
    } catch (error) {
      failures.push(describeLlmFailure(llm, error));
    }
  }
  throw createLlmFailoverError(failures);
}

async function callChatCompletionAttempt(llm, messages, { json = false, temperature = 0.1, timeoutMs = null, feature = "chat_completion" } = {}) {
  const controller = new AbortController();
  const effectiveTimeoutMs = timeoutMs ?? llm.timeoutMs;
  const timeout = Number(effectiveTimeoutMs) > 0 ? setTimeout(() => controller.abort(), Number(effectiveTimeoutMs)) : null;
  const started = performance.now();
  let usage = null;
  let status = "success";
  let errorMessage = "";
  try {
    const response = await fetch(`${llm.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${llm.apiKey}`,
        "Content-Type": "application/json"
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: llm.model,
        temperature,
        ...(llm.disableThinking ? { enable_thinking: false } : {}),
        ...(json ? { response_format: { type: "json_object" } } : {}),
        messages
      })
    });
    if (!response.ok) throw createLlmHttpError(response, await response.text());
    const payload = await response.json();
    usage = payload.usage ?? null;
    return payload.choices?.[0]?.message?.content ?? "";
  } catch (error) {
    status = "error";
    errorMessage = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    await recordLlmUsage({
      llm,
      feature,
      mode: "chat_completion",
      status,
      usage,
      elapsedMs: Math.round(performance.now() - started),
      error: errorMessage
    });
  }
}

async function callChatCompletionStream(
  messages,
  { temperature = 0.7, timeoutMs = null, onDelta, feature = "chat_stream" } = {}
) {
  const candidates = llmCandidateConfigs();
  if (!candidates.some((candidate) => candidate.apiKey)) return null;
  const failures = [];
  for (const llm of candidates) {
    if (!llm.apiKey) continue;
    try {
      return await callChatCompletionStreamAttempt(llm, messages, { temperature, timeoutMs, onDelta, feature });
    } catch (error) {
      failures.push(describeLlmFailure(llm, error));
      if (error?.partialStream) throw error;
    }
  }
  throw createLlmFailoverError(failures);
}

async function callChatCompletionStreamAttempt(
  llm,
  messages,
  { temperature = 0.7, timeoutMs = null, onDelta, feature = "chat_stream" } = {}
) {
  const controller = new AbortController();
  const effectiveTimeoutMs = timeoutMs ?? llm.timeoutMs;
  const timeout = Number(effectiveTimeoutMs) > 0 ? setTimeout(() => controller.abort(), Number(effectiveTimeoutMs)) : null;
  let text = "";
  const started = performance.now();
  let usage = null;
  let status = "success";
  let errorMessage = "";
  try {
    const response = await fetch(`${llm.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${llm.apiKey}`,
        "Content-Type": "application/json"
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: llm.model,
        temperature,
        stream: true,
        stream_options: { include_usage: true },
        ...(llm.disableThinking ? { enable_thinking: false } : {}),
        messages
      })
    });
    if (!response.ok) throw createLlmHttpError(response, await response.text());
    if (!response.body) return "";

    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        const chunk = parseOpenAiCompatibleStreamEvent(event);
        if (chunk.usage) usage = chunk.usage;
        if (!chunk.delta) continue;
        text += chunk.delta;
        await onDelta?.(chunk.delta, text);
      }
    }
    if (buffer.trim()) {
      const chunk = parseOpenAiCompatibleStreamEvent(buffer);
      if (chunk.usage) usage = chunk.usage;
      if (chunk.delta) {
        text += chunk.delta;
        await onDelta?.(chunk.delta, text);
      }
    }
    return text;
  } catch (error) {
    status = "error";
    errorMessage = error instanceof Error ? error.message : String(error);
    if (text && error && typeof error === "object") error.partialStream = true;
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    await recordLlmUsage({
      llm,
      feature,
      mode: "chat_completion_stream",
      status,
      usage,
      elapsedMs: Math.round(performance.now() - started),
      error: errorMessage
    });
  }
}

function createLlmHttpError(response, bodyText) {
  const detail = extractProviderError(bodyText);
  const message = detail.message || bodyText || `LLM request failed with HTTP ${response.status}`;
  const error = new Error(message);
  error.status = response.status;
  error.code = detail.code || String(response.status);
  error.providerType = detail.type;
  return error;
}

function extractProviderError(bodyText) {
  try {
    const payload = JSON.parse(bodyText);
    const error = payload?.error && typeof payload.error === "object" ? payload.error : payload;
    return {
      code: String(error?.code ?? error?.status ?? "").trim(),
      type: String(error?.type ?? "").trim(),
      message: String(error?.message ?? "").trim()
    };
  } catch {
    return { code: "", type: "", message: "" };
  }
}

function describeLlmFailure(llm, error) {
  return {
    provider: llm.provider,
    model: llm.model,
    role: llm.role,
    attempt: llm.attempt,
    status: error?.status ?? null,
    code: String(error?.code ?? error?.providerType ?? "").trim(),
    retryable: error?.retryable,
    message: error instanceof Error ? error.message : String(error ?? "")
  };
}

function createLlmFailoverError(failures = []) {
  const last = failures.at(-1) ?? {};
  const summary = failures
    .map((failure) => `${failure.role}:${failure.model}${failure.code ? `/${failure.code}` : ""}: ${failure.message}`)
    .join(" | ");
  const error = new Error(`All configured LLM models failed. ${summary}`);
  error.code = last.code || String(last.status ?? "");
  error.status = last.status;
  error.llmAttempts = failures;
  error.retryable = failures.length ? failures.some((failure) => isRetryableLlmFailure(failure)) : true;
  return error;
}

function isRetryableLlmFailure(failure = {}) {
  const text = `${failure.status ?? ""} ${failure.code ?? ""} ${failure.message ?? ""}`.toLowerCase();
  if (/(invalid[_\s-]*api[_\s-]*key|unauthorized|forbidden|\b401\b|\b403\b|arrearage|overdue|overdue-payment|billing|account.*standing|insufficient[_\s-]*quota|quota exceeded)/i.test(text)) {
    return false;
  }
  if (/(invalid[_\s-]*request|context_length|maximum context|bad request|\b400\b)/i.test(text)) return false;
  return /(timeout|timed out|aborterror|etimedout|econnreset|econnrefused|ehostunreach|enotfound|eai_again|socket hang up|network|fetch failed|rate limit|too many requests|\b429\b|temporarily|temporary|unavailable|overloaded|\b500\b|\b502\b|\b503\b|\b504\b)/i.test(text);
}

function parseOpenAiCompatibleStreamEvent(event) {
  const lines = String(event)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data:"));
  let delta = "";
  let usage = null;
  for (const line of lines) {
    const data = line.slice("data:".length).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const payload = JSON.parse(data);
      delta += payload.choices?.[0]?.delta?.content ?? payload.choices?.[0]?.message?.content ?? "";
      if (payload.usage) usage = payload.usage;
    } catch {
      // Ignore provider keep-alive or non-JSON stream frames.
    }
  }
  return { delta, usage };
}

function parseJsonObject(content) {
  return JSON.parse(content.match(/\{[\s\S]*\}/)?.[0] ?? content);
}

async function recordLlmUsage({ llm, feature, mode, status, usage, elapsedMs, error = "" }) {
  const context = activeUsageContext();
  const tokenUsage = normalizeTokenUsage(usage);
  const pricing = resolveModelPricing({ provider: llm.provider, model: llm.model });
  const cost = calculateUsageCost(tokenUsage, pricing);
  const entry = {
    id: makeUsageId(),
    created_at: new Date().toISOString(),
    user_id: context?.user_id || "anonymous",
    org_id: context?.org_id || "",
    conversation_id: context?.conversation_id || "",
    message_id: context?.message_id || "",
    run_id: context?.run_id || "",
    provider: llm.provider,
    model: llm.model,
    llm_role: llm.role || "primary",
    llm_attempt: llm.attempt || 1,
    feature,
    mode,
    status,
    elapsed_ms: elapsedMs,
    usage: tokenUsage
      ? {
          input_tokens: tokenUsage.input_tokens,
          output_tokens: tokenUsage.output_tokens,
          total_tokens: tokenUsage.total_tokens,
          cached_input_tokens: tokenUsage.cached_input_tokens,
          reasoning_tokens: tokenUsage.reasoning_tokens
        }
      : null,
    pricing: {
      configured: pricing.configured,
      currency: pricing.currency,
      input_per_1m: pricing.input_per_1m,
      output_per_1m: pricing.output_per_1m,
      cached_input_per_1m: pricing.cached_input_per_1m
    },
    cost,
    error: error ? truncateForLog(error, 500) : ""
  };

  context?.calls?.push(entry);
  try {
    await usageLedger.append(entry);
  } catch {
    // Usage accounting should never break the user-facing answer path.
  }
  try {
    await observability.recordUsage(entry);
  } catch {
    // External observability must never break the user-facing answer path.
  }
  try {
    await context?.trace?.({
      type: "llm_usage",
      provider: entry.provider,
      model: entry.model,
      llm_role: entry.llm_role,
      llm_attempt: entry.llm_attempt,
      feature: entry.feature,
      mode: entry.mode,
      status: entry.status,
      elapsed_ms: entry.elapsed_ms,
      usage: entry.usage,
      cost: entry.cost,
      error: entry.error
    });
  } catch {
    // Trace hooks are best-effort.
  }
}

function makeUsageId() {
  return `usage_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`;
}

function truncateForLog(value, maxLength) {
  const text = String(value ?? "");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

let catalog = { tables: [], terms: defaultTerms };
let auditId = 0;
const agentTraceStore = createTraceStore({ tracePath: agentTracePath });
const usageLedger = createUsageLedger({ usagePath, repository: repositories.usage });
const authService = createAuthService({ authRepository: repositories.auth });
const langGraphCheckpointManager = createLangGraphCheckpointManager({ env: process.env });
const observability = createObservability({
  paths: {
    traces: agentTracePath,
    usage: usagePath,
    feedback: repositories.paths.feedback
  }
});
const planner = createPlanner({ getCatalog: () => catalog, tableDocument });
const embeddingProvider = createEmbeddingProvider(embeddingConfig());
const warehouseLineage = createWarehouseLineage(warehouseLineageConfig());
const memoryStore = createMemoryStore({
  env: process.env,
  jsonlPath: memoryStorePath
});
const vectorRag = createRagStore({
  getCatalog: () => catalog,
  embeddingProvider,
  tableDocument,
  getExtraDocuments: extraRagDocuments
});
const catalogTool = createCatalogTool({ getCatalog: () => catalog, planner, tableDocument, vectorRag, warehouseLineage });
const sqlGeneratorTool = createSqlGeneratorTool({
  llmConfig,
  callChatCompletion,
  parseJsonObject,
  planner,
  renderContext: catalogTool.renderContext,
  renderSemanticHintsForPrompt,
  analyzeSemanticQuestion,
  deterministicPlannerEnabled
});
const sqlExecutorTool = createSqlExecutorTool({
  queryDb,
  validateReadOnlySql,
  ensureLimit,
  maxResultRows
});
const toolRouter = createRunSqlToolRouter({
  catalogTool,
  sqlGeneratorTool,
  sqlExecutorTool,
  analyzeSemanticQuestion,
  critiqueSql,
  getCatalog: () => catalog,
  vectorRag,
  warehouseLineage
});

async function extraRagDocuments() {
  const [lineageDocuments, memoryDocuments] = await Promise.all([
    warehouseLineage.ragDocuments().catch(() => []),
    verifiedQueryMemoryEnabled()
      ? memoryStore.ragDocuments({ catalogFingerprint: fingerprintCatalog(catalog) }).catch(() => [])
      : []
  ]);
  return [...lineageDocuments, ...memoryDocuments];
}

app.use(express.json({ limit: "1mb" }));
app.use(async (req, _res, next) => {
  try {
    req.auth = await authService.sessionFromToken(parseAuthCookie(req.headers.cookie));
  } catch {
    req.auth = null;
  }
  next();
});

export function setCatalogForTests(nextCatalog) {
  catalog = nextCatalog;
}

function dbConfig(database = process.env.STARROCKS_DATABASE ?? "sr", principal = resolveStarRocksPrincipal({ env: process.env })) {
  const selectedDatabase = stringOrEmpty(database) || principal.database;
  const config = {
    host: principal.host || process.env.STARROCKS_HOST || "localhost",
    port: Number(principal.port || process.env.STARROCKS_PORT || 9030),
    user: principal.user,
    password: principal.password,
    charset: "utf8mb4",
    connectTimeout: 5000,
    supportBigNumbers: true,
    decimalNumbers: true,
    dateStrings: true
  };
  if (selectedDatabase) config.database = selectedDatabase;
  return config;
}

async function queryDb(sql, params = [], database, executionContext = {}) {
  const principal = await resolveDatabasePrincipal({ auth: executionContext.auth });
  const connection = await mysql.createConnection(dbConfig(database, principal));
  try {
    const [rows, fields] = params.length ? await connection.execute(sql, params) : await connection.query(sql);
    return { rows, fields, diagnostics: { principal: publicStarRocksPrincipal(principal) } };
  } finally {
    await connection.end();
  }
}

async function resolveDatabasePrincipal({ auth = null } = {}) {
  const controlPlanePrincipal = auth ? await resolveControlPlanePrincipal({ auth }).catch(() => null) : null;
  if (controlPlanePrincipal) return controlPlanePrincipal;
  return resolveStarRocksPrincipal({ auth, env: process.env });
}

async function resolveControlPlanePrincipal({ auth }) {
  const workspaceId = stringOrEmpty(auth?.workspace?.id);
  const userId = stringOrEmpty(auth?.user?.id);
  if (!workspaceId || !userId) return null;
  const principals = await repositories.dbPrincipals.list({ limit: 1000 });
  const userPrincipal = principals.find(
    (item) =>
      stringOrEmpty(item.workspace_id ?? item.org_id) === workspaceId &&
      stringOrEmpty(item.user_id) === userId &&
      stringOrEmpty(item.status || "active") === "active"
  );
  if (userPrincipal?.db_username) return databasePrincipalFromControlPlane(userPrincipal, `control-plane:user:${userPrincipal.id}`);

  const groupMemberships = filterWorkspaceItems(await repositories.groupMembers.list({ limit: 1000 }), workspaceId).filter(
    (item) => stringOrEmpty(item.user_id) === userId
  );
  if (!groupMemberships.length) return null;
  const activeGroups = new Set(
    filterWorkspaceItems(await repositories.groups.list({ limit: 1000 }), workspaceId)
      .filter((item) => stringOrEmpty(item.status || "active") === "active")
      .map((item) => stringOrEmpty(item.id))
  );
  const groupIds = new Set(
    groupMemberships.map((item) => stringOrEmpty(item.group_id)).filter((groupId) => groupId && activeGroups.has(groupId))
  );
  const groupPrincipal = principals.find(
    (item) =>
      stringOrEmpty(item.workspace_id ?? item.org_id) === workspaceId &&
      groupIds.has(stringOrEmpty(item.group_id)) &&
      stringOrEmpty(item.status || "active") === "active"
  );
  if (!groupPrincipal?.db_username) return null;
  return databasePrincipalFromControlPlane(groupPrincipal, `control-plane:group:${groupPrincipal.id}`);
}

async function databasePrincipalFromControlPlane(matched, source) {
  const dataSource = stringOrEmpty(matched.data_source_id)
    ? (await repositories.dataSources.findById(matched.data_source_id).catch(() => null))
    : null;
  const password = matched.encrypted_db_password ? decryptSecret(matched.encrypted_db_password) : "";
  return {
    user: stringOrEmpty(matched.db_username),
    password,
    database: stringOrEmpty(matched.database_name ?? dataSource?.database_name),
    host: stringOrEmpty(dataSource?.host),
    port: Number(dataSource?.port) || undefined,
    source,
    scoped: true
  };
}

async function loadCatalog(force = false) {
  await fs.mkdir(dataDir, { recursive: true });
  if (!force) {
    try {
      catalog = JSON.parse(await fs.readFile(catalogPath, "utf8"));
      return catalog;
    } catch {
      // Build from StarRocks below.
    }
  }
  const schemas = await resolveCatalogSchemas();
  if (!schemas.length) {
    catalog = { tables: [], terms: defaultTerms };
    await fs.writeFile(catalogPath, JSON.stringify(catalog, null, 2), "utf8");
    return catalog;
  }
  const placeholders = schemas.map(() => "?").join(", ");
  const [tableResult, columnResult] = await Promise.all([
    queryDb(
      `SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name, COALESCE(TABLE_COMMENT, '') AS table_comment
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA IN (${placeholders})
       ORDER BY TABLE_SCHEMA, TABLE_NAME`,
      schemas,
      "information_schema"
    ),
    queryDb(
      `SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name, COLUMN_NAME AS column_name,
              DATA_TYPE AS data_type, COALESCE(COLUMN_COMMENT, '') AS column_comment, ORDINAL_POSITION
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA IN (${placeholders})
       ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
      schemas,
      "information_schema"
    )
  ]);

  const tablesByName = new Map();
  for (const row of tableResult.rows) {
    tablesByName.set(`${row.schema_name}.${row.table_name}`, {
      schema_name: row.schema_name,
      table_name: row.table_name,
      table_comment: row.table_comment,
      columns: []
    });
  }
  for (const row of columnResult.rows) {
    const table = tablesByName.get(`${row.schema_name}.${row.table_name}`);
    if (!table) continue;
    table.columns.push({
      name: row.column_name,
      data_type: row.data_type,
      comment: row.column_comment,
      sample_values: []
    });
  }
  catalog = { tables: [...tablesByName.values()], terms: defaultTerms };
  await fs.writeFile(catalogPath, JSON.stringify(catalog, null, 2), "utf8");
  return catalog;
}

async function resolveCatalogSchemas() {
  const configured = (process.env.STARROCKS_DATABASE ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const systemSchemas = new Set(["information_schema", "_statistics_", "sys", "starrocks_audit"]);
  if (!configured.length) {
    const { rows } = await queryDb("SHOW DATABASES", [], "");
    return rows.map((row) => row.Database).filter((name) => name && !systemSchemas.has(name));
  }
  const placeholders = configured.map(() => "?").join(", ");
  const { rows } = await queryDb(
    `SELECT SCHEMA_NAME AS schema_name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (${placeholders})`,
    configured,
    "information_schema"
  );
  const existing = new Set(rows.map((row) => row.schema_name));
  const matched = configured.filter((schema) => existing.has(schema));
  if (matched.length) return matched;
  const { rows: allRows } = await queryDb("SHOW DATABASES", [], "");
  return allRows.map((row) => row.Database).filter((name) => name && !systemSchemas.has(name));
}

async function planUserRequest(question, { agentContext = null } = {}) {
  const safety = analyzePromptSafety(question);
  if (!safety.safe) {
    return {
      action: "blocked",
      answer: safety.message,
      reason: safety.reasons.join(","),
      safety
    };
  }

  const fallback = classifyUserIntentFallback(question);
  const ambiguity = analyzeQuestionAmbiguity(question);
  const ambiguityResolvedByContext = agentContextResolvesAmbiguity(agentContext);
  if (fallback.action === "chat") {
    return fallback;
  }
  if (fallback.action === "data_query" && (!ambiguity.needsClarification || ambiguityResolvedByContext)) {
    return fallback;
  }
  let content = null;
  const agentContextPrompt = renderAgentContextForPlanner(agentContext);
  try {
    content = await callChatCompletion(
      [
        {
          role: "system",
          content:
            '你是 Run SQL 的任务规划器。先判断用户是不是要查数据库。只输出 JSON：{"action":"chat|data_query|clarify","answer":"...","clarification":"...","reason":"..."}。如果用户只是问候、闲聊、询问能力、感谢，action=chat 并自然回答。如果用户明确给出指标、时间范围、维度或统计目标，action=data_query。如果用户想“分析数据/给报告/看经营情况/找异常/给建议”，但没有说明关注的指标、维度、业务主题或分析目标，必须 action=clarify，通过对话追问，不能替用户默认选表或默认口径。不要生成 SQL。'
        },
        {
          role: "user",
          content: [agentContextPrompt, `用户问题(JSON 字符串)：${JSON.stringify(question)}`].filter(Boolean).join("\n\n")
        }
      ],
      { json: true, temperature: 0, feature: "intent_planner" }
    );
  } catch {
    content = null;
  }
  if (!content) {
    if (fallback.action === "data_query" && ambiguity.needsClarification && !ambiguityResolvedByContext) {
      return {
        action: "clarify",
        clarification: ambiguity.clarification,
        suggestions: ambiguity.suggestions,
        reason: ambiguity.reasons.join(",")
      };
    }
    return fallback;
  }

  try {
    const parsed = parseJsonObject(content);
    const action = ["chat", "data_query", "clarify"].includes(parsed.action) ? parsed.action : fallback.action;
    if (action === "chat") {
      return {
        action,
        answer: String(parsed.answer || fallback.answer || "我在。你可以直接问我要分析的数据问题。")
      };
    }
    if (action === "clarify") {
      return {
        action,
        clarification: String(parsed.clarification || parsed.answer || ambiguity.clarification || "你想看哪个指标、哪个时间范围？"),
        suggestions: ambiguity.suggestions
      };
    }
    if (action === "data_query" && ambiguity.needsClarification && !ambiguityResolvedByContext) {
      return {
        action: "clarify",
        clarification: ambiguity.clarification,
        suggestions: ambiguity.suggestions,
        reason: ambiguity.reasons.join(",")
      };
    }
    return { action: "data_query", reason: String(parsed.reason || "") };
  } catch {
    if (fallback.action === "data_query" && ambiguity.needsClarification && !ambiguityResolvedByContext) {
      return {
        action: "clarify",
        clarification: ambiguity.clarification,
        suggestions: ambiguity.suggestions,
        reason: ambiguity.reasons.join(",")
      };
    }
    return fallback;
  }
}

function inferChart(result, question) {
  if (!result?.rows?.length || result.columns.length < 2) return { type: "none", x: null, y: null, title: "" };
  const first = result.rows[0];
  const numericCols = result.columns.filter((col) => typeof first[col] === "number");
  if (!numericCols.length) return { type: "none", x: null, y: null, title: "" };
  const x = result.columns.find((col) => !numericCols.includes(col)) ?? result.columns[0];
  const y = numericCols[0];
  let type = /date|time|day|month/i.test(x) ? "line" : "bar";
  if (/占比|比例|分布/.test(question) && result.rows.length <= 12) type = "pie";
  return { type, x, y, title: "查询结果可视化" };
}

async function recordAudit(item) {
  auditId += 1;
  const row = { id: auditId, created_at: new Date().toISOString(), ...item };
  await auditRepository.append(row);
  return row.id;
}

function requireAuth(permission = "") {
  return (req, res, next) => {
    if (!req.auth) {
      res.status(401).json({ detail: "请先登录" });
      return;
    }
    if (permission && !hasPermission(req.auth, permission)) {
      res.status(403).json({ detail: "当前用户没有权限" });
      return;
    }
    next();
  };
}

function requireQueryAuth(req, res, next) {
  if (!req.auth) {
    res.status(401).json({ detail: "请先登录" });
    return;
  }
  if (!hasPermission(req.auth, "can_query")) {
    res.status(403).json({ detail: "当前用户没有查询权限" });
    return;
  }
  if (req.body?.execute !== false && !hasPermission(req.auth, "can_execute_sql")) {
    res.status(403).json({ detail: "当前用户没有执行 SQL 权限" });
    return;
  }
  next();
}

function authenticatedBody(req) {
  return applyAuthToBody(req.body ?? {}, req.auth);
}

function authRuntimeContext(req) {
  return {
    auth: req.auth,
    user_id: req.auth?.user?.id,
    org_id: req.auth?.workspace?.id,
    workspace_id: req.auth?.workspace?.id
  };
}

function absoluteBaseUrl(req) {
  const configured = stringOrEmpty(process.env.RUNSQL_PUBLIC_BASE_URL ?? process.env.PUBLIC_BASE_URL);
  if (configured) return configured.replace(/\/$/, "");
  const proto = stringOrEmpty(req.headers["x-forwarded-proto"]) || req.protocol || "http";
  const host = stringOrEmpty(req.headers["x-forwarded-host"]) || stringOrEmpty(req.headers.host) || `127.0.0.1:${port}`;
  return `${proto}://${host}`.replace(/\/$/, "");
}

export async function recordFeedback(body = {}) {
  const reaction = body.reaction === "up" || body.reaction === "down" ? body.reaction : "";
  if (!reaction) return { status: 400, body: { detail: "reaction must be up or down" } };

  const response = body.response && typeof body.response === "object" ? body.response : {};
  const diagnostics = response.diagnostics && typeof response.diagnostics === "object" ? response.diagnostics : {};
  const result = response.result && typeof response.result === "object" ? response.result : null;
  const feedback = {
    id: makeFeedbackId("fb"),
    created_at: new Date().toISOString(),
    user_id: stringOrEmpty(body.user_id),
    org_id: stringOrEmpty(body.org_id),
    workspace_id: stringOrEmpty(body.workspace_id),
    conversation_id: stringOrEmpty(body.conversation_id),
    message_id: stringOrEmpty(body.message_id),
    audit_id: Number(body.audit_id ?? response.audit_id ?? 0) || null,
    agent_run_id: stringOrEmpty(body.agent_run_id),
    reaction,
    reasons: Array.isArray(body.reasons) ? body.reasons.map(String).filter(Boolean).slice(0, 8) : [],
    comment: stringOrEmpty(body.comment).slice(0, 2000),
    question: stringOrEmpty(body.question ?? response.question),
    intent: stringOrEmpty(response.intent),
    sql: stringOrEmpty(response.sql),
    diagnostics: {
      decision: stringOrEmpty(diagnostics.decision),
      sql_critic_ok: diagnostics.sql_critic?.ok ?? null,
      schema_validation_ok: diagnostics.schema_validation?.ok ?? null,
      context_confidence: Number(diagnostics.context_confidence ?? response.context?.confidence ?? 0) || 0,
      elapsed_ms: Number(result?.elapsed_ms ?? 0) || 0,
      row_count: Number(result?.row_count ?? 0) || 0
    }
  };

  await removeFeedbackForMessage(feedback);
  await feedbackRepository.append(feedback);
  let derived = null;
  let memoryItem = null;
  if (reaction === "up") {
    derived = legacyQueryPatternMemoryEnabled() ? buildLearningCandidate(feedback, response) : null;
    if (derived) {
      await learningRepository.append(derived);
      if (verifiedQueryMemoryEnabled()) {
        memoryItem = await memoryStore.saveVerifiedQueryCandidate(derived, {
          workspaceId: feedback.workspace_id || feedback.org_id || "run-sql-default",
          userId: feedback.user_id
        });
        memoryItem = await evaluateAndUpdateMemoryCandidate({ memoryItem, candidate: derived, feedback, response });
      }
    }
  } else {
    derived = buildReflectionItem(feedback, response);
    await reflectionQueueRepository.append(derived);
  }
  const agentMemoryWrite = await writeAgentMemoriesForFeedback({
    feedback,
    response,
    memoryStore
  }).catch((error) => ({
    attempted: 0,
    saved: [],
    errors: [{ error: error instanceof Error ? error.message : String(error) }]
  }));
  await observability.recordFeedback(feedback, derived);
  return {
    status: 200,
    body: {
      ok: true,
      feedback,
      derived,
      memory_item: memoryItem,
      agent_memory_writes: agentMemoryWriteDiagnostics(agentMemoryWrite)
    }
  };
}

export async function cancelFeedback(body = {}) {
  const messageId = stringOrEmpty(body.message_id);
  if (!messageId) return { status: 400, body: { detail: "message_id is required" } };
  const removed = await removeFeedbackForMessage({
    user_id: stringOrEmpty(body.user_id),
    workspace_id: stringOrEmpty(body.workspace_id ?? body.org_id),
    conversation_id: stringOrEmpty(body.conversation_id),
    message_id: messageId
  });
  return { status: 200, body: { ok: true, ...removed } };
}

async function removeFeedbackForMessage(scope = {}) {
  const messageId = stringOrEmpty(scope.message_id);
  if (!messageId) return { removed: 0, feedback_ids: [] };
  const userId = stringOrEmpty(scope.user_id);
  const workspaceId = stringOrEmpty(scope.workspace_id ?? scope.org_id);
  const conversationId = stringOrEmpty(scope.conversation_id);
  const removed = await feedbackRepository.removeWhere((item) => {
    if (stringOrEmpty(item.message_id) !== messageId) return false;
    if (userId && stringOrEmpty(item.user_id) !== userId) return false;
    if (workspaceId && stringOrEmpty(item.workspace_id ?? item.org_id) !== workspaceId) return false;
    if (conversationId && stringOrEmpty(item.conversation_id) !== conversationId) return false;
    return true;
  });
  const feedbackIds = removed.items.map((item) => stringOrEmpty(item.id)).filter(Boolean);
  if (feedbackIds.length) {
    const idSet = new Set(feedbackIds);
    await learningRepository.removeWhere((item) => idSet.has(stringOrEmpty(item?.source?.feedback_id ?? item?.evidence?.feedback_id)));
    await reflectionQueueRepository.removeWhere((item) => idSet.has(stringOrEmpty(item?.source?.feedback_id)));
  }
  return { removed: removed.removed, feedback_ids: feedbackIds };
}

function buildLearningCandidate(feedback, response) {
  if (response.intent !== "data") return null;
  if (feedback.diagnostics.decision !== "success") return null;
  if (feedback.diagnostics.sql_critic_ok === false || feedback.diagnostics.schema_validation_ok === false) return null;
  if (!feedback.sql || !feedback.question) return null;

  return {
    id: makeFeedbackId("learn"),
    type: "approved_query_pattern_candidate",
    status: "candidate",
    created_at: new Date().toISOString(),
    question_pattern: generalizeQuestion(feedback.question),
    original_question: feedback.question,
    intent: inferLearningIntent(feedback.question, response.diagnostics?.semantic_hints),
    metric: response.diagnostics?.semantic_hints?.metrics?.[0]?.id ?? null,
    dimensions: (response.diagnostics?.semantic_hints?.dimensions ?? []).map((dimension) => dimension.id ?? dimension.label).filter(Boolean),
    preferred_tables: extractSqlTables(feedback.sql),
    preferred_columns: extractSqlColumns(feedback.sql),
    sql: feedback.sql,
    sql_pattern: generalizeSql(feedback.sql),
    catalog_fingerprint: fingerprintCatalog(catalog),
    constraints: ["must_pass_read_only_guard", "must_pass_schema_validation", "must_pass_sql_critic"],
    evidence: {
      audit_id: feedback.audit_id,
      feedback_id: feedback.id,
      row_count: feedback.diagnostics.row_count,
      context_confidence: feedback.diagnostics.context_confidence
    },
    source: {
      audit_id: feedback.audit_id,
      feedback_id: feedback.id,
      agent_run_id: feedback.agent_run_id || null
    }
  };
}

async function evaluateAndUpdateMemoryCandidate({ memoryItem, candidate, feedback, response }) {
  if (!memoryItem) return memoryItem;
  if (memoryItem.status === "approved") return memoryItem;
  const config = memoryAutoEvaluationConfig();
  if (!config.enabled) return memoryItem;

  try {
    const evaluationResult = await evaluateVerifiedQueryCandidate({ candidate, feedback, response, config });
    const updated = await memoryStore.updateStatus(memoryItem.id, {
      status: evaluationResult.nextStatus,
      reviewer: evaluationResult.reviewer,
      comment: evaluationResult.comment,
      evaluation: evaluationResult.evaluation
    });
    if (updated.status === "approved") await vectorRag.refresh({ force: true }).catch(() => null);
    return updated;
  } catch (error) {
    try {
      return await memoryStore.updateStatus(memoryItem.id, {
        status: "evaluated",
        reviewer: "memory-auto-evaluator",
        comment: "自动评估异常，保留为待审记忆。",
        evaluation: {
          evaluator: "memory-auto-evaluator",
          version: 1,
          status: "error",
          auto_approved: false,
          risk_level: "high",
          catalog_fingerprint: fingerprintCatalog(catalog),
          evaluated_at: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error)
        }
      });
    } catch {
      return memoryItem;
    }
  }
}

async function evaluateVerifiedQueryCandidate({ candidate, feedback, response, config }) {
  await loadCatalog(false).catch(() => null);
  const question = stringOrEmpty(feedback.question ?? candidate.original_question ?? candidate.question_pattern);
  const sql = stringOrEmpty(feedback.sql ?? candidate.sql ?? candidate.sql_pattern);
  const semanticHints =
    response?.diagnostics?.semantic_hints && typeof response.diagnostics.semantic_hints === "object"
      ? response.diagnostics.semantic_hints
      : analyzeSemanticQuestion(question, catalog);
  const critic = critiqueSql({ sql, question, catalog, semanticHints });
  const catalogFingerprint = fingerprintCatalog(catalog);
  const warnings = normalizeWarnings(response?.warnings ?? response?.diagnostics?.warnings);
  const execution = executionEvidence(response);
  const riskLevel = classifyVerifiedQueryRisk({ candidate, question, sql, critic, warnings });
  const checks = {
    read_only_guard: critic.readOnly?.ok === true,
    schema_validation: critic.schema?.ok === true && critic.schema?.checked !== false,
    sql_critic: critic.ok === true,
    execution_observed: !config.requireExecution || execution.observed,
    context_confidence: Number(feedback.diagnostics.context_confidence ?? 0) >= config.minContextConfidence,
    catalog_fingerprint: Boolean(catalogFingerprint),
    referenced_tables: (candidate.preferred_tables ?? []).length > 0,
    warnings_allowed: config.allowWarnings || warnings.length === 0
  };
  const failures = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);
  const passed = failures.length === 0;
  const autoApproved = config.autoApprove && passed && riskWithinAutoApproveLimit(riskLevel, config.maxAutoApproveRisk);
  const evaluation = {
    evaluator: "memory-auto-evaluator",
    version: 1,
    status: autoApproved ? "passed" : passed ? "needs_review" : "failed",
    auto_approved: autoApproved,
    risk_level: riskLevel,
    catalog_fingerprint: catalogFingerprint,
    evaluated_at: new Date().toISOString(),
    checks,
    failures,
    warnings,
    execution,
    read_only: critic.readOnly,
    schema_validation: critic.schema,
    sql_critic: {
      ok: critic.ok,
      findings: critic.findings ?? []
    }
  };

  return {
    nextStatus: autoApproved ? "approved" : "evaluated",
    reviewer: "memory-auto-evaluator",
    comment: autoApproved
      ? "自动评估通过：低风险、已执行、只读、schema validation 与 SQL critic 均通过。"
      : passed
        ? "自动评估通过基础校验，但风险等级需要人工复核。"
        : `自动评估未通过：${failures.join(", ")}`,
    evaluation
  };
}

function memoryAutoEvaluationConfig(env = process.env) {
  return {
    enabled: envFlag(env.MEMORY_AUTO_EVALUATE_VERIFIED_QUERIES, true),
    autoApprove: envFlag(env.MEMORY_AUTO_APPROVE_VERIFIED_QUERIES, true),
    requireExecution: envFlag(env.MEMORY_AUTO_APPROVE_REQUIRE_EXECUTION, true),
    allowWarnings: envFlag(env.MEMORY_AUTO_APPROVE_ALLOW_WARNINGS, false),
    minContextConfidence: Number(env.MEMORY_AUTO_APPROVE_MIN_CONTEXT_CONFIDENCE ?? 0.65),
    maxAutoApproveRisk: stringOrEmpty(env.MEMORY_AUTO_APPROVE_MAX_RISK || "low").toLowerCase()
  };
}

function envFlag(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  return /^(1|true|yes|on)$/i.test(String(value));
}

function executionEvidence(response = {}) {
  const result = response.result && typeof response.result === "object" ? response.result : null;
  const rowCount = Number(result?.row_count ?? (Array.isArray(result?.rows) ? result.rows.length : NaN));
  return {
    observed: Boolean(result && Number.isFinite(rowCount)),
    row_count: Number.isFinite(rowCount) ? rowCount : null,
    elapsed_ms: Number(result?.elapsed_ms ?? 0) || 0
  };
}

function normalizeWarnings(value) {
  if (!Array.isArray(value)) return [];
  return value.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 20);
}

function classifyVerifiedQueryRisk({ candidate, question, sql, critic, warnings }) {
  if (!sql || sql.length > 5000) return "high";
  if ((critic.findings ?? []).some((finding) => finding.severity === "blocker")) return "high";
  const tables = candidate.preferred_tables ?? [];
  if (!tables.length || tables.length > 3) return "high";
  const metricText = [candidate.metric, candidate.intent, candidate.question_pattern, question].filter(Boolean).join(" ");
  if (/退款率|转化率|留存率|roi|rate|ratio|conversion|retention/i.test(metricText)) return "medium";
  if (warnings.length) return "medium";
  if (/\bunion\b|\bover\s*\(|\brecursive\b/i.test(sql)) return "medium";
  return "low";
}

function riskWithinAutoApproveLimit(riskLevel, maxRisk) {
  const order = { low: 1, medium: 2, high: 3 };
  return (order[riskLevel] ?? 3) <= (order[maxRisk] ?? 1);
}

function fingerprintCatalog(currentCatalog = { tables: [], terms: [] }) {
  const normalized = {
    terms: [...(currentCatalog.terms ?? [])].map(String).sort(),
    tables: [...(currentCatalog.tables ?? [])]
      .map((table) => ({
        schema_name: stringOrEmpty(table.schema_name),
        table_name: stringOrEmpty(table.table_name),
        table_comment: stringOrEmpty(table.table_comment),
        columns: [...(table.columns ?? [])]
          .map((column) => ({
            name: stringOrEmpty(column.name),
            data_type: stringOrEmpty(column.data_type),
            comment: stringOrEmpty(column.comment)
          }))
          .sort((a, b) => a.name.localeCompare(b.name))
      }))
      .sort((a, b) => `${a.schema_name}.${a.table_name}`.localeCompare(`${b.schema_name}.${b.table_name}`))
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function buildReflectionItem(feedback, response) {
  const failure = classifyFeedbackFailure(feedback, response);
  return {
    id: makeFeedbackId("reflect"),
    type: "reflection_item",
    status: "pending",
    created_at: new Date().toISOString(),
    question: feedback.question,
    bad_sql: feedback.sql,
    user_reasons: feedback.reasons,
    comment: feedback.comment,
    suspected_failure: failure,
    reflection: reflectionSummary(failure),
    suggested_fix: suggestedFix(failure),
    eval_candidate: {
      name: evalName(feedback.question, failure),
      question: feedback.question,
      must_pass: ["read_only_guard", "schema_validation", "sql_critic"],
      expected_behavior: expectedBehavior(failure, feedback)
    },
    source: {
      audit_id: feedback.audit_id,
      feedback_id: feedback.id,
      agent_run_id: feedback.agent_run_id || null
    }
  };
}

function parseReasonList(value) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function incrementCount(counts, key) {
  if (!key) return;
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sortedCounts(counts) {
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function rate(count, total) {
  return total ? Number((count / total).toFixed(4)) : 0;
}

function makeFeedbackId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`;
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}

function generalizeQuestion(question) {
  return stringOrEmpty(question)
    .replace(/最近\s*\d+\s*天/g, "最近N天")
    .replace(/近\s*\d+\s*天/g, "近N天")
    .replace(/\d{4}-\d{1,2}-\d{1,2}/g, "YYYY-MM-DD")
    .replace(/\d+月\d+号/g, "M月D号")
    .replace(/\d+/g, "N");
}

function generalizeSql(sql) {
  return stringOrEmpty(sql)
    .replace(/DATE_SUB\('?\d{4}-\d{1,2}-\d{1,2}'?,\s*INTERVAL\s+\d+\s+DAY\)/gi, "DATE_SUB(<date>, INTERVAL N DAY)")
    .replace(/'\d{4}-\d{1,2}-\d{1,2}'/g, "'YYYY-MM-DD'")
    .replace(/\bLIMIT\s+\d+\b/gi, "LIMIT N");
}

function extractSqlTables(sql) {
  return [
    ...new Set(
      [...stringOrEmpty(sql).matchAll(/\b(?:FROM|JOIN)\s+`?([\w]+)`?\.`?([\w]+)`?/gi)].map(
        (match) => `${match[1]}.${match[2]}`
      )
    )
  ];
}

function extractSqlColumns(sql) {
  return [...new Set([...stringOrEmpty(sql).matchAll(/`([^`]+)`/g)].map((match) => match[1]))].filter(
    (name) => !extractSqlTables(sql).some((table) => table.endsWith(`.${name}`))
  );
}

function inferLearningIntent(question, semanticHints = {}) {
  const metric = semanticHints.metrics?.[0]?.id;
  if (metric && /每天|每日|按天|趋势/.test(question)) return `daily_${metric}_trend`;
  if (metric && /排名|排行|top|最高|最多/.test(question)) return `${metric}_ranking`;
  return metric ? `${metric}_analysis` : "data_query_pattern";
}

function classifyFeedbackFailure(feedback, response) {
  const text = `${feedback.reasons.join(" ")} ${feedback.comment}`.toLowerCase();
  if (/表|字段|schema|column|table|查错/.test(text)) return "retrieval_or_schema_failure";
  if (/口径|指标|公式|semantic|metric/.test(text)) return "semantic_rule_gap";
  if (/sql|语法|执行/.test(text)) return "sql_generation_failure";
  if (/图|图表|可视化|展示/.test(text)) return "presentation_failure";
  if (/慢|卡|超时|latency/.test(text)) return "latency_failure";
  if (response.diagnostics?.sql_critic?.ok === false) return "critic_blocked_bad_candidate";
  if (response.diagnostics?.schema_validation?.ok === false) return "schema_validation_failure";
  return "answer_quality_failure";
}

function reflectionSummary(failure) {
  const summaries = {
    retrieval_or_schema_failure: "用户认为表或字段选择不对，需要检查 schema 召回、字段打分和 SQL 中最终使用的表字段。",
    semantic_rule_gap: "用户认为业务口径不对，需要检查 semantic layer 是否缺少指标、维度或公式约束。",
    sql_generation_failure: "用户认为 SQL 本身不对，需要检查生成提示、SQL critic 覆盖和执行错误。",
    presentation_failure: "用户认为呈现效果不好，需要检查图表推断、表格展示或回答摘要。",
    latency_failure: "用户认为响应太慢，需要检查 LLM、RAG、数据库执行耗时和超时降级策略。",
    critic_blocked_bad_candidate: "SQL critic 已阻断候选 SQL，需要判断是否应触发修复循环或更清晰地解释阻断原因。",
    schema_validation_failure: "schema validation 已发现问题，需要确认生成器为何仍引用不可用表字段。",
    answer_quality_failure: "用户认为回答没解决问题，需要结合 trace 判断是理解、生成、执行还是表达问题。"
  };
  return summaries[failure] ?? summaries.answer_quality_failure;
}

function suggestedFix(failure) {
  const fixes = {
    retrieval_or_schema_failure: "将该问题加入 schema 召回 eval；必要时补充表/字段语义别名、RAG metadata 或 table scoring 规则。",
    semantic_rule_gap: "为相关指标或维度补充 semantic-layer 定义，并增加 critic 规则防止错误口径再次通过。",
    sql_generation_failure: "把坏 SQL 和期望行为写入回归 eval；加强 SQL generator prompt 或 critic 检查。",
    presentation_failure: "补充 chart/table 选择规则，并为该结果形态增加前端展示用例。",
    latency_failure: "记录耗时分布，检查是否需要缓存、短路、降级或调整模型超时。",
    critic_blocked_bad_candidate: "评估是否加入 SQL repair loop，或在 UI 中给出更可操作的阻断解释。",
    schema_validation_failure: "加强生成前 schema 上下文和生成后 schema critic，避免幻觉字段进入执行阶段。",
    answer_quality_failure: "复盘 agent trace，标注失败阶段，并沉淀为端到端 eval。"
  };
  return fixes[failure] ?? fixes.answer_quality_failure;
}

function expectedBehavior(failure, feedback) {
  if (failure === "semantic_rule_gap") return "生成结果必须符合用户认可的业务口径；口径不明确时应澄清。";
  if (failure === "retrieval_or_schema_failure") return "应选择与用户问题语义匹配的表字段，不能用相似但含义不同的维度代替。";
  if (failure === "sql_generation_failure") return "SQL 必须可执行、只读，并通过 schema validation 与 SQL critic。";
  if (failure === "presentation_failure") return "应选择适合结果形态的图表或表格，并清楚解释关键结果。";
  if (failure === "latency_failure") return "应在可接受时间内返回结果，超时时给出清晰降级说明。";
  return feedback.comment || "同类问题不应再次得到用户标记为拉垮的回答。";
}

function evalName(question, failure) {
  const slug = generalizeQuestion(question)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return `${failure}_${slug || "feedback_case"}`;
}

export function summarizeAuditItems(items = []) {
  const counters = {
    total: items.length,
    success: 0,
    planned: 0,
    error: 0,
    blocked: 0,
    clarify: 0,
    chat: 0
  };
  const safetyReasonCounts = new Map();
  const clarificationReasonCounts = new Map();
  const warningCounts = new Map();
  const recentBlocked = [];
  const recentClarifications = [];

  for (const item of items) {
    const payload = item.payload && typeof item.payload === "object" ? item.payload : {};
    const status = String(item.status ?? payload.intent ?? "unknown");
    counters[status] = (counters[status] ?? 0) + 1;

    if (status === "blocked" || payload.intent === "blocked") {
      const safetyReasons = parseReasonList(payload.safety_reasons);
      const reasons = safetyReasons.length ? safetyReasons : parseReasonList(payload.reason);
      reasons.forEach((reasonItem) => incrementCount(safetyReasonCounts, reasonItem));
      recentBlocked.push({
        id: item.id,
        created_at: item.created_at,
        question: item.question,
        reasons
      });
    }

    if (status === "clarify" || payload.intent === "clarify") {
      const reasons = parseReasonList(payload.reason);
      reasons.forEach((reasonItem) => incrementCount(clarificationReasonCounts, reasonItem));
      recentClarifications.push({
        id: item.id,
        created_at: item.created_at,
        question: item.question,
        reasons,
        suggestions: Array.isArray(payload.suggestions) ? payload.suggestions.slice(0, 4) : []
      });
    }

    if (Array.isArray(payload.warnings)) {
      payload.warnings.map(String).forEach((warning) => incrementCount(warningCounts, warning));
    }
  }

  return {
    counters,
    rates: {
      blocked: rate(counters.blocked, counters.total),
      clarify: rate(counters.clarify, counters.total),
      error: rate(counters.error, counters.total),
      success: rate(counters.success, counters.total)
    },
    safety_reasons: sortedCounts(safetyReasonCounts),
    clarification_reasons: sortedCounts(clarificationReasonCounts),
    warnings: sortedCounts(warningCounts),
    recent_blocked: recentBlocked.slice(0, 5),
    recent_clarifications: recentClarifications.slice(0, 5)
  };
}

async function initializeAuditId() {
  auditId = await auditRepository.maxNumericId("id");
}

async function listAudits(limit = 30) {
  return auditRepository.list({ limit });
}

async function adminAuditReviewPayload({
  workspaceId = "",
  userId = "",
  limit = 50,
  canViewTrace = false,
  canViewUsage = false,
  canManageEval = false
} = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const workspace = stringOrEmpty(workspaceId);
  const audits = filterWorkspaceItems(await listAudits(normalizedLimit), workspace);
  const runs = canViewTrace
    ? (await agentTraceStore.listRuns({ limit: normalizedLimit })).map(withObservabilityLinks)
    : [];
  const failures = canViewTrace
    ? (await agentTraceStore.listFailures({ limit: normalizedLimit })).map(withObservabilityLinks)
    : [];
  const feedback = canManageEval
    ? filterWorkspaceItems(await feedbackRepository.list({ limit: normalizedLimit }), workspace)
    : [];
  const usage = await usagePayload({
    limit: 1000,
    org_id: workspace,
    user_id: canViewUsage ? "" : userId
  });
  const runSummary = summarizeRuns(runs);
  return {
    generated_at: new Date().toISOString(),
    workspace_id: workspace,
    permissions: {
      can_view_trace: Boolean(canViewTrace),
      can_view_usage: Boolean(canViewUsage),
      can_manage_eval: Boolean(canManageEval)
    },
    summary: {
      audits: audits.length,
      runs: runs.length,
      failures: failures.length,
      feedback: feedback.length,
      usage_calls: usage.summary.calls,
      usage_tokens: usage.summary.total_tokens,
      run_success: runSummary.success,
      run_error: runSummary.error
    },
    audits,
    runs,
    failures,
    feedback,
    usage: usage.summary
  };
}

export async function agentRunDetailPayload({ workspaceId = "", runId = "" } = {}) {
  const workspace = stringOrEmpty(workspaceId);
  const normalizedRunId = stringOrEmpty(runId);
  if (!normalizedRunId) return null;

  const runs = await agentTraceStore.listRuns({ limit: 1, runId: normalizedRunId });
  const run = runs[0] ? withObservabilityLinks(runs[0]) : null;
  if (!run) return null;

  const traceEvents = (await agentTraceStore.list({ limit: 1000, runId: normalizedRunId })).sort(compareTraceCreatedAt);
  const conversationId = stringOrEmpty(run.conversation_id);
  const threadId = stringOrEmpty(run.thread_id);
  const [allArtifacts, allFeedback, allAudits, allRuns] = await Promise.all([
    repositories.artifacts.listAll(),
    feedbackRepository.listAll(),
    auditRepository.listAll(),
    agentTraceStore.listRuns({ limit: 1000 })
  ]);
  const conversation = conversationId
    ? await getWorkspaceConversationPayload({ workspaceId: workspace, conversationId })
    : null;
  const artifacts = filterWorkspaceItems(allArtifacts, workspace)
    .filter((item) => itemMatchesRunContext(item, { runId: normalizedRunId, conversationId, threadId }))
    .sort(compareCreatedAtAscending);
  const audits = filterWorkspaceItems(allAudits, workspace)
    .filter((item) => itemMatchesRunContext(item, { runId: normalizedRunId, conversationId, threadId }))
    .sort(compareCreatedAtDescending)
    .slice(0, 50);
  const feedback = filterWorkspaceItems(allFeedback, workspace)
    .filter((item) => itemMatchesRunContext(item, { runId: normalizedRunId, conversationId, threadId }))
    .sort(compareCreatedAtDescending)
    .slice(0, 50);
  const retryHistory = allRuns
    .filter((item) => stringOrEmpty(item.id) !== normalizedRunId)
    .filter((item) => stringOrEmpty(item.run_type) === "nl2sql_retry")
    .filter((item) => itemMatchesRunContext(item, { runId: normalizedRunId, conversationId, threadId }))
    .map(withObservabilityLinks)
    .sort(compareRunCreatedAtDescending);

  return {
    generated_at: new Date().toISOString(),
    workspace_id: workspace,
    run,
    trace_events: traceEvents,
    conversation,
    artifacts,
    audits,
    feedback,
    retry_history: retryHistory,
    failure: run.failure ?? null
  };
}

function summarizeRuns(runs = []) {
  return runs.reduce(
    (summary, run) => {
      if (run.status === "error" || run.failure) summary.error += 1;
      else summary.success += 1;
      return summary;
    },
    { success: 0, error: 0 }
  );
}

function itemMatchesRunContext(item = {}, { runId = "", conversationId = "", threadId = "" } = {}) {
  const normalizedRunId = stringOrEmpty(runId);
  const normalizedConversationId = stringOrEmpty(conversationId);
  const normalizedThreadId = stringOrEmpty(threadId);
  const itemRunId = stringOrEmpty(item.run_id ?? item.agent_run_id ?? item.id);
  if (normalizedRunId && itemRunId === normalizedRunId) return true;
  const itemAgentRun = item.agent_run && typeof item.agent_run === "object" ? item.agent_run : null;
  if (normalizedRunId && stringOrEmpty(itemAgentRun?.id) === normalizedRunId) return true;
  if (normalizedConversationId && stringOrEmpty(item.conversation_id) === normalizedConversationId) return true;
  if (normalizedThreadId && stringOrEmpty(item.thread_id) === normalizedThreadId) return true;
  return false;
}

function compareTraceCreatedAt(a, b) {
  return String(a?.created_at ?? "").localeCompare(String(b?.created_at ?? ""));
}

function compareCreatedAtAscending(a, b) {
  return String(a?.created_at ?? a?.createdAt ?? "").localeCompare(String(b?.created_at ?? b?.createdAt ?? ""));
}

function compareCreatedAtDescending(a, b) {
  return compareCreatedAtAscending(b, a);
}

function compareRunCreatedAtDescending(a, b) {
  return String(b?.completed_at || b?.started_at || "").localeCompare(String(a?.completed_at || a?.started_at || ""));
}

async function controlPlanePayload({ workspaceId = "", limit = 200 } = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const workspace = stringOrEmpty(workspaceId);
  const dataSources = filterWorkspaceItems(await repositories.dataSources.list({ limit: normalizedLimit }), workspace);
  const dbPrincipals = filterWorkspaceItems(await repositories.dbPrincipals.list({ limit: normalizedLimit }), workspace).map(
    redactDbPrincipal
  );
  const permissionGrants = filterWorkspaceItems(
    await repositories.permissionGrants.list({ limit: normalizedLimit }),
    workspace
  );
  const permissionRequests = filterWorkspaceItems(
    await repositories.permissionRequests.list({ limit: normalizedLimit }),
    workspace
  ).map(decoratePermissionRequest);
  const permissionTemplates = filterWorkspaceItems(
    await repositories.permissionTemplates.list({ limit: normalizedLimit }),
    workspace
  );
  const groupMembers = filterWorkspaceItems(await repositories.groupMembers.list({ limit: normalizedLimit }), workspace);
  const memberCountsByGroup = new Map();
  for (const membership of groupMembers) {
    const groupId = stringOrEmpty(membership.group_id);
    if (groupId) memberCountsByGroup.set(groupId, (memberCountsByGroup.get(groupId) ?? 0) + 1);
  }
  const groups = filterWorkspaceItems(await repositories.groups.list({ limit: normalizedLimit }), workspace).map((group) => ({
    ...group,
    member_count: memberCountsByGroup.get(stringOrEmpty(group.id)) ?? 0
  }));
  return {
    generated_at: new Date().toISOString(),
    provider: repositories.provider,
    workspace_id: workspace,
    counts: {
      data_sources: dataSources.length,
      db_principals: dbPrincipals.length,
      permission_grants: permissionGrants.length,
      permission_requests: permissionRequests.length,
      permission_templates: permissionTemplates.length,
      groups: groups.length,
      group_members: groupMembers.length
    },
    data_sources: dataSources,
    db_principals: dbPrincipals,
    permission_grants: permissionGrants,
    permission_requests: permissionRequests,
    permission_templates: permissionTemplates,
    groups,
    group_members: groupMembers
  };
}

function filterWorkspaceItems(items = [], workspaceId = "") {
  if (!workspaceId) return items;
  return items.filter((item) => stringOrEmpty(item.workspace_id ?? item.org_id) === workspaceId);
}

function filterUserWorkspaceItems(items = [], { workspaceId = "", userId = "" } = {}) {
  const workspace = stringOrEmpty(workspaceId);
  const user = stringOrEmpty(userId);
  return items.filter((item) => {
    if (workspace && stringOrEmpty(item.workspace_id ?? item.org_id) !== workspace) return false;
    if (user && stringOrEmpty(item.user_id) !== user) return false;
    return true;
  });
}

function redactDbPrincipal(item = {}) {
  const { encrypted_db_password: encryptedPassword, db_password: dbPassword, password, ...safe } = item;
  return {
    ...safe,
    has_password: Boolean(encryptedPassword || dbPassword || password)
  };
}

async function conversationHistoryPayload({ workspaceId = "", userId = "", limit = 30 } = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const conversations = filterUserWorkspaceItems(await repositories.conversations.listAll(), { workspaceId, userId })
    .filter((item) => stringOrEmpty(item.status || "active") === "active")
    .sort((a, b) => Date.parse(b.updated_at ?? b.updatedAt ?? "") - Date.parse(a.updated_at ?? a.updatedAt ?? ""))
    .slice(0, normalizedLimit);
  const conversationIds = new Set(conversations.map((item) => stringOrEmpty(item.id)).filter(Boolean));
  const messages = filterUserWorkspaceItems(await repositories.messages.listAll(), { workspaceId, userId })
    .filter((item) => conversationIds.has(stringOrEmpty(item.conversation_id)))
    .sort((a, b) => Date.parse(a.created_at ?? a.createdAt ?? "") - Date.parse(b.created_at ?? b.createdAt ?? ""));
  const messagesByConversation = new Map();
  for (const message of messages) {
    const conversationId = stringOrEmpty(message.conversation_id);
    if (!messagesByConversation.has(conversationId)) messagesByConversation.set(conversationId, []);
    messagesByConversation.get(conversationId).push(toClientMessage(message));
  }
  return {
    generated_at: new Date().toISOString(),
    provider: repositories.provider,
    conversations: conversations.map((conversation) =>
      toClientConversation(conversation, messagesByConversation.get(stringOrEmpty(conversation.id)) ?? [])
    )
  };
}

async function getConversationPayload({ workspaceId = "", userId = "", conversationId = "" } = {}) {
  const conversation = await repositories.conversations.findById(conversationId);
  if (!conversation || stringOrEmpty(conversation.workspace_id) !== workspaceId || stringOrEmpty(conversation.user_id) !== userId) {
    return null;
  }
  const messages = filterUserWorkspaceItems(await repositories.messages.listAll(), { workspaceId, userId })
    .filter((item) => stringOrEmpty(item.conversation_id) === stringOrEmpty(conversationId))
    .sort((a, b) => Date.parse(a.created_at ?? a.createdAt ?? "") - Date.parse(b.created_at ?? b.createdAt ?? ""))
    .map(toClientMessage);
  return toClientConversation(conversation, messages);
}

async function getWorkspaceConversationPayload({ workspaceId = "", conversationId = "" } = {}) {
  const workspace = stringOrEmpty(workspaceId);
  const conversation = await repositories.conversations.findById(conversationId);
  if (!conversation || stringOrEmpty(conversation.workspace_id) !== workspace) return null;
  const messages = filterWorkspaceItems(await repositories.messages.listAll(), workspace)
    .filter((item) => stringOrEmpty(item.conversation_id) === stringOrEmpty(conversationId))
    .sort((a, b) => Date.parse(a.created_at ?? a.createdAt ?? "") - Date.parse(b.created_at ?? b.createdAt ?? ""))
    .map(toClientMessage);
  return toClientConversation(conversation, messages);
}

async function saveConversationSnapshot({ workspaceId = "", userId = "", conversationId = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = await repositories.conversations.findById(conversationId);
  if (existing && (stringOrEmpty(existing.workspace_id) !== workspaceId || stringOrEmpty(existing.user_id) !== userId)) {
    throw new Error("conversation not found");
  }
  const messages = normalizeConversationMessages(body.messages);
  const updatedAt = normalizeIsoDate(body.updatedAt ?? body.updated_at) || now;
  const createdAt = normalizeIsoDate(body.createdAt ?? body.created_at ?? existing?.created_at ?? existing?.createdAt) || now;
  const lastMessageAt =
    messages.map((message) => message.createdAt).filter(Boolean).at(-1) ?? normalizeIsoDate(existing?.last_message_at) ?? updatedAt;
  const conversation = {
    ...(existing ?? {}),
    id: conversationId || stringOrEmpty(body.id) || makeControlPlaneId("conv"),
    workspace_id: workspaceId,
    user_id: userId,
    title: stringOrEmpty(body.title) || existing?.title || "新会话",
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: createdAt,
    updated_at: updatedAt,
    last_message_at: lastMessageAt,
    message_count: messages.length
  };
  await repositories.conversations.upsert(conversation);
  const messageIds = new Set();
  for (const message of messages) {
    const storedMessage = {
      ...message,
      id: message.id,
      conversation_id: conversation.id,
      workspace_id: workspaceId,
      user_id: userId,
      created_at: message.createdAt,
      updated_at: updatedAt
    };
    messageIds.add(storedMessage.id);
    await repositories.messages.upsert(storedMessage);
  }
  await repositories.messages.removeWhere(
    (item) =>
      stringOrEmpty(item.workspace_id) === workspaceId &&
      stringOrEmpty(item.user_id) === userId &&
      stringOrEmpty(item.conversation_id) === conversation.id &&
      !messageIds.has(stringOrEmpty(item.id))
  );
  await persistConversationArtifacts({ workspaceId, userId, conversationId: conversation.id, messages });
  return (await getConversationPayload({ workspaceId, userId, conversationId: conversation.id })) ?? toClientConversation(conversation, messages);
}

async function archiveConversation({ workspaceId = "", userId = "", conversationId = "" } = {}) {
  const conversation = await repositories.conversations.findById(conversationId);
  if (!conversation || stringOrEmpty(conversation.workspace_id) !== workspaceId || stringOrEmpty(conversation.user_id) !== userId) {
    return { removed: 0 };
  }
  const now = new Date().toISOString();
  await repositories.conversations.upsert({
    ...conversation,
    status: "archived",
    updated_at: now,
    updatedAt: now
  });
  return { removed: 1 };
}

async function persistConversationArtifacts({ workspaceId, userId, conversationId, messages = [] } = {}) {
  await repositories.artifacts.removeWhere(
    (item) =>
      stringOrEmpty(item.workspace_id) === workspaceId &&
      stringOrEmpty(item.user_id) === userId &&
      stringOrEmpty(item.conversation_id) === conversationId
  );
  for (const message of messages) {
    for (const artifact of extractMessageArtifacts(message)) {
      await repositories.artifacts.upsert({
        ...artifact,
        conversation_id: conversationId,
        message_id: message.id,
        workspace_id: workspaceId,
        user_id: userId,
        created_at: message.createdAt
      });
    }
  }
}

function extractMessageArtifacts(message = {}) {
  if (message.role !== "assistant") return [];
  const artifacts = [];
  const response = message.response && typeof message.response === "object" ? message.response : null;
  if (response?.sql) {
    artifacts.push({ id: `${message.id}:sql`, artifact_type: "sql", sql: response.sql });
  }
  if (response?.result) {
    artifacts.push({ id: `${message.id}:result`, artifact_type: "result", result: response.result });
  }
  if (response?.chart) {
    artifacts.push({ id: `${message.id}:chart`, artifact_type: "chart", chart: response.chart });
  }
  if (message.agentRun?.id) {
    artifacts.push({ id: `${message.id}:agent_run`, artifact_type: "agent_run", agent_run_id: message.agentRun.id, agent_run: message.agentRun });
  }
  return artifacts;
}

function normalizeConversationMessages(messages = []) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message) => message && typeof message === "object")
    .map((message) => {
      const role = message.role === "user" ? "user" : "assistant";
      return {
        ...message,
        id: stringOrEmpty(message.id) || makeControlPlaneId("msg"),
        role,
        content: stringOrEmpty(message.content).slice(0, 100000),
        createdAt: normalizeIsoDate(message.createdAt ?? message.created_at) || new Date().toISOString(),
        pending: false
      };
    });
}

function toClientConversation(conversation = {}, messages = []) {
  return {
    id: stringOrEmpty(conversation.id),
    title: stringOrEmpty(conversation.title) || "新会话",
    updatedAt: normalizeIsoDate(conversation.updatedAt ?? conversation.updated_at) || new Date().toISOString(),
    messages: messages.map(toClientMessage)
  };
}

function toClientMessage(message = {}) {
  const role = message.role === "user" ? "user" : "assistant";
  const clientMessage = {
    ...message,
    id: stringOrEmpty(message.id),
    role,
    content: stringOrEmpty(message.content),
    createdAt: normalizeIsoDate(message.createdAt ?? message.created_at) || new Date().toISOString()
  };
  delete clientMessage.workspace_id;
  delete clientMessage.user_id;
  delete clientMessage.conversation_id;
  delete clientMessage.created_at;
  delete clientMessage.updated_at;
  if (role === "user") {
    delete clientMessage.response;
    delete clientMessage.agentRun;
    delete clientMessage.feedback;
    delete clientMessage.pending;
  } else {
    clientMessage.pending = false;
  }
  return clientMessage;
}

function normalizeIsoDate(value) {
  const text = stringOrEmpty(value);
  if (!text) return "";
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

async function upsertDataSource({ workspaceId, id = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = id ? await repositories.dataSources.findById(id) : null;
  const item = {
    ...(existing ?? {}),
    id: id || stringOrEmpty(body.id) || makeControlPlaneId("ds"),
    workspace_id: workspaceId,
    name: stringOrEmpty(body.name) || existing?.name || "Default StarRocks",
    type: stringOrEmpty(body.type) || existing?.type || "starrocks",
    host: stringOrEmpty(body.host),
    port: Number(body.port) || null,
    database_name: stringOrEmpty(body.database_name ?? body.database),
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: existing?.created_at ?? now,
    updated_at: now
  };
  await repositories.dataSources.upsert(item);
  return item;
}

async function upsertDbPrincipal({ workspaceId, id = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = id ? await repositories.dbPrincipals.findById(id) : null;
  const password = stringOrEmpty(body.db_password ?? body.password);
  const clearPassword = Boolean(body.clear_password);
  const encryptedPassword = password
    ? encryptSecret(password)
    : clearPassword
      ? ""
      : stringOrEmpty(existing?.encrypted_db_password);
  const item = {
    ...(existing ?? {}),
    id: id || stringOrEmpty(body.id) || makeControlPlaneId("principal"),
    workspace_id: workspaceId,
    data_source_id: stringOrEmpty(body.data_source_id) || existing?.data_source_id || "",
    user_id: stringOrEmpty(body.user_id),
    group_id: stringOrEmpty(body.group_id),
    db_username: stringOrEmpty(body.db_username) || existing?.db_username || "",
    encrypted_db_password: encryptedPassword,
    database_name: stringOrEmpty(body.database_name ?? body.database),
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    metadata: existing?.metadata ?? {}
  };
  if (!item.user_id && !item.group_id) throw new Error("请选择用户或用户组");
  if (!item.db_username) throw new Error("数据库账号不能为空");
  await repositories.dbPrincipals.upsert(item);
  return redactDbPrincipal(item);
}

async function upsertPermissionGrant({ workspaceId, id = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = id ? await repositories.permissionGrants.findById(id) : null;
  const item = {
    ...(existing ?? {}),
    id: id || stringOrEmpty(body.id) || makeControlPlaneId("grant"),
    workspace_id: workspaceId,
    subject_type: normalizeSubjectType(body.subject_type || existing?.subject_type),
    subject_id: stringOrEmpty(body.subject_id ?? body.user_id) || existing?.subject_id || "",
    data_source_id: stringOrEmpty(body.data_source_id) || existing?.data_source_id || "",
    database_name: stringOrEmpty(body.database_name ?? body.schema_name) || existing?.database_name || "*",
    table_name: stringOrEmpty(body.table_name),
    column_name: stringOrEmpty(body.column_name),
    action: stringOrEmpty(body.action) || existing?.action || "select",
    effect: normalizeGrantEffect(body.effect || existing?.effect),
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: existing?.created_at ?? now,
    updated_at: now
  };
  if (!item.subject_id) throw new Error("授权主体不能为空");
  await repositories.permissionGrants.upsert(item);
  return item;
}

async function permissionRequestPayload({ workspaceId = "", limit = 200, status = "" } = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const workspace = stringOrEmpty(workspaceId);
  const normalizedStatus = stringOrEmpty(status).toLowerCase();
  const items = filterWorkspaceItems(await repositories.permissionRequests.list({ limit: normalizedLimit }), workspace)
    .filter((item) => (normalizedStatus ? stringOrEmpty(item.status).toLowerCase() === normalizedStatus : true))
    .map(decoratePermissionRequest);
  return {
    generated_at: new Date().toISOString(),
    provider: repositories.provider,
    workspace_id: workspace,
    counts: summarizePermissionRequests(items),
    items
  };
}

async function createPermissionRequest({ workspaceId, user, body = {} } = {}) {
  const now = new Date().toISOString();
  const requested = normalizePermissionRequestPayload(body.permission_request ?? body);
  if (!requested.databases.length && !requested.tables.length && !requested.columns.length) {
    throw new Error("权限申请缺少库、表或字段信息");
  }
  const item = {
    id: makeControlPlaneId("preq"),
    workspace_id: workspaceId,
    user_id: stringOrEmpty(user?.id),
    user_email: stringOrEmpty(user?.email),
    subject_type: normalizeSubjectType(body.subject_type || "user"),
    subject_id: stringOrEmpty(body.subject_id) || stringOrEmpty(user?.id),
    status: "pending",
    assignee_user_id: stringOrEmpty(body.assignee_user_id),
    priority: normalizePermissionPriority(body.priority),
    due_at: normalizePermissionDueAt(body.due_at, now),
    reason: stringOrEmpty(body.reason),
    question: stringOrEmpty(body.question),
    audit_id: stringOrEmpty(body.audit_id),
    conversation_id: stringOrEmpty(body.conversation_id),
    message_id: stringOrEmpty(body.message_id),
    databases: requested.databases,
    tables: requested.tables,
    columns: requested.columns,
    created_at: now,
    updated_at: now,
    reviewer: "",
    review_comment: "",
    reviewed_at: null,
    grant_ids: []
  };
  await repositories.permissionRequests.upsert(item);
  return decoratePermissionRequest(item);
}

async function reviewPermissionRequest({ workspaceId, id, reviewer, body = {} } = {}) {
  const request = await repositories.permissionRequests.findById(id);
  if (!request || stringOrEmpty(request.workspace_id ?? request.org_id) !== workspaceId) throw new Error("权限申请不存在");
  const decision = stringOrEmpty(body.status ?? body.decision).toLowerCase();
  if (!["approved", "rejected"].includes(decision)) throw new Error("审批状态必须是 approved 或 rejected");
  const now = new Date().toISOString();
  const grantIds =
    decision === "approved"
      ? await createPermissionGrantsForRequest({
          workspaceId,
          request,
          subject_type: body.subject_type,
          subject_id: body.subject_id,
          data_source_id: body.data_source_id
        })
      : [];
  const item = {
    ...request,
    status: decision,
    reviewer: stringOrEmpty(reviewer?.email ?? reviewer?.id),
    review_comment: stringOrEmpty(body.comment ?? body.review_comment),
    reviewed_at: now,
    updated_at: now,
    grant_ids: grantIds.length ? grantIds : request.grant_ids ?? []
  };
  await repositories.permissionRequests.removeById(item.id).catch(() => null);
  await repositories.permissionRequests.upsert(item);
  return decoratePermissionRequest(item);
}

async function updatePermissionRequestAssignment({ workspaceId, id, body = {} } = {}) {
  const request = await repositories.permissionRequests.findById(id);
  if (!request || stringOrEmpty(request.workspace_id ?? request.org_id) !== workspaceId) throw new Error("权限申请不存在");
  if (stringOrEmpty(request.status) !== "pending") throw new Error("只能分派待审批申请");
  const item = {
    ...request,
    assignee_user_id: stringOrEmpty(body.assignee_user_id),
    priority: normalizePermissionPriority(body.priority || request.priority),
    due_at: normalizePermissionDueAt(body.due_at, request.due_at || new Date().toISOString()),
    updated_at: new Date().toISOString()
  };
  await repositories.permissionRequests.removeById(item.id).catch(() => null);
  await repositories.permissionRequests.upsert(item);
  return decoratePermissionRequest(item);
}

async function createPermissionGrantsForRequest({ workspaceId, request, subject_type, subject_id, data_source_id } = {}) {
  const subjectType = normalizeSubjectType(subject_type || request.subject_type || "user");
  const subjectId = stringOrEmpty(subject_id) || stringOrEmpty(request.subject_id) || stringOrEmpty(request.user_id);
  if (!subjectId) throw new Error("权限申请缺少授权主体");
  const dataSourceId = stringOrEmpty(data_source_id) || "";
  const grantInputs = permissionRequestGrantInputs(request);
  const grants = [];
  for (const input of grantInputs) {
    grants.push(
      await upsertPermissionGrant({
        workspaceId,
        body: {
          subject_type: subjectType,
          subject_id: subjectId,
          data_source_id: dataSourceId,
          database_name: input.database_name,
          table_name: input.table_name,
          column_name: input.column_name,
          action: "select",
          effect: "allow",
          status: "active"
        }
      })
    );
  }
  return grants.map((grant) => grant.id).filter(Boolean);
}

async function upsertPermissionTemplate({ workspaceId, id = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = id ? await repositories.permissionTemplates.findById(id) : null;
  const resources = normalizePermissionRequestPayload(body.permission_request ?? body);
  const item = {
    ...(existing ?? {}),
    id: id || stringOrEmpty(body.id) || makeControlPlaneId("ptpl"),
    workspace_id: workspaceId,
    name: stringOrEmpty(body.name) || existing?.name || "",
    description: stringOrEmpty(body.description),
    data_source_id: stringOrEmpty(body.data_source_id) || existing?.data_source_id || "",
    databases: resources.databases,
    tables: resources.tables,
    columns: resources.columns,
    action: stringOrEmpty(body.action) || existing?.action || "select",
    effect: normalizeGrantEffect(body.effect || existing?.effect),
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: existing?.created_at ?? now,
    updated_at: now
  };
  if (!item.name) throw new Error("模板名称不能为空");
  if (!item.databases.length && !item.tables.length && !item.columns.length) throw new Error("模板缺少库、表或字段范围");
  await repositories.permissionTemplates.upsert(item);
  return item;
}

async function applyPermissionTemplateToGroup({ workspaceId, templateId, groupId, dataSourceId = "" } = {}) {
  const template = await repositories.permissionTemplates.findById(templateId);
  if (!template || stringOrEmpty(template.workspace_id ?? template.org_id) !== workspaceId) throw new Error("权限模板不存在");
  const group = await repositories.groups.findById(groupId);
  if (!group || stringOrEmpty(group.workspace_id ?? group.org_id) !== workspaceId) throw new Error("用户组不存在");
  const grantIds = await createPermissionGrantsForRequest({
    workspaceId,
    request: template,
    subject_type: "group",
    subject_id: group.id,
    data_source_id: dataSourceId || template.data_source_id
  });
  return {
    template_id: template.id,
    group_id: group.id,
    grant_ids: grantIds
  };
}

function permissionRequestGrantInputs(request = {}) {
  const inputs = [];
  const seen = new Set();
  const tablesWithColumnGrants = new Set();
  function add(databaseName, tableName = "", columnName = "") {
    const database = stringOrEmpty(databaseName);
    if (!database) return;
    const table = stringOrEmpty(tableName);
    const column = stringOrEmpty(columnName);
    const key = `${database}.${table}.${column}`;
    if (seen.has(key)) return;
    seen.add(key);
    inputs.push({ database_name: database, table_name: table, column_name: column });
  }
  for (const columnRef of request.columns ?? []) {
    const parts = splitPermissionResource(columnRef);
    if (parts.database && parts.table) tablesWithColumnGrants.add(`${parts.database}.${parts.table}`);
    add(parts.database, parts.table, parts.column);
  }
  for (const tableRef of request.tables ?? []) {
    const parts = splitPermissionResource(tableRef);
    if (tablesWithColumnGrants.has(`${parts.database}.${parts.table}`)) continue;
    add(parts.database, parts.table);
  }
  if (!inputs.length) {
    for (const database of request.databases ?? []) add(database);
  }
  return inputs;
}

function splitPermissionResource(value) {
  const parts = stringOrEmpty(value)
    .split(".")
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    database: parts[0] ?? "",
    table: parts[1] ?? "",
    column: parts.slice(2).join(".")
  };
}

function normalizePermissionRequestPayload(value = {}) {
  return {
    databases: uniqueSortedStrings(value.databases),
    tables: uniqueSortedStrings(value.tables),
    columns: uniqueSortedStrings(value.columns)
  };
}

function uniqueSortedStrings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(stringOrEmpty).filter(Boolean))].sort();
}

function summarizePermissionRequests(items = []) {
  return {
    total: items.length,
    pending: items.filter((item) => stringOrEmpty(item.status) === "pending").length,
    approved: items.filter((item) => stringOrEmpty(item.status) === "approved").length,
    rejected: items.filter((item) => stringOrEmpty(item.status) === "rejected").length,
    assigned: items.filter((item) => stringOrEmpty(item.assignee_user_id)).length,
    unassigned: items.filter((item) => stringOrEmpty(item.status) === "pending" && !stringOrEmpty(item.assignee_user_id)).length,
    overdue: items.filter((item) => item.overdue === true).length,
    urgent: items.filter((item) => stringOrEmpty(item.priority) === "urgent").length
  };
}

function decoratePermissionRequest(item = {}) {
  const overdue = permissionRequestOverdue(item);
  return {
    ...item,
    priority: normalizePermissionPriority(item.priority),
    due_at: stringOrEmpty(item.due_at),
    assignee_user_id: stringOrEmpty(item.assignee_user_id),
    overdue,
    escalation_level: overdue ? "overdue" : stringOrEmpty(item.priority) === "urgent" ? "urgent" : ""
  };
}

function permissionRequestOverdue(item = {}) {
  if (stringOrEmpty(item.status) !== "pending") return false;
  const dueTime = Date.parse(stringOrEmpty(item.due_at));
  return Number.isFinite(dueTime) && dueTime < Date.now();
}

function normalizePermissionPriority(value) {
  const priority = stringOrEmpty(value).toLowerCase();
  return ["low", "normal", "high", "urgent"].includes(priority) ? priority : "normal";
}

function normalizePermissionDueAt(value, fallbackStart = new Date().toISOString()) {
  const text = stringOrEmpty(value);
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  const start = Date.parse(fallbackStart);
  const base = Number.isFinite(start) ? start : Date.now();
  return new Date(base + 48 * 60 * 60 * 1000).toISOString();
}

async function upsertGroup({ workspaceId, id = "", body = {} } = {}) {
  const now = new Date().toISOString();
  const existing = id ? await repositories.groups.findById(id) : null;
  const item = {
    ...(existing ?? {}),
    id: id || stringOrEmpty(body.id) || makeControlPlaneId("group"),
    workspace_id: workspaceId,
    name: stringOrEmpty(body.name) || existing?.name || "",
    description: stringOrEmpty(body.description),
    status: normalizeControlPlaneStatus(body.status, existing?.status),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    metadata: existing?.metadata ?? {}
  };
  if (!item.name) throw new Error("用户组名称不能为空");
  await repositories.groups.upsert(item);
  return item;
}

async function addGroupMember({ workspaceId, groupId, userId } = {}) {
  const normalizedGroupId = stringOrEmpty(groupId);
  const normalizedUserId = stringOrEmpty(userId);
  if (!normalizedGroupId || !normalizedUserId) throw new Error("请选择用户组和用户");
  const group = await repositories.groups.findById(normalizedGroupId);
  if (!group || stringOrEmpty(group.workspace_id ?? group.org_id) !== workspaceId) throw new Error("用户组不存在");
  const item = {
    id: `gm_${normalizedGroupId}_${normalizedUserId}`,
    workspace_id: workspaceId,
    group_id: normalizedGroupId,
    user_id: normalizedUserId,
    created_at: new Date().toISOString()
  };
  await repositories.groupMembers.upsert(item);
  return item;
}

async function removeGroup({ workspaceId, groupId } = {}) {
  const normalizedGroupId = stringOrEmpty(groupId);
  const existing = await repositories.groups.findById(normalizedGroupId);
  if (!existing || stringOrEmpty(existing.workspace_id ?? existing.org_id) !== workspaceId) return { ok: true, removed: 0, items: [] };
  const removedGroups = await repositories.groups.removeById(normalizedGroupId);
  await repositories.groupMembers.removeWhere(
    (item) => stringOrEmpty(item.workspace_id ?? item.org_id) === workspaceId && stringOrEmpty(item.group_id) === normalizedGroupId
  );
  return { ok: true, removed: removedGroups.removed, items: removedGroups.items };
}

async function removeGroupMember({ workspaceId, groupId, userId } = {}) {
  const normalizedGroupId = stringOrEmpty(groupId);
  const normalizedUserId = stringOrEmpty(userId);
  const result = await repositories.groupMembers.removeWhere(
    (item) =>
      stringOrEmpty(item.workspace_id ?? item.org_id) === workspaceId &&
      stringOrEmpty(item.group_id) === normalizedGroupId &&
      stringOrEmpty(item.user_id) === normalizedUserId
  );
  return { ok: true, removed: result.removed, items: result.items };
}

async function removeControlPlaneItem(repository, id) {
  const result = await repository.removeById(id);
  return { ok: true, removed: result.removed, items: result.items };
}

function makeControlPlaneId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function normalizeControlPlaneStatus(value, fallback = "active") {
  const status = stringOrEmpty(value || fallback || "active").toLowerCase();
  return ["active", "disabled", "archived"].includes(status) ? status : "active";
}

function normalizeSubjectType(value) {
  const subjectType = stringOrEmpty(value).toLowerCase();
  return subjectType === "group" ? "group" : "user";
}

function normalizeGrantEffect(value) {
  const effect = stringOrEmpty(value).toLowerCase();
  return effect === "deny" ? "deny" : "allow";
}

export async function observabilityPayload({ limit = 200 } = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const items = await listAudits(normalizedLimit);
  const feedbackItems = await feedbackRepository.list({ limit: normalizedLimit });
  const learningItems = await learningRepository.list({ limit: normalizedLimit });
  const reflectionItems = await reflectionQueueRepository.list({ limit: normalizedLimit });
  const memory = await memoryStore.stats().catch((error) => ({
    error: error instanceof Error ? error.message : String(error)
  }));
  const usage = await usagePayload({ limit: normalizedLimit });
  return {
    generated_at: new Date().toISOString(),
    observability: observability.status(),
    window: {
      source: repositories.provider === "mysql" ? "audit_mysql" : "audit_jsonl",
      limit: normalizedLimit,
      observed_events: items.length
    },
    feedback: summarizeFeedbackItems(feedbackItems, learningItems, reflectionItems),
    memory,
    usage: usage.summary,
    ...summarizeAuditItems(items)
  };
}

export async function usagePayload({ limit = 500, user_id = "", org_id = "", conversation_id = "", run_id = "" } = {}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 500, 1), 5000);
  const items = await usageLedger.list({ limit: normalizedLimit });
  const filteredItems = filterUsageItems(items, {
    user_id: stringOrEmpty(user_id),
    org_id: stringOrEmpty(org_id),
    conversation_id: stringOrEmpty(conversation_id),
    run_id: stringOrEmpty(run_id)
  });
  return {
    generated_at: new Date().toISOString(),
    window: {
      source: repositories.provider === "mysql" ? "usage_mysql" : "usage_jsonl",
      limit: normalizedLimit,
      observed_events: filteredItems.length
    },
    summary: summarizeUsageItems(filteredItems),
    by_user: groupUsageItems(filteredItems, (item) => item.user_id, { limit: 20 }),
    by_model: groupUsageItems(filteredItems, (item) => `${item.provider}/${item.model}`, { limit: 20 }),
    by_feature: groupUsageItems(filteredItems, (item) => item.feature, { limit: 20 }),
    recent: filteredItems.slice(0, 50)
  };
}

function summarizeFeedbackItems(feedbackItems = [], learningItems = [], reflectionItems = []) {
  const reasonCounts = new Map();
  for (const item of feedbackItems) {
    for (const reason of item.reasons ?? []) incrementCount(reasonCounts, reason);
  }
  const up = feedbackItems.filter((item) => item.reaction === "up").length;
  const down = feedbackItems.filter((item) => item.reaction === "down").length;
  return {
    total: feedbackItems.length,
    up,
    down,
    up_rate: rate(up, feedbackItems.length),
    learning_candidates: learningItems.length,
    reflection_items: reflectionItems.length,
    down_reasons: sortedCounts(reasonCounts),
    recent_reflections: reflectionItems.slice(0, 5).map((item) => ({
      id: item.id,
      created_at: item.created_at,
      question: item.question,
      suspected_failure: item.suspected_failure,
      status: item.status
    }))
  };
}

async function healthPayload() {
  let starrocks = "error";
  let detail = "";
  let vectorStore = null;
  try {
    const { rows } = await queryDb("SELECT 1 AS ok", [], "");
    starrocks = "ok";
    detail = JSON.stringify(rows[0] ?? {});
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  try {
    vectorStore = await vectorRag.stats();
  } catch (error) {
    vectorStore = {
      provider: vectorDbConfig().provider,
      error: error instanceof Error ? error.message : String(error)
    };
  }
  const llm = llmConfig();
  const llmCandidates = llmCandidateConfigs();
  const lineage = await warehouseLineage.stats();
  const memory = await memoryStore.stats().catch((error) => ({ error: error instanceof Error ? error.message : String(error) }));
  return {
    api: "ok",
    starrocks,
    detail,
    catalog_tables: catalog.tables.length,
    warehouse_lineage: lineage,
    vector_store: vectorStore,
    memory_store: memory,
    observability: observability.status(),
    llm: llm.apiKey ? "configured" : "missing_key",
    llm_model: llm.model,
    llm_fallback_models: llmCandidates.slice(1).map((candidate) => candidate.model),
    llm_base_url: llm.baseUrl
  };
}

app.get("/api/health", async (_req, res) => {
  res.json(await healthPayload());
});

app.get("/api/lineage/stats", requireAuth("can_view_trace"), async (_req, res) => {
  res.json(await warehouseLineage.stats());
});

app.get("/api/lineage/tables", requireAuth("can_view_trace"), async (req, res) => {
  const tables = String(req.query.tables ?? req.query.table ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
  res.json(await warehouseLineage.lookupTables(tables));
});

app.get("/api/auth/config", (_req, res) => {
  res.json(authService.publicConfig());
});

app.get("/api/auth/oidc/login", async (req, res) => {
  try {
    const result = await authService.startOidcLogin({
      baseUrl: absoluteBaseUrl(req),
      returnTo: req.query.return_to
    });
    if (!result.ok) {
      res.status(result.status).json({ detail: result.detail });
      return;
    }
    res.redirect(result.url);
  } catch (error) {
    res.status(500).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/auth/oidc/callback", async (req, res) => {
  try {
    if (req.query.error) {
      res.redirect(`/?auth_error=${encodeURIComponent(String(req.query.error_description ?? req.query.error))}`);
      return;
    }
    const result = await authService.completeOidcLogin({
      baseUrl: absoluteBaseUrl(req),
      code: req.query.code,
      state: req.query.state
    });
    if (!result.ok) {
      res.redirect(`/?auth_error=${encodeURIComponent(result.detail)}`);
      return;
    }
    res.setHeader("Set-Cookie", sessionCookie(result.token, { secure: process.env.NODE_ENV === "production" }));
    res.redirect(result.return_to || "/");
  } catch (error) {
    res.redirect(`/?auth_error=${encodeURIComponent(error instanceof Error ? error.message : String(error))}`);
  }
});

app.get("/api/auth/session", (req, res) => {
  res.json({ authenticated: Boolean(req.auth), session: req.auth });
});

app.post("/api/auth/login", async (req, res) => {
  const result = await authService.login(req.body ?? {});
  if (!result.ok) {
    res.status(result.status).json({ detail: result.detail });
    return;
  }
  res.setHeader("Set-Cookie", sessionCookie(result.token, { secure: process.env.NODE_ENV === "production" }));
  res.json({ authenticated: true, session: result.session });
});

app.post("/api/auth/logout", async (req, res) => {
  await authService.logout(parseAuthCookie(req.headers.cookie));
  res.setHeader("Set-Cookie", clearSessionCookie());
  res.json({ ok: true });
});

app.get("/api/conversations", requireAuth("can_query"), async (req, res) => {
  res.json(
    await conversationHistoryPayload({
      workspaceId: req.auth.workspace.id,
      userId: req.auth.user.id,
      limit: req.query.limit
    })
  );
});

app.get("/api/conversations/:id", requireAuth("can_query"), async (req, res) => {
  const conversation = await getConversationPayload({
    workspaceId: req.auth.workspace.id,
    userId: req.auth.user.id,
    conversationId: req.params.id
  });
  if (!conversation) {
    res.status(404).json({ detail: "conversation not found" });
    return;
  }
  res.json({ conversation });
});

app.put("/api/conversations/:id", requireAuth("can_query"), async (req, res) => {
  try {
    const conversation = await saveConversationSnapshot({
      workspaceId: req.auth.workspace.id,
      userId: req.auth.user.id,
      conversationId: req.params.id,
      body: req.body ?? {}
    });
    res.json({ conversation });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/conversations", requireAuth("can_query"), async (req, res) => {
  try {
    const conversationId = stringOrEmpty(req.body?.id) || makeControlPlaneId("conv");
    const conversation = await saveConversationSnapshot({
      workspaceId: req.auth.workspace.id,
      userId: req.auth.user.id,
      conversationId,
      body: { ...req.body, id: conversationId }
    });
    res.status(201).json({ conversation });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/conversations/:id", requireAuth("can_query"), async (req, res) => {
  res.json({
    ok: true,
    ...(await archiveConversation({
      workspaceId: req.auth.workspace.id,
      userId: req.auth.user.id,
      conversationId: req.params.id
    }))
  });
});

app.get("/api/admin/members", requireAuth("can_manage_members"), async (req, res) => {
  res.json(await authService.listMembers(req.auth.workspace.id));
});

app.get("/api/admin/audit-review", requireAuth("can_view_audit"), async (req, res) => {
  res.json(
    await adminAuditReviewPayload({
      workspaceId: req.auth.workspace.id,
      userId: req.auth.user.id,
      limit: req.query.limit,
      canViewTrace: hasPermission(req.auth, "can_view_trace"),
      canViewUsage: hasPermission(req.auth, "can_view_usage"),
      canManageEval: hasPermission(req.auth, "can_manage_eval")
    })
  );
});

app.get("/api/admin/agent-runs/:id", requireAuth("can_view_trace"), async (req, res) => {
  const payload = await agentRunDetailPayload({
    workspaceId: req.auth.workspace.id,
    runId: req.params.id
  });
  if (!payload) {
    res.status(404).json({ detail: "agent run not found" });
    return;
  }
  res.json(payload);
});

app.get("/api/admin/agent-runs/:id/export", requireAuth("can_view_trace"), async (req, res) => {
  const payload = await agentRunDetailPayload({
    workspaceId: req.auth.workspace.id,
    runId: req.params.id
  });
  if (!payload) {
    res.status(404).json({ detail: "agent run not found" });
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="agent-run-${encodeURIComponent(req.params.id)}.json"`);
  res.json(payload);
});

app.get("/api/admin/control-plane", requireAuth("can_manage_data_source"), async (req, res) => {
  res.json(await controlPlanePayload({ workspaceId: req.auth.workspace.id }));
});

app.post("/api/admin/data-sources", requireAuth("can_manage_data_source"), async (req, res) => {
  try {
    const item = await upsertDataSource({ workspaceId: req.auth.workspace.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/data-sources/:id", requireAuth("can_manage_data_source"), async (req, res) => {
  try {
    const item = await upsertDataSource({ workspaceId: req.auth.workspace.id, id: req.params.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/data-sources/:id", requireAuth("can_manage_data_source"), async (req, res) => {
  res.json({
    ...(await removeControlPlaneItem(repositories.dataSources, req.params.id)),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/admin/groups", requireAuth("can_manage_groups"), async (req, res) => {
  try {
    const item = await upsertGroup({ workspaceId: req.auth.workspace.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/groups/:id", requireAuth("can_manage_groups"), async (req, res) => {
  try {
    const item = await upsertGroup({ workspaceId: req.auth.workspace.id, id: req.params.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/groups/:id", requireAuth("can_manage_groups"), async (req, res) => {
  res.json({
    ...(await removeGroup({ workspaceId: req.auth.workspace.id, groupId: req.params.id })),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/admin/groups/:id/members", requireAuth("can_manage_groups"), async (req, res) => {
  try {
    const item = await addGroupMember({
      workspaceId: req.auth.workspace.id,
      groupId: req.params.id,
      userId: req.body?.user_id
    });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/groups/:id/members/:userId", requireAuth("can_manage_groups"), async (req, res) => {
  res.json({
    ...(await removeGroupMember({ workspaceId: req.auth.workspace.id, groupId: req.params.id, userId: req.params.userId })),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/admin/db-principals", requireAuth("can_manage_db_principals"), async (req, res) => {
  try {
    const item = await upsertDbPrincipal({ workspaceId: req.auth.workspace.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/db-principals/:id", requireAuth("can_manage_db_principals"), async (req, res) => {
  try {
    const item = await upsertDbPrincipal({ workspaceId: req.auth.workspace.id, id: req.params.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/db-principals/:id", requireAuth("can_manage_db_principals"), async (req, res) => {
  res.json({
    ...(await removeControlPlaneItem(repositories.dbPrincipals, req.params.id)),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/admin/permission-grants", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await upsertPermissionGrant({ workspaceId: req.auth.workspace.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/permission-grants/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await upsertPermissionGrant({ workspaceId: req.auth.workspace.id, id: req.params.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/permission-grants/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  res.json({
    ...(await removeControlPlaneItem(repositories.permissionGrants, req.params.id)),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/admin/permission-templates", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await upsertPermissionTemplate({ workspaceId: req.auth.workspace.id, body: req.body ?? {} });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/permission-templates/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await upsertPermissionTemplate({
      workspaceId: req.auth.workspace.id,
      id: req.params.id,
      body: req.body ?? {}
    });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/permission-templates/:id/apply", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await applyPermissionTemplateToGroup({
      workspaceId: req.auth.workspace.id,
      templateId: req.params.id,
      groupId: req.body?.group_id,
      dataSourceId: req.body?.data_source_id
    });
    res.json({ item, control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id }) });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/permission-templates/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  res.json({
    ...(await removeControlPlaneItem(repositories.permissionTemplates, req.params.id)),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.post("/api/permission-requests", requireAuth("can_query"), async (req, res) => {
  try {
    const item = await createPermissionRequest({
      workspaceId: req.auth.workspace.id,
      user: req.auth.user,
      body: req.body ?? {}
    });
    res.status(201).json({ item });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/admin/permission-requests", requireAuth("can_manage_permission_grants"), async (req, res) => {
  res.json(
    await permissionRequestPayload({
      workspaceId: req.auth.workspace.id,
      limit: req.query.limit,
      status: req.query.status
    })
  );
});

app.patch("/api/admin/permission-requests/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await reviewPermissionRequest({
      workspaceId: req.auth.workspace.id,
      id: req.params.id,
      reviewer: req.auth.user,
      body: req.body ?? {}
    });
    res.json({
      item,
      permission_requests: await permissionRequestPayload({ workspaceId: req.auth.workspace.id }),
      control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
    });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/admin/permission-requests/:id/assignment", requireAuth("can_manage_permission_grants"), async (req, res) => {
  try {
    const item = await updatePermissionRequestAssignment({
      workspaceId: req.auth.workspace.id,
      id: req.params.id,
      body: req.body ?? {}
    });
    res.json({
      item,
      permission_requests: await permissionRequestPayload({ workspaceId: req.auth.workspace.id }),
      control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
    });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.delete("/api/admin/permission-requests/:id", requireAuth("can_manage_permission_grants"), async (req, res) => {
  res.json({
    ...(await removeControlPlaneItem(repositories.permissionRequests, req.params.id)),
    permission_requests: await permissionRequestPayload({ workspaceId: req.auth.workspace.id }),
    control_plane: await controlPlanePayload({ workspaceId: req.auth.workspace.id })
  });
});

app.patch("/api/admin/members/:membershipId", requireAuth("can_manage_members"), async (req, res) => {
  const result = await authService.updateMember({
    workspaceId: req.auth.workspace.id,
    membershipId: req.params.membershipId,
    role: req.body?.role,
    status: req.body?.status
  });
  res.status(result.ok ? 200 : result.status).json(result.ok ? { member: result.member } : { detail: result.detail });
});

app.post("/api/catalog/refresh", requireAuth("can_manage_data_source"), async (_req, res) => {
  const loaded = await loadCatalog(true);
  res.json({ tables: loaded.tables.length });
});

app.get("/api/catalog", requireAuth("can_query"), async (_req, res) => {
  res.json(catalog);
});

app.get("/api/rag/stats", requireAuth("can_view_trace"), async (_req, res) => {
  res.json(await vectorRag.stats());
});

app.get("/api/rag/search", requireAuth("can_view_trace"), async (req, res) => {
  const question = String(req.query.q ?? req.query.question ?? "").trim();
  if (!question) {
    res.status(400).json({ detail: "q is required" });
    return;
  }
  const filter = {};
  for (const key of ["kind", "schema_name", "table_name", "column_name", "semantic_role"]) {
    if (req.query[key]) filter[key] = String(req.query[key]);
  }
  const topK = Math.min(Math.max(Number(req.query.top_k ?? req.query.limit ?? 12) || 12, 1), 50);
  res.json({ items: await vectorRag.search(question, { topK, filter }) });
});

app.get("/api/rag/points", requireAuth("can_view_trace"), async (req, res) => {
  const filter = {};
  for (const key of ["kind", "schema_name", "table_name", "column_name", "semantic_role"]) {
    if (req.query[key]) filter[key] = String(req.query[key]);
  }
  const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
  const offset = req.query.offset ? String(req.query.offset) : null;
  res.json(await vectorRag.listPoints({ limit, offset, filter }));
});

app.post("/api/rag/refresh", requireAuth("can_manage_data_source"), async (req, res) => {
  res.json(await vectorRag.refresh({ force: Boolean(req.body?.force) }));
});

app.get("/api/audits", requireAuth("can_view_audit"), async (req, res) => {
  res.json({ items: await listAudits(Number(req.query.limit ?? 30)) });
});

app.get("/api/observability", requireAuth("can_view_audit"), async (req, res) => {
  res.json(await observabilityPayload({ limit: req.query.limit }));
});

app.get("/api/usage", requireAuth(), async (req, res) => {
  const canViewWorkspaceUsage = hasPermission(req.auth, "can_view_usage");
  res.json(
    await usagePayload({
      limit: req.query.limit,
      user_id: canViewWorkspaceUsage ? req.query.user_id : req.auth.user.id,
      org_id: req.auth.workspace.id,
      conversation_id: req.query.conversation_id,
      run_id: req.query.run_id
    })
  );
});

app.post("/api/feedback", requireAuth("can_query"), async (req, res) => {
  const response = await recordFeedback(authenticatedBody(req));
  res.status(response.status).json(response.body);
});

app.delete("/api/feedback", requireAuth("can_query"), async (req, res) => {
  const response = await cancelFeedback(authenticatedBody(req));
  res.status(response.status).json(response.body);
});

app.get("/api/feedback", requireAuth("can_manage_eval"), async (req, res) => {
  const limit = req.query.limit ?? 100;
  res.json({
    feedback: await feedbackRepository.list({ limit }),
    learning_candidates: await learningRepository.list({ limit }),
    reflection_queue: await reflectionQueueRepository.list({ limit })
  });
});

export async function memoryPayload({ limit = 100, status = "", workspace_id = "" } = {}) {
  const workspaceId = stringOrEmpty(workspace_id);
  return {
    generated_at: new Date().toISOString(),
    stats: await memoryStore.stats({ workspaceId }),
    verified_queries: await memoryStore.listVerifiedQueries({
      workspaceId,
      status: stringOrEmpty(status),
      limit
    })
  };
}

export async function agentMemoryPayload({
  limit = 100,
  status = "",
  memory_type = "",
  namespace_type = "",
  namespace_id = "",
  workspace_id = ""
} = {}) {
  const workspaceId = stringOrEmpty(workspace_id);
  return {
    generated_at: new Date().toISOString(),
    stats: await memoryStore.stats({ workspaceId }),
    items: await memoryStore.listAgentMemoryItems({
      workspaceId,
      status: stringOrEmpty(status),
      memoryType: stringOrEmpty(memory_type),
      namespaceType: stringOrEmpty(namespace_type),
      namespaceId: stringOrEmpty(namespace_id),
      limit
    })
  };
}

export async function saveAgentMemoryItem(item = {}, { workspace_id = "", user_id = "", thread_id = "" } = {}) {
  return memoryStore.saveAgentMemoryItem(item, {
    workspaceId: stringOrEmpty(workspace_id),
    userId: stringOrEmpty(user_id),
    threadId: stringOrEmpty(thread_id)
  });
}

export async function updateMemoryItemStatus(id, { status, reviewer = "", comment = "", evaluation = {} } = {}) {
  const evaluationPatch = evaluation && typeof evaluation === "object" ? { ...evaluation } : {};
  if (status === "approved") {
    evaluationPatch.catalog_fingerprint = evaluationPatch.catalog_fingerprint || fingerprintCatalog(catalog);
    evaluationPatch.risk_level = evaluationPatch.risk_level || "high";
  }
  const item = await memoryStore.updateStatus(id, { status, reviewer, comment, evaluation: evaluationPatch });
  await vectorRag.refresh({ force: true }).catch(() => null);
  return item;
}

export async function updateAgentMemoryItemStatus(id, { status, reviewer = "", comment = "", patch = {} } = {}) {
  return memoryStore.updateAgentMemoryStatus(id, { status, reviewer, comment, patch });
}

app.get("/api/memory/verified-queries", requireAuth("can_manage_eval"), async (req, res) => {
  res.json(
    await memoryPayload({
      limit: req.query.limit,
      status: req.query.status,
      workspace_id: req.auth.workspace.id
    })
  );
});

app.patch("/api/memory/verified-queries/:id", requireAuth("can_manage_eval"), async (req, res) => {
  try {
    const item = await updateMemoryItemStatus(req.params.id, {
      status: req.body?.status,
      reviewer: req.auth.user.email,
      comment: req.body?.comment,
      evaluation: req.body?.evaluation
    });
    res.json({ item });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/memory/items", requireAuth("can_manage_eval"), async (req, res) => {
  res.json(
    await agentMemoryPayload({
      limit: req.query.limit,
      status: req.query.status,
      memory_type: req.query.memory_type,
      namespace_type: req.query.namespace_type,
      namespace_id: req.query.namespace_id,
      workspace_id: req.auth.workspace.id
    })
  );
});

app.post("/api/memory/items", requireAuth("can_manage_eval"), async (req, res) => {
  try {
    const item = await saveAgentMemoryItem(req.body ?? {}, {
      workspace_id: req.auth.workspace.id,
      user_id: req.body?.user_id ?? req.auth.user.id,
      thread_id: req.body?.thread_id
    });
    res.status(201).json({ item });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/memory/candidates/extract", requireAuth("can_manage_eval"), async (req, res) => {
  try {
    const preview = await extractAndPreviewAgentMemoryCandidates({
      text: req.body?.text ?? req.body?.question ?? req.body?.comment ?? "",
      body: {
        ...req.body,
        workspace_id: req.auth.workspace.id,
        user_id: req.body?.user_id ?? req.auth.user.id,
        thread_id: req.body?.thread_id
      },
      runtimeContext: authRuntimeContext(req),
      memoryStore
    });
    res.json(preview);
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/memory/items/:id", requireAuth("can_manage_eval"), async (req, res) => {
  try {
    const item = await updateAgentMemoryItemStatus(req.params.id, {
      status: req.body?.status,
      reviewer: req.auth.user.email,
      comment: req.body?.comment,
      patch: req.body?.patch
    });
    res.json({ item });
  } catch (error) {
    res.status(400).json({ detail: error instanceof Error ? error.message : String(error) });
  }
});

function buildUsageContext(body = {}, runtimeContext = {}) {
  const existing = runtimeContext.usageContext;
  if (existing?.calls) return existing;
  return {
    user_id: stringOrEmpty(body.user_id ?? body.userId ?? runtimeContext.user_id ?? runtimeContext.userId) || "anonymous",
    org_id: stringOrEmpty(body.org_id ?? body.orgId ?? runtimeContext.org_id ?? runtimeContext.orgId),
    conversation_id: stringOrEmpty(
      body.conversation_id ?? body.conversationId ?? runtimeContext.conversation_id ?? runtimeContext.conversationId
    ),
    message_id: stringOrEmpty(body.message_id ?? body.messageId ?? runtimeContext.message_id ?? runtimeContext.messageId),
    run_id: stringOrEmpty(body.run_id ?? body.runId ?? runtimeContext.run_id ?? runtimeContext.runId),
    trace: runtimeContext.trace,
    calls: []
  };
}

app.get("/api/agent/traces", requireAuth("can_view_trace"), async (req, res) => {
  res.json({ items: await agentTraceStore.list({ limit: req.query.limit ?? 100, runId: req.query.run_id }) });
});

app.get("/api/agent/runs", requireAuth("can_view_trace"), async (req, res) => {
  const runs = await agentTraceStore.listRuns({ limit: req.query.limit ?? 30, runId: req.query.run_id });
  res.json({ items: runs.map(withObservabilityLinks) });
});

app.get("/api/agent/failures", requireAuth("can_view_trace"), async (req, res) => {
  const failures = await agentTraceStore.listFailures({ limit: req.query.limit ?? 30 });
  res.json({ items: failures.map(withObservabilityLinks) });
});

app.get("/api/agent/graphs/nl2sql", requireAuth("can_view_trace"), async (_req, res) => {
  res.json({
    skill: "nl2sql",
    runtime: "langgraph",
    workflow: NL2SQL_WORKFLOW_STEPS,
    graph: NL2SQL_GRAPH_SPEC,
    checkpoint: langGraphCheckpointManager.status(),
    failure_policy: langGraphFailurePolicy(),
    retry_policy: langGraphRetryPolicy(),
    mermaid: await drawNl2SqlGraphMermaid(),
    generated_at: new Date().toISOString()
  });
});

app.get("/api/agent/checkpoint", requireAuth("can_view_trace"), async (_req, res) => {
  res.json(langGraphCheckpointManager.status());
});

app.post("/api/agent/nl2sql/resume", requireAuth("can_view_trace"), async (req, res) => {
  const action = normalizeHumanReviewAction(req.body ?? {});
  if (!action) {
    res.status(400).json({ detail: "decision must be approve or reject" });
    return;
  }
  if (action === "approve" && !hasPermission(req.auth, "can_execute_sql")) {
    res.status(403).json({ detail: "当前用户没有执行 SQL 权限" });
    return;
  }
  const response = await resumeNl2SqlHumanReview(
    {
      ...authenticatedBody(req),
      decision: action
    },
    authRuntimeContext(req)
  );
  res.status(response.status).json(response.body);
});

app.post("/api/agent/nl2sql/retry", requireAuth("can_view_trace"), async (req, res) => {
  if (!hasPermission(req.auth, "can_execute_sql")) {
    res.status(403).json({ detail: "当前用户没有执行 SQL 权限" });
    return;
  }
  const response = await runNl2SqlRetry(authenticatedBody(req), authRuntimeContext(req));
  res.status(response.status).json(response.body);
});

function withObservabilityLinks(run) {
  const langsmithProjectUrl = langSmithProjectUrl(process.env);
  return {
    ...run,
    langsmith_project_url: langsmithProjectUrl,
    langsmith_trace_url: langSmithTraceUrl(run.langsmith_trace_id, process.env)
  };
}

function langSmithTraceUrl(traceId, env = process.env) {
  const normalizedTraceId = String(traceId ?? "").trim();
  const template = String(env.LANGSMITH_TRACE_URL_TEMPLATE ?? "").trim();
  if (!normalizedTraceId || !template) return null;
  return template
    .replaceAll("{trace_id}", encodeURIComponent(normalizedTraceId))
    .replaceAll("{run_id}", encodeURIComponent(normalizedTraceId))
    .replaceAll("{project}", encodeURIComponent(env.LANGSMITH_PROJECT || env.LANGCHAIN_PROJECT || "run-sql-dev"));
}

function langSmithProjectUrl(env = process.env) {
  const explicit = String(env.LANGSMITH_PROJECT_URL ?? "").trim();
  if (explicit) return explicit;
  const endpoint = String(env.LANGSMITH_ENDPOINT || "https://api.smith.langchain.com").replace(/\/$/, "");
  return endpoint
    .replace("https://api.smith.langchain.com", "https://smith.langchain.com")
    .replace("https://eu.api.smith.langchain.com", "https://eu.smith.langchain.com");
}

export async function handleQuery(body = {}, runtimeContext = {}) {
  const question = String(body.question ?? "").trim();
  if (question.length < 2) return { status: 400, body: { detail: "question 太短" } };
  const usageContext = buildUsageContext(body, runtimeContext);
  return withUsageContext(usageContext, async () => {
    const langGraphThreadId = resolveLangGraphThreadId(body, runtimeContext);
    const memory = await buildMemoryForRequest(question, body, runtimeContext);
    const memoryQuestion = memory.effective_question || question;
    const agentContext = await buildAgentContext({
      question: memoryQuestion,
      body,
      runtimeContext: { ...runtimeContext, thread_id: langGraphThreadId },
      memory,
      memoryStore
    });
    const planningQuestion = agentContext.effective_question || memoryQuestion;
    await emitRuntimeTrace(runtimeContext, {
      type: "memory_resolved",
      phase: "memory",
      status: memory.used_conversation_memory || memory.approved_patterns?.length || memory.verified_queries?.length ? "used" : "skipped",
      original_question: memory.original_question,
      effective_question: memory.effective_question,
      diagnostics: memoryDiagnostics(memory)
    });
    await emitRuntimeTrace(runtimeContext, {
      type: "agent_context_resolved",
      phase: "memory",
      status: agentContext.used_agent_memory ? "used" : "skipped",
      original_question: question,
      effective_question: planningQuestion,
      diagnostics: agentContextDiagnostics(agentContext)
    });
    const plan = await planUserRequest(planningQuestion, { agentContext });
    const langGraphCheckpointer = plan.action === "data_query" ? await langGraphCheckpointManager.getCheckpointer() : null;
    const skillQuestion = plan.action === "data_query" ? planningQuestion : question;
    const tracedToolRouter = runtimeContext.trace ? createTracingToolRouter(toolRouter, runtimeContext.trace) : toolRouter;
    const requestToolRouter = runtimeContext.auth
      ? createAuthorizedToolRouter(tracedToolRouter, {
          session: runtimeContext.auth,
          validateSqlAgainstCatalog,
          catalog
        })
      : tracedToolRouter;
    const registry = createRunSqlSkillRegistry({
      loadCatalog,
      getCatalog: () => catalog,
      toolRouter: requestToolRouter,
      callChatCompletion,
      callChatCompletionStream,
      inferChart,
      recordAudit,
      parseReasonList,
      getLangGraphCheckpointer: async () => langGraphCheckpointer,
      getLangGraphCheckpointStatus: () => langGraphCheckpointManager.status(),
      humanReviewPolicy: langGraphHumanReviewPolicy(),
      failurePolicy: langGraphFailurePolicy(),
      retryPolicy: langGraphRetryPolicy()
    });
    const enrichedMemory = { ...memory, agent_context: agentContext };
    const response = await registry.run(
      { body, question: skillQuestion, originalQuestion: question, plan, memory: enrichedMemory, agentContext },
      { trace: runtimeContext.trace, streamText: runtimeContext.streamText, memory: enrichedMemory, agentContext, langGraphThreadId, runId: runtimeContext.runId }
    );
    const agentMemoryWrite = await writeAgentMemoriesForRun({
      question,
      effectiveQuestion: skillQuestion,
      response: response.body,
      body,
      runtimeContext,
      memoryStore
    }).catch((error) => ({
      attempted: 0,
      saved: [],
      errors: [{ error: error instanceof Error ? error.message : String(error) }]
    }));
    await emitRuntimeTrace(runtimeContext, {
      type: "agent_memory_written",
      phase: "memory",
      status: agentMemoryWrite.errors?.length ? "error" : agentMemoryWrite.saved?.length ? "used" : "skipped",
      diagnostics: agentMemoryWriteDiagnostics(agentMemoryWrite)
    });
    if (response.body?.diagnostics && response.skill) {
      response.body.diagnostics.skill_elapsed_ms = response.skill.elapsed_ms;
      response.body.diagnostics.usage = summarizeUsageItems(usageContext.calls);
      response.body.diagnostics.memory = memoryDiagnostics(memory);
      response.body.diagnostics.agent_context = agentContextDiagnostics(agentContext);
      response.body.diagnostics.agent_memory_writes = agentMemoryWriteDiagnostics(agentMemoryWrite);
    }
    return { status: response.status, body: response.body, skill_result: response.skill_result, skill: response.skill };
  });
}

export async function resumeNl2SqlHumanReview(body = {}, runtimeContext = {}) {
  const threadId = stringOrEmpty(body.thread_id ?? body.langgraph_thread_id ?? body.conversation_id ?? body.conversationId);
  if (!threadId) return { status: 400, body: { detail: "thread_id or conversation_id is required" } };
  const decision = normalizeHumanReviewAction(body);
  if (!decision) return { status: 400, body: { detail: "decision must be approve or reject" } };

  const checkpointer = await langGraphCheckpointManager.getCheckpointer();
  const tracedToolRouter = runtimeContext.trace ? createTracingToolRouter(toolRouter, runtimeContext.trace) : toolRouter;
  const requestToolRouter = runtimeContext.auth
    ? createAuthorizedToolRouter(tracedToolRouter, {
        session: runtimeContext.auth,
        validateSqlAgainstCatalog,
        catalog
      })
    : tracedToolRouter;
  const skill = createRunSqlNl2SqlSkill({
    loadCatalog,
    getCatalog: () => catalog,
    toolRouter: requestToolRouter,
    inferChart,
    recordAudit,
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => langGraphCheckpointManager.status(),
    humanReviewPolicy: langGraphHumanReviewPolicy(),
    failurePolicy: langGraphFailurePolicy(),
    retryPolicy: langGraphRetryPolicy()
  });
  const result = await skill.resumeHumanReview(
    {
      threadId,
      decision,
      reviewer: stringOrEmpty(body.reviewer ?? body.reviewer_email ?? runtimeContext.auth?.user?.email),
      comment: stringOrEmpty(body.comment ?? body.reason)
    },
    runtimeContext
  );
  return { status: result.http_status ?? 200, body: result.response, skill_result: result, skill: { name: "nl2sql" } };
}

export async function runNl2SqlRetry(body = {}, runtimeContext = {}) {
  const threadId = stringOrEmpty(body.thread_id ?? body.langgraph_thread_id ?? body.conversation_id ?? body.conversationId);
  if (!threadId) return { status: 400, body: { detail: "thread_id or conversation_id is required" } };
  const retryBody = {
    ...body,
    question: stringOrEmpty(body.question) || `Retry NL2SQL thread ${threadId}`,
    conversation_id: threadId,
    agent_run_type: "nl2sql_retry"
  };
  const run = await runAgentQuery(retryBody, {
    handleQuery: (_body, retryRuntimeContext = {}) =>
      retryNl2SqlFailure(body, {
        ...retryRuntimeContext,
        ...runtimeContext
      }),
    traceStore: agentTraceStore,
    observability
  });
  const retryRun = {
    id: run.id,
    status: run.status,
    langfuse_trace_id: run.langfuse_trace_id,
    langsmith_trace_id: run.langsmith_trace_id,
    langsmith_trace_url: langSmithTraceUrl(run.langsmith_trace_id, process.env),
    started_at: run.started_at,
    completed_at: run.completed_at,
    elapsed_ms: run.elapsed_ms
  };
  return {
    status: 200,
    body: {
      ...run.response,
      diagnostics: {
        ...(run.response?.diagnostics ?? {}),
        retry_run: retryRun
      }
    },
    run
  };
}

export async function retryNl2SqlFailure(body = {}, runtimeContext = {}) {
  const threadId = stringOrEmpty(body.thread_id ?? body.langgraph_thread_id ?? body.conversation_id ?? body.conversationId);
  if (!threadId) return { status: 400, body: { detail: "thread_id or conversation_id is required" } };

  const checkpointer = await langGraphCheckpointManager.getCheckpointer();
  const tracedToolRouter = runtimeContext.trace ? createTracingToolRouter(toolRouter, runtimeContext.trace) : toolRouter;
  const requestToolRouter = runtimeContext.auth
    ? createAuthorizedToolRouter(tracedToolRouter, {
        session: runtimeContext.auth,
        validateSqlAgainstCatalog,
        catalog
      })
    : tracedToolRouter;
  const skill = createRunSqlNl2SqlSkill({
    loadCatalog,
    getCatalog: () => catalog,
    toolRouter: requestToolRouter,
    inferChart,
    recordAudit,
    getLangGraphCheckpointer: async () => checkpointer,
    getLangGraphCheckpointStatus: () => langGraphCheckpointManager.status(),
    humanReviewPolicy: langGraphHumanReviewPolicy(),
    failurePolicy: langGraphFailurePolicy(),
    retryPolicy: langGraphRetryPolicy()
  });
  const result = await skill.retryFailure({ threadId }, runtimeContext);
  return { status: result.http_status ?? 200, body: result.response, skill_result: result, skill: { name: "nl2sql" } };
}

async function emitRuntimeTrace(runtimeContext, event) {
  try {
    await runtimeContext.trace?.(event);
  } catch {
    // Trace emission must never affect user-facing execution.
  }
}

function normalizeHumanReviewAction(body = {}) {
  const raw = String(body.decision ?? body.action ?? "").trim().toLowerCase();
  if (raw === "approve" || raw === "approved" || raw === "yes") return "approve";
  if (raw === "reject" || raw === "rejected" || raw === "no") return "reject";
  return "";
}

async function buildMemoryForRequest(question, body = {}, runtimeContext = {}) {
  const learningCandidates = await learningRepository.list({ limit: 300 });
  const conversationHistory = body.conversation_history ?? body.conversationHistory ?? [];
  const enableQueryPatternMemory = legacyQueryPatternMemoryEnabled();
  const preliminary = buildRequestMemory({
    question,
    conversationHistory,
    learningCandidates,
    enableQueryPatternMemory
  });
  const workspaceId = stringOrEmpty(body.workspace_id ?? body.workspaceId ?? runtimeContext.workspace_id ?? runtimeContext.org_id) || "run-sql-default";
  const verifiedQueries = verifiedQueryMemoryEnabled()
    ? await memoryStore.searchVerifiedQueries(preliminary.effective_question || question, {
        workspaceId,
        topK: Number(body.memory_top_k ?? 5) || 5,
        catalogFingerprint: fingerprintCatalog(catalog)
      })
    : [];
  if (verifiedQueries.length) {
    await memoryStore.markUsed(verifiedQueries.map((item) => item.id));
  }
  return buildRequestMemory({
    question,
    conversationHistory,
    verifiedQueries,
    learningCandidates,
    enableQueryPatternMemory
  });
}

app.post("/api/query", requireQueryAuth, async (req, res) => {
  const response = await handleQuery(authenticatedBody(req), authRuntimeContext(req));
  res.status(response.status).json(response.body);
});

app.post("/api/agent/query", requireQueryAuth, async (req, res) => {
  const run = await runAgentQuery(authenticatedBody(req), {
    handleQuery: (body, runtimeContext = {}) => handleQuery(body, { ...runtimeContext, ...authRuntimeContext(req) }),
    traceStore: agentTraceStore,
    observability
  });
  res.json(run);
});

app.post("/api/query/stream", requireQueryAuth, async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.write(`event: phase\ndata: ${JSON.stringify({ name: "retrieve", message: "正在召回相关 schema" })}\n\n`);
  const response = await handleQuery(authenticatedBody(req), authRuntimeContext(req));
  res.write(`event: result\ndata: ${JSON.stringify(response.body)}\n\n`);
  res.write(`event: done\ndata: {"ok":true}\n\n`);
  res.end();
});

app.post("/api/agent/query/stream", requireQueryAuth, async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  const writeEvent = (eventName, payload) => {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const run = await runAgentQuery(authenticatedBody(req), {
    handleQuery: (body, runtimeContext = {}) =>
      handleQuery(body, {
        ...runtimeContext,
        ...authRuntimeContext(req),
        streamText(delta, text) {
          writeEvent("text_delta", { delta, text });
        }
      }),
    traceStore: agentTraceStore,
    observability,
    onEvent(event) {
      if (event.type === "run_started") {
        writeEvent("run_started", { id: event.run_id, question: event.question });
      }
      if (event.type === "step_completed") {
        writeEvent("step_completed", event.step);
      }
    }
  });
  res.write(`event: result\ndata: ${JSON.stringify(run)}\n\n`);
  res.write(`event: done\ndata: {"ok":true}\n\n`);
  res.end();
});

export async function startServer() {
  await repositories.initialize?.();
  await authService.initialize();
  await memoryStore.initialize();
  await initializeAuditId();
  await loadCatalog(false).catch(() => undefined);
  return app.listen(port, "127.0.0.1", () => {
    console.log(`Run SQL API listening on http://127.0.0.1:${port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startServer();
}
