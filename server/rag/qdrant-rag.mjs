import { createHash } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import { buildRagDocuments } from "./vector-rag.mjs";

const payloadIndexFields = [
  ["workspace_id", "keyword"],
  ["kind", "keyword"],
  ["schema_name", "keyword"],
  ["table_name", "keyword"],
  ["column_name", "keyword"],
  ["semantic_role", "keyword"],
  ["job_id", "keyword"],
  ["layer", "keyword"],
  ["embedding_model", "keyword"],
  ["catalog_fingerprint", "keyword"]
];

export function createQdrantRag({
  getCatalog,
  embeddingProvider,
  tableDocument,
  url = "http://127.0.0.1:6333",
  apiKey = "",
  collection = "run_sql_knowledge",
  workspaceId = "default",
  batchSize = 64,
  client = null,
  getExtraDocuments = null
} = {}) {
  if (!getCatalog) throw new Error("getCatalog is required");
  if (!embeddingProvider) throw new Error("embeddingProvider is required");
  const qdrant = client ?? new QdrantClient(apiKey ? { url, apiKey } : { url });
  let cachedFingerprint = "";
  let cachedStats = null;

  return {
    provider: "qdrant",
    collection,
    async refresh({ force = false } = {}) {
      const catalog = getCatalog();
      const documents = await buildAllDocuments(catalog, { tableDocument, getExtraDocuments });
      const fingerprint = fingerprintDocuments(documents);
      if (!force && cachedFingerprint === fingerprint && cachedStats) return cachedStats;

      const embeddedDocuments = [];
      for (let index = 0; index < documents.length; index += batchSize) {
        const batch = documents.slice(index, index + batchSize);
        const embeddings = await embeddingProvider.embedTexts(batch.map((document) => document.text));
        embeddedDocuments.push(
          ...batch.map((document, offset) => ({
            ...document,
            embedding: embeddings[offset] ?? []
          }))
        );
      }

      const vectorSize = embeddedDocuments.find((document) => document.embedding.length)?.embedding.length ?? embeddingProvider.dimensions;
      await ensureCollection(qdrant, collection, vectorSize);
      await ensurePayloadIndexes(qdrant, collection);
      await upsertDocuments(qdrant, collection, embeddedDocuments, {
        workspaceId,
        fingerprint,
        embeddingProvider,
        batchSize
      });

      cachedFingerprint = fingerprint;
      cachedStats = {
        provider: "qdrant",
        collection,
        documents: embeddedDocuments.length,
        embedding_provider: embeddingProvider.provider,
        embedding_model: embeddingProvider.model,
        catalog_fingerprint: fingerprint,
        url,
        workspace_id: workspaceId,
        refreshed_at: new Date().toISOString()
      };
      return cachedStats;
    },
    async search(question, { topK = 12, filter = {} } = {}) {
      const stats = await this.refresh();
      if (!stats.documents) return [];
      const [queryEmbedding] = await embeddingProvider.embedTexts([question]);
      const results = await qdrant.search(collection, {
        vector: queryEmbedding,
        limit: topK,
        with_payload: true,
        with_vector: false,
        filter: qdrantFilter({
          workspaceId,
          fingerprint: stats.catalog_fingerprint,
          embeddingModel: embeddingProvider.model,
          extra: filter
        })
      });
      return results.map((point) => ({
        score: Number(point.score ?? 0),
        document: documentFromPayload(point.payload ?? {})
      }));
    },
    async listPoints({ limit = 50, offset = null, filter = {} } = {}) {
      const stats = await this.refresh();
      if (!stats.documents) return { items: [], next_offset: null };
      const response = await qdrant.scroll(collection, {
        limit: Math.min(Math.max(Number(limit) || 50, 1), 200),
        offset: offset || undefined,
        with_payload: true,
        with_vector: false,
        filter: qdrantFilter({
          workspaceId,
          fingerprint: stats.catalog_fingerprint,
          embeddingModel: embeddingProvider.model,
          extra: filter
        })
      });
      return {
        items: (response.points ?? []).map(pointRowFromQdrant),
        next_offset: response.next_page_offset ?? null
      };
    },
    async stats() {
      if (cachedStats) return cachedStats;
      try {
        const collectionInfo = await qdrant.getCollection(collection);
        return {
          provider: "qdrant",
          collection,
          documents: collectionInfo.points_count ?? collectionInfo.vectors_count ?? 0,
          embedding_provider: embeddingProvider.provider,
          embedding_model: embeddingProvider.model,
          catalog_fingerprint: cachedFingerprint || null,
          url,
          workspace_id: workspaceId,
          refreshed_at: null
        };
      } catch (error) {
        return {
          provider: "qdrant",
          collection,
          documents: 0,
          embedding_provider: embeddingProvider.provider,
          embedding_model: embeddingProvider.model,
          catalog_fingerprint: null,
          url,
          workspace_id: workspaceId,
          error: error instanceof Error ? error.message : String(error),
          refreshed_at: null
        };
      }
    }
  };
}

function pointRowFromQdrant(point) {
  const payload = point.payload ?? {};
  return {
    point_id: point.id,
    doc_id: payload.doc_id ?? "",
    kind: payload.kind ?? "",
    schema_name: payload.schema_name ?? "",
    table_name: payload.table_name ?? "",
    column_name: payload.column_name ?? "",
    semantic_role: payload.semantic_role ?? "",
    job_id: payload.job_id ?? "",
    layer: payload.layer ?? "",
    title: payload.title ?? "",
    text: payload.text ?? "",
    workspace_id: payload.workspace_id ?? "",
    embedding_model: payload.embedding_model ?? "",
    catalog_fingerprint: payload.catalog_fingerprint ?? ""
  };
}

async function ensureCollection(client, collection, vectorSize) {
  const exists = await collectionExists(client, collection);
  if (exists) return;
  await client.createCollection(collection, {
    vectors: {
      size: vectorSize,
      distance: "Cosine"
    }
  });
}

async function collectionExists(client, collection) {
  try {
    const collections = await client.getCollections();
    return Boolean(collections.collections?.some((item) => item.name === collection));
  } catch {
    return false;
  }
}

async function ensurePayloadIndexes(client, collection) {
  await Promise.all(
    payloadIndexFields.map(([fieldName, fieldSchema]) =>
      client
        .createPayloadIndex(collection, {
          field_name: fieldName,
          field_schema: fieldSchema,
          wait: true
        })
        .catch((error) => {
          if (/already exists|409|Conflict/i.test(String(error?.message ?? error))) return null;
          throw error;
        })
    )
  );
}

async function upsertDocuments(client, collection, documents, { workspaceId, fingerprint, embeddingProvider, batchSize }) {
  for (let index = 0; index < documents.length; index += batchSize) {
    const batch = documents.slice(index, index + batchSize);
    await client.upsert(collection, {
      wait: true,
      points: batch.map((document) => ({
        id: pointId(document.id),
        vector: document.embedding,
        payload: {
          doc_id: document.id,
          kind: document.kind,
          title: document.title,
          text: document.text,
          workspace_id: workspaceId,
          embedding_provider: embeddingProvider.provider,
          embedding_model: embeddingProvider.model,
          catalog_fingerprint: fingerprint,
          ...(document.metadata ?? {})
        }
      }))
    });
  }
}

function qdrantFilter({ workspaceId, fingerprint, embeddingModel, extra = {} }) {
  const must = [
    matchCondition("workspace_id", workspaceId),
    matchCondition("catalog_fingerprint", fingerprint),
    matchCondition("embedding_model", embeddingModel)
  ];
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || value === null || value === "") continue;
    must.push(matchCondition(key, value));
  }
  return { must };
}

function matchCondition(key, value) {
  return {
    key,
    match: { value }
  };
}

function documentFromPayload(payload) {
  return {
    id: payload.doc_id,
    kind: payload.kind,
    title: payload.title,
    text: payload.text,
    metadata: {
      schema_name: payload.schema_name,
      table_name: payload.table_name,
      column_name: payload.column_name,
      semantic_role: payload.semantic_role,
      job_id: payload.job_id,
      layer: payload.layer
    }
  };
}

async function buildAllDocuments(catalog, { tableDocument, getExtraDocuments }) {
  const documents = buildRagDocuments(catalog, { tableDocument });
  if (!getExtraDocuments) return documents;
  try {
    const extra = await getExtraDocuments();
    return [...documents, ...normalizeExtraDocuments(extra)];
  } catch {
    return documents;
  }
}

function normalizeExtraDocuments(documents) {
  if (!Array.isArray(documents)) return [];
  return documents
    .filter((document) => document?.id && document?.text)
    .map((document) => ({
      id: String(document.id),
      kind: String(document.kind ?? "external"),
      title: String(document.title ?? document.id),
      text: String(document.text),
      metadata: document.metadata && typeof document.metadata === "object" ? document.metadata : {}
    }));
}

function pointId(id) {
  const hex = createHash("sha1").update(String(id)).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function fingerprintDocuments(documents) {
  return createHash("sha256")
    .update(JSON.stringify(documents.map((document) => ({ id: document.id, text: document.text, metadata: document.metadata }))))
    .digest("hex");
}
