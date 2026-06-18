import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAuthService } from "./auth.mjs";
import { decryptSecret, encryptSecret } from "./control-plane-secrets.mjs";
import { createRunSqlRepositories, mysqlMigrationDefinitions } from "./repositories.mjs";
import { createUsageLedger } from "./usage-ledger.mjs";

test("repositories default to JSON provider and seed auth through the repository boundary", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-repositories-"));
  const previousProvider = process.env.RUNSQL_REPOSITORY_PROVIDER;
  delete process.env.RUNSQL_REPOSITORY_PROVIDER;
  try {
    const repositories = createRunSqlRepositories({ dataDir: dir });
    assert.equal(repositories.provider, "json");
    await repositories.initialize();

    const auth = createAuthService({
      authRepository: repositories.auth,
      env: {
        NODE_ENV: "test",
        RUNSQL_ADMIN_EMAIL: "repo-owner@example.com",
        RUNSQL_ADMIN_PASSWORD: "RepoOwnerPass123!"
      }
    });
    await auth.initialize();

    const loggedIn = await auth.login({ email: "repo-owner@example.com", password: "RepoOwnerPass123!" });
    assert.equal(loggedIn.ok, true);
    assert.equal(loggedIn.session.user.email, "repo-owner@example.com");
  } finally {
    if (previousProvider === undefined) delete process.env.RUNSQL_REPOSITORY_PROVIDER;
    else process.env.RUNSQL_REPOSITORY_PROVIDER = previousProvider;
  }
});

test("usage ledger can persist through a repository implementation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-usage-repository-"));
  const repositories = createRunSqlRepositories({ dataDir: dir });
  const ledger = createUsageLedger({ repository: repositories.usage, usagePath: repositories.paths.usage });

  await ledger.append({
    id: "usage_a",
    created_at: "2026-06-16T00:00:00.000Z",
    user_id: "user-a",
    provider: "deepseek",
    model: "deepseek-chat",
    feature: "nl2sql",
    status: "success",
    usage: { total_tokens: 12 }
  });
  await ledger.append({
    id: "usage_b",
    created_at: "2026-06-16T00:00:01.000Z",
    user_id: "user-b",
    provider: "qwen",
    model: "qwen3.7-plus",
    feature: "chat",
    status: "success",
    usage: { total_tokens: 8 }
  });

  const items = await ledger.list({ limit: 10 });
  assert.deepEqual(items.map((item) => item.id), ["usage_b", "usage_a"]);
});

test("repository boundary stores groups and group members", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-groups-repository-"));
  const repositories = createRunSqlRepositories({ dataDir: dir });

  await repositories.groups.upsert({
    id: "group_finance",
    workspace_id: "ws_test",
    name: "Finance",
    status: "active",
    created_at: "2026-06-16T00:00:00.000Z"
  });
  await repositories.groupMembers.upsert({
    id: "gm_finance_analyst",
    workspace_id: "ws_test",
    group_id: "group_finance",
    user_id: "user_analyst",
    created_at: "2026-06-16T00:00:01.000Z"
  });

  assert.equal((await repositories.groups.findById("group_finance")).name, "Finance");
  assert.deepEqual(
    (await repositories.groupMembers.list({ limit: 10 })).map((item) => [item.group_id, item.user_id]),
    [["group_finance", "user_analyst"]]
  );
});

test("repository boundary stores permission requests", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-permission-requests-"));
  const repositories = createRunSqlRepositories({ dataDir: dir });

  await repositories.permissionRequests.upsert({
    id: "preq_order_daily",
    workspace_id: "ws_test",
    user_id: "user_analyst",
    assignee_user_id: "user_owner",
    priority: "urgent",
    due_at: "2026-06-18T00:00:00.000Z",
    status: "pending",
    databases: ["dws"],
    tables: ["dws.dws_order_daily"],
    columns: ["dws.dws_order_daily.actual_amount"],
    created_at: "2026-06-16T00:00:00.000Z"
  });

  const request = await repositories.permissionRequests.findById("preq_order_daily");
  assert.equal(request.status, "pending");
  assert.equal(request.assignee_user_id, "user_owner");
  assert.equal(request.priority, "urgent");
  assert.deepEqual(request.tables, ["dws.dws_order_daily"]);
});

test("repository boundary stores permission templates", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-permission-templates-"));
  const repositories = createRunSqlRepositories({ dataDir: dir });

  await repositories.permissionTemplates.upsert({
    id: "ptpl_finance",
    workspace_id: "ws_test",
    name: "Finance Daily Orders",
    status: "active",
    databases: ["dws"],
    tables: ["dws.dws_order_daily"],
    columns: [],
    created_at: "2026-06-16T00:00:00.000Z"
  });

  const template = await repositories.permissionTemplates.findById("ptpl_finance");
  assert.equal(template.name, "Finance Daily Orders");
  assert.deepEqual(template.databases, ["dws"]);
});

test("repository boundary stores conversations, messages, and artifacts", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-conversation-repository-"));
  const repositories = createRunSqlRepositories({ dataDir: dir });

  await repositories.conversations.upsert({
    id: "conv_a",
    workspace_id: "ws_test",
    user_id: "user_a",
    title: "最近 30 天 GMV",
    status: "active",
    created_at: "2026-06-17T00:00:00.000Z",
    updated_at: "2026-06-17T00:00:02.000Z",
    message_count: 2
  });
  await repositories.messages.upsert({
    id: "msg_user_a",
    conversation_id: "conv_a",
    workspace_id: "ws_test",
    user_id: "user_a",
    role: "user",
    content: "最近 30 天 GMV",
    created_at: "2026-06-17T00:00:00.000Z"
  });
  await repositories.artifacts.upsert({
    id: "msg_assistant_a:sql",
    conversation_id: "conv_a",
    message_id: "msg_assistant_a",
    workspace_id: "ws_test",
    user_id: "user_a",
    artifact_type: "sql",
    sql: "SELECT 1",
    created_at: "2026-06-17T00:00:01.000Z"
  });

  assert.equal((await repositories.conversations.findById("conv_a")).title, "最近 30 天 GMV");
  assert.equal((await repositories.messages.findById("msg_user_a")).conversation_id, "conv_a");
  assert.equal((await repositories.artifacts.findById("msg_assistant_a:sql")).artifact_type, "sql");
});

test("mysql migration definitions include the baseline control-plane schema", () => {
  const migrations = mysqlMigrationDefinitions();
  assert.deepEqual(
    migrations.map((migration) => migration.id),
    ["0001_initial_control_plane", "0002_conversation_history"]
  );
  assert.equal(
    migrations[0].statements.some((statement) => statement.includes("CREATE TABLE IF NOT EXISTS db_principals")),
    true
  );
  assert.equal(
    migrations[0].statements.some((statement) => statement.includes("CREATE TABLE IF NOT EXISTS permission_grants")),
    true
  );
  assert.equal(
    migrations[1].statements.some((statement) => statement.includes("CREATE TABLE IF NOT EXISTS conversations")),
    true
  );
});

test("control-plane DB principal secrets can be decrypted and re-encrypted with an explicit rotation secret", () => {
  const encrypted = encryptSecret("db-user-password", { secret: "old-secret" });
  assert.equal(decryptSecret(encrypted, { secret: "old-secret" }), "db-user-password");
  assert.throws(() => decryptSecret(encrypted, { secret: "new-secret" }));

  const rotated = encryptSecret(decryptSecret(encrypted, { secret: "old-secret" }), { secret: "new-secret" });
  assert.equal(decryptSecret(rotated, { secret: "new-secret" }), "db-user-password");
});
