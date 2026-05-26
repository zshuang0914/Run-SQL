import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyUserIntentFallback } from "./intent.mjs";

test("routes greeting to chat", () => {
  assert.equal(classifyUserIntentFallback("你好").action, "chat");
});

test("routes help to chat", () => {
  assert.equal(classifyUserIntentFallback("你能做什么？").action, "chat");
});

test("routes analytical question to data", () => {
  assert.equal(classifyUserIntentFallback("今天是5月26号，我想看最近30天每天订单金额趋势").action, "data_query");
});
