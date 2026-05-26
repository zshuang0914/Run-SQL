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
      { name: "order_count", data_type: "bigint", comment: "订单数", sample_values: [] },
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

test("intent scoring ranks order daily above user wide", () => {
  const planner = createPlanner({ catalog: { tables }, tableDocument });
  const intent = planner.classifyIntent("最近30天每天订单金额趋势");
  const userWideScore = planner.scoreTableForIntent(tables[0], "最近30天每天订单金额趋势", intent);
  const orderDailyScore = planner.scoreTableForIntent(tables[1], "最近30天每天订单金额趋势", intent);
  assert.ok(orderDailyScore > userWideScore);
});

test("month-day reference date uses the current Shanghai year", () => {
  assert.equal(parseReferenceDate("今天是5月26号，最近30天"), "2026-05-26");
});
