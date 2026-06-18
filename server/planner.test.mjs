import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlanner, parseReferenceDate } from "./planner.mjs";

const tables = [
  {
    schema_name: "dwb",
    table_name: "dwb_user_wide",
    table_comment: "",
    columns: [
      { name: "lifetime_orders", data_type: "int", comment: "累计订单数", sample_values: [] },
      { name: "amount_30d", data_type: "decimal", comment: "近30天消费", sample_values: [] },
      { name: "last_order_date", data_type: "date", comment: "末单日期", sample_values: [] }
    ]
  },
  {
    schema_name: "dws",
    table_name: "dws_order_daily",
    table_comment: "",
    columns: [
      { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
      { name: "channel_name", data_type: "varchar", comment: "渠道名称", sample_values: ["APP", "Web"] },
      { name: "order_count", data_type: "bigint", comment: "订单数", sample_values: [] },
      { name: "paid_order_count", data_type: "bigint", comment: "支付订单数", sample_values: [] },
      { name: "actual_amount", data_type: "decimal", comment: "实付GMV", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单金额", sample_values: [] },
      { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] }
    ]
  },
  {
    schema_name: "dws",
    table_name: "dws_order_category_daily",
    table_comment: "",
    columns: [
      { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
      { name: "category_l1", data_type: "varchar", comment: "一级品类", sample_values: [] },
      { name: "order_count", data_type: "bigint", comment: "订单数", sample_values: [] },
      { name: "discount_amount", data_type: "decimal", comment: "优惠金额", sample_values: [] },
      { name: "actual_amount", data_type: "decimal", comment: "实付金额", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单金额", sample_values: [] },
      { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] }
    ]
  },
  {
    schema_name: "ads",
    table_name: "ads_category_analysis",
    table_comment: "品类分析",
    columns: [
      { name: "category_l1", data_type: "varchar", comment: "一级品类", sample_values: ["手机数码"] },
      { name: "category_l2", data_type: "varchar", comment: "二级品类", sample_values: [] },
      { name: "order_count", data_type: "bigint", comment: "订单数", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "GMV", sample_values: [] },
      { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
      { name: "refund_rate", data_type: "decimal", comment: "退款率", sample_values: [] }
    ]
  },
  {
    schema_name: "ads",
    table_name: "ads_marketing_roi",
    table_comment: "营销渠道 ROI",
    columns: [
      { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
      { name: "channel_name", data_type: "varchar", comment: "投放渠道", sample_values: ["APP"] },
      { name: "spend_amount", data_type: "decimal", comment: "投放花费", sample_values: [] },
      { name: "impressions", data_type: "bigint", comment: "曝光", sample_values: [] },
      { name: "clicks", data_type: "bigint", comment: "点击", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "GMV", sample_values: [] },
      { name: "roi", data_type: "decimal", comment: "ROI", sample_values: [] }
    ]
  },
  {
    schema_name: "dws",
    table_name: "dws_marketing_daily",
    table_comment: "营销活动每日汇总",
    columns: [
      { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
      { name: "channel_name", data_type: "varchar", comment: "投放渠道", sample_values: ["APP"] },
      { name: "campaign_name", data_type: "varchar", comment: "活动名称", sample_values: ["开学季"] },
      { name: "spend_amount", data_type: "decimal", comment: "投放花费", sample_values: [] },
      { name: "impressions", data_type: "bigint", comment: "曝光次数", sample_values: [] },
      { name: "clicks", data_type: "bigint", comment: "点击次数", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "渠道GMV", sample_values: [] },
      { name: "buyer_count", data_type: "bigint", comment: "购买用户数", sample_values: [] }
    ]
  },
  {
    schema_name: "dws",
    table_name: "dws_product_daily",
    table_comment: "",
    columns: [
      { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
      { name: "product_name", data_type: "varchar", comment: "商品名称", sample_values: ["旗舰机"] },
      { name: "brand_name", data_type: "varchar", comment: "品牌", sample_values: ["Acme"] },
      { name: "order_count", data_type: "bigint", comment: "订单数", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "销售额", sample_values: [] }
    ]
  },
  {
    schema_name: "dwd",
    table_name: "dwd_order_fact",
    table_comment: "",
    columns: [
      { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
      { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
      { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: ["APP"] },
      { name: "province", data_type: "varchar", comment: "省份", sample_values: ["浙江"] },
      { name: "city", data_type: "varchar", comment: "城市", sample_values: ["杭州"] },
      { name: "actual_amount", data_type: "decimal", comment: "订单实付金额", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单原始金额", sample_values: [] },
      { name: "refund_amount", data_type: "decimal", comment: "成功退款金额", sample_values: [] },
      { name: "is_refunded", data_type: "tinyint", comment: "是否发生成功退款", sample_values: [] }
    ]
  },
  {
    schema_name: "dwd",
    table_name: "dwd_payment_fact",
    table_comment: "支付事实",
    columns: [
      { name: "payment_id", data_type: "varchar", comment: "支付流水ID", sample_values: [] },
      { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
      { name: "payment_time", data_type: "datetime", comment: "支付时间", sample_values: [] },
      { name: "stat_date", data_type: "date", comment: "支付日期", sample_values: [] },
      { name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: ["支付宝"] },
      { name: "pay_amount", data_type: "decimal", comment: "支付金额", sample_values: [] }
    ]
  },
  {
    schema_name: "dwb",
    table_name: "dwb_order_wide",
    table_comment: "",
    columns: [
      { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
      { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
      { name: "user_level", data_type: "varchar", comment: "会员等级", sample_values: ["金卡"] },
      { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: ["APP"] },
      { name: "primary_category_l1", data_type: "varchar", comment: "主品类", sample_values: ["手机数码"] },
      { name: "actual_amount", data_type: "decimal", comment: "订单实付金额", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单原始金额", sample_values: [] },
      { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
      { name: "is_refunded", data_type: "tinyint", comment: "是否退款", sample_values: [] }
    ]
  },
  {
    schema_name: "ads",
    table_name: "ads_user_value_segment",
    table_comment: "",
    columns: [
      { name: "value_segment", data_type: "varchar", comment: "用户价值分层", sample_values: ["高价值"] },
      { name: "user_count", data_type: "bigint", comment: "用户数", sample_values: [] },
      { name: "gmv", data_type: "decimal", comment: "GMV", sample_values: [] }
    ]
  }
];

function tableDocument(table) {
  return `${table.schema_name}.${table.table_name} ${table.columns.map((column) => `${column.name} ${column.comment}`).join(" ")}`;
}

test("daily order amount trend uses dws daily aggregate table", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，我是想看最近30天每天订单金额趋势");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /`stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /SUM\(`order_amount`\)/);
  assert.doesNotMatch(plan.sql, /lifetime_orders|amount_30d|dwb_user_wide/);
});

test("daily GMV trend uses actual paid amount when available", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，我想看最近30天每天GMV趋势");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /SUM\(`actual_amount`\) AS gmv/);
  assert.doesNotMatch(plan.sql, /SUM\(`order_amount`\) AS gmv/);
});

test("channel GMV breakdown uses order daily aggregate table and paid amount", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天GMV按渠道拆分");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `channel_name`, SUM\(`actual_amount`\) AS gmv/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `channel_name`/);
  assert.match(plan.sql, /ORDER BY gmv DESC/);
});

test("channel order amount breakdown keeps raw order amount metric", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天订单金额按渠道拆分");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `channel_name`, SUM\(`order_amount`\) AS order_amount/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.explanation, /订单金额按渠道拆分/);
});

test("marketing ROI by channel uses weighted revenue over spend", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各渠道ROI排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `channel_name`, SUM\(`order_amount`\) AS gmv, SUM\(`spend_amount`\) AS marketing_spend/);
  assert.match(plan.sql, /CASE WHEN SUM\(`spend_amount`\) = 0 THEN 0 ELSE SUM\(`order_amount`\) \/ SUM\(`spend_amount`\) END AS roi/);
  assert.match(plan.sql, /FROM `ads`\.`ads_marketing_roi`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `channel_name`/);
  assert.match(plan.sql, /ORDER BY roi DESC/);
  assert.doesNotMatch(plan.sql, /SUM\(`roi`\)/);
});

test("marketing ROI daily trend aggregates spend and revenue by date", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天每天营销ROI趋势");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `stat_date` AS stat_date, SUM\(`order_amount`\) AS gmv, SUM\(`spend_amount`\) AS marketing_spend/);
  assert.match(plan.sql, /FROM `ads`\.`ads_marketing_roi`/);
  assert.match(plan.sql, /GROUP BY stat_date/);
  assert.match(plan.sql, /ORDER BY stat_date/);
  assert.doesNotMatch(plan.sql, /SUM\(`roi`\)/);
});

test("complex marketing activity analysis is not hijacked by average order value planner", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const question = `今天是5月26号，请分析最近30天各营销活动的投入产出表现：
1. 每个活动带来的曝光、点击、下单用户、订单金额、ROI；
2. 这些订单主要来自哪些品类；
3. 这些下单用户里新用户占比、支付转化率和客单价分别是多少；
4. 找出 ROI 高但新客转化差的活动，以及 ROI 低但带来高价值用户的活动。`;
  const intent = planner.classifyIntent(question);
  const plan = planner.planSemanticSql(question);

  assert.equal(intent.kind, "marketing_roi");
  assert.equal(intent.dimension?.kind, "campaign");
  assert.ok(plan);
  assert.equal(plan.kind, "marketing_roi");
  assert.match(plan.sql, /SELECT `campaign_name`, SUM\(`impressions`\) AS impressions, SUM\(`clicks`\) AS clicks, SUM\(`buyer_count`\) AS order_users/);
  assert.match(plan.sql, /SUM\(`order_amount`\) AS gmv, SUM\(`spend_amount`\) AS marketing_spend/);
  assert.match(plan.sql, /FROM `dws`\.`dws_marketing_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `campaign_name`/);
  assert.doesNotMatch(plan.sql, /avg_order_value|dws_order_category_daily/);
  assert.ok(plan.warnings.some((warning) => warning.includes("活动级订单/用户/品类归因字段")));
});

test("intent scoring ranks marketing ROI table for ROI questions", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("最近30天各渠道ROI排名");
  const roiTable = tables.find((table) => table.table_name === "ads_marketing_roi");
  const orderDailyTable = tables.find((table) => table.table_name === "dws_order_daily");
  const roiScore = planner.scoreTableForIntent(roiTable, "最近30天各渠道ROI排名", intent);
  const orderDailyScore = planner.scoreTableForIntent(orderDailyTable, "最近30天各渠道ROI排名", intent);
  assert.ok(roiScore > orderDailyScore);
});

test("daily average order value trend uses paid GMV over paid orders", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天每天客单价趋势");
  assert.ok(plan);
  assert.equal(plan.kind, "average_order_value");
  assert.match(plan.sql, /SELECT `stat_date` AS stat_date, SUM\(`actual_amount`\) AS aov_amount, SUM\(`paid_order_count`\) AS order_count/);
  assert.match(plan.sql, /CASE WHEN SUM\(`paid_order_count`\) = 0 THEN 0 ELSE SUM\(`actual_amount`\) \/ SUM\(`paid_order_count`\) END AS avg_order_value/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY stat_date/);
  assert.match(plan.sql, /ORDER BY stat_date/);
  assert.doesNotMatch(plan.sql, /avg_customer_value|buyer_count|user_count/);
});

test("channel average order value ranking recomputes weighted AOV", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各渠道客单价排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `channel_name`, SUM\(`actual_amount`\) AS aov_amount, SUM\(`paid_order_count`\) AS order_count/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /GROUP BY `channel_name`/);
  assert.match(plan.sql, /ORDER BY avg_order_value DESC/);
  assert.doesNotMatch(plan.sql, /AVG\(|avg_customer_value|buyer_count|user_count/);
});

test("category average order value ranking uses category order aggregate denominator", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各品类客单价排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `category_l1`, SUM\(`actual_amount`\) AS aov_amount, SUM\(`order_count`\) AS order_count/);
  assert.match(plan.sql, /CASE WHEN SUM\(`order_count`\) = 0 THEN 0 ELSE SUM\(`actual_amount`\) \/ SUM\(`order_count`\) END AS avg_order_value/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_category_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `category_l1`/);
  assert.doesNotMatch(plan.sql, /SUM\(`buyer_count`\)|SUM\(`user_count`\)|avg_customer_value/);
});

test("city average order value uses distinct order denominator on order fact table", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各城市客单价排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `city`, SUM\(`actual_amount`\) AS aov_amount, COUNT\(DISTINCT `order_id`\) AS order_count/);
  assert.match(plan.sql, /CASE WHEN COUNT\(DISTINCT `order_id`\) = 0 THEN 0 ELSE SUM\(`actual_amount`\) \/ COUNT\(DISTINCT `order_id`\) END AS avg_order_value/);
  assert.match(plan.sql, /FROM `dwd`\.`dwd_order_fact`/);
  assert.match(plan.sql, /GROUP BY `city`/);
  assert.doesNotMatch(plan.sql, /buyer_count|user_count/);
});

test("daily amount refund rate uses refund amount over paid GMV", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天每天退款率趋势");
  assert.ok(plan);
  assert.equal(plan.kind, "refund_rate");
  assert.match(plan.sql, /SELECT `stat_date` AS stat_date, SUM\(`refund_amount`\) AS refund_amount, SUM\(`actual_amount`\) AS refund_base_amount/);
  assert.match(plan.sql, /CASE WHEN SUM\(`actual_amount`\) = 0 THEN 0 ELSE SUM\(`refund_amount`\) \/ SUM\(`actual_amount`\) END AS refund_rate/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY stat_date/);
  assert.match(plan.sql, /ORDER BY stat_date/);
  assert.doesNotMatch(plan.sql, /SUM\(`refund_rate`\)/);
});

test("channel refund rate ranking uses channel aggregate and recomputes the rate", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各渠道退款率排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `channel_name`, SUM\(`refund_amount`\) AS refund_amount, SUM\(`actual_amount`\) AS refund_base_amount/);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `channel_name`/);
  assert.match(plan.sql, /ORDER BY refund_rate DESC/);
});

test("payment channel refund rate joins payment fact instead of order channel", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各支付渠道退款率排名");
  assert.ok(plan);
  assert.equal(plan.kind, "refund_rate");
  assert.match(plan.sql, /p\.`pay_channel`/);
  assert.match(plan.sql, /FROM `dwd`\.`dwd_payment_fact` p/);
  assert.match(plan.sql, /JOIN `dwd`\.`dwd_order_fact` o ON p\.`order_id` = o\.`order_id`/);
  assert.match(plan.sql, /SUM\(o\.`refund_amount`\) AS refund_amount/);
  assert.match(plan.sql, /SUM\(o\.`actual_amount`\) AS refund_base_amount/);
  assert.match(plan.sql, /WHERE o\.`stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY p\.`pay_channel`/);
  assert.doesNotMatch(plan.sql, /SELECT `channel_name`/);
});

test("payment channel refund rate prefers a dws table when one exists", () => {
  const planner = createPlanner({
    catalog: {
      tables: [
        ...tables,
        {
          schema_name: "dws",
          table_name: "dws_payment_channel_daily",
          table_comment: "支付渠道每日汇总",
          columns: [
            { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
            { name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] },
            { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
            { name: "actual_amount", data_type: "decimal", comment: "实付金额", sample_values: [] }
          ]
        }
      ]
    },
    tableDocument
  });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各支付渠道退款率排名");

  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_payment_channel_daily`/);
  assert.match(plan.sql, /SELECT `pay_channel`, SUM\(`refund_amount`\) AS refund_amount/);
  assert.doesNotMatch(plan.sql, /JOIN `dwd`\.`dwd_order_fact`/);
});

test("category refund rate ranking recalculates rate instead of summing precomputed rate", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("各品类退款率排名");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `ads`\.`ads_category_analysis`/);
  assert.match(plan.sql, /SELECT `category_l1`, SUM\(`refund_amount`\) AS refund_amount, SUM\(`order_amount`\) AS refund_base_amount/);
  assert.match(plan.sql, /CASE WHEN SUM\(`order_amount`\) = 0 THEN 0 ELSE SUM\(`refund_amount`\) \/ SUM\(`order_amount`\) END AS refund_rate/);
  assert.match(plan.sql, /GROUP BY `category_l1`/);
  assert.match(plan.sql, /ORDER BY refund_rate DESC/);
  assert.doesNotMatch(plan.sql, /SUM\(`refund_rate`\)/);
});

test("recent category refund rate ranking uses dated category aggregate", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各品类退款率排名");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_category_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /SUM\(`refund_amount`\) AS refund_amount/);
  assert.match(plan.sql, /SUM\(`actual_amount`\) AS refund_base_amount/);
});

test("order refund rate uses refunded order count over distinct orders", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天订单退款率");
  assert.ok(plan);
  assert.match(plan.sql, /COUNT\(DISTINCT CASE WHEN `is_refunded` = 1 THEN `order_id` END\) AS refunded_orders/);
  assert.match(plan.sql, /COUNT\(DISTINCT `order_id`\) AS total_orders/);
  assert.match(plan.sql, /CASE WHEN COUNT\(DISTINCT `order_id`\) = 0 THEN 0 ELSE COUNT\(DISTINCT CASE WHEN `is_refunded` = 1 THEN `order_id` END\) \/ COUNT\(DISTINCT `order_id`\) END AS refund_rate/);
  assert.match(plan.sql, /FROM `dwd`\.`dwd_order_fact`/);
  assert.doesNotMatch(plan.sql, /SUM\(`refund_amount`\) \/ SUM\(`actual_amount`\)/);
});

test("order amount refund rate stays on amount basis", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天订单金额退款率");
  assert.ok(plan);
  assert.match(plan.sql, /SUM\(`refund_amount`\) AS refund_amount/);
  assert.match(plan.sql, /SUM\(`actual_amount`\) AS refund_base_amount/);
  assert.match(plan.sql, /CASE WHEN SUM\(`actual_amount`\) = 0 THEN 0 ELSE SUM\(`refund_amount`\) \/ SUM\(`actual_amount`\) END AS refund_rate/);
  assert.doesNotMatch(plan.sql, /COUNT\(DISTINCT `order_id`\)/);
});

test("category order refund rate uses order-level refund flag by category", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各品类订单退款率排名");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `primary_category_l1`, COUNT\(DISTINCT CASE WHEN `is_refunded` = 1 THEN `order_id` END\) AS refunded_orders/);
  assert.match(plan.sql, /COUNT\(DISTINCT `order_id`\) AS total_orders/);
  assert.match(plan.sql, /FROM `dwb`\.`dwb_order_wide`/);
  assert.match(plan.sql, /GROUP BY `primary_category_l1`/);
  assert.match(plan.sql, /ORDER BY refund_rate DESC/);
  assert.doesNotMatch(plan.sql, /SUM\(`refund_amount`\) \/ SUM\(`actual_amount`\)/);
});

test("brand GMV breakdown requires a brand column instead of falling back to channel", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天GMV按品牌拆分");
  assert.ok(plan);
  assert.match(plan.sql, /SELECT `brand_name`, SUM\(`order_amount`\) AS gmv/);
  assert.match(plan.sql, /FROM `dws`\.`dws_product_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.doesNotMatch(plan.sql, /channel_name/);
});

test("city and region GMV breakdown use matching geographic columns", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const cityPlan = planner.planSemanticSql("今天是5月26号，最近30天GMV按城市拆分");
  const regionPlan = planner.planSemanticSql("今天是5月26号，最近30天GMV按地区拆分");
  assert.ok(cityPlan);
  assert.ok(regionPlan);
  assert.match(cityPlan.sql, /SELECT `city`, SUM\(`actual_amount`\) AS gmv/);
  assert.match(cityPlan.sql, /FROM `dwd`\.`dwd_order_fact`/);
  assert.match(regionPlan.sql, /SELECT `province`, SUM\(`actual_amount`\) AS gmv/);
  assert.match(regionPlan.sql, /FROM `dwd`\.`dwd_order_fact`/);
});

test("user segment GMV breakdown picks segment-specific tables and fields", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const lifetimePlan = planner.planSemanticSql("GMV按用户分层分布");
  const recentPlan = planner.planSemanticSql("今天是5月26号，最近30天GMV按用户分层拆分");
  assert.ok(lifetimePlan);
  assert.ok(recentPlan);
  assert.match(lifetimePlan.sql, /SELECT `value_segment`, SUM\(`gmv`\) AS gmv/);
  assert.match(lifetimePlan.sql, /FROM `ads`\.`ads_user_value_segment`/);
  assert.match(recentPlan.sql, /SELECT `user_level`, SUM\(`actual_amount`\) AS gmv/);
  assert.match(recentPlan.sql, /FROM `dwb`\.`dwb_order_wide`/);
});

test("intent scoring ranks order daily above user wide", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("最近30天每天订单金额趋势");
  const userWideScore = planner.scoreTableForIntent(tables[0], "最近30天每天订单金额趋势", intent);
  const orderDailyScore = planner.scoreTableForIntent(tables[1], "最近30天每天订单金额趋势", intent);
  assert.ok(orderDailyScore > userWideScore);
});

test("intent scoring ranks channel aggregate table above user wide for breakdown", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("最近30天GMV按渠道拆分");
  const userWideScore = planner.scoreTableForIntent(tables[0], "最近30天GMV按渠道拆分", intent);
  const orderDailyScore = planner.scoreTableForIntent(tables[1], "最近30天GMV按渠道拆分", intent);
  assert.ok(orderDailyScore > userWideScore);
});

test("category GMV ranking uses category order aggregate table", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("各品类 GMV 排名");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_category_daily`/);
  assert.match(plan.sql, /`category_l1`/);
  assert.match(plan.sql, /SUM\(`actual_amount`\) AS gmv/);
  assert.doesNotMatch(plan.sql, /dwb_product_wide|revenue_30d/);
});

test("category order amount ranking keeps raw order amount metric", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("各品类订单金额排名");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_category_daily`/);
  assert.match(plan.sql, /SUM\(`order_amount`\) AS order_amount/);
  assert.match(plan.explanation, /品类订单金额排名/);
});

test("category GMV ranking honors explicit recent-days window", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const plan = planner.planSemanticSql("今天是5月26号，最近30天各品类 GMV 排名");
  assert.ok(plan);
  assert.match(plan.sql, /FROM `dws`\.`dws_order_category_daily`/);
  assert.match(plan.sql, /WHERE `stat_date` BETWEEN DATE_SUB\('2026-05-26', INTERVAL 29 DAY\) AND '2026-05-26'/);
  assert.match(plan.sql, /GROUP BY `category_l1`/);
  assert.match(plan.sql, /ORDER BY gmv DESC/);
});

test("intent scoring ranks category aggregate above empty-prone product wide", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("各品类 GMV 排名");
  const productWideScore = planner.scoreTableForIntent(tables[0], "各品类 GMV 排名", intent);
  const categoryDailyScore = planner.scoreTableForIntent(tables[2], "各品类 GMV 排名", intent);
  assert.ok(categoryDailyScore > productWideScore);
});

test("month-day reference date uses the current Shanghai year", () => {
  assert.equal(parseReferenceDate("今天是5月26号，最近30天"), "2026-05-26");
});
