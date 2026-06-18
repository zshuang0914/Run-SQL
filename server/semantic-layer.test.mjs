import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSemanticQuestion, buildSemanticIndex, renderSemanticHintsForPrompt } from "./semantic-layer.mjs";

test("semantic layer returns hints without generating SQL", () => {
  const hints = analyzeSemanticQuestion("今天是5月26号，最近30天各渠道ROI排名");

  assert.equal(hints.metrics[0].id, "marketing_roi");
  assert.equal(hints.dimensions[0].id, "channel");
  assert.equal(hints.time.days, 30);
  assert.equal(hints.shape.wantsRanking, true);
  assert.ok(hints.criticRules.some((rule) => rule.metric === "marketing_roi"));
  assert.equal("sql" in hints, false);
});

test("semantic prompt includes metric constraints and assumptions", () => {
  const hints = analyzeSemanticQuestion("最近30天每天退款率趋势");
  const prompt = renderSemanticHintsForPrompt(hints);

  assert.match(prompt, /指标 退款率/);
  assert.match(prompt, /金额退款率/);
  assert.match(prompt, /默认假设/);
  assert.doesNotMatch(prompt, /SELECT|FROM|GROUP BY/i);
});

test("semantic layer treats payment channel as a specific dimension", () => {
  const hints = analyzeSemanticQuestion("最近30天各支付渠道退款率排名");

  assert.equal(hints.metrics[0].id, "refund_rate");
  assert.equal(hints.dimensions[0].id, "payment_channel");
  assert.deepEqual(hints.requiredSemanticRoles, ["payment_channel"]);
  assert.ok(hints.forbiddenFallbackRoles.includes("order_channel"));
  assert.ok(hints.forbiddenFallbackRoles.includes("marketing_channel"));
});

test("semantic layer treats refund order count as order-grain metric", () => {
  const hints = analyzeSemanticQuestion("最近30天各退款原因的退款金额和退款订单数排名");

  assert.ok(hints.metrics.some((metric) => metric.id === "refund_order_count"));
  assert.ok(hints.metrics.find((metric) => metric.id === "refund_order_count").preferredColumns.includes("order_id"));
  assert.match(renderSemanticHintsForPrompt(hints), /COUNT\(DISTINCT order_id\)/);
});

test("semantic layer treats behavior conversion as event-grain metric", () => {
  const hints = analyzeSemanticQuestion("最近30天各设备类型的浏览次数、加购次数和购买转化");

  assert.ok(hints.metrics.some((metric) => metric.id === "behavior_event_conversion"));
  assert.ok(hints.metrics.find((metric) => metric.id === "behavior_event_conversion").preferredColumns.includes("event_type"));
  assert.match(renderSemanticHintsForPrompt(hints), /event_type/);
});

test("semantic index infers field roles from comments and names", () => {
  const index = buildSemanticIndex({
    tables: [
      {
        schema_name: "dwd",
        table_name: "dwd_payment_fact",
        columns: [
          { name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] },
          { name: "pay_amount", data_type: "decimal", comment: "支付金额", sample_values: [] }
        ]
      },
      {
        schema_name: "dwd",
        table_name: "dwd_order_fact",
        columns: [{ name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: [] }]
      },
      {
        schema_name: "dws",
        table_name: "dws_marketing_daily",
        columns: [{ name: "channel_name", data_type: "varchar", comment: "投放渠道", sample_values: [] }]
      }
    ]
  });

  assert.ok(index.fields.some((field) => field.table_name === "dwd_payment_fact" && field.column_name === "pay_channel" && field.role === "payment_channel"));
  assert.ok(index.fields.some((field) => field.table_name === "dwd_order_fact" && field.column_name === "channel_name" && field.role === "order_channel"));
  assert.ok(index.fields.some((field) => field.table_name === "dws_marketing_daily" && field.column_name === "channel_name" && field.role === "marketing_channel"));
});
