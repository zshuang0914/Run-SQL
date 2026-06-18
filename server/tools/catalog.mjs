import { toolOk } from "./tool-result.mjs";
import { analyzeSemanticQuestion, findSemanticColumns, tableHasSemanticRole } from "../semantic-layer.mjs";
import { buildRagDocuments } from "../rag/vector-rag.mjs";
import {
  buildRetrievalQueries,
  lexicalSearchDocuments,
  reciprocalRankFusion,
  rerankTablesForSqlContext,
  tableScoresFromMatches
} from "../rag/retrieval.mjs";

export function createCatalogTool({ getCatalog, planner, tableDocument, vectorRag = null, warehouseLineage = null }) {
  async function retrieve(question, topKTables = 6, topKColumns = 24) {
    const catalog = getCatalog();
    const semanticHints = analyzeSemanticQuestion(question);
    const lineageSnapshot = await loadLineageSnapshot(warehouseLineage);
    const retrievalQueries = buildRetrievalQueries(question, semanticHints);
    const sparseDocuments = await buildSparseRetrievalDocuments(catalog, { tableDocument, warehouseLineage });
    const vectorMatches = await searchVectorRag(vectorRag, retrievalQueries, Math.max(16, topKTables * 6));
    const sparseMatches = lexicalSearchDocuments(sparseDocuments, retrievalQueries.join(" "), {
      topK: Math.max(24, topKTables * 10)
    });
    const fusedMatches = reciprocalRankFusion([vectorMatches, sparseMatches], { topK: Math.max(24, topKTables * 10) });
    const retrievalTableScores = tableScoresFromMatches(fusedMatches);
    const qTokens = new Map();
    for (const token of tokenize(question)) qTokens.set(token, (qTokens.get(token) ?? 0) + 1);
    const intent = planner.classifyIntent(question);
    const scored = catalog.tables
      .map((table) => {
        const docTokens = new Map();
        for (const token of tokenize(tableDocument(table))) docTokens.set(token, (docTokens.get(token) ?? 0) + 1);
        let score = 0;
        for (const [token, count] of qTokens) score += count * (docTokens.get(token) ?? 0);
        score += planner.scoreTableForIntent(table, question, intent);
        score += scoreTableForSemanticHints(table, semanticHints);
        score += scoreTableForQuestionSemantics(table, question);
        score += scoreTableForLineage(table, lineageSnapshot, qTokens);
        score += retrievalTableScores.get(tableKey(table))?.score ?? 0;
        return { score, table };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    const candidateTables = scored.length ? scored.map((item) => item.table) : catalog.tables;
    const reranked = rerankTablesForSqlContext(
      candidateTables,
      { question, semanticHints, retrievalScores: retrievalTableScores, lineageSnapshot }
    );
    const selectedReranked = highConfidenceRerankedTables(reranked, topKTables);
    const selected = (selectedReranked.length ? selectedReranked.map((item) => item.table) : candidateTables).slice(0, topKTables);
    const keywordTerms = (catalog.terms ?? []).filter((term) => tokenize(term).some((token) => qTokens.has(token)));
    const ragTerms = fusedMatches
      .filter((match) => match.document.kind === "term")
      .map((match) => match.document.text);
    const terms = dedupe([...keywordTerms, ...ragTerms]).slice(0, 6);
    const bestRetrievalScore = fusedMatches[0]?.score ?? 0;
    const bestKeywordScore = scored[0]?.score ?? 0;
    const selectedKeys = selected.map(tableKey);
    return toolOk({
      tables: selected.map((table) => trimColumns(table, question, topKColumns, semanticHints)),
      lineage: lineageSnapshot.lookupTables(selectedKeys),
      terms,
      memories: fusedMatches.slice(0, 8).map(renderVectorMemory),
      retrieval: {
        strategy: "hybrid_rrf_sql_rerank",
        queries: retrievalQueries,
        dense_matches: vectorMatches.length,
        sparse_matches: sparseMatches.length,
        fused_matches: fusedMatches.length,
        selected_tables: selectedKeys,
        reranked_tables: reranked.slice(0, topKTables).map((item) => ({
          table: tableKey(item.table),
          score: Number(item.score.toFixed(2)),
          evidence: item.evidence
        })),
        table_evidence: selectedKeys.map((key) => ({
          table: key,
          ...(retrievalTableScores.get(key) ?? { score: 0, sources: [] })
        }))
      },
      confidence: Math.min(1, Math.max(bestKeywordScore / 20, bestRetrievalScore))
    });
  }

  return {
    retrieve,
    renderContext
  };
}

function highConfidenceRerankedTables(reranked, topKTables) {
  if (!reranked.length) return [];
  const bestScore = Math.max(0, reranked[0].score);
  const minScore = Math.max(12, bestScore * 0.12);
  return reranked.filter((item) => item.score >= minScore).slice(0, topKTables);
}

export function tokenize(text) {
  const lowered = String(text).toLowerCase();
  const english = lowered.match(/[a-z0-9_]+/g) ?? [];
  const chinese = lowered.match(/[\u4e00-\u9fff]/g) ?? [];
  const grams = [];
  for (let index = 0; index < lowered.length - 1; index += 1) {
    const gram = lowered.slice(index, index + 2);
    if (/^[\u4e00-\u9fff]{2}$/.test(gram)) grams.push(gram);
  }
  return [...english, ...chinese, ...grams];
}

export function tableDocument(table) {
  const cols = table.columns
    .map((col) => `${col.name} ${col.data_type} ${col.comment ?? ""} ${(col.sample_values ?? []).join(" ")}`)
    .join(" ");
  return `${table.schema_name}.${table.table_name} ${table.table_comment ?? ""} ${cols}`;
}

export function renderContext(context) {
  const lines = ["## 相关 Schema"];
  for (const table of context.tables) {
    lines.push(`表 ${table.schema_name}.${table.table_name} ${table.table_comment ?? ""}`.trim());
    for (const column of table.columns) {
      const samples = column.sample_values?.length ? ` 样本: ${column.sample_values.slice(0, 5).join(", ")}` : "";
      const comment = column.comment ? ` -- ${column.comment}` : "";
      lines.push(`  - ${column.name} ${column.data_type}${comment}${samples}`);
    }
  }
  if (context.terms.length) {
    lines.push("\n## 业务术语", ...context.terms.map((term) => `- ${term}`));
  }
  if (context.memories?.length) {
    lines.push(
      "\n## 记忆和召回证据",
      ...context.memories.map((memory) => `- ${memory.title} (${memory.kind}, score=${memory.score}): ${memory.text}`)
    );
  }
  if (context.lineage?.tables?.length) {
    lines.push("\n## 数仓血缘和口径");
    for (const item of context.lineage.tables) {
      lines.push(`表 ${item.table}`);
      if (item.produced_by) {
        const job = item.produced_by;
        lines.push(
          `  - 产出 Job: ${job.job_id} (${job.layer})`,
          `  - 用途: ${job.description || "未填写"}`,
          `  - SQL: ${job.sql}`,
          `  - 上游: ${job.inputs.length ? job.inputs.join(", ") : "无"}`,
          `  - 粒度: ${job.grain.length ? job.grain.join(", ") : "未声明"}`,
          `  - 加工模式: ${job.etl_pattern || "未声明"}`
        );
        for (const useWhen of job.use_when ?? []) {
          lines.push(`  - 使用场景: ${useWhen}`);
        }
      }
      if (item.columns?.length) {
        lines.push("  - 关键字段血缘:");
        for (const column of item.columns) {
          const sources = column.source_columns?.length ? ` 来源 ${column.source_columns.join(", ")}` : "";
          const meaning = column.business_meaning ? ` 含义 ${column.business_meaning}` : "";
          const expression = column.expression ? ` 表达式 ${column.expression}` : "";
          lines.push(`    - ${column.name}: ${column.transform_type || "UNKNOWN"}.${meaning}${expression}${sources}`.trimEnd());
        }
      }
      if (item.downstream_jobs?.length) {
        lines.push(`  - 下游: ${item.downstream_jobs.map((job) => `${job.job_id}->${job.target}`).join(", ")}`);
      }
    }
  }
  return lines.join("\n");
}

function trimColumns(table, question, topKColumns, semanticHints = {}) {
  const qTokens = new Set(tokenize(question));
  const requiredColumns = new Set(
    (semanticHints.requiredSemanticRoles ?? []).flatMap((role) => findSemanticColumns(table, role).map((column) => column.name))
  );
  const scored = table.columns
    .map((column) => {
      const text = `${column.name} ${column.data_type} ${column.comment ?? ""} ${(column.sample_values ?? []).join(" ")}`;
      let score = tokenize(text).filter((token) => qTokens.has(token)).length;
      if (requiredColumns.has(column.name)) score += 80;
      if (column.name.endsWith("_id") || ["id", "dt", "date", "create_time", "created_at"].includes(column.name)) score += 0.5;
      return { score, column };
    })
    .sort((a, b) => b.score - a.score);
  const columns = scored.filter((item) => item.score > 0).map((item) => item.column).slice(0, topKColumns);
  for (const column of table.columns) {
    if (columns.length >= Math.min(topKColumns, 18)) break;
    if (!columns.some((item) => item.name === column.name)) columns.push(column);
  }
  return { ...table, columns };
}

function scoreTableForSemanticHints(table, semanticHints) {
  let score = 0;
  for (const role of semanticHints.requiredSemanticRoles ?? []) {
    if (tableHasSemanticRole(table, role)) score += 140;
  }
  const hasRequiredRole = (semanticHints.requiredSemanticRoles ?? []).some((role) => tableHasSemanticRole(table, role));
  if (!hasRequiredRole) {
    for (const role of semanticHints.forbiddenFallbackRoles ?? []) {
      if (tableHasSemanticRole(table, role)) score -= 25;
    }
  }
  if ((semanticHints.metrics ?? []).some((metric) => metric.id === "refund_rate")) {
    const doc = tableDocument(table).toLowerCase();
    if (/refund|退款/.test(doc)) score += 30;
    if (/order_id|订单id|订单ID/i.test(doc)) score += 20;
    if (/actual_amount|order_amount|gmv|实付|订单金额/.test(doc)) score += 20;
  }
  return score;
}

function scoreTableForQuestionSemantics(table, question) {
  const text = String(question ?? "");
  const name = tableKey(table).toLowerCase();
  const doc = tableDocument(table).toLowerCase();
  let score = 0;
  const wantsInventory = /库存|stock|inventory/i.test(text);
  const wantsSales = /销量|销售件数|售出|销售量|item[_\s-]*qty|quantity/i.test(text);
  const wantsCategory = /品类|类目|分类|category/i.test(text);
  const wantsRefund = /退款|退货|refund|return/i.test(text);
  const wantsPaymentChannel = /支付渠道|支付方式|支付通道|收款渠道|pay[_\s-]*channel|payment[_\s-]*(?:channel|method|type)/i.test(text);
  const wantsRegisterChannel = /注册渠道|拉新渠道|新用户渠道|register[_\s-]*channel/i.test(text);
  const wantsConversion = /转化率|转化|conversion|浏览.*购买|购买.*浏览/i.test(text);
  const wantsView = /浏览|访问|view|pv/i.test(text);
  const wantsBuyer = /购买用户|买家|buyer|购买/i.test(text);
  const wantsLowHighContrast = /较低|偏低|低|最高|最多|top|排名|排行/i.test(text);
  const hasRecentWindow = /最近|近|过去|\d+\s*天|daily|趋势/i.test(text);

  if (wantsPaymentChannel && wantsRefund) {
    if (name.includes("dwd_payment_fact") || name.includes("ods_order_payment")) score += 180;
    if (name.includes("dwd_refund_fact") || name.includes("ods_order_refund")) score += 130;
    if (name.includes("dwd_order_fact")) score += 95;
    if (name.includes("order_category_daily") || name.includes("category_analysis")) score -= 95;
  }

  if (wantsCategory && wantsRefund && wantsSales) {
    if (name.includes("dws_order_category_daily")) score += 230;
    if (name.includes("dwd_order_detail_fact")) score += 125;
    if (name.includes("dwd_order_fact")) score += 75;
    if (name.includes("ads_category_analysis")) score += hasRecentWindow ? 35 : 120;
    if (hasRecentWindow && (name.includes("dwb_product_wide") || name.includes("dwb_order_wide"))) score -= 75;
    if (hasRecentWindow && name.includes("ads_category_analysis")) score -= 150;
    if (hasRecentWindow && (name.includes("dwb_product_wide") || name.includes("dwb_order_wide"))) score -= 120;
  }

  if (wantsConversion && wantsView && wantsBuyer) {
    if (name.includes("dws_product_daily")) score += 280;
    if (name.includes("dwd_behavior_fact")) score += 120;
    if (name.includes("dwd_order_detail_fact")) score += 95;
    if (name.includes("dim_product")) score += 70;
    if (name.includes("ads_product_topn") && !/buyer_count|order_count|购买用户|订单数/.test(doc)) score -= 120;
    if (name.includes("inventory")) score -= 140;
  }

  if (wantsRegisterChannel) {
    if (name.includes("dws_user_channel_daily")) score += 300;
    if (name.includes("dim_user")) score += 135;
    if (name.includes("dwd_behavior_fact")) score += 125;
    if (name.includes("dwd_order_fact")) score += 110;
    if (name.includes("dwb_order_wide")) score += 80;
    if (!/register_channel|注册渠道/.test(doc) && /channel_name|投放渠道|下单渠道|支付渠道/.test(doc)) score -= 260;
  }

  if (wantsInventory) {
    if (name.includes("dws_inventory_daily")) score += 260;
    else if (name.includes("dwd_inventory_fact")) score += 130;
    else if (/库存|stock|inventory/.test(doc)) score += 80;
  }
  if (wantsInventory && wantsCategory && name.includes("dws_inventory_daily")) score += 120;
  if (wantsInventory && wantsSales) {
    if (name.includes("dws_order_category_daily")) score += wantsCategory ? 210 : 120;
    if (name.includes("dws_product_daily")) score += wantsCategory ? 90 : 135;
    if (name.includes("dwd_order_detail_fact")) score += 70;
  }
  if (wantsInventory && wantsSales && wantsLowHighContrast && /stock_qty|item_qty|库存数量|销售件数/.test(doc)) score += 45;
  return score;
}

function scoreTableForLineage(table, lineageSnapshot, qTokens) {
  if (!lineageSnapshot?.available) return 0;
  const text = lineageSnapshot.tableText(tableKey(table));
  if (!text) return 0;
  const lineageTokens = new Map();
  for (const token of tokenize(text)) lineageTokens.set(token, (lineageTokens.get(token) ?? 0) + 1);
  let score = 0;
  for (const [token, count] of qTokens) score += Math.min(8, count * (lineageTokens.get(token) ?? 0));
  return Math.min(score, 120);
}

async function loadLineageSnapshot(warehouseLineage) {
  if (!warehouseLineage?.snapshot) {
    return {
      available: false,
      lookupTables: () => ({ stats: { available: false }, tables: [] }),
      tableText: () => ""
    };
  }
  try {
    return await warehouseLineage.snapshot();
  } catch {
    return {
      available: false,
      lookupTables: () => ({ stats: { available: false }, tables: [] }),
      tableText: () => ""
    };
  }
}

async function searchVectorRag(vectorRag, queries, topK) {
  if (!vectorRag) return [];
  try {
    const groups = [];
    for (const query of queries) {
      const matches = await vectorRag.search(query, { topK });
      groups.push(matches.map((match) => ({ ...match, source: "dense", query })));
    }
    return reciprocalRankFusion(groups, { topK: Math.max(topK, queries.length * topK) });
  } catch {
    return [];
  }
}

async function buildSparseRetrievalDocuments(catalog, { tableDocument, warehouseLineage }) {
  const documents = buildRagDocuments(catalog, { tableDocument });
  if (!warehouseLineage?.ragDocuments) return documents;
  try {
    return [...documents, ...(await warehouseLineage.ragDocuments())];
  } catch {
    return documents;
  }
}

function renderVectorMemory(match) {
  return {
    id: match.document.id,
    kind: match.document.kind,
    title: match.document.title,
    score: Number(match.score.toFixed(4)),
    text: truncate(match.document.text, 220),
    metadata: match.document.metadata ?? {}
  };
}

function tableKey(table) {
  return `${table.schema_name}.${table.table_name}`;
}

function dedupe(items) {
  return [...new Set(items)];
}

function truncate(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}
