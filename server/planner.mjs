export function createPlanner({ catalog = { tables: [] }, getCatalog = () => catalog, tableDocument }) {
  function planSemanticSql(question) {
    const intent = classifyIntent(question);
    if (intent.kind === "daily_metric") {
      const plan = chooseDailyMetricPlan(question, intent);
      if (plan) return plan;
    }
    return null;
  }

  function scoreTableForIntent(table, question, intent) {
    if (intent.kind !== "daily_metric") return 0;
    const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
    const doc = tableDocument(table).toLowerCase();
    const hasDate = Boolean(chooseDateColumn(table.columns));
    const hasMetric = Boolean(chooseMetricColumn(table.columns, question));
    if (!hasDate || !hasMetric) return -20;
    let score = 0;
    if (table.schema_name === "dws") score += 90;
    if (table.schema_name === "ads") score += 55;
    if (name.includes("order_daily")) score += 160;
    if (name.includes("dashboard_overview")) score += 80;
    if (name.includes("order_fact")) score += 45;
    if (name.includes("order_wide")) score += 36;
    if (name.includes("user_wide")) score -= 180;
    if (name.includes("category_daily")) score += /品类|分类|类目/.test(question) ? 95 : 15;
    if (doc.includes("订单金额")) score += 70;
    if (doc.includes("统计日期")) score += 30;
    return score;
  }

  function classifyIntent(question) {
    const dayMatch = question.match(/最近\s*(\d+)\s*天/);
    const days = dayMatch ? Number(dayMatch[1]) : /近\s*30\s*天|30d/i.test(question) ? 30 : null;
    const isDaily = /每天|每日|按天|日趋势|趋势|daily/i.test(question);
    const wantsOrderAmount = /订单金额|下单金额|成交金额|交易金额|销售额|gmv/i.test(question);
    if (days && isDaily && wantsOrderAmount) {
      return {
        kind: "daily_metric",
        days,
        metricConcept: "order_amount",
        referenceDate: parseReferenceDate(question)
      };
    }
    return { kind: "generic" };
  }

  function chooseDailyMetricPlan(question, intent) {
    const candidates = getCatalog().tables
      .map((table) => {
        const dateColumn = chooseDateColumn(table.columns);
        const metricColumn = chooseMetricColumn(table.columns, question);
        if (!dateColumn || !metricColumn) return null;
        const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
        const doc = tableDocument(table).toLowerCase();
        let score = 0;
        if (table.schema_name === "dws") score += 50;
        if (table.schema_name === "ads") score += 32;
        if (name.includes("order_daily")) score += 80;
        if (name.includes("dashboard_overview")) score += 45;
        if (name.includes("category_daily")) score += /品类|分类|类目/.test(question) ? 55 : 8;
        if (name.includes("order_fact")) score += 28;
        if (name.includes("order_wide")) score += 20;
        if (name.includes("user_wide")) score -= 120;
        if (doc.includes("订单金额")) score += 35;
        if (doc.includes("统计日期")) score += 15;
        if (dateColumn.name === "stat_date") score += 25;
        if (metricColumn === "order_amount") score += 35;
        if (metricColumn === "actual_amount") score += 20;
        return { table, dateColumn: dateColumn.name, metricColumn, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best || best.score < 20) return null;

    const endDate = intent.referenceDate;
    const startOffset = Math.max(0, intent.days - 1);
    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const sql = [
      `SELECT \`${best.dateColumn}\` AS stat_date, SUM(\`${best.metricColumn}\`) AS order_amount`,
      `FROM ${fullTable}`,
      `WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${endDate}', INTERVAL ${startOffset} DAY) AND '${endDate}'`,
      "GROUP BY stat_date",
      "ORDER BY stat_date",
      "LIMIT 100"
    ].join("\n");

    return {
      sql,
      explanation: `识别为最近 ${intent.days} 天每日订单金额趋势，优先使用日汇总表 ${best.table.schema_name}.${best.table.table_name}，日期字段 ${best.dateColumn}，指标字段 ${best.metricColumn}。`,
      warnings: ["当前未配置 DASHSCOPE_API_KEY 或 OPENAI_API_KEY，已使用内置语义 planner 生成 SQL。"]
    };
  }

  return {
    classifyIntent,
    chooseDateColumn,
    chooseMetricColumn,
    chooseGroupColumn,
    planSemanticSql,
    scoreTableForIntent
  };
}

export function chooseDateColumn(columns) {
  const dateColumns = columns.filter((col) => /date|time/i.test(col.data_type) || /date|time|日期|时间/i.test(`${col.name} ${col.comment ?? ""}`));
  return (
    dateColumns
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        let score = 0;
        if (column.name === "stat_date") score += 50;
        if (column.name.endsWith("_date")) score += 28;
        if (column.name.endsWith("_time")) score += 12;
        if (/统计日期|下单日期|创建日期/.test(text)) score += 20;
        if (/etl|生日|注册|首单|末单/.test(text)) score -= 40;
        return { column, score };
      })
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseMetricColumn(columns, question) {
  const numericColumns = columns.filter((col) => /int|decimal|double|float/i.test(col.data_type));
  const metricHints = /gmv|金额|销售|交易|支付|收入|营收/.test(question)
    ? ["gmv", "order_amount", "actual_amount", "pay_amount", "amount", "metric_value", "sales", "pay", "revenue", "price"]
    : ["metric_value", "amount", "count", "num", "qty"];
  return (
    numericColumns
      .map((column) => {
        const name = column.name.toLowerCase();
        let score = 0;
        metricHints.forEach((hint, index) => {
          if (name.includes(hint)) score += 30 - index;
        });
        if (/rank|排名|序号/.test(`${name} ${column.comment ?? ""}`)) score -= 20;
        return { column, score };
      })
      .sort((a, b) => b.score - a.score)[0]?.column.name ?? numericColumns[0]?.name
  );
}

export function chooseGroupColumn(columns, question) {
  const dimensionColumns = columns.filter((col) => !/int|decimal|double|float/i.test(col.data_type));
  const groupHints = /品类|分类|类目/.test(question)
    ? ["category", "cate", "class"]
    : ["name", "type", "channel", "brand", "category", "rank_by"];
  return (
    dimensionColumns
      .map((column) => {
        const name = column.name.toLowerCase();
        let score = column.sample_values?.length ? 3 : 0;
        groupHints.forEach((hint, index) => {
          if (name.includes(hint)) score += 20 - index;
        });
        if (/date|time/.test(name)) score -= 8;
        return { column, score };
      })
      .sort((a, b) => b.score - a.score)[0]?.column.name ?? dimensionColumns[0]?.name
  );
}

export function parseReferenceDate(question) {
  const now = new Date();
  const shanghaiParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const part = (type) => shanghaiParts.find((item) => item.type === type)?.value ?? "";
  const currentYear = Number(part("year")) || now.getFullYear();
  const explicitFull = question.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/);
  if (explicitFull) return formatDate(Number(explicitFull[1]), Number(explicitFull[2]), Number(explicitFull[3]));
  const explicitMonthDay = question.match(/(?:今天是|今天|截至|截止到|到)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/);
  if (explicitMonthDay) return formatDate(currentYear, Number(explicitMonthDay[1]), Number(explicitMonthDay[2]));
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function formatDate(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
