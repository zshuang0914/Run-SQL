import { createHash } from "node:crypto";

const defaultDimensions = 256;

export function createEmbeddingProvider({
  apiKey = "",
  baseUrl = "",
  model = "text-embedding-v4",
  provider = "",
  dimensions = defaultDimensions,
  timeoutMs = 2500,
  fetchImpl = globalThis.fetch
} = {}) {
  const normalizedProvider = String(provider || (apiKey && baseUrl ? "openai-compatible" : "local")).toLowerCase();
  const useRemote = normalizedProvider !== "local" && Boolean(apiKey) && Boolean(baseUrl) && typeof fetchImpl === "function";
  let remoteAvailable = useRemote;

  return {
    provider: useRemote ? "openai-compatible" : "local",
    model: useRemote ? model : `local-hash-${dimensions}`,
    dimensions,
    async embedTexts(texts = []) {
      const normalizedTexts = texts.map((text) => String(text ?? ""));
      if (!normalizedTexts.length) return [];
      if (remoteAvailable) {
        try {
          return await embedRemote(normalizedTexts, { apiKey, baseUrl, model, fetchImpl, timeoutMs });
        } catch {
          // Keep local development resilient even if the embedding service is unavailable.
          remoteAvailable = false;
        }
      }
      return normalizedTexts.map((text) => deterministicEmbedding(text, dimensions));
    }
  };
}

async function embedRemote(texts, { apiKey, baseUrl, model, fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timeout = Number(timeoutMs) > 0 ? setTimeout(() => controller.abort(), Number(timeoutMs)) : null;
  try {
    const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      signal: controller.signal,
      body: JSON.stringify({ model, input: texts })
    });
    if (!response.ok) throw new Error(await response.text());
    const payload = await response.json();
    return (payload.data ?? [])
      .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
      .map((item) => normalizeVector(item.embedding ?? []));
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function deterministicEmbedding(text, dimensions = defaultDimensions) {
  const vector = new Array(dimensions).fill(0);
  const tokens = tokenizeForEmbedding(text);
  for (const token of tokens) {
    const digest = createHash("sha256").update(token).digest();
    const index = digest.readUInt32BE(0) % dimensions;
    const sign = digest[4] % 2 === 0 ? 1 : -1;
    vector[index] += sign;
  }
  return normalizeVector(vector);
}

export function cosineSimilarity(a = [], b = []) {
  const length = Math.min(a.length, b.length);
  let score = 0;
  for (let index = 0; index < length; index += 1) score += Number(a[index] ?? 0) * Number(b[index] ?? 0);
  return score;
}

function normalizeVector(vector) {
  const values = vector.map(Number);
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (!norm) return values;
  return values.map((value) => value / norm);
}

function tokenizeForEmbedding(text) {
  const normalized = String(text ?? "").normalize("NFKC").toLowerCase();
  const english = normalized.match(/[a-z0-9_]+/g) ?? [];
  const chinese = normalized.match(/[\u4e00-\u9fff]/g) ?? [];
  const grams = [];
  for (let index = 0; index < normalized.length - 1; index += 1) {
    const gram = normalized.slice(index, index + 2);
    if (/^[\u4e00-\u9fff]{2}$/.test(gram)) grams.push(gram);
  }
  return [...english, ...chinese, ...grams];
}
