import { validateReadOnlySql, validateSqlAgainstCatalog } from "./security.mjs";
import { buildSemanticIndex } from "./semantic-layer.mjs";

export function critiqueSql({ sql, question, catalog, semanticHints }) {
  const findings = [];
  const readOnly = validateReadOnlySql(sql);
  if (!readOnly.ok) {
    findings.push({
      severity: "blocker",
      code: "not_read_only",
      message: readOnly.reason
    });
  }

  const schema = readOnly.ok
    ? validateSqlAgainstCatalog(sql, catalog)
    : { ok: false, reason: "SQL 未通过只读校验，跳过 schema 校验。", checked: false, references: { tables: [], columns: [] } };
  if (readOnly.ok && !schema.ok) {
    findings.push({
      severity: "blocker",
      code: "schema_mismatch",
      message: schema.reason
    });
  }

  for (const rule of semanticHints?.criticRules ?? []) {
    if (rule.pattern.test(sql)) {
      findings.push({
        severity: "blocker",
        code: `invalid_${rule.metric}_formula`,
        message: rule.message
      });
    }
  }

  findings.push(...critiqueMetricShape({ sql, question, semanticHints }));
  findings.push(...critiqueSemanticDimensions({ sql, catalog, semanticHints }));

  return {
    ok: !findings.some((finding) => finding.severity === "blocker"),
    findings,
    readOnly,
    schema
  };
}

function critiqueSemanticDimensions({ sql, catalog, semanticHints }) {
  const findings = [];
  const requiredRoles = semanticHints?.requiredSemanticRoles ?? [];
  if (!requiredRoles.length) return findings;

  const semanticIndex = buildSemanticIndex(catalog);
  for (const requiredRole of requiredRoles) {
    const availableFields = semanticIndex.fields.filter((field) => field.role === requiredRole);
    if (!availableFields.length) {
      findings.push({
        severity: "blocker",
        code: `missing_${requiredRole}_field`,
        message: `当前 catalog 中没有识别到 ${requiredRole} 语义字段，不能可靠回答该维度问题。`
      });
      continue;
    }

    if (sqlReferencesSemanticRole(sql, catalog, requiredRole, semanticIndex)) continue;

    const fallbackRoles = semanticHints.forbiddenFallbackRoles ?? [];
    const usedFallbacks = fallbackRoles.filter((role) => sqlReferencesSemanticRole(sql, catalog, role, semanticIndex, { excludeRoles: [requiredRole] }));
    findings.push({
      severity: "blocker",
      code: `${requiredRole}_semantic_mismatch`,
      message: usedFallbacks.length
        ? `用户问题需要 ${requiredRole} 语义字段，但 SQL 使用了 ${usedFallbacks.join("、")} 相关字段代替。`
        : `用户问题需要 ${requiredRole} 语义字段，但 SQL 没有引用对应字段。`
    });
  }
  return findings;
}

function critiqueMetricShape({ sql, question, semanticHints }) {
  const findings = [];
  const normalizedSql = String(sql ?? "");
  const metricIds = new Set((semanticHints?.metrics ?? []).map((metric) => metric.id));
  const dimensionIds = new Set((semanticHints?.dimensions ?? []).map((dimension) => dimension.id));

  if (metricIds.has("average_order_value")) {
    const shouldValidateAov =
      metricIds.size === 1 || /aov|avg_order_value|average_order_value|客单价/i.test(normalizedSql);
    if (shouldValidateAov && !/\/\s*(SUM|COUNT)\s*\(/i.test(normalizedSql)) {
      findings.push({
        severity: "blocker",
        code: "aov_missing_denominator",
        message: "客单价必须按交易金额 / 订单数重新计算，SQL 中没有看到订单数分母。"
      });
    }
    if (shouldValidateAov && /buyer_count|user_count|购买用户|用户数/i.test(normalizedSql)) {
      findings.push({
        severity: "blocker",
        code: "aov_user_denominator",
        message: "客单价不能使用用户数或购买用户数作为分母。"
      });
    }
  }

  if (metricIds.has("marketing_roi")) {
    if (!/\/\s*SUM\s*\(\s*`?(spend_amount|marketing_spend|cost_amount)`?\s*\)/i.test(normalizedSql)) {
      findings.push({
        severity: "blocker",
        code: "roi_missing_spend_denominator",
        message: "营销 ROI 必须按收入 / 投放花费重新计算，SQL 中没有看到投放花费分母。"
      });
    }
  }

  if (metricIds.has("refund_rate")) {
    const asksOrderBasis = /订单退款率|退款订单率|退单率|退款单率|退款订单数|退款单量/i.test(question);
    const hasOrderBasis = /COUNT\s*\(\s*DISTINCT/i.test(normalizedSql) || /refunded_orders|total_orders/i.test(normalizedSql);
    const hasAmountBasis = /refund_amount/i.test(normalizedSql) && /actual_amount|order_amount|pay_amount|paid_amount|gmv/i.test(normalizedSql);
    if (asksOrderBasis && !hasOrderBasis) {
      findings.push({
        severity: "blocker",
        code: "refund_order_basis_missing",
        message: "用户询问订单退款率时，应使用退款订单数 / 总订单数。"
      });
    }
    if (!asksOrderBasis && !hasAmountBasis && !hasOrderBasis) {
      findings.push({
        severity: "blocker",
        code: "refund_rate_basis_missing",
        message: "退款率 SQL 必须明确金额分子分母或订单分子分母。"
      });
    }
  }

  if (metricIds.has("refund_order_count")) {
    const hasRefundOrderCount = /COUNT\s*\(\s*DISTINCT[\s\S]{0,160}?`?order_id`?[\s\S]{0,80}?\)/i.test(normalizedSql);
    if (!hasRefundOrderCount) {
      findings.push({
        severity: "blocker",
        code: "refund_order_count_requires_order_id",
        message: "退款订单数必须使用 COUNT(DISTINCT order_id) 按订单粒度统计，不能用 refund_id 代替。"
      });
    }
  }

  if (metricIds.has("behavior_event_conversion") && !/event_type/i.test(normalizedSql)) {
    findings.push({
      severity: "blocker",
      code: "behavior_conversion_requires_event_type",
      message: "浏览、加购、购买转化必须基于行为事件 event_type 计算，不能只使用预聚合指标按设备分组。"
    });
  }

  if (semanticHints?.time?.wantsTrend && !/GROUP BY\s+[^;\n]*(stat_date|date|day)/i.test(normalizedSql)) {
    findings.push({
      severity: "blocker",
      code: "trend_missing_date_group",
      message: "趋势问题必须按日期字段分组。"
    });
  }

  if (dimensionIds.has("brand") && /channel_name/i.test(normalizedSql) && !/brand/i.test(normalizedSql)) {
    findings.push({
      severity: "blocker",
      code: "brand_substituted_by_channel",
      message: "用户询问品牌维度时，不能用渠道字段代替。"
    });
  }

  return findings;
}

function sqlReferencesSemanticRole(sql, catalog, role, semanticIndex = buildSemanticIndex(catalog), { excludeRoles = [] } = {}) {
  const refs = extractSqlTableRefs(sql, catalog);
  const fields = semanticIndex.fields.filter((field) => {
    if (field.role !== role) return false;
    if (!refs.byKey.has(tableKey(field))) return false;
    if (!excludeRoles.length) return true;
    const rolesForField = semanticIndex.fields
      .filter((item) => item.schema_name === field.schema_name && item.table_name === field.table_name && item.column_name === field.column_name)
      .map((item) => item.role);
    return !excludeRoles.some((excludedRole) => rolesForField.includes(excludedRole));
  });
  return fields.some((field) => sqlReferencesField(sql, refs, field));
}

function extractSqlTableRefs(sql, catalog = { tables: [] }) {
  const byKey = new Set();
  const aliasesByKey = new Map();
  const tablesByName = new Map((catalog.tables ?? []).map((table) => [String(table.table_name).toLowerCase(), table]));
  const tablesByQualifiedName = new Map(
    (catalog.tables ?? []).map((table) => [`${String(table.schema_name).toLowerCase()}.${String(table.table_name).toLowerCase()}`, table])
  );
  const tablePattern =
    /\b(?:from|join)\s+((?:`?([A-Za-z_][\w$]*)`?\s*\.\s*)?`?([A-Za-z_][\w$]*)`?)(?:\s+(?:as\s+)?`?([A-Za-z_][\w$]*)`?)?/gi;
  const reservedAliases = new Set(["where", "join", "left", "right", "inner", "full", "cross", "on", "group", "order", "limit"]);
  for (const match of String(sql ?? "").matchAll(tablePattern)) {
    const schemaName = match[2]?.toLowerCase() ?? "";
    const tableName = match[3]?.toLowerCase() ?? "";
    const alias = match[4]?.toLowerCase() ?? "";
    const table = schemaName ? tablesByQualifiedName.get(`${schemaName}.${tableName}`) : tablesByName.get(tableName);
    if (!table) continue;
    const key = tableKey(table);
    byKey.add(key);
    const aliases = aliasesByKey.get(key) ?? new Set();
    aliases.add(String(table.table_name).toLowerCase());
    if (alias && !reservedAliases.has(alias)) aliases.add(alias);
    aliasesByKey.set(key, aliases);
  }
  return { byKey, aliasesByKey };
}

function sqlReferencesField(sql, refs, field) {
  const normalizedSql = String(sql ?? "");
  const key = tableKey(field);
  const aliases = refs.aliasesByKey.get(key) ?? new Set();
  const column = escapeRegex(field.column_name);
  const schema = escapeRegex(field.schema_name);
  const table = escapeRegex(field.table_name);
  if (new RegExp(`\`?${schema}\`?\\s*\\.\\s*\`?${table}\`?\\s*\\.\\s*\`?${column}\`?`, "i").test(normalizedSql)) return true;
  for (const alias of aliases) {
    if (new RegExp(`\`?${escapeRegex(alias)}\`?\\s*\\.\\s*\`?${column}\`?`, "i").test(normalizedSql)) return true;
  }
  if (refs.byKey.size === 1 && new RegExp(`(?:^|[^\\w$])\`?${column}\`?(?:$|[^\\w$])`, "i").test(normalizedSql)) return true;
  return false;
}

function tableKey(item) {
  return `${String(item.schema_name).toLowerCase()}.${String(item.table_name).toLowerCase()}`;
}

function escapeRegex(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
