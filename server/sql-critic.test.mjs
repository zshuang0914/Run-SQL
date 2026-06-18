import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSemanticQuestion } from "./semantic-layer.mjs";
import { critiqueSql } from "./sql-critic.mjs";

const catalog = {
  tables: [
    {
      schema_name: "ads",
      table_name: "ads_marketing_roi",
      columns: [
        { name: "channel_name", data_type: "varchar", comment: "渠道", sample_values: [] },
        { name: "order_amount", data_type: "decimal", comment: "GMV", sample_values: [] },
        { name: "spend_amount", data_type: "decimal", comment: "投放花费", sample_values: [] },
        { name: "roi", data_type: "decimal", comment: "ROI", sample_values: [] }
      ]
    },
    {
      schema_name: "dws",
      table_name: "dws_order_daily",
      columns: [
        { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
        { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
        { name: "actual_amount", data_type: "decimal", comment: "实付金额", sample_values: [] },
        { name: "refund_rate", data_type: "decimal", comment: "退款率", sample_values: [] }
      ]
    },
    {
      schema_name: "dwd",
      table_name: "dwd_order_fact",
      columns: [
        { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
        { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: [] },
        { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
        { name: "is_refunded", data_type: "tinyint", comment: "是否退款", sample_values: [] },
        { name: "refund_amount", data_type: "decimal", comment: "成功退款金额", sample_values: [] },
        { name: "actual_amount", data_type: "decimal", comment: "实付金额", sample_values: [] }
      ]
    },
    {
      schema_name: "dwd",
      table_name: "dwd_payment_fact",
      columns: [
        { name: "payment_id", data_type: "varchar", comment: "支付流水ID", sample_values: [] },
        { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
        { name: "stat_date", data_type: "date", comment: "支付日期", sample_values: [] },
        { name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] },
        { name: "pay_amount", data_type: "decimal", comment: "支付金额", sample_values: [] }
      ]
    },
    {
      schema_name: "dwd",
      table_name: "dwd_refund_fact",
      columns: [
        { name: "refund_id", data_type: "varchar", comment: "退款单ID", sample_values: [] },
        { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
        { name: "refund_reason", data_type: "varchar", comment: "退款原因", sample_values: [] },
        { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
        { name: "stat_date", data_type: "date", comment: "退款日期", sample_values: [] }
      ]
    },
    {
      schema_name: "dwd",
      table_name: "dwd_behavior_fact",
      columns: [
        { name: "log_id", data_type: "varchar", comment: "行为日志ID", sample_values: [] },
        { name: "user_id", data_type: "varchar", comment: "用户ID", sample_values: [] },
        { name: "product_id", data_type: "varchar", comment: "商品ID", sample_values: [] },
        { name: "device", data_type: "varchar", comment: "设备类型", sample_values: [] },
        { name: "event_type", data_type: "varchar", comment: "事件类型", sample_values: [] },
        { name: "stat_date", data_type: "date", comment: "事件日期", sample_values: [] }
      ]
    }
  ]
};

test("critic blocks summing precomputed ROI", () => {
  const question = "各渠道ROI排名";
  const result = critiqueSql({
    sql: "SELECT `channel_name`, SUM(`roi`) AS roi FROM `ads`.`ads_marketing_roi` GROUP BY `channel_name`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.code === "invalid_marketing_roi_formula"));
});

test("critic blocks summing precomputed refund rate", () => {
  const question = "每天退款率趋势";
  const result = critiqueSql({
    sql: "SELECT `stat_date`, SUM(`refund_rate`) AS refund_rate FROM `dws`.`dws_order_daily` GROUP BY `stat_date`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.code === "invalid_refund_rate_formula"));
});

test("critic allows order refund rate when order basis is explicit", () => {
  const question = "订单退款率";
  const result = critiqueSql({
    sql:
      "SELECT COUNT(DISTINCT CASE WHEN `is_refunded` = 1 THEN `order_id` END) AS refunded_orders, COUNT(DISTINCT `order_id`) AS total_orders, CASE WHEN COUNT(DISTINCT `order_id`) = 0 THEN 0 ELSE COUNT(DISTINCT CASE WHEN `is_refunded` = 1 THEN `order_id` END) / COUNT(DISTINCT `order_id`) END AS refund_rate FROM `dwd`.`dwd_order_fact`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
});

test("critic blocks substituting order channel for payment channel", () => {
  const question = "最近30天各支付渠道退款率排名";
  const result = critiqueSql({
    sql:
      "SELECT `channel_name`, SUM(`refund_amount`) AS refund_amount, SUM(`actual_amount`) AS refund_base_amount, CASE WHEN SUM(`actual_amount`) = 0 THEN 0 ELSE SUM(`refund_amount`) / SUM(`actual_amount`) END AS refund_rate FROM `dwd`.`dwd_order_fact` GROUP BY `channel_name`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.code === "payment_channel_semantic_mismatch"));
});

test("critic allows payment channel when it comes from payment fact", () => {
  const question = "最近30天各支付渠道退款率排名";
  const result = critiqueSql({
    sql:
      "SELECT p.`pay_channel`, SUM(o.`refund_amount`) AS refund_amount, SUM(o.`actual_amount`) AS refund_base_amount, CASE WHEN SUM(o.`actual_amount`) = 0 THEN 0 ELSE SUM(o.`refund_amount`) / SUM(o.`actual_amount`) END AS refund_rate FROM `dwd`.`dwd_payment_fact` p JOIN `dwd`.`dwd_order_fact` o ON p.`order_id` = o.`order_id` GROUP BY p.`pay_channel`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
});

test("critic requires order_id for refund order count", () => {
  const question = "最近30天各退款原因的退款金额和退款订单数排名";
  const result = critiqueSql({
    sql:
      "SELECT `refund_reason`, SUM(`refund_amount`) AS refund_amount, COUNT(DISTINCT `refund_id`) AS refund_order_count FROM `dwd`.`dwd_refund_fact` GROUP BY `refund_reason`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.code === "refund_order_count_requires_order_id"));
});

test("critic allows refund order count with distinct order_id", () => {
  const question = "最近30天各退款原因的退款金额和退款订单数排名";
  const result = critiqueSql({
    sql:
      "SELECT `refund_reason`, SUM(`refund_amount`) AS refund_amount, COUNT(DISTINCT `order_id`) AS refund_order_count FROM `dwd`.`dwd_refund_fact` GROUP BY `refund_reason`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
});

test("critic requires event_type for behavior conversion", () => {
  const question = "最近30天各设备类型的浏览次数、加购次数和购买转化";
  const result = critiqueSql({
    sql:
      "SELECT `device`, SUM(`view_count`) AS view_count, SUM(`cart_count`) AS cart_count FROM `dwd`.`dwd_behavior_fact` GROUP BY `device`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.code === "behavior_conversion_requires_event_type"));
});

test("critic allows behavior conversion with event_type", () => {
  const question = "最近30天各设备类型的浏览次数、加购次数和购买转化";
  const result = critiqueSql({
    sql:
      "SELECT `device`, COUNT(CASE WHEN `event_type` = 'product_view' THEN 1 END) AS view_count, COUNT(CASE WHEN `event_type` = 'add_cart' THEN 1 END) AS cart_count FROM `dwd`.`dwd_behavior_fact` GROUP BY `device`",
    question,
    catalog,
    semanticHints: analyzeSemanticQuestion(question)
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
});
