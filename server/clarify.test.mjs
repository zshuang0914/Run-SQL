import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeQuestionAmbiguity } from "./clarify.mjs";

test("flags vague order request as needing metric and time clarification", () => {
  const result = analyzeQuestionAmbiguity("帮我看看订单");
  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.reasons, ["missing_metric"]);
  assert.ok(result.suggestions.includes("看最近30天GMV趋势"));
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
