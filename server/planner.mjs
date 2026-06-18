export function createPlanner({ catalog = { tables: [] }, getCatalog = () => catalog, tableDocument }) {
  function planSemanticSql(question) {
    const intent = classifyIntent(question);
    if (intent.kind === "average_order_value") {
      const plan = chooseAverageOrderValuePlan(question, intent);
      if (plan) return plan;
    }
    if (intent.kind === "refund_rate") {
      const plan = chooseRefundRatePlan(question, intent);
      if (plan) return plan;
    }
    if (intent.kind === "marketing_roi") {
      const plan = chooseMarketingRoiPlan(question, intent);
      if (plan) return plan;
    }
    if (intent.kind === "daily_metric") {
      const plan = chooseDailyMetricPlan(question, intent);
      if (plan) return plan;
    }
    if (intent.kind === "category_metric_ranking") {
      const plan = chooseCategoryMetricRankingPlan(question, intent);
      if (plan) return plan;
    }
    if (intent.kind === "metric_dimension_breakdown") {
      const plan = chooseMetricDimensionBreakdownPlan(question, intent);
      if (plan) return plan;
    }
    return null;
  }

  function scoreTableForIntent(table, question, intent) {
    if (intent.kind === "average_order_value") return scoreAverageOrderValueTable(table, intent);
    if (intent.kind === "refund_rate") return scoreRefundRateTable(table, intent);
    if (intent.kind === "marketing_roi") return scoreMarketingRoiTable(table, intent);
    if (intent.kind === "category_metric_ranking") return scoreCategoryMetricTable(table, question);
    if (intent.kind === "metric_dimension_breakdown") return scoreMetricDimensionTable(table, question, intent.dimension, Boolean(intent.days));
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
    const dayMatch = question.match(/(?:最近|近|过去)\s*(\d+)\s*天/i);
    const days = dayMatch ? Number(dayMatch[1]) : /近\s*30\s*天|30d/i.test(question) ? 30 : null;
    const isDaily = /每天|每日|按天|日趋势|趋势|daily/i.test(question);
    const wantsOrderAmount = /订单金额|下单金额|成交金额|交易金额|销售额|支付金额|实付金额|实付|gmv/i.test(question);
    const metricConcept = /gmv|成交金额|交易金额|销售额|支付金额|实付/i.test(question) ? "actual_amount" : "order_amount";
    const wantsCategory = /品类|类目|分类|category/i.test(question);
    const wantsRanking = /排名|排行|top\s*\d*|最高|最多/i.test(question);
    const wantsMarketingRoi = /roi|roas|投产比|投入产出|营销.*回报|投放.*回报|广告.*回报|营销.*效率|投放.*效率/i.test(question);
    const wantsRefundRate = /退款率|退货率|退单率|退款.*占比|refund[_\s-]*rate|return[_\s-]*rate/i.test(question);
    const wantsAverageOrderValue = /客单价|平均客单价|平均订单金额|单均金额|笔单价|aov|average\s+order\s+value|avg(?:erage)?\s+order/i.test(question);
    const marketingDimension = detectMarketingRoiDimension(question);
    const dimension = detectBreakdownDimension(question);
    const wantsBreakdown = /拆分|分布|占比|结构|按.+?(?:看|统计|分析|拆分|分布|排名|排行)?|各(?:渠道|品类|类目|分类|品牌|城市|省份|地区|门店|店铺|用户分层|会员等级)|by\s+[a-z_]+/i.test(question);
    if (wantsAverageOrderValue && shouldUseAverageOrderValuePlanner(question, { wantsMarketingRoi })) {
      return {
        kind: "average_order_value",
        days,
        referenceDate: days ? parseReferenceDate(question) : null,
        dimension,
        grain: isDaily && dimension ? "daily_dimension" : isDaily ? "daily" : dimension ? "dimension" : "overall"
      };
    }
    if (wantsRefundRate) {
      return {
        kind: "refund_rate",
        basis: detectRefundRateBasis(question),
        days,
        referenceDate: days ? parseReferenceDate(question) : null,
        dimension,
        grain: isDaily && dimension ? "daily_dimension" : isDaily ? "daily" : dimension ? "dimension" : "overall"
      };
    }
    if (wantsMarketingRoi && (days || isDaily || marketingDimension || wantsBreakdown || wantsRanking)) {
      return {
        kind: "marketing_roi",
        days,
        referenceDate: days ? parseReferenceDate(question) : null,
        dimension: marketingDimension,
        grain: isDaily ? "daily" : marketingDimension ? "dimension" : "overall"
      };
    }
    if (wantsCategory && wantsRanking && wantsOrderAmount) {
      return {
        kind: "category_metric_ranking",
        metricConcept,
        days,
        referenceDate: days ? parseReferenceDate(question) : null
      };
    }
    if (dimension && wantsOrderAmount && (wantsBreakdown || wantsRanking || days)) {
      return {
        kind: "metric_dimension_breakdown",
        metricConcept,
        dimension,
        days,
        referenceDate: days ? parseReferenceDate(question) : null
      };
    }
    if (days && isDaily && wantsOrderAmount) {
      return {
        kind: "daily_metric",
        days,
        metricConcept,
        referenceDate: parseReferenceDate(question)
      };
    }
    return { kind: "generic" };
  }

  function chooseAverageOrderValuePlan(_question, intent) {
    const candidates = getCatalog().tables
      .map((table) => {
        const dateColumn = chooseDateColumn(table.columns);
        const dimensionColumn = intent.dimension ? chooseDimensionColumn(table.columns, intent.dimension) : null;
        if ((intent.days || intent.grain === "daily" || intent.grain === "daily_dimension") && !dateColumn) return null;
        if (intent.dimension && !dimensionColumn) return null;

        const amountColumn = chooseAverageOrderValueAmountColumn(table.columns);
        const denominator = chooseAverageOrderValueDenominator(table.columns);
        if (!amountColumn || !denominator) return null;
        return {
          table,
          dateColumn: dateColumn?.name ?? null,
          dimensionColumn: dimensionColumn?.name ?? null,
          amountColumn: amountColumn.name,
          denominator,
          score: scoreAverageOrderValueTable(table, intent)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best || best.score < 25) return null;

    const includeDate = best.dateColumn && (intent.grain === "daily" || intent.grain === "daily_dimension");
    const includeDimension = Boolean(best.dimensionColumn);
    const selectColumns = [];
    const groupColumns = [];
    if (includeDate) {
      selectColumns.push(`\`${best.dateColumn}\` AS stat_date`);
      groupColumns.push("stat_date");
    }
    if (includeDimension) {
      selectColumns.push(`\`${best.dimensionColumn}\``);
      groupColumns.push(`\`${best.dimensionColumn}\``);
    }

    const denominatorExpr = renderAverageOrderValueDenominator(best.denominator);
    selectColumns.push(`SUM(\`${best.amountColumn}\`) AS aov_amount`);
    selectColumns.push(`${denominatorExpr} AS order_count`);
    selectColumns.push(`CASE WHEN ${denominatorExpr} = 0 THEN 0 ELSE SUM(\`${best.amountColumn}\`) / ${denominatorExpr} END AS avg_order_value`);

    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const whereClause =
      intent.days && best.dateColumn
        ? [`WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const groupClause = groupColumns.length ? [`GROUP BY ${groupColumns.join(", ")}`] : [];
    const orderClause =
      intent.grain === "daily"
        ? "ORDER BY stat_date"
        : intent.grain === "daily_dimension"
        ? "ORDER BY stat_date, avg_order_value DESC"
        : intent.grain === "dimension"
        ? "ORDER BY avg_order_value DESC"
        : null;
    const limit = intent.grain === "daily_dimension" ? 200 : intent.grain === "daily" ? 100 : 50;
    const sql = [
      `SELECT ${selectColumns.join(", ")}`,
      `FROM ${fullTable}`,
      ...whereClause,
      ...groupClause,
      orderClause,
      `LIMIT ${limit}`
    ]
      .filter(Boolean)
      .join("\n");

    const grainLabel =
      intent.grain === "daily"
        ? "每日"
        : intent.grain === "daily_dimension"
        ? `每日按${intent.dimension.label}`
        : intent.dimension
        ? `按${intent.dimension.label}`
        : "整体";
    const timeWindow = intent.days && best.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${best.dateColumn}` : "";

    return {
      kind: "average_order_value",
      sql,
      explanation: `识别为客单价${grainLabel}分析，优先使用 ${best.table.schema_name}.${best.table.table_name}，按 SUM(${best.amountColumn}) / ${describeAverageOrderValueDenominator(best.denominator)} 计算客单价${timeWindow}。`,
      warnings: ["已使用内置语义 planner 生成 SQL，避免把客单价误算成人均价值、购买用户数分母或预计算均值。"]
    };
  }

  function chooseRefundRatePlan(_question, intent) {
    const candidates = getCatalog().tables
      .map((table) => {
        const dateColumn = chooseDateColumn(table.columns);
        const dimensionColumn = intent.dimension ? chooseDimensionColumn(table.columns, intent.dimension) : null;
        if ((intent.days || intent.grain === "daily" || intent.grain === "daily_dimension") && !dateColumn) return null;
        if (intent.dimension && !dimensionColumn) return null;

        if (intent.basis === "order") {
          const numerator = chooseRefundOrderNumeratorColumn(table.columns);
          const denominator = chooseRefundOrderDenominatorColumn(table.columns, numerator);
          if (!numerator || !denominator) return null;
          return {
            table,
            dateColumn: dateColumn?.name ?? null,
            dimensionColumn: dimensionColumn?.name ?? null,
            numerator,
            denominator,
            score: scoreRefundRateTable(table, intent)
          };
        }

        const refundAmountColumn = chooseRefundAmountColumn(table.columns);
        const denominatorColumn = chooseRefundAmountDenominatorColumn(table.columns);
        if (!refundAmountColumn || !denominatorColumn) return null;
        return {
          table,
          dateColumn: dateColumn?.name ?? null,
          dimensionColumn: dimensionColumn?.name ?? null,
          refundAmountColumn: refundAmountColumn.name,
          denominatorColumn: denominatorColumn.name,
          score: scoreRefundRateTable(table, intent)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if ((!best || best.score < 25) && intent.dimension?.kind === "payment_channel") {
      const joinPlan = choosePaymentChannelRefundRateJoinPlan(intent);
      if (joinPlan) return joinPlan;
    }
    if (!best || best.score < 25) return null;

    const includeDate = best.dateColumn && (intent.grain === "daily" || intent.grain === "daily_dimension");
    const includeDimension = Boolean(best.dimensionColumn);
    const selectColumns = [];
    const groupColumns = [];
    if (includeDate) {
      selectColumns.push(`\`${best.dateColumn}\` AS stat_date`);
      groupColumns.push("stat_date");
    }
    if (includeDimension) {
      selectColumns.push(`\`${best.dimensionColumn}\``);
      groupColumns.push(`\`${best.dimensionColumn}\``);
    }

    if (intent.basis === "order") {
      const numeratorExpr = renderRefundOrderNumerator(best.numerator, best.denominator);
      const denominatorExpr = renderRefundOrderDenominator(best.denominator);
      selectColumns.push(`${numeratorExpr} AS refunded_orders`);
      selectColumns.push(`${denominatorExpr} AS total_orders`);
      selectColumns.push(`CASE WHEN ${denominatorExpr} = 0 THEN 0 ELSE ${numeratorExpr} / ${denominatorExpr} END AS refund_rate`);
    } else {
      selectColumns.push(`SUM(\`${best.refundAmountColumn}\`) AS refund_amount`);
      selectColumns.push(`SUM(\`${best.denominatorColumn}\`) AS refund_base_amount`);
      selectColumns.push(
        `CASE WHEN SUM(\`${best.denominatorColumn}\`) = 0 THEN 0 ELSE SUM(\`${best.refundAmountColumn}\`) / SUM(\`${best.denominatorColumn}\`) END AS refund_rate`
      );
    }

    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const whereClause =
      intent.days && best.dateColumn
        ? [`WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const groupClause = groupColumns.length ? [`GROUP BY ${groupColumns.join(", ")}`] : [];
    const orderClause =
      intent.grain === "daily"
        ? "ORDER BY stat_date"
        : intent.grain === "daily_dimension"
        ? "ORDER BY stat_date, refund_rate DESC"
        : intent.grain === "dimension"
        ? "ORDER BY refund_rate DESC"
        : null;
    const limit = intent.grain === "daily_dimension" ? 200 : intent.grain === "daily" ? 100 : 50;
    const sql = [
      `SELECT ${selectColumns.join(", ")}`,
      `FROM ${fullTable}`,
      ...whereClause,
      ...groupClause,
      orderClause,
      `LIMIT ${limit}`
    ]
      .filter(Boolean)
      .join("\n");

    const basisLabel = intent.basis === "order" ? "订单退款率" : "金额退款率";
    const grainLabel =
      intent.grain === "daily"
        ? "每日"
        : intent.grain === "daily_dimension"
        ? `每日按${intent.dimension.label}`
        : intent.dimension
        ? `按${intent.dimension.label}`
        : "整体";
    const timeWindow = intent.days && best.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${best.dateColumn}` : "";
    const formula =
      intent.basis === "order"
        ? "退款订单数 / 总订单数"
        : `SUM(${best.refundAmountColumn}) / SUM(${best.denominatorColumn})`;

    return {
      kind: "refund_rate",
      sql,
      explanation: `识别为${basisLabel}${grainLabel}分析，优先使用 ${best.table.schema_name}.${best.table.table_name}，按 ${formula} 计算退款率${timeWindow}。`,
      warnings: ["已使用内置语义 planner 生成 SQL，避免混淆金额退款率和订单退款率，也避免直接汇总预计算退款率。"]
    };
  }

  function choosePaymentChannelRefundRateJoinPlan(intent) {
    const paymentDimension = { kind: "payment_channel", label: "支付渠道" };
    const paymentCandidates = getCatalog().tables
      .map((table) => {
        const dimensionColumn = chooseDimensionColumn(table.columns, paymentDimension);
        const joinColumn = chooseOrderIdColumn(table.columns);
        if (!dimensionColumn || !joinColumn) return null;
        const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
        const doc = tableDocumentForScore(table).toLowerCase();
        let score = 0;
        if (table.schema_name === "dwd") score += 80;
        if (table.schema_name === "ods") score += 45;
        if (/payment|pay|支付/.test(name)) score += 100;
        if (/payment|pay|支付渠道|支付方式/.test(doc)) score += 70;
        if (dimensionColumn.name === "pay_channel") score += 60;
        return { table, dimensionColumn: dimensionColumn.name, joinColumn: joinColumn.name, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const factCandidates = getCatalog().tables
      .map((table) => {
        const joinColumn = chooseOrderIdColumn(table.columns);
        const dateColumn = chooseDateColumn(table.columns);
        if (!joinColumn || (intent.days && !dateColumn)) return null;
        const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
        const doc = tableDocumentForScore(table).toLowerCase();

        if (intent.basis === "order") {
          const numerator = chooseRefundOrderNumeratorColumn(table.columns);
          const denominator = chooseRefundOrderDenominatorColumn(table.columns, numerator);
          if (!numerator || !denominator) return null;
          let score = 0;
          if (table.schema_name === "dwd") score += 85;
          if (name.includes("order_fact")) score += 120;
          if (/退款|refund|is_refunded/.test(doc)) score += 70;
          return { table, joinColumn: joinColumn.name, dateColumn: dateColumn?.name ?? null, numerator, denominator, score };
        }

        const refundAmountColumn = chooseRefundAmountColumn(table.columns);
        const denominatorColumn = chooseRefundAmountDenominatorColumn(table.columns);
        if (!refundAmountColumn || !denominatorColumn) return null;
        let score = 0;
        if (table.schema_name === "dwd") score += 85;
        if (name.includes("order_fact")) score += 120;
        if (/退款|refund/.test(doc)) score += 70;
        if (/actual_amount|order_amount|实付|订单金额/.test(doc)) score += 45;
        return {
          table,
          joinColumn: joinColumn.name,
          dateColumn: dateColumn?.name ?? null,
          refundAmountColumn: refundAmountColumn.name,
          denominatorColumn: denominatorColumn.name,
          score
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const payment = paymentCandidates[0];
    const fact = factCandidates[0];
    if (!payment || !fact || payment.score < 40 || fact.score < 40) return null;

    const includeDate = fact.dateColumn && (intent.grain === "daily" || intent.grain === "daily_dimension");
    const selectColumns = [];
    const groupColumns = [];
    if (includeDate) {
      selectColumns.push(`o.\`${fact.dateColumn}\` AS stat_date`);
      groupColumns.push("stat_date");
    }
    selectColumns.push(`p.\`${payment.dimensionColumn}\``);
    groupColumns.push(`p.\`${payment.dimensionColumn}\``);

    if (intent.basis === "order") {
      const numeratorExpr = renderAliasedRefundOrderNumerator(fact.numerator, fact.denominator, "o");
      const denominatorExpr = renderAliasedRefundOrderDenominator(fact.denominator, "o");
      selectColumns.push(`${numeratorExpr} AS refunded_orders`);
      selectColumns.push(`${denominatorExpr} AS total_orders`);
      selectColumns.push(`CASE WHEN ${denominatorExpr} = 0 THEN 0 ELSE ${numeratorExpr} / ${denominatorExpr} END AS refund_rate`);
    } else {
      selectColumns.push(`SUM(o.\`${fact.refundAmountColumn}\`) AS refund_amount`);
      selectColumns.push(`SUM(o.\`${fact.denominatorColumn}\`) AS refund_base_amount`);
      selectColumns.push(
        `CASE WHEN SUM(o.\`${fact.denominatorColumn}\`) = 0 THEN 0 ELSE SUM(o.\`${fact.refundAmountColumn}\`) / SUM(o.\`${fact.denominatorColumn}\`) END AS refund_rate`
      );
    }

    const whereClause =
      intent.days && fact.dateColumn
        ? [`WHERE o.\`${fact.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const orderClause =
      intent.grain === "daily_dimension"
        ? "ORDER BY stat_date, refund_rate DESC"
        : intent.grain === "daily"
        ? "ORDER BY stat_date"
        : "ORDER BY refund_rate DESC";
    const limit = intent.grain === "daily_dimension" ? 200 : intent.grain === "daily" ? 100 : 50;
    const sql = [
      `SELECT ${selectColumns.join(", ")}`,
      `FROM \`${payment.table.schema_name}\`.\`${payment.table.table_name}\` p`,
      `JOIN \`${fact.table.schema_name}\`.\`${fact.table.table_name}\` o ON p.\`${payment.joinColumn}\` = o.\`${fact.joinColumn}\``,
      ...whereClause,
      `GROUP BY ${groupColumns.join(", ")}`,
      orderClause,
      `LIMIT ${limit}`
    ].join("\n");

    const basisLabel = intent.basis === "order" ? "订单退款率" : "金额退款率";
    const timeWindow = intent.days && fact.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${fact.table.table_name}.${fact.dateColumn}` : "";
    return {
      kind: "refund_rate",
      sql,
      explanation: `识别为按支付渠道计算${basisLabel}，使用 ${payment.table.schema_name}.${payment.table.table_name}.${payment.dimensionColumn} 关联 ${fact.table.schema_name}.${fact.table.table_name} 计算${timeWindow}。`,
      warnings: ["已使用支付渠道语义约束，支付渠道必须来自支付事实字段，不能用下单渠道或投放渠道代替。"]
    };
  }

  function chooseMarketingRoiPlan(question, intent) {
    const wantsImpressions = /曝光|impressions?/i.test(question);
    const wantsClicks = /点击|clicks?/i.test(question);
    const wantsOrderUsers = /下单用户|购买用户|买家|buyer/i.test(question);
    const candidates = getCatalog().tables
      .map((table) => {
        const dateColumn = chooseDateColumn(table.columns);
        const dimensionColumn = intent.dimension ? chooseMarketingRoiDimensionColumn(table.columns, intent.dimension) : null;
        const spendColumn = chooseMarketingSpendColumn(table.columns);
        const revenueColumn = chooseMarketingRevenueColumn(table.columns);
        const impressionsColumn = wantsImpressions ? chooseMarketingImpressionsColumn(table.columns) : null;
        const clicksColumn = wantsClicks ? chooseMarketingClicksColumn(table.columns) : null;
        const orderUsersColumn = wantsOrderUsers ? chooseMarketingOrderUsersColumn(table.columns) : null;
        if (!spendColumn || !revenueColumn) return null;
        if ((intent.days || intent.grain === "daily") && !dateColumn) return null;
        if (intent.dimension && !dimensionColumn) return null;
        return {
          table,
          dateColumn: dateColumn?.name ?? null,
          dimensionColumn: dimensionColumn?.name ?? null,
          spendColumn: spendColumn.name,
          revenueColumn: revenueColumn.name,
          impressionsColumn: impressionsColumn?.name ?? null,
          clicksColumn: clicksColumn?.name ?? null,
          orderUsersColumn: orderUsersColumn?.name ?? null,
          score: scoreMarketingRoiTable(table, intent)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best || best.score < 30) return null;

    const selectColumns = [];
    const groupColumns = [];
    const orderClause = intent.grain === "daily" ? "ORDER BY stat_date" : "ORDER BY roi DESC";
    const limit = intent.grain === "daily" ? 100 : 50;
    if (intent.grain === "daily" && best.dateColumn) {
      selectColumns.push(`\`${best.dateColumn}\` AS stat_date`);
      groupColumns.push("stat_date");
    }
    if (best.dimensionColumn) {
      selectColumns.push(`\`${best.dimensionColumn}\``);
      groupColumns.push(`\`${best.dimensionColumn}\``);
    }
    if (best.impressionsColumn) selectColumns.push(`SUM(\`${best.impressionsColumn}\`) AS impressions`);
    if (best.clicksColumn) selectColumns.push(`SUM(\`${best.clicksColumn}\`) AS clicks`);
    if (best.orderUsersColumn) selectColumns.push(`SUM(\`${best.orderUsersColumn}\`) AS order_users`);
    selectColumns.push(`SUM(\`${best.revenueColumn}\`) AS gmv`);
    selectColumns.push(`SUM(\`${best.spendColumn}\`) AS marketing_spend`);
    selectColumns.push(`CASE WHEN SUM(\`${best.spendColumn}\`) = 0 THEN 0 ELSE SUM(\`${best.revenueColumn}\`) / SUM(\`${best.spendColumn}\`) END AS roi`);

    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const whereClause =
      intent.days && best.dateColumn
        ? [`WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const groupClause = groupColumns.length ? [`GROUP BY ${groupColumns.join(", ")}`] : [];
    const sql = [
      `SELECT ${selectColumns.join(", ")}`,
      `FROM ${fullTable}`,
      ...whereClause,
      ...groupClause,
      orderClause,
      `LIMIT ${limit}`
    ].join("\n");

    const grainLabel =
      intent.grain === "daily"
        ? "每日"
        : intent.dimension
        ? `按${intent.dimension.label}`
        : "整体";
    const timeWindow = intent.days && best.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${best.dateColumn}` : "";
    const warnings = ["已使用内置语义 planner 生成 SQL，避免直接汇总预计算 ROI 导致口径失真。"];
    const unsupportedParts = detectUnsupportedMarketingAnalysisParts(question);
    if (unsupportedParts.length) {
      warnings.push(`当前 schema 缺少活动级订单/用户/品类归因字段，未生成 ${unsupportedParts.join("、")}，以避免误用客单价、新客或品类口径。`);
    }

    return {
      kind: "marketing_roi",
      sql,
      explanation: `识别为营销 ROI ${grainLabel}分析，优先使用 ${best.table.schema_name}.${best.table.table_name}，以 SUM(${best.revenueColumn}) / SUM(${best.spendColumn}) 计算加权 ROI${timeWindow}。`,
      warnings
    };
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
    const alias = intent.metricConcept === "actual_amount" ? "gmv" : "order_amount";
    const sql = [
      `SELECT \`${best.dateColumn}\` AS stat_date, SUM(\`${best.metricColumn}\`) AS ${alias}`,
      `FROM ${fullTable}`,
      `WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${endDate}', INTERVAL ${startOffset} DAY) AND '${endDate}'`,
      "GROUP BY stat_date",
      "ORDER BY stat_date",
      "LIMIT 100"
    ].join("\n");

    return {
      kind: "daily_metric",
      sql,
      explanation: `识别为最近 ${intent.days} 天每日${alias === "gmv" ? "GMV" : "订单金额"}趋势，优先使用日汇总表 ${best.table.schema_name}.${best.table.table_name}，日期字段 ${best.dateColumn}，指标字段 ${best.metricColumn}。`,
      warnings: ["已使用内置语义 planner 生成 SQL，以保证关键指标口径稳定。"]
    };
  }

  function chooseMetricDimensionBreakdownPlan(question, intent) {
    const candidates = getCatalog().tables
      .map((table) => {
        const dimensionColumn = chooseDimensionColumn(table.columns, intent.dimension);
        const metricColumn = chooseMetricColumn(table.columns, question);
        const dateColumn = intent.days ? chooseDateColumn(table.columns) : null;
        if (!dimensionColumn || !metricColumn || (intent.days && !dateColumn)) return null;
        return {
          table,
          dimensionColumn: dimensionColumn.name,
          metricColumn,
          dateColumn: dateColumn?.name ?? null,
          score: scoreMetricDimensionTable(table, question, intent.dimension, Boolean(intent.days)) + (dateColumn?.name === "stat_date" ? 18 : 0)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best || best.score < 20) return null;

    const alias = intent.metricConcept === "actual_amount" ? "gmv" : "order_amount";
    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const whereClause =
      intent.days && best.dateColumn
        ? [`WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const sql = [
      `SELECT \`${best.dimensionColumn}\`, SUM(\`${best.metricColumn}\`) AS ${alias}`,
      `FROM ${fullTable}`,
      ...whereClause,
      `GROUP BY \`${best.dimensionColumn}\``,
      `ORDER BY ${alias} DESC`,
      "LIMIT 50"
    ].join("\n");
    const metricLabel = alias === "gmv" ? "GMV" : "订单金额";
    const timeWindow = intent.days && best.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${best.dateColumn}` : "";

    return {
      kind: "metric_dimension_breakdown",
      sql,
      explanation: `识别为${metricLabel}按${intent.dimension.label}拆分，优先使用汇总表 ${best.table.schema_name}.${best.table.table_name}，维度字段 ${best.dimensionColumn}，指标字段 ${best.metricColumn}${timeWindow}。`,
      warnings: ["已使用内置语义 planner 生成 SQL，以保证关键指标口径稳定。"]
    };
  }

  function chooseCategoryMetricRankingPlan(question, intent) {
    const candidates = getCatalog().tables
      .map((table) => {
        const categoryColumn = chooseCategoryColumn(table.columns);
        const metricColumn = chooseMetricColumn(table.columns, question);
        const dateColumn = intent.days ? chooseDateColumn(table.columns) : null;
        if (!categoryColumn || !metricColumn || (intent.days && !dateColumn)) return null;
        return {
          table,
          categoryColumn: categoryColumn.name,
          metricColumn,
          dateColumn: dateColumn?.name ?? null,
          score: scoreCategoryMetricTable(table, question) + (dateColumn?.name === "stat_date" ? 18 : 0)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best || best.score < 20) return null;

    const alias = intent.metricConcept === "actual_amount" ? "gmv" : "order_amount";
    const fullTable = `\`${best.table.schema_name}\`.\`${best.table.table_name}\``;
    const whereClause =
      intent.days && best.dateColumn
        ? [`WHERE \`${best.dateColumn}\` BETWEEN DATE_SUB('${intent.referenceDate}', INTERVAL ${Math.max(0, intent.days - 1)} DAY) AND '${intent.referenceDate}'`]
        : [];
    const sql = [
      `SELECT \`${best.categoryColumn}\`, SUM(\`${best.metricColumn}\`) AS ${alias}`,
      `FROM ${fullTable}`,
      ...whereClause,
      `GROUP BY \`${best.categoryColumn}\``,
      `ORDER BY ${alias} DESC`,
      "LIMIT 50"
    ].join("\n");
    const metricLabel = alias === "gmv" ? "GMV" : "订单金额";
    const timeWindow = intent.days && best.dateColumn ? `，时间窗口最近 ${intent.days} 天（截至 ${intent.referenceDate}），日期字段 ${best.dateColumn}` : "";

    return {
      kind: "category_metric_ranking",
      sql,
      explanation: `识别为品类${metricLabel}排名，优先使用品类订单汇总表 ${best.table.schema_name}.${best.table.table_name}，品类字段 ${best.categoryColumn}，指标字段 ${best.metricColumn}${timeWindow}。`,
      warnings: ["已使用内置语义 planner 生成 SQL，以保证关键指标口径稳定。"]
    };
  }

  return {
    classifyIntent,
    chooseCategoryColumn,
    chooseDateColumn,
    chooseDimensionColumn,
    chooseMetricColumn,
    chooseGroupColumn,
    planSemanticSql,
    scoreTableForIntent
  };
}

function detectMarketingRoiDimension(question) {
  if (/活动|campaign/i.test(question)) return { kind: "campaign", label: "活动" };
  if (/渠道|channel|来源/i.test(question)) return { kind: "channel", label: "渠道" };
  return null;
}

function shouldUseAverageOrderValuePlanner(question, { wantsMarketingRoi }) {
  const marketingAnalysis = /营销|投放|广告|活动|campaign/i.test(question) || wantsMarketingRoi;
  if (!marketingAnalysis) return true;
  const hasNumberedRequirements = /(?:^|\n)\s*\d+[.、]/.test(question);
  const metricSignals = [
    /曝光|impressions?/i,
    /点击|clicks?/i,
    /下单用户|购买用户|买家|buyer/i,
    /订单金额|gmv|order[_\s-]*amount/i,
    /roi|roas|投产比|投入产出/i,
    /新用户|新客|新增用户/i,
    /支付转化|转化率/i,
    /品类|类目|分类|category/i,
    /高价值用户|价值用户/i
  ].filter((pattern) => pattern.test(question)).length;
  return !(wantsMarketingRoi || hasNumberedRequirements || metricSignals >= 3);
}

function detectUnsupportedMarketingAnalysisParts(question) {
  const parts = [];
  if (/品类|类目|分类|category/i.test(question)) parts.push("活动订单品类来源");
  if (/新用户|新客|新增用户/i.test(question)) parts.push("活动新用户占比");
  if (/支付转化|转化率/i.test(question)) parts.push("活动支付转化率");
  if (/客单价|平均客单价|平均订单金额|单均金额|笔单价|aov|average\s+order\s+value/i.test(question)) parts.push("活动客单价");
  if (/高价值用户|价值用户/i.test(question)) parts.push("活动高价值用户识别");
  return parts;
}

function detectRefundRateBasis(question) {
  if (/订单退款率|退款订单率|退单率|退款单率|退款订单数|退款单量|退货订单|refund(ed)?\s*orders?/i.test(question)) return "order";
  return "amount";
}

function detectBreakdownDimension(question) {
  if (/支付渠道|支付方式|支付通道|收款渠道|pay[_\s-]*channel|payment[_\s-]*(?:channel|method|type)/i.test(question)) {
    return { kind: "payment_channel", label: "支付渠道" };
  }
  if (/渠道|channel/i.test(question)) return { kind: "channel", label: "渠道" };
  if (/品类|类目|分类|category/i.test(question)) return { kind: "category", label: "品类" };
  if (/品牌|brand/i.test(question)) return { kind: "brand", label: "品牌" };
  if (/城市|city/i.test(question)) return { kind: "city", label: "城市" };
  if (/省份|地区|region|province|area/i.test(question)) return { kind: "region", label: "地区" };
  if (/门店|店铺|store|shop/i.test(question)) return { kind: "store", label: "门店" };
  if (/用户分层|会员等级|segment|tier|level/i.test(question)) return { kind: "segment", label: "用户分层" };
  return null;
}

function scoreAverageOrderValueTable(table, intent) {
  const hasDate = Boolean(chooseDateColumn(table.columns));
  const hasDimension = intent.dimension ? Boolean(chooseDimensionColumn(table.columns, intent.dimension)) : true;
  if ((intent.days || intent.grain === "daily" || intent.grain === "daily_dimension") && !hasDate) return -20;
  if (!hasDimension) return -20;
  if (!chooseAverageOrderValueAmountColumn(table.columns) || !chooseAverageOrderValueDenominator(table.columns)) return -20;

  const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
  const doc = tableDocumentForScore(table).toLowerCase();
  let score = 0;
  if (table.schema_name === "dws") score += 80;
  if (table.schema_name === "ads") score += intent.dimension ? 38 : 62;
  if (table.schema_name === "dwd") score += 55;
  if (table.schema_name === "dwb") score += 45;
  if (name.includes("order_daily")) score += intent.dimension?.kind === "channel" || !intent.dimension ? 190 : 80;
  if (name.includes("order_category_daily")) score += intent.dimension?.kind === "category" ? 190 : 70;
  if (name.includes("dashboard_overview")) score += !intent.dimension ? 150 : 30;
  if (name.includes("order_fact")) score += intent.dimension && !["channel", "category"].includes(intent.dimension.kind) ? 145 : 85;
  if (name.includes("order_wide")) score += intent.dimension?.kind === "category" || intent.dimension?.kind === "segment" ? 130 : 70;
  if (name.includes("category_analysis")) score += intent.dimension?.kind === "category" && !intent.days ? 105 : 35;
  if (name.includes("user_value_segment")) score -= 180;
  if (name.includes("user_wide")) score -= 160;
  if (/客单价|average_order|avg_order|paid_order_count|paid_orders|order_count|order_id|订单数/.test(doc)) score += 45;
  if (/actual_amount|gmv|order_amount|实付|销售额/.test(doc)) score += 35;
  if (/avg_customer_value|人均价值|user_count|用户数|buyer_count|购买用户数/.test(doc)) score -= 55;
  return score;
}

function scoreRefundRateTable(table, intent) {
  const hasDate = Boolean(chooseDateColumn(table.columns));
  const hasDimension = intent.dimension ? Boolean(chooseDimensionColumn(table.columns, intent.dimension)) : true;
  if ((intent.days || intent.grain === "daily" || intent.grain === "daily_dimension") && !hasDate) return -20;
  if (!hasDimension) return -20;

  const hasAmountRateInputs = Boolean(chooseRefundAmountColumn(table.columns) && chooseRefundAmountDenominatorColumn(table.columns));
  const orderNumerator = chooseRefundOrderNumeratorColumn(table.columns);
  const hasOrderRateInputs = Boolean(orderNumerator && chooseRefundOrderDenominatorColumn(table.columns, orderNumerator));
  if (intent.basis === "order" ? !hasOrderRateInputs : !hasAmountRateInputs) return -20;

  const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
  const doc = tableDocumentForScore(table).toLowerCase();
  let score = 0;
  if (table.schema_name === "dws") score += intent.basis === "amount" ? 75 : 35;
  if (table.schema_name === "ads") score += intent.basis === "amount" ? 65 : 20;
  if (table.schema_name === "dwd") score += intent.basis === "order" ? 80 : 35;
  if (table.schema_name === "dwb") score += intent.basis === "order" ? 62 : 28;
  if (name.includes("ads_category_analysis")) score += intent.dimension?.kind === "category" && !intent.days ? 210 : 70;
  if (name.includes("order_category_daily")) score += intent.dimension?.kind === "category" ? 185 : 75;
  if (name.includes("order_daily")) score += intent.dimension?.kind === "channel" || !intent.dimension ? 170 : 80;
  if (name.includes("dashboard_overview")) score += !intent.dimension ? 120 : 25;
  if (name.includes("order_fact")) score += intent.basis === "order" ? 160 : 70;
  if (name.includes("order_wide")) score += intent.basis === "order" ? 125 : 50;
  if (name.includes("product_wide")) score += intent.dimension?.kind === "brand" || intent.dimension?.kind === "category" ? 70 : 10;
  if (name.includes("user_wide")) score -= 130;
  if (/退款|refund/.test(doc)) score += 55;
  if (/退款率|refund_rate/.test(doc)) score += intent.basis === "amount" ? 45 : 10;
  if (/actual_amount|gmv|order_amount|实付|销售额/.test(doc)) score += intent.basis === "amount" ? 35 : 0;
  if (/is_refunded|order_id|是否退款/.test(doc)) score += intent.basis === "order" ? 50 : 0;
  return score;
}

function scoreMarketingRoiTable(table, intent) {
  const spendColumn = chooseMarketingSpendColumn(table.columns);
  const revenueColumn = chooseMarketingRevenueColumn(table.columns);
  const dateColumn = chooseDateColumn(table.columns);
  const dimensionColumn = intent.dimension ? chooseMarketingRoiDimensionColumn(table.columns, intent.dimension) : null;
  if (!spendColumn || !revenueColumn) return -20;
  if ((intent.days || intent.grain === "daily") && !dateColumn) return -20;
  if (intent.dimension && !dimensionColumn) return -20;

  const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
  const doc = tableDocumentForScore(table).toLowerCase();
  let score = 0;
  if (table.schema_name === "ads") score += 70;
  if (table.schema_name === "dws") score += 45;
  if (name.includes("ads_marketing_roi")) score += 230;
  if (name.includes("marketing_roi")) score += 160;
  if (name.includes("marketing_daily")) score += intent.dimension?.kind === "campaign" ? 160 : 95;
  if (name.includes("dashboard_overview")) score += intent.dimension ? 15 : 70;
  if (/marketing|营销|投放|广告/.test(doc)) score += 65;
  if (/roi|投产比/.test(doc)) score += 55;
  if (dateColumn?.name === "stat_date") score += 25;
  if (spendColumn.name === "spend_amount") score += 40;
  if (spendColumn.name === "marketing_spend") score += 30;
  if (revenueColumn.name === "order_amount" || revenueColumn.name === "gmv") score += 38;
  if (dimensionColumn?.name === "channel_name") score += intent.dimension?.kind === "channel" ? 50 : 12;
  if (dimensionColumn?.name === "campaign_name") score += intent.dimension?.kind === "campaign" ? 50 : 0;
  return score;
}

function scoreMetricDimensionTable(table, question, dimension, requiresDate) {
  const dimensionColumn = chooseDimensionColumn(table.columns, dimension);
  const metricColumn = chooseMetricColumn(table.columns, question);
  const dateColumn = requiresDate ? chooseDateColumn(table.columns) : null;
  if (!dimensionColumn || !metricColumn || (requiresDate && !dateColumn)) return -20;

  const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
  const doc = tableDocumentForScore(table).toLowerCase();
  let score = 0;
  if (table.schema_name === "dws") score += 70;
  if (table.schema_name === "ads") score += 45;
  if (table.schema_name === "dwd") score += 22;
  if (name.includes("order_daily")) score += dimension.kind === "channel" ? 150 : 60;
  if (name.includes("order_category_daily")) score += dimension.kind === "category" ? 170 : 35;
  if (name.includes("category_analysis")) score += dimension.kind === "category" ? 120 : 20;
  if (name.includes("product_daily")) score += dimension.kind === "brand" ? 130 : 30;
  if (name.includes("product_topn")) score += dimension.kind === "brand" ? 105 : 25;
  if (name.includes("user_value_segment")) score += dimension.kind === "segment" ? 130 : 0;
  if (name.includes("dashboard_overview")) score += 80;
  if (name.includes("order_fact")) score += 55;
  if (name.includes("order_wide")) score += 40;
  if (name.includes("user_wide")) score -= 160;
  if (doc.includes(dimension.label) || doc.includes(dimension.kind)) score += 30;
  if (doc.includes("订单金额") || doc.includes("actual_amount") || doc.includes("order_amount")) score += 35;
  if (metricColumn === "actual_amount" || metricColumn === "order_amount" || metricColumn === "pay_amount" || metricColumn === "gmv") score += 35;
  if (dateColumn?.name === "stat_date") score += 18;
  if (metricColumn === "revenue_30d") score -= 60;
  return score;
}

function scoreCategoryMetricTable(table, question) {
  const categoryColumn = chooseCategoryColumn(table.columns);
  const metricColumn = chooseMetricColumn(table.columns, question);
  if (!categoryColumn || !metricColumn) return -20;
  const name = `${table.schema_name}.${table.table_name}`.toLowerCase();
  const doc = tableDocumentForScore(table).toLowerCase();
  let score = 0;
  if (table.schema_name === "dws") score += 70;
  if (table.schema_name === "ads") score += 48;
  if (table.schema_name === "dwb") score -= 20;
  if (name.includes("order_category_daily")) score += 170;
  if (name.includes("category_analysis")) score += 120;
  if (name.includes("product_daily")) score += 80;
  if (name.includes("product_wide")) score -= 140;
  if (doc.includes("订单金额") || doc.includes("order_amount")) score += 50;
  if (doc.includes("品类") || doc.includes("category_l1")) score += 35;
  if (metricColumn === "order_amount" || metricColumn === "actual_amount" || metricColumn === "pay_amount") score += 35;
  if (metricColumn === "revenue_30d") score -= 60;
  return score;
}

function tableDocumentForScore(table) {
  return `${table.schema_name}.${table.table_name} ${table.table_comment ?? ""} ${table.columns
    .map((column) => `${column.name} ${column.comment ?? ""}`)
    .join(" ")}`;
}

export function chooseCategoryColumn(columns) {
  return (
    columns
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        let score = 0;
        if (column.name === "category_l1") score += 60;
        if (/category|cate|品类|类目|分类/.test(text)) score += 35;
        if (/category_l2|category_l3/.test(column.name)) score -= 12;
        if (/id$|_id/.test(column.name)) score -= 25;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseDimensionColumn(columns, dimension) {
  if (!dimension) return null;
  if (dimension.kind === "category") return chooseCategoryColumn(columns);
  const hintsByKind = {
    payment_channel: [/pay_?channel|payment_?channel|pay_?type|payment_?method/i, /支付渠道|支付方式|支付通道|收款渠道/],
    channel: [/channel/i, /渠道|来源/],
    brand: [/brand/i, /品牌/],
    city: [/city/i, /城市/],
    region: [/province|region|area/i, /省份|地区/],
    store: [/store|shop/i, /门店|店铺/],
    segment: [/segment|tier|level/i, /用户分层|会员等级/]
  };
  const hints = hintsByKind[dimension.kind] ?? [];
  return (
    columns
      .filter((column) => !/int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`;
        const name = column.name.toLowerCase();
        let score = 0;
        let matchedDimension = false;
        hints.forEach((hint, index) => {
          if (hint.test(text)) {
            score += 45 - index * 5;
            matchedDimension = true;
          }
        });
        if (name === `${dimension.kind}_name` || name === dimension.kind) {
          score += 20;
          matchedDimension = true;
        }
        if (dimension.kind === "payment_channel" && /channel_name|order_channel|marketing_channel|traffic_channel/.test(name)) {
          score -= 80;
        }
        if (!matchedDimension) return { column, score: 0 };
        if (column.sample_values?.length) score += 4;
        if (name.includes("name")) score += 6;
        if (/date|time|日期|时间/.test(text)) score -= 35;
        if (/^id$|_id$/.test(name)) score -= 25;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseMarketingRoiDimensionColumn(columns, dimension) {
  if (!dimension) return null;
  const hintsByKind = {
    channel: [/channel/i, /渠道|来源/],
    campaign: [/campaign/i, /活动|投放计划/]
  };
  const hints = hintsByKind[dimension.kind] ?? [];
  return (
    columns
      .filter((column) => !/int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`;
        const name = column.name.toLowerCase();
        let score = 0;
        let matchedDimension = false;
        hints.forEach((hint, index) => {
          if (hint.test(text)) {
            score += 45 - index * 5;
            matchedDimension = true;
          }
        });
        if (name === `${dimension.kind}_name` || name === dimension.kind) {
          score += 20;
          matchedDimension = true;
        }
        if (!matchedDimension) return { column, score: 0 };
        if (name.includes("name")) score += 6;
        if (/date|time|日期|时间/.test(text)) score -= 35;
        if (/^id$|_id$/.test(name)) score -= 25;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseMarketingSpendColumn(columns) {
  return (
    columns
      .filter((column) => /int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        let score = 0;
        if (column.name === "spend_amount") score += 80;
        if (column.name === "marketing_spend") score += 70;
        if (/spend|cost|expense|花费|消耗|成本|营销花费|投放花费/.test(text)) score += 45;
        if (/refund|gmv|order|actual|revenue|click|impression|退款|订单|销售|曝光|点击/.test(text)) score -= 35;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseMarketingRevenueColumn(columns) {
  return (
    columns
      .filter((column) => /int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        const name = column.name.toLowerCase();
        let score = 0;
        if (name === "gmv") score += 85;
        if (name === "order_amount") score += 78;
        if (name === "actual_amount") score += 74;
        if (/gmv|order_amount|actual_amount|pay_amount|revenue|sales|销售额|交易额|成交额|实付/.test(text)) score += 42;
        if (/spend|cost|expense|refund|click|impression|roi|花费|消耗|成本|退款|点击|曝光/.test(text)) score -= 60;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseMarketingImpressionsColumn(columns) {
  return chooseMarketingOptionalMetricColumn(columns, {
    exactNames: ["impressions", "impression_count"],
    positive: /impressions?|曝光|展现/,
    negative: /click|点击|order|gmv|amount|spend|cost|buyer|user|点击|订单|金额|花费|成本|用户|买家/
  });
}

export function chooseMarketingClicksColumn(columns) {
  return chooseMarketingOptionalMetricColumn(columns, {
    exactNames: ["clicks", "click_count"],
    positive: /clicks?|点击/,
    negative: /impression|曝光|order|gmv|amount|spend|cost|buyer|user|曝光|订单|金额|花费|成本|用户|买家/
  });
}

export function chooseMarketingOrderUsersColumn(columns) {
  return chooseMarketingOptionalMetricColumn(columns, {
    exactNames: ["order_users", "buyer_count", "buyers"],
    positive: /order_?users?|buyer|购买用户|下单用户|买家/,
    negative: /active|new|register|click|impression|amount|spend|cost|活跃|新增|新客|注册|点击|曝光|金额|花费|成本/
  });
}

function chooseMarketingOptionalMetricColumn(columns, { exactNames, positive, negative }) {
  return (
    columns
      .filter((column) => /int|bigint|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        const name = column.name.toLowerCase();
        let score = 0;
        if (exactNames.includes(name)) score += 85;
        if (positive.test(text)) score += 45;
        if (negative.test(text)) score -= 45;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseAverageOrderValueAmountColumn(columns) {
  return (
    columns
      .filter((column) => /int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        const name = column.name.toLowerCase();
        let score = 0;
        if (name === "actual_amount") score += 95;
        if (name === "gmv") score += 90;
        if (name === "order_amount") score += 78;
        if (name === "paid_amount") score += 72;
        if (/gmv|actual_amount|order_amount|paid_amount|revenue|sales|销售额|交易额|成交额|实付/.test(text)) score += 45;
        if (/avg|average|客单价|人均|均值|refund|rate|spend|cost|discount|coupon|click|impression|退款|率|花费|成本|优惠|点击|曝光/.test(text)) score -= 75;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseAverageOrderValueDenominator(columns) {
  const candidates = columns
    .filter((column) => /int|bigint|tinyint|decimal|double|float|varchar|char|string/i.test(column.data_type))
    .map((column) => {
      const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
      const name = column.name.toLowerCase();
      let score = 0;
      let mode = "sum";
      if (name === "order_id") {
        score += 100;
        mode = "distinct_id";
      }
      if (name === "paid_orders") score += 96;
      if (name === "paid_order_count") score += 96;
      if (name === "orders") score += 88;
      if (name === "order_count") score += 88;
      if (/paid_orders|支付订单数|下单订单数|订单数/.test(text) && !/退款|用户|买家|购买用户/.test(text)) score += 45;
      if (/buyer_count|buyers|user_count|用户数|购买用户|买家|访客|active_users|活跃/.test(text)) score -= 90;
      if (/refund|amount|gmv|rate|金额|率|退款|spend|cost|花费|成本/.test(text)) score -= 70;
      return { column, mode, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { name: best.column.name, mode: best.mode } : null;
}

function renderAverageOrderValueDenominator(denominator) {
  if (denominator.mode === "distinct_id") return `COUNT(DISTINCT \`${denominator.name}\`)`;
  return `SUM(\`${denominator.name}\`)`;
}

function describeAverageOrderValueDenominator(denominator) {
  if (denominator.mode === "distinct_id") return `COUNT(DISTINCT ${denominator.name})`;
  return `SUM(${denominator.name})`;
}

export function chooseRefundAmountColumn(columns) {
  return (
    columns
      .filter((column) => /int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        let score = 0;
        if (column.name === "refund_amount") score += 90;
        if (/refund.*amount|退款金额|退货金额/.test(text)) score += 55;
        if (/rate|率|order_count|paid_order_count|buyer|user|gmv|actual|order_amount|spend|cost/.test(text)) score -= 45;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseRefundAmountDenominatorColumn(columns) {
  return (
    columns
      .filter((column) => /int|decimal|double|float/i.test(column.data_type))
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        const name = column.name.toLowerCase();
        let score = 0;
        if (name === "actual_amount") score += 88;
        if (name === "gmv") score += 84;
        if (name === "order_amount") score += 78;
        if (name === "paid_amount") score += 70;
        if (/gmv|actual_amount|order_amount|paid_amount|revenue|sales|销售额|交易额|成交额|实付/.test(text)) score += 45;
        if (/refund|rate|spend|cost|discount|coupon|click|impression|退款|退款率|花费|成本|优惠|点击|曝光/.test(text)) score -= 70;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

export function chooseRefundOrderNumeratorColumn(columns) {
  const candidates = columns
    .filter((column) => /int|bigint|tinyint|decimal|double|float/i.test(column.data_type))
    .map((column) => {
      const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
      const name = column.name.toLowerCase();
      let score = 0;
      let mode = "count";
      if (name === "is_refunded") {
        score += 90;
        mode = "flag";
      }
      if (/refund(ed)?_?order_?count|refund_?count|退款订单数|退单数/.test(text)) score += 80;
      if (/是否退款|退款标记|refund.*flag/.test(text)) {
        score += 60;
        mode = "flag";
      }
      if (/amount|rate|金额|率|gmv|spend|cost/.test(text)) score -= 70;
      return { column, mode, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { name: best.column.name, mode: best.mode } : null;
}

export function chooseRefundOrderDenominatorColumn(columns, numerator) {
  const candidates = columns
    .filter((column) => /int|bigint|tinyint|decimal|double|float|varchar|char|string/i.test(column.data_type))
    .map((column) => {
      const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
      const name = column.name.toLowerCase();
      let score = 0;
      let mode = "count";
      if (name === "order_id") {
        score += numerator?.mode === "flag" ? 95 : 55;
        mode = "distinct_id";
      }
      if (name === "order_count") score += numerator?.mode === "count" ? 90 : 35;
      if (name === "paid_order_count") score += numerator?.mode === "count" ? 70 : 25;
      if (/订单数|支付订单数/.test(text) && !/退款/.test(text)) score += 45;
      if (/refund|amount|rate|金额|率|退款|gmv|spend|cost/.test(text)) score -= 70;
      return { column, mode, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { name: best.column.name, mode: best.mode } : null;
}

function chooseOrderIdColumn(columns) {
  return (
    columns
      .map((column) => {
        const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
        let score = 0;
        if (column.name === "order_id") score += 90;
        if (/order_?id|订单id|订单ID/i.test(text)) score += 45;
        if (/detail|明细|refund|payment|支付流水|退款单/.test(text)) score -= 15;
        return { column, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.column ?? null
  );
}

function renderRefundOrderNumerator(numerator, denominator) {
  if (denominator?.mode === "distinct_id") {
    if (numerator.mode === "flag") {
      return `COUNT(DISTINCT CASE WHEN \`${numerator.name}\` = 1 THEN \`${denominator.name}\` END)`;
    }
    return `COUNT(DISTINCT CASE WHEN \`${numerator.name}\` > 0 THEN \`${denominator.name}\` END)`;
  }
  if (numerator.mode === "flag") return `SUM(CASE WHEN \`${numerator.name}\` = 1 THEN 1 ELSE 0 END)`;
  return `SUM(\`${numerator.name}\`)`;
}

function renderRefundOrderDenominator(denominator) {
  if (denominator.mode === "distinct_id") return `COUNT(DISTINCT \`${denominator.name}\`)`;
  return `SUM(\`${denominator.name}\`)`;
}

function renderAliasedRefundOrderNumerator(numerator, denominator, alias) {
  if (denominator?.mode === "distinct_id") {
    if (numerator.mode === "flag") {
      return `COUNT(DISTINCT CASE WHEN ${alias}.\`${numerator.name}\` = 1 THEN ${alias}.\`${denominator.name}\` END)`;
    }
    return `COUNT(DISTINCT CASE WHEN ${alias}.\`${numerator.name}\` > 0 THEN ${alias}.\`${denominator.name}\` END)`;
  }
  if (numerator.mode === "flag") return `SUM(CASE WHEN ${alias}.\`${numerator.name}\` = 1 THEN 1 ELSE 0 END)`;
  return `SUM(${alias}.\`${numerator.name}\`)`;
}

function renderAliasedRefundOrderDenominator(denominator, alias) {
  if (denominator.mode === "distinct_id") return `COUNT(DISTINCT ${alias}.\`${denominator.name}\`)`;
  return `SUM(${alias}.\`${denominator.name}\`)`;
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
  const metricHints = /gmv|成交金额|交易金额|销售额|支付金额|实付/i.test(question)
    ? ["actual_amount", "pay_amount", "gmv", "order_amount", "amount", "metric_value", "sales", "pay", "revenue", "price"]
    : /金额|收入|营收/i.test(question)
    ? ["order_amount", "actual_amount", "pay_amount", "amount", "metric_value", "sales", "pay", "revenue", "price"]
    : ["metric_value", "amount", "count", "num", "qty"];
  return (
    numericColumns
      .map((column) => {
        const name = column.name.toLowerCase();
        let score = 0;
        metricHints.forEach((hint, index) => {
          if (name.includes(hint)) score += 30 - index;
        });
        if (/gmv|金额|销售|交易|支付|收入|营收/i.test(question) && /discount|refund|coupon|成本|优惠|退款/.test(name)) {
          score -= 45;
        }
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
