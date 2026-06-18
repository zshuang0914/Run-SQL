import assert from "node:assert/strict";
import { test } from "node:test";
import { publicStarRocksPrincipal, resolveStarRocksPrincipal } from "./db-principal.mjs";

test("starrocks principal resolves user email before role and default credentials", () => {
  const principal = resolveStarRocksPrincipal({
    auth: {
      user: { id: "usr_1", email: "analyst@runsql.local" },
      role: "analyst"
    },
    env: {
      STARROCKS_USER: "root",
      STARROCKS_PASSWORD: "root-pass",
      RUNSQL_STARROCKS_USER_ROLE_ANALYST: "role_analyst",
      RUNSQL_STARROCKS_PASSWORD_ROLE_ANALYST: "role-pass",
      RUNSQL_STARROCKS_USER_EMAIL_ANALYST_RUNSQL_LOCAL: "email_analyst",
      RUNSQL_STARROCKS_PASSWORD_EMAIL_ANALYST_RUNSQL_LOCAL: "email-pass",
      RUNSQL_STARROCKS_DATABASE_EMAIL_ANALYST_RUNSQL_LOCAL: "ads"
    }
  });

  assert.equal(principal.user, "email_analyst");
  assert.equal(principal.password, "email-pass");
  assert.equal(principal.database, "ads");
  assert.match(principal.source, /email:analyst_runsql_local/);
  assert.deepEqual(publicStarRocksPrincipal(principal), {
    user: "email_analyst",
    database: "ads",
    source: principal.source,
    scoped: true
  });
});

test("starrocks principal falls back to role then global credentials", () => {
  const rolePrincipal = resolveStarRocksPrincipal({
    auth: { user: { id: "missing", email: "missing@example.com" }, role: "developer" },
    env: {
      STARROCKS_USER: "root",
      STARROCKS_PASSWORD: "root-pass",
      RUNSQL_DB_USER_ROLE_DEVELOPER: "role_dev",
      RUNSQL_DB_PASSWORD_ROLE_DEVELOPER: "role-dev-pass"
    }
  });
  assert.equal(rolePrincipal.user, "role_dev");
  assert.equal(rolePrincipal.password, "role-dev-pass");

  const defaultPrincipal = resolveStarRocksPrincipal({
    auth: { user: { id: "missing", email: "missing@example.com" }, role: "viewer" },
    env: {
      STARROCKS_USER: "root",
      STARROCKS_PASSWORD: "root-pass"
    }
  });
  assert.equal(defaultPrincipal.user, "root");
  assert.equal(defaultPrincipal.password, "root-pass");
  assert.equal(defaultPrincipal.scoped, false);
});
