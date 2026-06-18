const METRIC_DEFINITIONS = [
  {
    id: "gmv",
    label: "GMV",
    aliases: [/gmv/i, /成交金额|交易金额|销售额|支付金额|实付金额|实付/],
    preferredColumns: ["actual_amount", "gmv", "pay_amount", "order_amount"],
    invalidSqlPatterns: [/SUM\s*\(\s*`?refund_amount`?\s*\)\s+AS\s+gmv/i],
    guidance: "GMV 默认优先使用实付金额，例如 actual_amount；缺少实付字段时再退回 order_amount。"
  },
  {
    id: "order_amount",
    label: "订单金额",
    aliases: [/订单金额|下单金额|原始订单金额/],
    preferredColumns: ["order_amount", "actual_amount", "gmv"],
    invalidSqlPatterns: [],
    guidance: "用户明确问订单金额时，保留原始 order_amount 口径，不自动替换为实付 GMV。"
  },
  {
    id: "marketing_roi",
    label: "营销 ROI",
    aliases: [/roi|roas|投产比|投入产出|营销.*回报|投放.*回报|广告.*回报/i],
    preferredColumns: ["spend_amount", "marketing_spend", "order_amount", "gmv", "actual_amount"],
    invalidSqlPatterns: [/SUM\s*\(\s*`?roi`?\s*\)/i, /AVG\s*\(\s*`?roi`?\s*\)/i],
    guidance: "ROI 必须按 SUM(revenue) / SUM(spend) 重新计算，不能直接 SUM(roi) 或 AVG(roi)。"
  },
  {
    id: "refund_rate",
    label: "退款率",
    aliases: [/退款率|退货率|退单率|退款.*占比|refund[_\s-]*rate|return[_\s-]*rate/i],
    preferredColumns: ["refund_amount", "actual_amount", "order_amount", "pay_amount", "paid_amount", "is_refunded", "order_id"],
    invalidSqlPatterns: [/SUM\s*\(\s*`?refund_rate`?\s*\)/i, /AVG\s*\(\s*`?refund_rate`?\s*\)/i],
    guidance: "金额退款率用 SUM(refund_amount) / SUM(actual_amount、order_amount、pay_amount 或 paid_amount)；订单退款率用退款订单数 / 总订单数。"
  },
  {
    id: "refund_order_count",
    label: "退款订单数",
    aliases: [/退款订单数|退款订单量|退款单量|退款单数|退单数|refund(ed)?\s*orders?/i],
    preferredColumns: ["order_id", "refund_amount", "refund_reason", "stat_date"],
    invalidSqlPatterns: [],
    guidance: "退款订单数必须按订单粒度计算，优先使用 COUNT(DISTINCT order_id)；refund_id 表示退款单数，不能替代退款订单数。"
  },
  {
    id: "average_order_value",
    label: "客单价",
    aliases: [/客单价|平均客单价|平均订单金额|单均金额|笔单价|aov|average\s+order\s+value/i],
    preferredColumns: ["actual_amount", "gmv", "order_amount", "paid_order_count", "order_count", "order_id"],
    invalidSqlPatterns: [/AVG\s*\(\s*`?actual_amount`?\s*\)/i, /AVG\s*\(\s*`?order_amount`?\s*\)/i],
    guidance: "客单价要按交易金额 / 订单数重新计算，不能用用户数、购买用户数或预计算均值当分母。"
  },
  {
    id: "behavior_event_conversion",
    label: "行为事件转化",
    aliases: [/浏览.*加购.*(?:购买|转化)|加购.*购买.*转化|浏览次数|加购次数|behavior[_\s-]*conversion|event[_\s-]*conversion/i],
    preferredColumns: ["event_type", "device", "user_id", "product_id", "stat_date", "event_time"],
    invalidSqlPatterns: [],
    guidance: "浏览、加购、购买转化属于行为事件口径，应优先基于行为事实表的 event_type 计算各事件次数/用户数；不要把商品日汇总指标直接 JOIN 到行为日志后按设备分组，以免放大汇总值。"
  }
];

const DIMENSION_DEFINITIONS = [
  {
    id: "payment_channel",
    label: "支付渠道",
    semanticRole: "payment_channel",
    aliases: [/支付渠道|支付方式|支付通道|收款渠道|pay[_\s-]*channel|payment[_\s-]*(?:channel|method|type)/i],
    columnHints: [/pay_?channel|payment_?channel|pay_?type|payment_?method/i, /支付渠道|支付方式|支付通道|收款渠道/],
    forbiddenFallbackRoles: ["order_channel", "marketing_channel", "traffic_channel", "generic_channel"]
  },
  {
    id: "order_channel",
    label: "下单渠道",
    semanticRole: "order_channel",
    aliases: [/下单渠道|订单渠道|交易渠道|销售渠道/i],
    columnHints: [/channel/i, /下单渠道|订单渠道|交易渠道|销售渠道/],
    forbiddenFallbackRoles: ["payment_channel", "marketing_channel"]
  },
  {
    id: "marketing_channel",
    label: "投放渠道",
    semanticRole: "marketing_channel",
    aliases: [/投放渠道|营销渠道|广告渠道/i],
    columnHints: [/channel/i, /投放渠道|营销渠道|广告渠道/],
    forbiddenFallbackRoles: ["payment_channel", "order_channel"]
  },
  {
    id: "traffic_channel",
    label: "访问/注册渠道",
    semanticRole: "traffic_channel",
    aliases: [/注册渠道|拉新渠道|新用户渠道|访问渠道|流量来源|register[_\s-]*channel|traffic[_\s-]*channel|source[_\s-]*channel/i],
    columnHints: [/register_?channel|traffic_?channel|source_?channel/i, /注册渠道|拉新渠道|访问渠道|流量来源/],
    forbiddenFallbackRoles: ["payment_channel", "order_channel", "marketing_channel"]
  },
  { id: "channel", label: "渠道", semanticRole: "generic_channel", aliases: [/渠道|channel|来源/i], columnHints: [/channel/i, /渠道|来源/] },
  { id: "category", label: "品类", aliases: [/品类|类目|分类|category/i], columnHints: [/category|cate/i, /品类|类目|分类/] },
  { id: "brand", label: "品牌", aliases: [/品牌|brand/i], columnHints: [/brand/i, /品牌/] },
  { id: "city", label: "城市", aliases: [/城市|city/i], columnHints: [/city/i, /城市/] },
  { id: "region", label: "地区", aliases: [/省份|地区|region|province|area/i], columnHints: [/province|region|area/i, /省份|地区/] },
  { id: "store", label: "门店", aliases: [/门店|店铺|store|shop/i], columnHints: [/store|shop/i, /门店|店铺/] },
  { id: "segment", label: "用户分层", aliases: [/用户分层|segment|tier/i], columnHints: [/segment|tier/i, /用户分层/] },
  { id: "member_level", label: "会员等级", aliases: [/会员等级|用户等级|user[_\s-]*level|member[_\s-]*level/i], columnHints: [/user_?level|member_?level/i, /会员等级|用户等级/] },
  { id: "device", label: "设备类型", aliases: [/设备类型|设备|device/i], columnHints: [/device/i, /设备类型|设备/] },
  { id: "refund_reason", label: "退款原因", aliases: [/退款原因|退货原因|refund[_\s-]*reason/i], columnHints: [/refund_?reason/i, /退款原因|退货原因/] },
  { id: "warehouse", label: "仓库", aliases: [/仓库|warehouse/i], columnHints: [/warehouse/i, /仓库/] }
];

const SPECIFIC_CHANNEL_DIMENSIONS = new Set(["payment_channel", "order_channel", "marketing_channel"]);
const FIELD_ROLE_LABELS = {
  payment_channel: "支付渠道",
  order_channel: "下单渠道",
  marketing_channel: "投放渠道",
  traffic_channel: "访问/注册渠道",
  generic_channel: "泛渠道",
  category: "品类",
  brand: "品牌",
  city: "城市",
  region: "地区",
  store: "门店",
  segment: "用户分层",
  member_level: "会员等级",
  device: "设备类型",
  refund_reason: "退款原因",
  warehouse: "仓库"
};

export function getMetricDefinitions() {
  return METRIC_DEFINITIONS.map((definition) => ({ ...definition }));
}

export function analyzeSemanticQuestion(question) {
  const text = String(question ?? "");
  const metrics = METRIC_DEFINITIONS.filter((definition) => definition.aliases.some((pattern) => pattern.test(text)));
  const dimensions = dedupeDimensions(DIMENSION_DEFINITIONS.filter((definition) => definition.aliases.some((pattern) => pattern.test(text))));
  const dayMatch = text.match(/(?:最近|近|过去)\s*(\d+)\s*天/i);
  const wantsTrend = /每天|每日|按天|日趋势|趋势|daily/i.test(text);
  const wantsRanking = /排名|排行|top\s*\d*|最高|最低|最多|最少/i.test(text);
  const wantsBreakdown = /拆分|分布|占比|结构|各|by\s+[a-z_]+/i.test(text);
  const refundBasis = /订单退款率|退款订单率|退单率|退款单率|退款订单数|退款单量|refund(ed)?\s*orders?/i.test(text)
    ? "order"
    : metrics.some((metric) => metric.id === "refund_rate")
    ? "amount"
    : null;

  return {
    metrics: metrics.map(renderMetricHint),
    dimensions: dimensions.map(renderDimensionHint),
    requiredSemanticRoles: dimensions
      .filter((dimension) => dimension.enforceRequiredRole || dimension.forbiddenFallbackRoles?.length)
      .map((dimension) => dimension.semanticRole ?? dimension.id),
    forbiddenFallbackRoles: [
      ...new Set(dimensions.flatMap((dimension) => dimension.forbiddenFallbackRoles ?? []))
    ],
    time: {
      days: dayMatch ? Number(dayMatch[1]) : null,
      wantsTrend
    },
    shape: {
      wantsRanking,
      wantsBreakdown
    },
    assumptions: buildAssumptions({ metrics, refundBasis }),
    criticRules: metrics.flatMap((metric) =>
      metric.invalidSqlPatterns.map((pattern) => ({
        metric: metric.id,
        label: metric.label,
        pattern,
        message: metric.guidance
      }))
    )
  };
}

export function renderSemanticHintsForPrompt(semanticHints) {
  if (!semanticHints?.metrics?.length && !semanticHints?.dimensions?.length) return "";
  const lines = ["## 语义层约束"];
  for (const metric of semanticHints.metrics ?? []) {
    lines.push(`- 指标 ${metric.label}: ${metric.guidance}`);
    if (metric.preferredColumns.length) lines.push(`  候选字段: ${metric.preferredColumns.join(", ")}`);
  }
  for (const dimension of semanticHints.dimensions ?? []) {
    lines.push(`- 维度 ${dimension.label}: 必须使用语义角色 ${dimension.semanticRole} 的字段；候选字段线索 ${dimension.columnHintLabels.join(", ")}`);
    if (dimension.forbiddenFallbackRoles.length) {
      lines.push(`  不可用这些语义冒充: ${dimension.forbiddenFallbackRoles.join(", ")}`);
    }
  }
  for (const assumption of semanticHints.assumptions ?? []) {
    lines.push(`- 默认假设: ${assumption}`);
  }
  return lines.join("\n");
}

function renderMetricHint(definition) {
  return {
    id: definition.id,
    label: definition.label,
    preferredColumns: [...definition.preferredColumns],
    guidance: definition.guidance
  };
}

function renderDimensionHint(definition) {
  return {
    id: definition.id,
    label: definition.label,
    semanticRole: definition.semanticRole ?? definition.id,
    columnHintLabels: definition.columnHints.map(String),
    forbiddenFallbackRoles: [...(definition.forbiddenFallbackRoles ?? [])]
  };
}

export function buildSemanticIndex(catalog = { tables: [] }) {
  const fields = [];
  for (const table of catalog.tables ?? []) {
    for (const column of table.columns ?? []) {
      for (const role of inferColumnSemanticRoles(table, column)) {
        fields.push({
          schema_name: table.schema_name,
          table_name: table.table_name,
          table_comment: table.table_comment ?? "",
          column_name: column.name,
          column_comment: column.comment ?? "",
          role: role.id,
          label: role.label,
          confidence: role.confidence,
          source: role.source
        });
      }
    }
  }
  return { fields };
}

export function inferColumnSemanticRoles(table = {}, column = {}) {
  const tableText = normalizeSemanticText(`${table.schema_name ?? ""} ${table.table_name ?? ""} ${table.table_comment ?? ""}`);
  const columnText = normalizeSemanticText(`${column.name ?? ""} ${column.comment ?? ""}`);
  const name = normalizeSemanticText(column.name ?? "");
  const roles = [
    scorePaymentChannel({ tableText, columnText, name }),
    scoreOrderChannel({ tableText, columnText, name }),
    scoreMarketingChannel({ tableText, columnText, name }),
    scoreTrafficChannel({ tableText, columnText, name }),
    scoreGenericChannel({ columnText, name }),
    scoreSimpleRole({ id: "category", columnText, name, patterns: [/category|cate/, /品类|类目|分类/], exactNames: ["category_l1", "category", "primary_category_l1"] }),
    scoreSimpleRole({ id: "brand", columnText, name, patterns: [/brand/, /品牌/], exactNames: ["brand_name", "brand"] }),
    scoreSimpleRole({ id: "city", columnText, name, patterns: [/city/, /城市/], exactNames: ["city"] }),
    scoreSimpleRole({ id: "region", columnText, name, patterns: [/province|region|area/, /省份|地区/], exactNames: ["province", "region", "area"] }),
    scoreSimpleRole({ id: "store", columnText, name, patterns: [/store|shop/, /门店|店铺/], exactNames: ["store_name", "shop_name", "store"] }),
    scoreSimpleRole({ id: "segment", columnText, name, patterns: [/segment|tier/, /用户分层/], exactNames: ["value_segment", "segment"] }),
    scoreSimpleRole({ id: "member_level", columnText, name, patterns: [/user_?level|member_?level/, /会员等级|用户等级/], exactNames: ["user_level"] }),
    scoreSimpleRole({ id: "device", columnText, name, patterns: [/device/, /设备类型|设备/], exactNames: ["device"] }),
    scoreSimpleRole({ id: "refund_reason", columnText, name, patterns: [/refund_?reason/, /退款原因|退货原因/], exactNames: ["refund_reason"] }),
    scoreSimpleRole({ id: "warehouse", columnText, name, patterns: [/warehouse/, /仓库/], exactNames: ["warehouse_id", "warehouse"] })
  ].filter(Boolean);

  const hasSpecificChannel = roles.some((role) => ["payment_channel", "order_channel", "marketing_channel", "traffic_channel"].includes(role.id));
  return roles
    .filter((role) => role.id !== "generic_channel" || !hasSpecificChannel || role.confidence >= 0.75)
    .sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
}

export function tableHasSemanticRole(table, roleId) {
  return (table.columns ?? []).some((column) => inferColumnSemanticRoles(table, column).some((role) => role.id === roleId));
}

export function findSemanticColumns(table, roleId) {
  return (table.columns ?? [])
    .map((column) => ({
      column,
      role: inferColumnSemanticRoles(table, column).find((item) => item.id === roleId) ?? null
    }))
    .filter((item) => item.role)
    .sort((a, b) => b.role.confidence - a.role.confidence)
    .map((item) => item.column);
}

function dedupeDimensions(dimensions) {
  const hasSpecificChannel = dimensions.some((dimension) => SPECIFIC_CHANNEL_DIMENSIONS.has(dimension.id));
  return dimensions.filter((dimension) => !(hasSpecificChannel && dimension.id === "channel"));
}

function scorePaymentChannel({ tableText, columnText, name }) {
  let score = 0;
  if (["pay_channel", "payment_channel"].includes(name)) score += 95;
  if (/pay_?channel|payment_?channel|pay_?type|payment_?method/.test(name)) score += 72;
  if (/支付渠道|支付方式|支付通道|收款渠道/.test(columnText)) score += 88;
  if (/channel|渠道/.test(columnText) && /payment|pay|支付/.test(tableText)) score += 52;
  if (/paid_?order|支付订单数|pay_status|支付状态|amount|金额|time|时间|date|日期/.test(columnText) && !/channel|渠道|方式|通道/.test(columnText)) score -= 80;
  return renderRoleScore("payment_channel", score, "comment+name+table");
}

function scoreOrderChannel({ tableText, columnText, name }) {
  let score = 0;
  if (/下单渠道|订单渠道|交易渠道|销售渠道/.test(columnText)) score += 88;
  if (name === "order_channel") score += 86;
  if (name === "channel_name" && /order|订单|下单|dwd_order|dws_order|dwb_order/.test(tableText)) score += 48;
  if (/支付渠道|投放渠道|营销渠道|访问渠道|注册渠道/.test(columnText)) score -= 95;
  return renderRoleScore("order_channel", score, "comment+name+table");
}

function scoreMarketingChannel({ tableText, columnText, name }) {
  let score = 0;
  if (/投放渠道|营销渠道|广告渠道/.test(columnText)) score += 88;
  if (name === "marketing_channel") score += 86;
  if (name === "channel_name" && /marketing|campaign|ad|营销|投放|广告/.test(tableText)) score += 48;
  if (/支付渠道|下单渠道|订单渠道|访问渠道|注册渠道/.test(columnText)) score -= 95;
  return renderRoleScore("marketing_channel", score, "comment+name+table");
}

function scoreTrafficChannel({ tableText, columnText, name }) {
  let score = 0;
  if (/访问渠道|注册渠道|来源渠道|流量渠道/.test(columnText)) score += 82;
  if (/register_?channel|traffic_?channel|source_?channel/.test(name)) score += 76;
  if (name === "channel_name" && /behavior|traffic|visit|register|行为|访问|注册/.test(tableText)) score += 42;
  if (/支付渠道|下单渠道|订单渠道|投放渠道|营销渠道/.test(columnText)) score -= 95;
  return renderRoleScore("traffic_channel", score, "comment+name+table");
}

function scoreGenericChannel({ columnText, name }) {
  let score = 0;
  if (/channel/.test(name)) score += 56;
  if (/渠道|来源/.test(columnText)) score += 44;
  return renderRoleScore("generic_channel", score, "comment+name");
}

function scoreSimpleRole({ id, columnText, name, patterns, exactNames }) {
  let score = exactNames.includes(name) ? 82 : 0;
  for (const pattern of patterns) {
    if (pattern.test(columnText)) score += 42;
  }
  if (/date|time|日期|时间/.test(columnText)) score -= 45;
  return renderRoleScore(id, score, "comment+name");
}

function renderRoleScore(id, score, source) {
  if (score < 50) return null;
  return {
    id,
    label: FIELD_ROLE_LABELS[id] ?? id,
    confidence: Math.min(0.99, Number((score / 100).toFixed(2))),
    source
  };
}

function normalizeSemanticText(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase();
}

function buildAssumptions({ metrics, refundBasis }) {
  const assumptions = [];
  if (metrics.some((metric) => metric.id === "refund_rate") && refundBasis === "amount") {
    assumptions.push("未明确订单退款率时，默认按金额退款率理解。");
  }
  if (metrics.some((metric) => metric.id === "gmv")) {
    assumptions.push("GMV 默认优先使用实付金额。");
  }
  return assumptions;
}
