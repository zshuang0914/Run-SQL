import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAuthService, createAuthorizedToolRouter, filterCatalogByPolicy, hasPermission } from "./auth.mjs";

test("auth service seeds users, logs in, and resolves session permissions", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-auth-"));
  const auth = createAuthService({
    authPath: path.join(dir, "auth.json"),
    env: {
      NODE_ENV: "test",
      RUNSQL_ADMIN_EMAIL: "owner@example.com",
      RUNSQL_ADMIN_PASSWORD: "OwnerPass123!"
    }
  });

  await auth.initialize();
  const failed = await auth.login({ email: "owner@example.com", password: "wrong" });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 401);

  const loggedIn = await auth.login({ email: "owner@example.com", password: "OwnerPass123!" });
  assert.equal(loggedIn.ok, true);
  assert.equal(loggedIn.session.user.email, "owner@example.com");
  assert.equal(hasPermission(loggedIn.session, "can_manage_members"), true);

  const resolved = await auth.sessionFromToken(loggedIn.token);
  assert.equal(resolved.user.email, "owner@example.com");
  assert.equal(resolved.workspace.id, loggedIn.session.workspace.id);
});

test("auth service supports OIDC login and auto-provisions a workspace member", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-sql-auth-oidc-"));
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    const text = String(url);
    if (text === "https://idp.test/token") {
      return new Response(JSON.stringify({ access_token: "access-token", token_type: "Bearer" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (text === "https://idp.test/userinfo") {
      return new Response(JSON.stringify({ sub: "sub-123", email: "sso-user@example.com", name: "SSO User" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const auth = createAuthService({
      authPath: path.join(dir, "auth.json"),
      env: {
        NODE_ENV: "test",
        RUNSQL_OIDC_ENABLED: "true",
        RUNSQL_OIDC_LABEL: "Test SSO",
        RUNSQL_OIDC_ISSUER_URL: "https://idp.test",
        RUNSQL_OIDC_AUTHORIZATION_ENDPOINT: "https://idp.test/auth",
        RUNSQL_OIDC_TOKEN_ENDPOINT: "https://idp.test/token",
        RUNSQL_OIDC_USERINFO_ENDPOINT: "https://idp.test/userinfo",
        RUNSQL_OIDC_CLIENT_ID: "run-sql",
        RUNSQL_OIDC_CLIENT_SECRET: "secret",
        RUNSQL_OIDC_ALLOWED_DOMAINS: "example.com",
        RUNSQL_OIDC_DEFAULT_ROLE: "analyst"
      }
    });

    await auth.initialize();
    assert.deepEqual(auth.publicConfig().providers, ["email_password", "oidc"]);
    assert.equal(auth.publicConfig().oidc.label, "Test SSO");

    const login = await auth.startOidcLogin({ baseUrl: "http://127.0.0.1:8001", returnTo: "/" });
    assert.equal(login.ok, true);
    const loginUrl = new URL(login.url);
    assert.equal(loginUrl.origin + loginUrl.pathname, "https://idp.test/auth");
    assert.equal(loginUrl.searchParams.get("client_id"), "run-sql");
    assert.equal(loginUrl.searchParams.get("code_challenge_method"), "S256");

    const completed = await auth.completeOidcLogin({
      baseUrl: "http://127.0.0.1:8001",
      code: "auth-code",
      state: loginUrl.searchParams.get("state")
    });
    assert.equal(completed.ok, true);
    assert.equal(completed.session.user.email, "sso-user@example.com");
    assert.equal(completed.session.role, "analyst");

    const resolved = await auth.sessionFromToken(completed.token);
    assert.equal(resolved.user.email, "sso-user@example.com");
  } finally {
    global.fetch = previousFetch;
  }
});

test("auth data policy helper filters catalog without limiting retrieval-time tools", async () => {
  const catalog = {
    terms: [],
    tables: [
      {
        schema_name: "dws",
        table_name: "orders",
        columns: [
          { name: "stat_date", data_type: "date" },
          { name: "secret_amount", data_type: "decimal" }
        ]
      },
      {
        schema_name: "ads",
        table_name: "finance",
        columns: [{ name: "amount", data_type: "decimal" }]
      }
    ]
  };
  const policy = {
    table_allow: ["dws.*"],
    column_deny: ["secret_amount"]
  };

  const filtered = filterCatalogByPolicy(catalog, policy);
  assert.deepEqual(
    filtered.tables.map((table) => `${table.schema_name}.${table.table_name}`),
    ["dws.orders"]
  );
  assert.deepEqual(filtered.tables[0].columns.map((column) => column.name), ["stat_date"]);

  const calls = [];
  const router = createAuthorizedToolRouter(
    {
      async call(name, input) {
        calls.push({ name, input });
        if (name === "catalog.search_tables") {
          return { ok: true, data: { tables: catalog.tables, terms: [] } };
        }
        return { ok: true, data: { rows: [] } };
      }
    },
    {
      session: { user: { id: "user-a" }, role: "analyst", permissions: ["can_execute_sql"], data_policy: policy },
      catalog,
      validateSqlAgainstCatalog(sql, allowedCatalog) {
        return {
          ok: allowedCatalog.tables.some((table) => sql.includes(`\`${table.schema_name}\`.\`${table.table_name}\``)),
          reason: "表不在当前 catalog 范围内"
        };
      }
    }
  );

  const retrieved = await router.call("catalog.search_tables", { question: "finance" });
  assert.equal(retrieved.ok, true);
  assert.deepEqual(
    retrieved.data.tables.map((table) => `${table.schema_name}.${table.table_name}`),
    ["dws.orders", "ads.finance"]
  );

  const executed = await router.call("sql.execute", { sql: "SELECT amount FROM `ads`.`finance`" });
  assert.equal(executed.ok, true);
  assert.equal(calls.at(-1).name, "sql.execute");
  assert.equal(calls.at(-1).input.__auth.user.id, "user-a");
});
