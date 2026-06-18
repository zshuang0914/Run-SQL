import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeQuestionAmbiguity } from "./clarify.mjs";

test("flags vague order request as needing metric and time clarification", () => {
  const result = analyzeQuestionAmbiguity("帮我看看订单");
  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.reasons, ["missing_metric"]);
  assert.ok(result.suggestions.includes("看最近30天GMV趋势"));
});

test("flags vague analysis report request as needing analysis focus", () => {
  const result = analyzeQuestionAmbiguity("根据这数据帮我分析一下最近30天的数据，给我一个分析报告");
  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.reasons, ["missing_analysis_focus"]);
  assert.ok(result.suggestions.includes("分析最近30天GMV、订单数和退款率"));
});

test("flags trend question without time range", () => {
  const result = analyzeQuestionAmbiguity("订单金额趋势");
  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.reasons, ["missing_time_range"]);
  assert.ok(result.suggestions.includes("看最近7天GMV趋势"));
});

test("flags ranking question without dimension", () => {
  const result = analyzeQuestionAmbiguity("最近30天GMV排名");
  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.reasons, ["missing_dimension"]);
  assert.ok(result.suggestions.includes("看GMV按渠道拆分"));
});

test("allows fully specified daily metric question", () => {
  const result = analyzeQuestionAmbiguity("最近30天每天订单金额趋势");
  assert.equal(result.needsClarification, false);
  assert.deepEqual(result.reasons, []);
});

test("allows product conversion topn with an explicit time range", () => {
  const result = analyzeQuestionAmbiguity("最近30天商品浏览到购买转化率最高的商品 Top20");
  assert.equal(result.needsClarification, false);
  assert.deepEqual(result.reasons, []);
});
