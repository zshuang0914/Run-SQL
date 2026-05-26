import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureLimit, validateReadOnlySql } from "./security.mjs";

test("allows read-only select", () => {
  assert.equal(validateReadOnlySql("SELECT * FROM t LIMIT 10").ok, true);
});

test("blocks mutations", () => {
  const result = validateReadOnlySql("DROP TABLE users");
  assert.equal(result.ok, false);
});

test("blocks multi statements", () => {
  assert.equal(validateReadOnlySql("SELECT 1; SELECT 2").ok, false);
});

test("adds a limit to uncapped select", () => {
  assert.match(ensureLimit("SELECT * FROM t", 20), /LIMIT 20$/);
});
