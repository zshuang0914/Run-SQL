import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createMemoryStore } from "./memory-store.mjs";

test("memory store keeps verified queries governed before approved recall", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-memory-store-"));
  const store = createMemoryStore({
    env: { MEMORY_STORE_PROVIDER: "jsonl" },
    jsonlPath: path.join(dataDir, "memory-store.jsonl")
  });

  const candidate = await store.saveVerifiedQueryCandidate(
    {
      id: "learn_test",
      type: "approved_query_pattern_candidate",
      status: "candidate",
      question_pattern: "最近N天每天GMV趋势",
      original_question: "最近30天每天GMV趋势",
      intent: "daily_gmv_trend",
      metric: "gmv",
      dimensions: ["stat_date"],
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["stat_date", "actual_amount"],
      catalog_fingerprint: "catalog-v1",
      sql_pattern: "SELECT stat_date, SUM(actual_amount) AS gmv FROM dws.dws_order_daily GROUP BY stat_date"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );

  assert.equal(candidate.status, "candidate");
  assert.equal(candidate.memory_type, "verified_query");

  const beforeApproval = await store.searchVerifiedQueries("最近30天每天GMV趋势", { workspaceId: "workspace-1" });
  assert.equal(beforeApproval.length, 0);

  const approved = await store.updateStatus(candidate.id, {
    status: "approved",
    reviewer: "owner@runsql.local",
    comment: "validated against golden query"
  });

  assert.equal(approved.status, "approved");
  assert.equal(approved.evaluation.review.reviewer, "owner@runsql.local");

  const recalled = await store.searchVerifiedQueries("最近30天每天GMV趋势", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].id, candidate.id);
  assert.ok(recalled[0].score > 0);

  const staleSchema = await store.searchVerifiedQueries("最近30天每天GMV趋势", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v2"
  });
  assert.equal(staleSchema.length, 0);

  await store.markUsed([candidate.id]);
  const listed = await store.listVerifiedQueries({ workspaceId: "workspace-1", status: "approved" });
  assert.equal(listed[0].use_count, 1);

  const docs = await store.ragDocuments({ workspaceId: "workspace-1" });
  assert.equal(docs[0].kind, "verified_query_memory");
  assert.match(docs[0].text, /已验证问题/);

  const staleDocs = await store.ragDocuments({ workspaceId: "workspace-1", catalogFingerprint: "catalog-v2" });
  assert.equal(staleDocs.length, 0);
});

test("memory store isolates workspace, status, expiration, and catalog fingerprint", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-memory-store-"));
  const store = createMemoryStore({
    env: { MEMORY_STORE_PROVIDER: "jsonl" },
    jsonlPath: path.join(dataDir, "memory-store.jsonl"),
    now: () => new Date("2026-06-15T00:00:00.000Z")
  });

  await store.saveVerifiedQueryCandidate(
    {
      id: "active_workspace_1",
      status: "approved",
      question_pattern: "最近N天渠道GMV",
      original_question: "最近30天渠道GMV",
      metric: "gmv",
      dimensions: ["channel_name"],
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["channel_name", "actual_amount"],
      catalog_fingerprint: "catalog-v1",
      sql_pattern:
        "SELECT channel_name, SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day' GROUP BY channel_name"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );
  await store.saveVerifiedQueryCandidate(
    {
      id: "active_workspace_2",
      status: "approved",
      question_pattern: "最近N天渠道GMV",
      original_question: "最近30天渠道GMV",
      metric: "gmv",
      dimensions: ["channel_name"],
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["channel_name", "actual_amount"],
      catalog_fingerprint: "catalog-v1",
      sql_pattern:
        "SELECT channel_name, SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day' GROUP BY channel_name"
    },
    { workspaceId: "workspace-2", userId: "user-2" }
  );
  await store.saveVerifiedQueryCandidate(
    {
      id: "expired_workspace_1",
      status: "approved",
      question_pattern: "最近N天过期GMV",
      original_question: "最近30天过期GMV",
      metric: "gmv",
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["actual_amount"],
      catalog_fingerprint: "catalog-v1",
      expires_at: "2026-06-14T23:59:59.000Z",
      sql_pattern:
        "SELECT SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day'"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );
  const deprecated = await store.saveVerifiedQueryCandidate(
    {
      id: "deprecated_workspace_1",
      status: "approved",
      question_pattern: "最近N天废弃GMV",
      original_question: "最近30天废弃GMV",
      metric: "gmv",
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["actual_amount"],
      catalog_fingerprint: "catalog-v1",
      sql_pattern:
        "SELECT SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day'"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );
  await store.updateStatus(deprecated.id, { status: "deprecated", reviewer: "owner@runsql.local" });
  await store.saveVerifiedQueryCandidate(
    {
      id: "rejected_workspace_1",
      status: "rejected",
      question_pattern: "最近N天拒绝GMV",
      original_question: "最近30天拒绝GMV",
      metric: "gmv",
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["actual_amount"],
      catalog_fingerprint: "catalog-v1",
      sql_pattern:
        "SELECT SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day'"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );

  const workspaceOne = await store.searchVerifiedQueries("最近30天渠道GMV", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  assert.deepEqual(
    workspaceOne.map((item) => item.id),
    ["active_workspace_1"]
  );

  const workspaceTwo = await store.searchVerifiedQueries("最近30天渠道GMV", {
    workspaceId: "workspace-2",
    catalogFingerprint: "catalog-v1"
  });
  assert.deepEqual(
    workspaceTwo.map((item) => item.id),
    ["active_workspace_2"]
  );

  const staleCatalog = await store.searchVerifiedQueries("最近30天渠道GMV", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v2"
  });
  assert.equal(staleCatalog.length, 0);
  const expiredRecall = await store.searchVerifiedQueries("最近30天过期GMV", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  const deprecatedRecall = await store.searchVerifiedQueries("最近30天废弃GMV", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  const rejectedRecall = await store.searchVerifiedQueries("最近30天拒绝GMV", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  assert.ok(!expiredRecall.some((item) => item.id === "expired_workspace_1"));
  assert.ok(!deprecatedRecall.some((item) => item.id === "deprecated_workspace_1"));
  assert.ok(!rejectedRecall.some((item) => item.id === "rejected_workspace_1"));

  const docs = await store.ragDocuments({ workspaceId: "workspace-1", catalogFingerprint: "catalog-v1" });
  assert.deepEqual(
    docs.map((item) => item.metadata.memory_id),
    ["active_workspace_1"]
  );
});

test("memory store keeps approved metadata stable across duplicate candidates", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-memory-store-"));
  const store = createMemoryStore({
    env: { MEMORY_STORE_PROVIDER: "jsonl" },
    jsonlPath: path.join(dataDir, "memory-store.jsonl"),
    now: () => new Date("2026-06-15T00:00:00.000Z")
  });

  const first = await store.saveVerifiedQueryCandidate(
    {
      id: "duplicate_verified",
      status: "approved",
      question_pattern: "最近N天测试GMV总额",
      original_question: "最近30天测试GMV总额",
      metric: "gmv",
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["actual_amount"],
      catalog_fingerprint: "catalog-v1",
      risk_level: "low",
      auto_approved: true,
      evaluation: { status: "passed", catalog_fingerprint: "catalog-v1", risk_level: "low", auto_approved: true },
      sql_pattern:
        "SELECT SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day'"
    },
    { workspaceId: "workspace-1", userId: "user-1" }
  );

  const duplicate = await store.saveVerifiedQueryCandidate(
    {
      id: "duplicate_untrusted_candidate",
      status: "candidate",
      question_pattern: "最近N天测试GMV总额",
      original_question: "最近30天测试GMV总额",
      metric: "gmv",
      preferred_tables: ["dws.dws_order_daily"],
      preferred_columns: ["actual_amount"],
      sql_pattern:
        "SELECT SUM(actual_amount) AS gmv FROM dws.dws_order_daily WHERE stat_date >= CURRENT_DATE - INTERVAL '30 day'"
    },
    { workspaceId: "workspace-1", userId: "user-2" }
  );

  assert.equal(duplicate.id, first.id);
  assert.equal(duplicate.status, "approved");
  assert.equal(duplicate.catalog_fingerprint, "catalog-v1");
  assert.equal(duplicate.risk_level, "low");
  assert.equal(duplicate.auto_approved, true);
  assert.equal(duplicate.evaluation.status, "passed");

  await store.markUsed([first.id, first.id]);
  const listed = await store.listVerifiedQueries({ workspaceId: "workspace-1", status: "approved" });
  assert.equal(listed[0].use_count, 1);

  const recalled = await store.searchVerifiedQueries("最近30天测试GMV总额", {
    workspaceId: "workspace-1",
    catalogFingerprint: "catalog-v1"
  });
  assert.deepEqual(
    recalled.map((item) => item.id),
    [first.id]
  );
  assert.equal(
    (await store.searchVerifiedQueries("最近30天测试GMV总额", { workspaceId: "workspace-1", catalogFingerprint: "catalog-v2" })).length,
    0
  );
});

test("agent memory store supports typed memories and user/workspace/thread namespaces", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-agent-memory-store-"));
  const store = createMemoryStore({
    env: { MEMORY_STORE_PROVIDER: "jsonl" },
    jsonlPath: path.join(dataDir, "memory-store.jsonl"),
    now: () => new Date("2026-06-15T00:00:00.000Z")
  });

  const preference = await store.saveAgentMemoryItem(
    {
      memory_type: "user_preference",
      title: "默认时间范围",
      text: "用户没有说明时间范围时，默认看最近30天。",
      payload: { default_time_range: "最近30天" },
      tags: ["time_range"]
    },
    { workspaceId: "workspace-a", userId: "user-a" }
  );
  const definition = await store.saveAgentMemoryItem(
    {
      memory_type: "business_definition",
      title: "GMV 口径",
      text: "GMV 使用 actual_amount 实付金额。",
      payload: { metric: "gmv", preferred_column: "actual_amount" }
    },
    { workspaceId: "workspace-a" }
  );
  const taskState = await store.saveAgentMemoryItem(
    {
      memory_type: "task_state",
      title: "分析任务",
      text: "当前线程正在分析「最近30天GMV趋势」。",
      payload: { effective_question: "最近30天GMV趋势" }
    },
    { workspaceId: "workspace-a", threadId: "thread-a" }
  );

  assert.equal(preference.namespace_type, "user");
  assert.equal(preference.namespace_id, "user-a");
  assert.equal(definition.namespace_type, "workspace");
  assert.equal(taskState.namespace_type, "thread");

  const userItems = await store.listAgentMemoryItems({
    workspaceId: "workspace-a",
    namespaceType: "user",
    namespaceId: "user-a",
    memoryType: "user_preference",
    status: "approved"
  });
  assert.equal(userItems.length, 1);
  assert.equal(userItems[0].payload.default_time_range, "最近30天");

  const searched = await store.searchAgentMemoryItems("GMV 实付金额", {
    workspaceId: "workspace-a",
    userId: "user-a",
    threadId: "thread-a",
    memoryTypes: ["business_definition", "task_state"],
    statuses: ["approved"],
    topK: 5
  });
  assert.ok(searched.some((item) => item.id === definition.id));
  assert.ok(searched.some((item) => item.id === taskState.id));

  await store.markAgentMemoryUsed([preference.id]);
  const afterUse = await store.listAgentMemoryItems({
    workspaceId: "workspace-a",
    namespaceType: "user",
    namespaceId: "user-a",
    memoryType: "user_preference"
  });
  assert.equal(afterUse[0].use_count, 1);

  const stats = await store.stats({ workspaceId: "workspace-a" });
  assert.equal(stats.agent_memory_total, 3);
  assert.equal(stats.agent_memory_by_type.user_preference, 1);
  assert.equal(stats.agent_memory_by_type.business_definition, 1);
  assert.equal(stats.agent_memory_by_type.task_state, 1);
});
