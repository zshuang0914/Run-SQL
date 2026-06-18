const METRIC_PATTERNS = [
  /gmv|交易额|成交额|销售额|订单金额|下单金额|支付金额|收入|营收/i,
  /退款金额|净支付金额|库存数量|锁定库存|库存数/i,
  /订单数|支付单量|退款订单数|退款单数|销量|件数|浏览次数|加购次数|曝光次数|点击次数|count|qty/i,
  /用户数|活跃用户|新增用户|购买用户|访客数|uv|pv/i,
  /转化率|退款率|支付成功率|点击率|客单价|复购率|roi|留存/i
];

const TIME_RANGE_PATTERNS = [
  /最近\s*\d+\s*天|近\s*\d+\s*天|过去\s*\d+\s*天/i,
  /最近\s*\d+\s*周|近\s*\d+\s*周|最近\s*\d+\s*个月|近\s*\d+\s*个月/i,
  /今天|昨天|前天|本周|上周|本月|上月|本季度|上季度|今年|去年/i,
  /\d{4}[-/]\d{1,2}[-/]\d{1,2}/,
  /\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*(?:日|号)?/,
  /\d{1,2}\s*月\s*\d{1,2}\s*(?:日|号)?/
];

const DIMENSION_PATTERNS = [
  /渠道|品类|类目|分类|商品|品牌|城市|省份|地区|门店|店铺|仓库|来源|设备|退款原因|退货原因|用户分层|会员等级/i,
  /channel|category|product|sku|brand|city|province|region|store|warehouse|device|refund[_\s-]*reason|segment/i
];

const SHAPE_PATTERNS = {
  trend: /趋势|按天|每日|每天|按周|按月|line|daily|weekly|monthly/i,
  ranking: /排名|排行|top\s*\d*|最高|最低|最多|最少/i,
  distribution: /分布|占比|比例|结构/i,
  comparison: /对比|比较|vs|versus/i
};

const ENTITY_PATTERN = /订单|用户|商品|销售|收入|支付|退款|流量|渠道|品类|库存|门店/i;
const ANALYSIS_REQUEST_PATTERN = /分析|报告|总结|洞察|诊断|异常|原因|建议|复盘|经营情况|运营情况|业务情况|数据情况|数据怎么样|帮我看看|看一下/i;
const GENERIC_DATA_PATTERN = /这(?:些)?数据|当前数据|整体数据|最近\s*\d+\s*天的数据|近\s*\d+\s*天的数据|业务|经营|运营|大盘|整体/i;

function buildSuggestion(metricLabel, timeLabel, dimensionLabel) {
  return [
    metricLabel && timeLabel ? `看${timeLabel}${metricLabel}` : null,
    metricLabel && dimensionLabel ? `看${metricLabel}按${dimensionLabel}拆分` : null,
    metricLabel && timeLabel && dimensionLabel ? `看${timeLabel}${metricLabel}按${dimensionLabel}拆分` : null
  ].filter(Boolean);
}

function detectMetric(text) {
  if (/gmv|交易额|成交额|销售额|订单金额|下单金额|支付金额|收入|营收/i.test(text)) return "GMV";
  if (/退款金额/i.test(text)) return "退款金额";
  if (/库存数量|锁定库存|库存数/i.test(text)) return "库存数量";
  if (/订单数|支付单量|销量|件数|count|qty/i.test(text)) return "订单数";
  if (/用户数|活跃用户|新增用户|访客数|uv|pv/i.test(text)) return "用户数";
  if (/转化率/i.test(text)) return "转化率";
  if (/退款率/i.test(text)) return "退款率";
  if (/支付成功率/i.test(text)) return "支付成功率";
  if (/点击率/i.test(text)) return "点击率";
  if (/客单价/i.test(text)) return "客单价";
  if (/复购率/i.test(text)) return "复购率";
  return "";
}

function detectEntityLabel(text) {
  if (/订单/.test(text)) return "订单";
  if (/用户/.test(text)) return "用户";
  if (/商品/.test(text)) return "商品";
  if (/渠道/.test(text)) return "渠道";
  if (/品类|类目|分类/.test(text)) return "品类";
  return "业务";
}

function detectTimeLabel(text) {
  const recentDays = text.match(/(?:最近|近|过去)\s*(\d+)\s*天/i);
  if (recentDays) return `最近${recentDays[1]}天`;
  if (/本周/.test(text)) return "本周";
  if (/上周/.test(text)) return "上周";
  if (/本月/.test(text)) return "本月";
  if (/上月/.test(text)) return "上月";
  if (/今天/.test(text)) return "今天";
  return "";
}

function detectDimensionLabel(text) {
  if (/渠道/.test(text)) return "渠道";
  if (/品类|类目|分类/.test(text)) return "品类";
  if (/商品|product|sku/i.test(text)) return "商品";
  if (/品牌/.test(text)) return "品牌";
  if (/城市/.test(text)) return "城市";
  if (/省份|地区/.test(text)) return "地区";
  if (/门店|店铺/.test(text)) return "门店";
  if (/仓库/.test(text)) return "仓库";
  if (/设备/.test(text)) return "设备";
  if (/退款原因/.test(text)) return "退款原因";
  if (/用户分层|会员等级/.test(text)) return "用户分层";
  return "";
}

export function analyzeQuestionAmbiguity(question) {
  const text = String(question).trim();
  if (!text) {
    return { needsClarification: false, reasons: [], clarification: "", suggestions: [] };
  }

  const hasEntity = ENTITY_PATTERN.test(text);
  const hasMetric = METRIC_PATTERNS.some((pattern) => pattern.test(text));
  const hasTimeRange = TIME_RANGE_PATTERNS.some((pattern) => pattern.test(text));
  const hasDimension = DIMENSION_PATTERNS.some((pattern) => pattern.test(text));
  const wantsTrend = SHAPE_PATTERNS.trend.test(text);
  const wantsRanking = SHAPE_PATTERNS.ranking.test(text);
  const wantsDistribution = SHAPE_PATTERNS.distribution.test(text);
  const wantsComparison = SHAPE_PATTERNS.comparison.test(text);
  const wantsAnalysis = ANALYSIS_REQUEST_PATTERN.test(text);
  const hasGenericDataScope = GENERIC_DATA_PATTERN.test(text);
  const isAnalytical =
    hasEntity || hasMetric || hasDimension || hasTimeRange || wantsTrend || wantsRanking || wantsDistribution || wantsComparison || wantsAnalysis;

  if (!isAnalytical) {
    return { needsClarification: false, reasons: [], clarification: "", suggestions: [] };
  }

  const reasons = [];
  if ((wantsAnalysis || hasGenericDataScope) && !hasMetric && !hasDimension && !hasEntity) reasons.push("missing_analysis_focus");
  if (hasEntity && !hasMetric) reasons.push("missing_metric");
  if (wantsTrend && !hasTimeRange) reasons.push("missing_time_range");
  if ((wantsRanking || wantsDistribution || wantsComparison) && !hasDimension) reasons.push("missing_dimension");

  if (!reasons.length) {
    return { needsClarification: false, reasons, clarification: "", suggestions: [] };
  }

  const metricLabel = detectMetric(text) || "指标";
  const timeLabel = detectTimeLabel(text) || "最近30天";
  const dimensionLabel = detectDimensionLabel(text) || "渠道";
  const suggestionSet = new Set();
  for (const suggestion of buildSuggestion(metricLabel, timeLabel, dimensionLabel)) suggestionSet.add(suggestion);
  if (reasons.includes("missing_metric")) {
    suggestionSet.add("看最近30天GMV趋势");
    suggestionSet.add("看最近30天订单数趋势");
  }
  if (reasons.includes("missing_analysis_focus")) {
    suggestionSet.add("分析最近30天GMV、订单数和退款率");
    suggestionSet.add("分析最近30天各渠道GMV和ROI表现");
    suggestionSet.add("分析最近30天各品类GMV和退款率");
    suggestionSet.add("分析最近30天是否有异常波动");
  }
  if (reasons.includes("missing_time_range")) {
    suggestionSet.add(`看最近7天${metricLabel}趋势`);
    suggestionSet.add(`看最近30天${metricLabel}趋势`);
  }
  if (reasons.includes("missing_dimension")) {
    suggestionSet.add(`看${metricLabel}按渠道拆分`);
    suggestionSet.add(`看${metricLabel}按品类拆分`);
  }

  const parts = [];
  if (reasons.includes("missing_analysis_focus")) parts.push("分析目标");
  if (reasons.includes("missing_metric")) parts.push("指标");
  if (reasons.includes("missing_time_range")) parts.push("时间范围");
  if (reasons.includes("missing_dimension")) parts.push("分析维度");

  if (reasons.includes("missing_metric")) {
    const entityLabel = detectEntityLabel(text);
    suggestionSet.delete(`看${timeLabel}${metricLabel}`);
    suggestionSet.delete(`看${metricLabel}按${dimensionLabel}拆分`);
    suggestionSet.delete(`看${timeLabel}${metricLabel}按${dimensionLabel}拆分`);
    suggestionSet.add(`看${timeLabel}${entityLabel}GMV趋势`);
    suggestionSet.add(`看${timeLabel}${entityLabel}数趋势`);
    suggestionSet.add(`看${timeLabel}${entityLabel}按${dimensionLabel}拆分`);
  }
  if (wantsTrend) {
    suggestionSet.add(`看最近7天${metricLabel}趋势`);
    suggestionSet.add(`看最近30天${metricLabel}趋势`);
  }
  if (wantsRanking) {
    suggestionSet.add(`看${metricLabel}按渠道排名`);
    suggestionSet.add(`看${metricLabel}按品类排名`);
  }

  return {
    needsClarification: true,
    reasons,
    clarification: `这个问题还缺少${parts.join("、")}信息。请补充后我再生成 SQL。`,
    suggestions: [...suggestionSet].slice(0, 4)
  };
}
