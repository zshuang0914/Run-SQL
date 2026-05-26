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
      { name: "actual_amount", data_type: "decimal", comment: "实付GMV", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单金额", sample_values: [] }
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
      { name: "order_amount", data_type: "decimal", comment: "订单金额", sample_values: [] }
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
      { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
      { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: ["APP"] },
      { name: "province", data_type: "varchar", comment: "省份", sample_values: ["浙江"] },
      { name: "city", data_type: "varchar", comment: "城市", sample_values: ["杭州"] },
      { name: "actual_amount", data_type: "decimal", comment: "订单实付金额", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单原始金额", sample_values: [] }
    ]
  },
  {
    schema_name: "dwb",
    table_name: "dwb_order_wide",
    table_comment: "",
    columns: [
      { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
      { name: "user_level", data_type: "varchar", comment: "会员等级", sample_values: ["金卡"] },
      { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: ["APP"] },
      { name: "actual_amount", data_type: "decimal", comment: "订单实付金额", sample_values: [] },
      { name: "order_amount", data_type: "decimal", comment: "订单原始金额", sample_values: [] }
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

test("intent scoring ranks marketing ROI table for ROI questions", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("最近30天各渠道ROI排名");
  const roiScore = planner.scoreTableForIntent(tables[3], "最近30天各渠道ROI排名", intent);
  const orderDailyScore = planner.scoreTableForIntent(tables[1], "最近30天各渠道ROI排名", intent);
  assert.ok(roiScore > orderDailyScore);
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
