import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import "dotenv/config";
import { createEmbeddingProvider } from "../rag/embedding.mjs";
import { createQdrantRag } from "../rag/qdrant-rag.mjs";
import { createVectorRag } from "../rag/vector-rag.mjs";
import { createCatalogTool, tableDocument } from "../tools/catalog.mjs";
import { unwrapToolResult } from "../tools/tool-result.mjs";
import { createPlanner } from "../planner.mjs";
import { createWarehouseLineage, defaultWarehouseLineagePath } from "../warehouse-lineage.mjs";
import { validateReadOnlySql, validateSqlAgainstCatalog } from "../security.mjs";

const evalDir = path.dirname(new URL(import.meta.url).pathname);
const projectRoot = path.resolve(evalDir, "..", "..");
const defaultGoldenPath = path.join(evalDir, "rag-golden.json");
const defaultCatalogPath = path.join(projectRoot, "server", "data", "catalog.json");

const args = parseArgs(process.argv.slice(2));
const goldenPath = path.resolve(args.golden ?? defaultGoldenPath);
const catalogPath = path.resolve(args.catalog ?? defaultCatalogPath);
const topKTables = Number(args.top_k_tables ?? args.topKTables ?? 6);
const topKColumns = Number(args.top_k_columns ?? args.topKColumns ?? 24);
const withSql = Boolean(args.with_sql ?? args.withSql ?? args.sql ?? false);
const failOnThreshold = args.fail === false || args.noFail === true || args.no_fail === true ? false : true;
const provider = String(args.provider ?? process.env.VECTOR_DB_PROVIDER ?? "qdrant").toLowerCase();
const thresholds = {
  context_precision: Number(args.min_context_precision ?? 0.85),
  context_recall: Number(args.min_context_recall ?? 0.95),
  faithfulness: Number(args.min_faithfulness ?? 1),
  answer_relevancy: Number(args.min_answer_relevancy ?? 0.9)
};

const goldenCases = JSON.parse(await fs.readFile(goldenPath, "utf8"));
const catalog = JSON.parse(await fs.readFile(catalogPath, "utf8"));
const warehouseLineage = createWarehouseLineage({
  artifactPath:
    args.lineage ??
    process.env.WAREHOUSE_LINEAGE_PATH ??
    process.env.RUN_SQL_WAREHOUSE_LINEAGE_PATH ??
    defaultWarehouseLineagePath(projectRoot),
  enabled: true
});
const embeddingProvider = createEmbeddingProvider(embeddingConfigFromEnv());
const vectorRag = createEvalRagStore({ provider, catalog, embeddingProvider, warehouseLineage });
const planner = createPlanner({ getCatalog: () => catalog, tableDocument });
const catalogTool = createCatalogTool({
  getCatalog: () => catalog,
  planner,
  tableDocument,
  vectorRag,
  warehouseLineage
});

const results = [];
for (const testCase of goldenCases) {
  const context = unwrapToolResult(await catalogTool.retrieve(testCase.question, topKTables, topKColumns));
  const retrieval = evaluateRetrieval(testCase, context);
  let sqlEvaluation = null;
  if (withSql) {
    sqlEvaluation = await evaluateSql(testCase, catalog, context);
  }
  results.push({
    id: testCase.id,
    question: testCase.question,
    retrieved_tables: tableKeys(context.tables),
    metrics: sqlEvaluation ? sqlEvaluation.metrics : retrieval.metrics,
    retrieval,
    sql: sqlEvaluation?.sql ?? null,
    sql_evaluation: sqlEvaluation
  });
}

const summary = summarize(results);
const report = {
  generated_at: new Date().toISOString(),
  mode: withSql ? "retrieval_and_sql" : "retrieval",
  provider,
  embedding_model: embeddingProvider.model,
  top_k_tables: topKTables,
  top_k_columns: topKColumns,
  thresholds,
  summary,
  results
};

printReport(report);
if (failOnThreshold && !passesThresholds(summary.metrics, thresholds)) {
  process.exitCode = 1;
}

function parseArgs(rawArgs) {
  const parsed = {};
  for (const arg of rawArgs) {
    if (arg.startsWith("--no-")) {
      parsed[toCamel(arg.slice(5))] = false;
      continue;
    }
    if (!arg.startsWith("--")) continue;
    const [key, rawValue] = arg.slice(2).split("=");
    parsed[toCamel(key)] = rawValue === undefined ? true : rawValue;
  }
  return parsed;
}

function toCamel(value) {
  return String(value).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

function embeddingConfigFromEnv() {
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
  return {
    apiKey,
    baseUrl,
    model: process.env.RAG_EMBEDDING_MODEL || process.env.EMBEDDING_MODEL || "text-embedding-v4",
    provider: process.env.RAG_EMBEDDING_PROVIDER || "",
    timeoutMs: Number(process.env.RAG_EMBEDDING_TIMEOUT_MS ?? process.env.EMBEDDING_TIMEOUT_MS ?? 2500)
  };
}

function createEvalRagStore({ provider, catalog, embeddingProvider, warehouseLineage }) {
  const common = {
    getCatalog: () => catalog,
    embeddingProvider,
    tableDocument,
    getExtraDocuments: () => warehouseLineage.ragDocuments()
  };
  if (provider === "local") {
    return createVectorRag({
      ...common,
      indexPath: path.join(os.tmpdir(), "run-sql-rag-eval-index.json")
    });
  }
  if (provider !== "qdrant") {
    throw new Error(`Unsupported eval provider: ${provider}`);
  }
  return createQdrantRag({
    ...common,
    url: process.env.QDRANT_URL || "http://127.0.0.1:6333",
    apiKey: process.env.QDRANT_API_KEY || "",
    collection: process.env.QDRANT_COLLECTION || "run_sql_knowledge",
    workspaceId: process.env.QDRANT_WORKSPACE_ID || process.env.RUNSQL_WORKSPACE_ID || "run-sql-default"
  });
}

function evaluateRetrieval(testCase, context) {
  const retrievedTables = new Set(tableKeys(context.tables));
  const retrievedColumns = new Set(columnKeys(context.tables));
  const acceptableTables = new Set([
    ...(testCase.acceptable_tables ?? []),
    ...(testCase.required_tables ?? []),
    ...(testCase.required_table_groups ?? []).flat()
  ]);
  const contextPrecision = rankingAwarePrecision([...retrievedTables], acceptableTables);

  const requiredItems = [
    ...(testCase.required_tables ?? []).map((table) => ({
      type: "table",
      label: table,
      ok: retrievedTables.has(table)
    })),
    ...(testCase.required_columns ?? []).map((column) => ({
      type: "column",
      label: columnKey(column),
      ok: retrievedColumns.has(columnKey(column))
    })),
    ...(testCase.required_table_groups ?? []).map((group) => ({
      type: "table_group",
      label: group.join(" | "),
      ok: group.some((table) => retrievedTables.has(table))
    })),
    ...(testCase.required_column_groups ?? []).map((group) => ({
      type: "column_group",
      label: group.map(columnKey).join(" | "),
      ok: group.some((column) => retrievedColumns.has(columnKey(column)))
    }))
  ];
  const contextRecall = requiredItems.length
    ? requiredItems.filter((item) => item.ok).length / requiredItems.length
    : 1;
  const forbiddenTables = new Set(testCase.forbidden_tables ?? []);
  const forbiddenColumns = new Set((testCase.forbidden_columns ?? []).map(columnKey));
  const forbiddenHits = [
    ...[...retrievedTables].filter((table) => forbiddenTables.has(table)).map((table) => `table:${table}`),
    ...[...retrievedColumns].filter((column) => forbiddenColumns.has(column)).map((column) => `column:${column}`)
  ];
  const faithfulness = forbiddenHits.length ? 0 : 1;
  const answerRelevancy = roundMetric(contextRecall * 0.7 + contextPrecision * 0.3);

  return {
    metrics: {
      context_precision: roundMetric(contextPrecision),
      context_recall: roundMetric(contextRecall),
      faithfulness: roundMetric(faithfulness),
      answer_relevancy: answerRelevancy
    },
    required_items: requiredItems,
    forbidden_hits: forbiddenHits,
    memories: context.memories ?? [],
    lineage_tables: context.lineage?.tables?.map((item) => item.table) ?? []
  };
}

async function evaluateSql(testCase, catalog, context) {
  const { handleQuery } = await import("../index.mjs");
  const response = await handleQuery({
    question: testCase.question,
    execute: false,
    top_k_tables: topKTables,
    top_k_columns: topKColumns,
    conversation_id: `rag-eval:${testCase.id}`
  });
  const body = response.body ?? {};
  const sql = String(body.sql ?? "");
  const readOnly = validateReadOnlySql(sql);
  const catalogValidation = validateSqlAgainstCatalog(sql, catalog);
  const retrieved = new Set(tableKeys(context.tables));
  const referenced = new Set(catalogValidation.references?.tables ?? []);
  const referencesOnlyRetrieved = [...referenced].every((table) => retrieved.has(table));
  const expected = testCase.expected_sql ?? {};
  const requiredPatterns = expected.required_patterns ?? [];
  const forbiddenPatterns = expected.forbidden_patterns ?? [];
  const requiredMatches = requiredPatterns.map((pattern) => ({
    pattern,
    ok: new RegExp(pattern, "i").test(sql)
  }));
  const forbiddenMatches = forbiddenPatterns.map((pattern) => ({
    pattern,
    ok: new RegExp(pattern, "i").test(sql)
  }));
  const answerRelevancy = requiredMatches.length
    ? requiredMatches.filter((item) => item.ok).length / requiredMatches.length
    : Number(Boolean(sql));
  const faithfulness =
    sql &&
    readOnly.ok &&
    catalogValidation.ok &&
    referencesOnlyRetrieved &&
    forbiddenMatches.every((item) => !item.ok)
      ? 1
      : 0;
  const retrieval = evaluateRetrieval(testCase, context);
  return {
    status: response.status,
    sql,
    read_only: readOnly,
    catalog_validation: catalogValidation,
    referenced_tables: [...referenced],
    references_only_retrieved: referencesOnlyRetrieved,
    required_matches: requiredMatches,
    forbidden_matches: forbiddenMatches,
    metrics: {
      context_precision: retrieval.metrics.context_precision,
      context_recall: retrieval.metrics.context_recall,
      faithfulness: roundMetric(faithfulness),
      answer_relevancy: roundMetric(answerRelevancy)
    }
  };
}

function tableKeys(tables = []) {
  return tables.map((table) => `${table.schema_name}.${table.table_name}`);
}

function columnKeys(tables = []) {
  return tables.flatMap((table) => (table.columns ?? []).map((column) => `${table.schema_name}.${table.table_name}.${column.name}`));
}

function columnKey(column) {
  return `${column.table}.${column.column}`;
}

function rankingAwarePrecision(retrieved, relevant) {
  let relevantSeen = 0;
  let precisionSum = 0;
  retrieved.forEach((item, index) => {
    if (!relevant.has(item)) return;
    relevantSeen += 1;
    precisionSum += relevantSeen / (index + 1);
  });
  return relevantSeen ? precisionSum / relevantSeen : 0;
}

function summarize(results) {
  const metrics = {};
  for (const key of ["context_precision", "context_recall", "faithfulness", "answer_relevancy"]) {
    metrics[key] = roundMetric(results.reduce((sum, result) => sum + Number(result.metrics[key] ?? 0), 0) / Math.max(results.length, 1));
  }
  return {
    total: results.length,
    passed: results.filter((result) => passesThresholds(result.metrics, thresholds)).length,
    metrics
  };
}

function passesThresholds(metrics, activeThresholds) {
  return Object.entries(activeThresholds).every(([key, min]) => Number(metrics[key] ?? 0) >= min);
}

function printReport(report) {
  console.log(`RAG eval mode=${report.mode} provider=${report.provider} cases=${report.summary.total}`);
  console.table(
    report.results.map((result) => ({
      id: result.id,
      precision: result.metrics.context_precision,
      recall: result.metrics.context_recall,
      faithful: result.metrics.faithfulness,
      relevant: result.metrics.answer_relevancy,
      pass: passesThresholds(result.metrics, report.thresholds),
      tables: result.retrieved_tables.join(", ")
    }))
  );
  console.log("summary", JSON.stringify(report.summary, null, 2));
  const failures = report.results.filter((result) => !passesThresholds(result.metrics, report.thresholds));
  if (failures.length) {
    console.log("failures", JSON.stringify(failures.map(compactFailure), null, 2));
  }
}

function compactFailure(result) {
  return {
    id: result.id,
    metrics: result.metrics,
    missing: result.retrieval.required_items.filter((item) => !item.ok).map((item) => `${item.type}:${item.label}`),
    forbidden_hits: result.retrieval.forbidden_hits,
    retrieved_tables: result.retrieved_tables,
    sql_required_misses: result.sql_evaluation?.required_matches?.filter((item) => !item.ok).map((item) => item.pattern) ?? [],
    sql_forbidden_hits: result.sql_evaluation?.forbidden_matches?.filter((item) => item.ok).map((item) => item.pattern) ?? []
  };
}

function roundMetric(value) {
  return Math.round(Number(value ?? 0) * 10000) / 10000;
}
