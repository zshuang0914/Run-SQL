import fs from "node:fs/promises";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

const usageContextStorage = new AsyncLocalStorage();

export function withUsageContext(context, callback) {
  return usageContextStorage.run(context, callback);
}

export function activeUsageContext() {
  return usageContextStorage.getStore() ?? null;
}

export function createUsageLedger({ usagePath, repository } = {}) {
  if (!usagePath && !repository) throw new Error("usagePath or repository is required");

  return {
    usagePath,
    async append(entry) {
      if (repository) return repository.append(entry);
      await fs.mkdir(path.dirname(usagePath), { recursive: true });
      await fs.appendFile(usagePath, `${JSON.stringify(entry)}\n`, "utf8");
      return entry;
    },
    async list({ limit = 200 } = {}) {
      if (repository) return repository.list({ limit });
      const normalizedLimit = normalizeLimit(limit);
      try {
        const lines = (await fs.readFile(usagePath, "utf8")).split("\n").filter(Boolean);
        return lines
          .slice(-normalizedLimit)
          .map(parseJsonLine)
          .filter(Boolean)
          .reverse();
      } catch {
        return [];
      }
    }
  };
}

export function normalizeTokenUsage(usage = {}) {
  if (!usage || typeof usage !== "object") return null;
  const inputTokens = numberOrNull(
    usage.prompt_tokens ?? usage.input_tokens ?? usage.input_token_count ?? usage.inputTokens
  );
  const outputTokens = numberOrNull(
    usage.completion_tokens ?? usage.output_tokens ?? usage.output_token_count ?? usage.outputTokens
  );
  const totalTokens = numberOrNull(usage.total_tokens ?? usage.total_token_count ?? usage.totalTokens);
  const cachedInputTokens = numberOrZero(
    usage.prompt_tokens_details?.cached_tokens ??
      usage.input_tokens_details?.cached_tokens ??
      usage.input_tokens_details?.cache_read_input_tokens ??
      usage.cached_tokens
  );
  const reasoningTokens = numberOrZero(
    usage.completion_tokens_details?.reasoning_tokens ??
      usage.output_tokens_details?.reasoning_tokens ??
      usage.reasoning_tokens
  );

  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  const normalizedInput = inputTokens ?? 0;
  const normalizedOutput = outputTokens ?? Math.max((totalTokens ?? 0) - normalizedInput, 0);
  const normalizedTotal = totalTokens ?? normalizedInput + normalizedOutput;
  return {
    input_tokens: normalizedInput,
    output_tokens: normalizedOutput,
    total_tokens: normalizedTotal,
    cached_input_tokens: cachedInputTokens,
    reasoning_tokens: reasoningTokens,
    raw: usage
  };
}

export function resolveModelPricing({ provider = "", model = "" } = {}, env = process.env) {
  const modelPricing = parsePricingJson(env.LLM_PRICING_JSON);
  const candidates = [
    `${provider}/${model}`,
    `${provider}:${model}`,
    model,
    provider,
    "default"
  ].filter(Boolean);
  const matched = candidates.map((key) => modelPricing[key]).find((item) => item && typeof item === "object");
  const inputPer1m = numberOrNull(
    matched?.input_per_1m ?? matched?.input ?? matched?.prompt_per_1m ?? env.LLM_INPUT_PRICE_PER_1M
  );
  const outputPer1m = numberOrNull(
    matched?.output_per_1m ?? matched?.output ?? matched?.completion_per_1m ?? env.LLM_OUTPUT_PRICE_PER_1M
  );
  const cachedInputPer1m = numberOrNull(
    matched?.cached_input_per_1m ?? matched?.cached_input ?? env.LLM_CACHED_INPUT_PRICE_PER_1M
  );
  const currency = String(matched?.currency ?? env.LLM_CURRENCY ?? "USD").trim() || "USD";

  if (inputPer1m === null && outputPer1m === null) {
    return {
      configured: false,
      currency,
      input_per_1m: null,
      output_per_1m: null,
      cached_input_per_1m: cachedInputPer1m
    };
  }

  return {
    configured: true,
    currency,
    input_per_1m: inputPer1m ?? 0,
    output_per_1m: outputPer1m ?? 0,
    cached_input_per_1m: cachedInputPer1m
  };
}

export function calculateUsageCost(usage, pricing) {
  if (!usage || !pricing?.configured) {
    return {
      configured: false,
      currency: pricing?.currency ?? "USD",
      input: null,
      output: null,
      total: null
    };
  }

  const cachedTokens = Math.min(usage.cached_input_tokens ?? 0, usage.input_tokens ?? 0);
  const uncachedInputTokens = Math.max((usage.input_tokens ?? 0) - cachedTokens, 0);
  const inputCost = money(
    (uncachedInputTokens * pricing.input_per_1m) / 1_000_000 +
      (cachedTokens * (pricing.cached_input_per_1m ?? pricing.input_per_1m)) / 1_000_000
  );
  const outputCost = money(((usage.output_tokens ?? 0) * pricing.output_per_1m) / 1_000_000);
  return {
    configured: true,
    currency: pricing.currency,
    input: inputCost,
    output: outputCost,
    total: money(inputCost + outputCost)
  };
}

export function summarizeUsageItems(items = []) {
  const summary = {
    calls: items.length,
    succeeded: 0,
    failed: 0,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cached_input_tokens: 0,
    reasoning_tokens: 0,
    priced_calls: 0,
    unpriced_calls: 0,
    cost_by_currency: []
  };
  const costByCurrency = new Map();

  for (const item of items) {
    if (item.status === "error") summary.failed += 1;
    else summary.succeeded += 1;
    const usage = item.usage && typeof item.usage === "object" ? item.usage : {};
    summary.input_tokens += Number(usage.input_tokens ?? 0) || 0;
    summary.output_tokens += Number(usage.output_tokens ?? 0) || 0;
    summary.total_tokens += Number(usage.total_tokens ?? 0) || 0;
    summary.cached_input_tokens += Number(usage.cached_input_tokens ?? 0) || 0;
    summary.reasoning_tokens += Number(usage.reasoning_tokens ?? 0) || 0;
    if (item.cost?.configured && Number.isFinite(Number(item.cost.total))) {
      summary.priced_calls += 1;
      const currency = item.cost.currency ?? "USD";
      costByCurrency.set(currency, money((costByCurrency.get(currency) ?? 0) + Number(item.cost.total)));
    } else {
      summary.unpriced_calls += 1;
    }
  }

  summary.cost_by_currency = [...costByCurrency.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => b.total - a.total || a.currency.localeCompare(b.currency));
  return summary;
}

export function groupUsageItems(items = [], keyFn, { limit = 10 } = {}) {
  const groups = new Map();
  for (const item of items) {
    const key = String(keyFn(item) ?? "").trim() || "unknown";
    const bucket = groups.get(key) ?? [];
    bucket.push(item);
    groups.set(key, bucket);
  }
  return [...groups.entries()]
    .map(([key, groupedItems]) => ({ key, ...summarizeUsageItems(groupedItems) }))
    .sort((a, b) => b.total_tokens - a.total_tokens || b.calls - a.calls || a.key.localeCompare(b.key))
    .slice(0, limit);
}

export function filterUsageItems(items = [], filters = {}) {
  return items.filter((item) => {
    if (filters.user_id && item.user_id !== filters.user_id) return false;
    if (filters.org_id && item.org_id !== filters.org_id) return false;
    if (filters.conversation_id && item.conversation_id !== filters.conversation_id) return false;
    if (filters.run_id && item.run_id !== filters.run_id) return false;
    return true;
  });
}

function parsePricingJson(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeLimit(limit) {
  return Math.min(Math.max(Number(limit) || 200, 1), 5000);
}

function parseJsonLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function numberOrZero(value) {
  return numberOrNull(value) ?? 0;
}

function money(value) {
  return Number((Number(value) || 0).toFixed(8));
}
