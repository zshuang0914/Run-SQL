export function buildRetrievalQueries(question, semanticHints = {}) {
  const original = normalizeText(question);
  const compact = normalizeText(removeRetrievalNoise(original));
  const semanticParts = [
    ...(semanticHints.metrics ?? []).flatMap((metric) => [metric.label, metric.id, ...(metric.preferredColumns ?? [])]),
    ...(semanticHints.dimensions ?? []).flatMap((dimension) => [
      dimension.label,
      dimension.id,
      dimension.semanticRole,
      ...(dimension.columnHintLabels ?? [])
    ]),
    ...(semanticHints.requiredSemanticRoles ?? []),
    ...(semanticHints.assumptions ?? [])
  ].filter(Boolean);
  const semanticText = normalizeText(semanticParts.join(" "));
  return dedupe(
    [
      original,
      compact,
      semanticText ? `${compact || original} ${semanticText}` : "",
      semanticText
    ].filter((item) => item.length >= 2)
  ).slice(0, 4);
}

export function lexicalSearchDocuments(documents = [], query, { topK = 40 } = {}) {
  const queryTokens = tokenizeRetrievalText(query);
  if (!documents.length || !queryTokens.length) return [];

  const queryFreq = frequencyMap(queryTokens);
  const docStats = documents.map((document) => {
    const tokens = tokenizeRetrievalText(`${document.title ?? ""} ${document.text ?? ""}`);
    return {
      document,
      tokens,
      length: Math.max(1, tokens.length),
      freq: frequencyMap(tokens)
    };
  });
  const avgLength = docStats.reduce((sum, item) => sum + item.length, 0) / Math.max(1, docStats.length);
  const docFrequency = new Map();
  for (const token of queryFreq.keys()) {
    docFrequency.set(token, docStats.filter((item) => item.freq.has(token)).length);
  }

  const k1 = 1.2;
  const b = 0.75;
  return docStats
    .map((item) => {
      let score = 0;
      for (const [token, qf] of queryFreq) {
        const tf = item.freq.get(token) ?? 0;
        if (!tf) continue;
        const df = docFrequency.get(token) ?? 0;
        const idf = Math.log(1 + (docStats.length - df + 0.5) / (df + 0.5));
        const denominator = tf + k1 * (1 - b + b * (item.length / avgLength));
        score += qf * idf * ((tf * (k1 + 1)) / denominator);
      }
      score += exactPhraseBonus(item.document, query);
      return {
        score,
        source: "sparse",
        query,
        document: item.document
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export function reciprocalRankFusion(groups = [], { k = 60, topK = 60 } = {}) {
  const combined = new Map();
  for (const group of groups.filter((items) => Array.isArray(items) && items.length)) {
    const maxScore = Math.max(...group.map((item) => Math.max(0, Number(item.score ?? 0))), 0.000001);
    group.forEach((item, index) => {
      const id = item.document?.id;
      if (!id) return;
      const normalizedScore = Math.max(0, Number(item.score ?? 0)) / maxScore;
      const existing =
        combined.get(id) ??
        {
          ...item,
          score: 0,
          raw_score: 0,
          normalized_score: 0,
          sources: [],
          queries: []
        };
      existing.score += 1 / (k + index + 1);
      existing.raw_score = Math.max(existing.raw_score, Number(item.score ?? 0));
      existing.normalized_score = Math.max(existing.normalized_score, normalizedScore);
      existing.sources = dedupe([...existing.sources, item.source].filter(Boolean));
      existing.queries = dedupe([...existing.queries, item.query].filter(Boolean));
      combined.set(id, existing);
    });
  }

  const fused = [...combined.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.normalized_score - a.normalized_score;
  });
  const maxFused = Math.max(...fused.map((item) => item.score), 0.000001);
  return fused.slice(0, topK).map((item) => ({
    ...item,
    score: item.score / maxFused
  }));
}

export function rerankTablesForSqlContext(tables = [], { question = "", semanticHints = {}, retrievalScores = new Map(), lineageSnapshot = null }) {
  const queryTokens = new Set(tokenizeRetrievalText(question));
  return tables
    .map((table) => {
      const key = tableKey(table);
      const evidence = retrievalScores.get(key) ?? { score: 0, sources: [] };
      const doc = tableDocumentText(table);
      let score = evidence.score * 160;
      score += semanticCoverageScore(table, semanticHints);
      score += sqlShapeScore(table, question);
      score += tokenOverlapScore(doc, queryTokens);
      score += lineageScore(key, lineageSnapshot, queryTokens);
      return {
        table,
        score,
        evidence: {
          retrieval_score: Number(evidence.score.toFixed?.(4) ?? evidence.score),
          sources: evidence.sources ?? []
        }
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
}

export function tableScoresFromMatches(matches = []) {
  const scores = new Map();
  for (const match of matches) {
    const metadata = match.document?.metadata ?? {};
    if (!metadata.schema_name || !metadata.table_name) continue;
    const key = `${metadata.schema_name}.${metadata.table_name}`;
    const weight = documentKindWeight(match.document.kind);
    const current = scores.get(key) ?? { score: 0, sources: [] };
    current.score = Math.max(current.score, Math.max(0, Number(match.score ?? 0)) * weight);
    current.sources = dedupe([...current.sources, ...(match.sources ?? [match.source]).filter(Boolean)]);
    scores.set(key, current);
  }
  return scores;
}

export function tokenizeRetrievalText(text) {
  const normalized = normalizeText(text);
  const english = normalized.match(/[a-z0-9_]+/g) ?? [];
  const chinese = normalized.match(/[\u4e00-\u9fff]/g) ?? [];
  const chineseBigrams = [];
  for (let index = 0; index < normalized.length - 1; index += 1) {
    const gram = normalized.slice(index, index + 2);
    if (/^[\u4e00-\u9fff]{2}$/.test(gram)) chineseBigrams.push(gram);
  }
  const snakeParts = english.flatMap((token) => token.split("_").filter((part) => part.length > 1));
  return [...english, ...snakeParts, ...chinese, ...chineseBigrams].filter((token) => !STOP_TOKENS.has(token));
}

function semanticCoverageScore(table, semanticHints) {
  let score = 0;
  const doc = tableDocumentText(table);
  for (const metric of semanticHints.metrics ?? []) {
    if ((metric.preferredColumns ?? []).some((column) => tableHasColumn(table, column))) score += 80;
    if (metric.label && doc.includes(normalizeText(metric.label))) score += 15;
  }
  for (const dimension of semanticHints.dimensions ?? []) {
    const hints = [dimension.semanticRole, dimension.id, dimension.label, ...(dimension.columnHintLabels ?? [])].filter(Boolean);
    if (hints.some((hint) => doc.includes(normalizeText(hint)))) score += 70;
  }
  for (const role of semanticHints.requiredSemanticRoles ?? []) {
    if (doc.includes(normalizeText(role))) score += 50;
  }
  return score;
}

function sqlShapeScore(table, question) {
  const text = normalizeText(question);
  const key = tableKey(table).toLowerCase();
  const doc = tableDocumentText(table);
  let score = 0;
  if (/最近|近|过去|\d+\s*天|趋势|每日|按天/.test(text) && hasAnyColumn(table, ["stat_date", "dt", "date", "pay_time", "order_time", "refund_time"])) score += 30;
  if (/退款|refund/.test(text) && /refund|退款/.test(doc)) score += 45;
  if (/支付渠道|支付方式|pay_channel|payment/.test(text) && /pay_channel|支付渠道|支付方式/.test(doc)) score += 80;
  if (/品类|类目|category/.test(text) && /category|品类|类目/.test(doc)) score += 45;
  if (/库存|stock|inventory/.test(text) && /stock|inventory|库存/.test(doc)) score += 60;
  if (/转化|conversion|浏览.*购买|购买.*浏览|加购.*购买/.test(text) && /view|cart|buyer|order_count|浏览|加购|购买|转化/.test(doc)) score += 55;
  if (/品牌|brand/.test(text)) {
    if (/brand_name|品牌/.test(doc)) score += 125;
    if (/退款|refund/.test(text) && /refund_amount|退款金额/.test(doc)) score += 45;
    if (key.includes("dws_product_daily") || key.includes("dwd_order_detail_fact") || key.includes("dwb_product_wide") || key.includes("dim_product")) score += 70;
    if (!/brand_name|品牌/.test(doc)) score -= 130;
  }
  if (/商品|product|sku|加购/.test(text) && /转化|conversion|浏览.*购买|购买.*浏览|加购.*购买/.test(text)) {
    if (key.includes("dws_product_daily")) score += 130;
    if (key.includes("dwd_behavior_fact")) score += 95;
    if (key.includes("dwd_order_detail_fact")) score += 80;
    if (key.includes("dim_product")) score += 70;
    if (/加购|cart/.test(text) && /cart_count|event_type|加购/.test(doc)) score += 115;
    if (/加购|cart/.test(text) && !/cart_count|event_type|加购/.test(doc)) score -= 105;
    if (key.includes("dwb_product_wide") && !/view_count|buyer_count|order_count|浏览|购买用户|订单数/.test(doc)) score -= 90;
    if (key.includes("order_daily")) score -= 70;
  }
  if (/设备类型|设备|device/.test(text)) {
    if (/device|设备类型|设备/.test(doc)) score += 180;
    if (/event_type|行为类型|浏览|加购/.test(doc)) score += 90;
    if (key.includes("dwd_behavior_fact")) score += 180;
    if (key.includes("dwd_order_detail_fact") || key.includes("dws_product_daily")) score += 40;
    if (!/device|设备/.test(doc)) score -= 260;
  }
  if (/会员等级|用户等级|user[_\s-]*level|member[_\s-]*level/.test(text)) {
    if (/user_level|会员等级|用户等级/.test(doc)) score += 190;
    if (key.includes("dwb_order_wide") || key.includes("dwb_user_wide") || key.includes("dim_user")) score += 140;
    if (key.includes("dwd_order_fact")) score += 35;
    if (/value_segment|用户价值分层/.test(doc) && !/user_level|会员等级|用户等级/.test(doc)) score -= 150;
    if (!/user_level|会员等级|用户等级/.test(doc)) score -= 240;
    if (!/user_id|用户id|user_level|会员等级|用户等级/.test(doc)) score -= 180;
  }
  if (/退款原因|退货原因|refund[_\s-]*reason/.test(text)) {
    if (/refund_reason|退款原因|退货原因/.test(doc)) score += 210;
    if (key.includes("dwd_refund_fact") || key.includes("ods_order_refund")) score += 150;
    if (!/refund_reason|退款原因|退货原因/.test(doc)) score -= 220;
  }
  if (/仓库|warehouse/.test(text)) {
    if (/warehouse_id|仓库/.test(doc)) score += 180;
    if (key.includes("dwd_inventory_fact") || key.includes("ods_product_inventory")) score += 120;
    if (!/warehouse_id|仓库/.test(doc)) score -= 150;
  }
  if (/注册渠道|拉新渠道|新用户渠道|register[_\s-]*channel/.test(text)) {
    if (/register_channel|注册渠道|拉新渠道/.test(doc)) score += 120;
    if (key.includes("dws_user_channel_daily")) score += 140;
    if (key.includes("dim_user")) score += 80;
    if (key.includes("dwd_behavior_fact")) score += 60;
    if (key.includes("dwd_order_fact")) score += 45;
    if (!/register_channel|注册渠道|拉新渠道/.test(doc) && /marketing|投放|channel_name|下单渠道|支付渠道/.test(doc)) score -= 120;
  }
  if (/省份|地区|region|province|area/.test(text)) {
    if (/province|region|area|省份|地区/.test(doc)) score += 115;
    if (key.includes("dwd_order_fact") || key.includes("dwb_order_wide")) score += 70;
    if (key.includes("dim_user")) score += 180;
    if (key.startsWith("ods.")) score -= 120;
    if (!/province|region|area|省份|地区|city|城市/.test(doc)) score -= 220;
  }
  if (/roi|投产比|投入产出/.test(text) && /spend|roi|order_amount|投放|花费|收入/.test(doc)) score += 55;
  if (/明细|dwd|两张|join/.test(text) && key.startsWith("dwd.")) score += 25;
  if (/汇总|趋势|排名|top/.test(text) && key.startsWith("dws.")) score += 18;
  return score;
}

function tokenOverlapScore(doc, queryTokens) {
  if (!queryTokens.size) return 0;
  let score = 0;
  const docTokens = new Set(tokenizeRetrievalText(doc));
  for (const token of queryTokens) {
    if (docTokens.has(token)) score += 3;
  }
  return Math.min(score, 90);
}

function lineageScore(tableKeyValue, lineageSnapshot, queryTokens) {
  if (!lineageSnapshot?.available || !queryTokens.size) return 0;
  const text = lineageSnapshot.tableText(tableKeyValue);
  if (!text) return 0;
  const tokens = new Set(tokenizeRetrievalText(text));
  let score = 0;
  for (const token of queryTokens) {
    if (tokens.has(token)) score += 6;
  }
  return Math.min(score, 120);
}

function exactPhraseBonus(document, query) {
  const text = normalizeText(`${document.title ?? ""} ${document.text ?? ""}`);
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery || !text) return 0;
  let score = 0;
  for (const phrase of importantPhrases(normalizedQuery)) {
    if (phrase.length >= 2 && text.includes(phrase)) score += 1.5;
  }
  return score;
}

function importantPhrases(text) {
  return [
    ...new Set([
      ...Array.from(text.matchAll(/[a-z0-9_]{3,}/g)).map((match) => match[0]),
      ...Array.from(text.matchAll(/[\u4e00-\u9fff]{2,}/g)).map((match) => match[0])
    ])
  ];
}

function frequencyMap(tokens) {
  const map = new Map();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
}

function tableDocumentText(table) {
  return normalizeText(
    [
      table.schema_name,
      table.table_name,
      table.table_comment,
      ...(table.columns ?? []).flatMap((column) => [column.name, column.data_type, column.comment, ...(column.sample_values ?? [])])
    ].join(" ")
  );
}

function tableHasColumn(table, columnName) {
  const normalized = normalizeText(columnName);
  return (table.columns ?? []).some((column) => normalizeText(column.name) === normalized);
}

function hasAnyColumn(table, names) {
  return names.some((name) => tableHasColumn(table, name));
}

function documentKindWeight(kind) {
  if (kind === "table" || kind === "lineage_table") return 1;
  if (kind === "semantic_field") return 0.92;
  if (kind === "column" || kind === "lineage_column") return 0.82;
  if (kind === "term") return 0.65;
  return 0.7;
}

function removeRetrievalNoise(text) {
  return String(text)
    .replace(/最近|近|过去|排名|排行|top\s*\d*|最高|最低|最多|最少|趋势|每日|每天|各/g, " ")
    .replace(/\d+\s*天/g, " ")
    .replace(/\s+/g, " ");
}

function normalizeText(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function tableKey(table) {
  return `${table.schema_name}.${table.table_name}`;
}

function dedupe(items) {
  return [...new Set(items.filter(Boolean))];
}

const STOP_TOKENS = new Set([
  "的",
  "和",
  "与",
  "各",
  "按",
  "看",
  "查",
  "查询",
  "最近",
  "过去",
  "排名",
  "排行",
  "top",
  "天",
  "as",
  "by",
  "the",
  "and",
  "or"
]);
