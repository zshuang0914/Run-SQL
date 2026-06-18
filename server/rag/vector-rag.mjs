import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buildSemanticIndex } from "../semantic-layer.mjs";
import { cosineSimilarity } from "./embedding.mjs";

export function createVectorRag({ getCatalog, indexPath, embeddingProvider, tableDocument, getExtraDocuments = null }) {
  if (!getCatalog) throw new Error("getCatalog is required");
  if (!embeddingProvider) throw new Error("embeddingProvider is required");

  let cachedIndex = null;

  return {
    async refresh({ force = false } = {}) {
      const catalog = getCatalog();
      const documents = await buildAllDocuments(catalog, { tableDocument, getExtraDocuments });
      const fingerprint = fingerprintDocuments(documents);
      if (!force) {
        const existing = cachedIndex ?? (await readIndex(indexPath));
        if (existing?.fingerprint === fingerprint && existing?.embedding_model === embeddingProvider.model) {
          cachedIndex = existing;
          return statsFromIndex(existing);
        }
      }

      const embeddings = [];
      const batchSize = 64;
      for (let index = 0; index < documents.length; index += batchSize) {
        const batch = documents.slice(index, index + batchSize);
        embeddings.push(...(await embeddingProvider.embedTexts(batch.map((document) => document.text))));
      }
      const nextIndex = {
        version: 1,
        created_at: new Date().toISOString(),
        fingerprint,
        embedding_provider: embeddingProvider.provider,
        embedding_model: embeddingProvider.model,
        documents: documents.map((document, index) => ({
          ...document,
          embedding: embeddings[index] ?? []
        }))
      };
      cachedIndex = nextIndex;
      await writeIndex(indexPath, nextIndex);
      return statsFromIndex(nextIndex);
    },
    async search(question, { topK = 12 } = {}) {
      const stats = await this.refresh();
      if (!stats.documents) return [];
      const index = cachedIndex;
      const [queryEmbedding] = await embeddingProvider.embedTexts([question]);
      return index.documents
        .map((document) => ({
          score: cosineSimilarity(queryEmbedding, document.embedding),
          document: stripEmbedding(document)
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    async listPoints({ limit = 50, offset = 0, filter = {} } = {}) {
      const stats = await this.refresh();
      if (!stats.documents) return { items: [], next_offset: null };
      const index = cachedIndex;
      const start = Math.max(Number(offset) || 0, 0);
      const pageSize = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const filtered = index.documents
        .map((document) => stripEmbedding(document))
        .filter((document) => matchesPointFilter(document, filter));
      return {
        items: filtered.slice(start, start + pageSize).map(pointRowFromDocument),
        next_offset: start + pageSize < filtered.length ? String(start + pageSize) : null
      };
    },
    async stats() {
      const index = cachedIndex ?? (await readIndex(indexPath));
      return index ? statsFromIndex(index) : { documents: 0, embedding_model: embeddingProvider.model, created_at: null };
    }
  };
}

function matchesPointFilter(document, filter = {}) {
  const metadata = document.metadata ?? {};
  return Object.entries(filter).every(([key, value]) => {
    if (value === undefined || value === null || value === "") return true;
    if (key === "kind") return document.kind === value;
    return String(metadata[key] ?? "") === String(value);
  });
}

function pointRowFromDocument(document) {
  const metadata = document.metadata ?? {};
  return {
    point_id: document.id,
    doc_id: document.id,
    kind: document.kind ?? "",
    schema_name: metadata.schema_name ?? "",
    table_name: metadata.table_name ?? "",
    column_name: metadata.column_name ?? "",
    semantic_role: metadata.semantic_role ?? "",
    job_id: metadata.job_id ?? "",
    layer: metadata.layer ?? "",
    title: document.title ?? "",
    text: document.text ?? "",
    workspace_id: "",
    embedding_model: "",
    catalog_fingerprint: ""
  };
}

export function buildRagDocuments(catalog = { tables: [] }, { tableDocument } = {}) {
  const documents = [];
  for (const table of catalog.tables ?? []) {
    const tableId = tableKey(table);
    documents.push({
      id: `table:${tableId}`,
      kind: "table",
      title: `${table.schema_name}.${table.table_name}`,
      text: tableDocument ? tableDocument(table) : defaultTableDocument(table),
      metadata: {
        schema_name: table.schema_name,
        table_name: table.table_name
      }
    });

    for (const column of table.columns ?? []) {
      documents.push({
        id: `column:${tableId}.${column.name}`,
        kind: "column",
        title: `${table.schema_name}.${table.table_name}.${column.name}`,
        text: [
          `${table.schema_name}.${table.table_name}.${column.name}`,
          table.table_comment ?? "",
          column.data_type ?? "",
          column.comment ?? "",
          ...(column.sample_values ?? []).slice(0, 8)
        ]
          .filter(Boolean)
          .join(" "),
        metadata: {
          schema_name: table.schema_name,
          table_name: table.table_name,
          column_name: column.name
        }
      });
    }
  }

  for (const term of catalog.terms ?? []) {
    const id = createHash("sha1").update(term).digest("hex").slice(0, 12);
    documents.push({
      id: `term:${id}`,
      kind: "term",
      title: "业务术语",
      text: term,
      metadata: {}
    });
  }

  for (const field of buildSemanticIndex(catalog).fields) {
    documents.push({
      id: `semantic:${field.role}:${field.schema_name}.${field.table_name}.${field.column_name}`,
      kind: "semantic_field",
      title: `${field.label}: ${field.schema_name}.${field.table_name}.${field.column_name}`,
      text: [
        field.label,
        field.role,
        `${field.schema_name}.${field.table_name}.${field.column_name}`,
        field.table_comment,
        field.column_comment
      ]
        .filter(Boolean)
        .join(" "),
      metadata: {
        schema_name: field.schema_name,
        table_name: field.table_name,
        column_name: field.column_name,
        semantic_role: field.role
      }
    });
  }

  return documents;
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

function defaultTableDocument(table) {
  return `${table.schema_name}.${table.table_name} ${table.table_comment ?? ""} ${(table.columns ?? [])
    .map((column) => `${column.name} ${column.data_type} ${column.comment ?? ""}`)
    .join(" ")}`;
}

function fingerprintDocuments(documents) {
  return createHash("sha256")
    .update(JSON.stringify(documents.map((document) => ({ id: document.id, text: document.text, metadata: document.metadata }))))
    .digest("hex");
}

async function readIndex(indexPath) {
  if (!indexPath) return null;
  try {
    return JSON.parse(await fs.readFile(indexPath, "utf8"));
  } catch {
    return null;
  }
}

async function writeIndex(indexPath, index) {
  if (!indexPath) return;
  await fs.mkdir(path.dirname(indexPath), { recursive: true });
  await fs.writeFile(indexPath, JSON.stringify(index), "utf8");
}

function statsFromIndex(index) {
  return {
    documents: index.documents?.length ?? 0,
    embedding_provider: index.embedding_provider,
    embedding_model: index.embedding_model,
    created_at: index.created_at,
    fingerprint: index.fingerprint
  };
}

function stripEmbedding(document) {
  const rest = { ...document };
  delete rest.embedding;
  return rest;
}

function tableKey(table) {
  return `${table.schema_name}.${table.table_name}`;
}
