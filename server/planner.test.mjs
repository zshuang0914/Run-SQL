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
