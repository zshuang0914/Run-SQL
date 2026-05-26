import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "rebuild-starrocks-demo.mjs");

function runRebuild(args = [], env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...env
    }
  });
}

test("demo warehouse rebuild refuses to run without explicit confirmation", () => {
  const result = runRebuild();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Refusing to rebuild without --yes/);
});

test("demo warehouse rebuild refuses production mode without extra override", () => {
  const result = runRebuild(["--yes"], { NODE_ENV: "production" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Refusing to rebuild demo warehouse schemas in NODE_ENV=production/);
});

test("demo warehouse rebuild refuses non-local StarRocks host without override", () => {
  const result = runRebuild(["--yes"], { STARROCKS_HOST: "starrocks.prod.example.com" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /non-local StarRocks host starrocks\.prod\.example\.com/);
});
