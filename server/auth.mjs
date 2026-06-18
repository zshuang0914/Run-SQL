import crypto from "node:crypto";
import { createJsonDocumentRepository } from "./repositories.mjs";

const cookieName = "run_sql_session";
const sessionTtlMs = 1000 * 60 * 60 * 24 * 7;
const passwordKeyLength = 64;

export const roleDefinitions = {
  owner: {
    label: "Owner",
    permissions: [
      "can_query",
      "can_execute_sql",
      "can_download_result",
      "can_view_sql",
      "can_view_trace",
      "can_view_usage",
      "can_view_audit",
      "can_manage_prompt",
      "can_manage_eval",
      "can_manage_members",
      "can_manage_data_source",
      "can_manage_groups",
      "can_manage_db_principals",
      "can_manage_permission_grants"
    ]
  },
  admin: {
    label: "Admin",
    permissions: [
      "can_query",
      "can_execute_sql",
      "can_download_result",
      "can_view_sql",
      "can_view_trace",
      "can_view_usage",
      "can_view_audit",
      "can_manage_prompt",
      "can_manage_eval",
      "can_manage_members",
      "can_manage_data_source",
      "can_manage_groups",
      "can_manage_db_principals",
      "can_manage_permission_grants"
    ]
  },
  developer: {
    label: "Developer",
    permissions: [
      "can_query",
      "can_execute_sql",
      "can_view_sql",
      "can_view_trace",
      "can_view_usage",
      "can_view_audit",
      "can_manage_prompt",
      "can_manage_eval"
    ]
  },
  analyst: {
    label: "Analyst",
    permissions: ["can_query", "can_execute_sql", "can_view_sql"]
  },
  viewer: {
    label: "Viewer",
    permissions: []
  },
  auditor: {
    label: "Auditor",
    permissions: ["can_view_trace", "can_view_usage", "can_view_audit"]
  }
};

const dataPoliciesByRole = {
  owner: { table_allow: ["*.*"], column_deny: [], row_filters: [], max_result_rows: 500, can_download_result: true },
  admin: { table_allow: ["*.*"], column_deny: [], row_filters: [], max_result_rows: 500, can_download_result: true },
  developer: { table_allow: ["*.*"], column_deny: [], row_filters: [], max_result_rows: 500, can_download_result: false },
  analyst: { table_allow: ["*.*"], column_deny: [], row_filters: [], max_result_rows: 500, can_download_result: false },
  viewer: { table_allow: [], column_deny: [], row_filters: [], max_result_rows: 0, can_download_result: false },
  auditor: { table_allow: [], column_deny: [], row_filters: [], max_result_rows: 0, can_download_result: false }
};

export function createAuthService({ authPath, authRepository, env = process.env } = {}) {
  const repository = authRepository ?? createJsonDocumentRepository({ filePath: authPath });
  let statePromise = null;
  let oidcDiscoveryPromise = null;
  const oidcStates = new Map();

  return {
    cookieName,
    async initialize() {
      await loadState();
    },
    async login({ email = "", password = "" } = {}) {
      const state = await loadState();
      const normalizedEmail = normalizeEmail(email);
      const user = state.users.find((item) => normalizeEmail(item.email) === normalizedEmail && item.status === "active");
      if (!user || !(await verifyPassword(password, user.password))) {
        return { ok: false, status: 401, detail: "邮箱或密码不正确" };
      }
      const membership = state.memberships.find((item) => item.user_id === user.id && item.status === "active");
      if (!membership) return { ok: false, status: 403, detail: "用户未加入任何工作区" };
      const workspace = state.workspaces.find((item) => item.id === membership.workspace_id);
      const token = crypto.randomBytes(32).toString("base64url");
      const now = new Date().toISOString();
      state.sessions = pruneSessions(state.sessions);
      state.sessions.push({
        id: makeId("sess"),
        token_hash: hashToken(token),
        user_id: user.id,
        workspace_id: membership.workspace_id,
        created_at: now,
        last_seen_at: now,
        expires_at: new Date(Date.now() + sessionTtlMs).toISOString()
      });
      await saveState(state);
      return { ok: true, token, session: sessionPayload({ user, membership, workspace }) };
    },
    async startOidcLogin({ baseUrl = "", returnTo = "/" } = {}) {
      const config = oidcConfig(env, baseUrl);
      if (!config.enabled) return { ok: false, status: 404, detail: "OIDC is not enabled" };
      const configError = validateOidcConfig(config);
      if (configError) return { ok: false, status: 400, detail: configError };
      const discovery = await oidcDiscovery();
      const stateValue = crypto.randomBytes(24).toString("base64url");
      const nonce = crypto.randomBytes(24).toString("base64url");
      const codeVerifier = crypto.randomBytes(32).toString("base64url");
      const codeChallenge = base64UrlSha256(codeVerifier);
      oidcStates.set(stateValue, {
        state: stateValue,
        nonce,
        code_verifier: codeVerifier,
        redirect_uri: config.redirectUri,
        return_to: safeReturnTo(returnTo),
        created_at: Date.now()
      });
      pruneOidcStates(oidcStates);
      const authorizationUrl = new URL(discovery.authorization_endpoint);
      authorizationUrl.searchParams.set("response_type", "code");
      authorizationUrl.searchParams.set("client_id", config.clientId);
      authorizationUrl.searchParams.set("redirect_uri", config.redirectUri);
      authorizationUrl.searchParams.set("scope", config.scopes);
      authorizationUrl.searchParams.set("state", stateValue);
      authorizationUrl.searchParams.set("nonce", nonce);
      authorizationUrl.searchParams.set("code_challenge", codeChallenge);
      authorizationUrl.searchParams.set("code_challenge_method", "S256");
      return { ok: true, url: authorizationUrl.toString(), state: stateValue };
    },
    async completeOidcLogin({ code = "", state = "", baseUrl = "" } = {}) {
      const config = oidcConfig(env, baseUrl);
      if (!config.enabled) return { ok: false, status: 404, detail: "OIDC is not enabled" };
      const configError = validateOidcConfig(config);
      if (configError) return { ok: false, status: 400, detail: configError };
      const pending = oidcStates.get(String(state));
      oidcStates.delete(String(state));
      if (!pending || Date.now() - pending.created_at > 10 * 60 * 1000) {
        return { ok: false, status: 400, detail: "OIDC 登录状态已失效，请重新登录" };
      }
      if (!code) return { ok: false, status: 400, detail: "OIDC callback missing code" };
      const discovery = await oidcDiscovery();
      const tokens = await exchangeOidcCode({ config, discovery, code, pending });
      const profile = await loadOidcProfile({ config, discovery, tokens });
      const normalizedProfile = normalizeOidcProfile(profile, { config, pending });
      const provisioned = await provisionOidcUser(normalizedProfile, config);
      if (!provisioned.ok) return provisioned;
      const session = await createSessionForMembership(provisioned.state, {
        user: provisioned.user,
        membership: provisioned.membership,
        workspace: provisioned.workspace
      });
      return { ...session, return_to: pending.return_to };
    },
    async logout(token = "") {
      if (!token) return;
      const state = await loadState();
      const tokenHash = hashToken(token);
      state.sessions = state.sessions.filter((session) => session.token_hash !== tokenHash);
      await saveState(state);
    },
    async sessionFromToken(token = "") {
      if (!token) return null;
      const state = await loadState();
      const tokenHash = hashToken(token);
      const session = state.sessions.find((item) => item.token_hash === tokenHash);
      if (!session || Date.parse(session.expires_at) <= Date.now()) return null;
      const user = state.users.find((item) => item.id === session.user_id && item.status === "active");
      const membership = state.memberships.find(
        (item) => item.user_id === session.user_id && item.workspace_id === session.workspace_id && item.status === "active"
      );
      const workspace = state.workspaces.find((item) => item.id === session.workspace_id);
      if (!user || !membership || !workspace) return null;
      session.last_seen_at = new Date().toISOString();
      await saveState(state);
      return sessionPayload({ user, membership, workspace });
    },
    async listMembers(workspaceId) {
      const state = await loadState();
      const workspace = state.workspaces.find((item) => item.id === workspaceId);
      const members = state.memberships
        .filter((membership) => membership.workspace_id === workspaceId)
        .map((membership) => {
          const user = state.users.find((item) => item.id === membership.user_id);
          return {
            membership_id: membership.id,
            user_id: user?.id ?? membership.user_id,
            email: user?.email ?? "",
            name: user?.name ?? "",
            role: membership.role,
            status: membership.status,
            created_at: membership.created_at
          };
        });
      return { workspace, roles: publicRoles(), members };
    },
    async updateMember({ workspaceId, membershipId, role, status }) {
      const state = await loadState();
      const membership = state.memberships.find((item) => item.id === membershipId && item.workspace_id === workspaceId);
      if (!membership) return { ok: false, status: 404, detail: "成员不存在" };
      if (role && !roleDefinitions[role]) return { ok: false, status: 400, detail: "角色不存在" };
      if (role && membership.role === "owner" && role !== "owner" && countActiveOwners(state, workspaceId) <= 1) {
        return { ok: false, status: 400, detail: "不能移除最后一个 Owner" };
      }
      if (status && !["active", "disabled"].includes(status)) return { ok: false, status: 400, detail: "状态不合法" };
      if (status === "disabled" && membership.role === "owner" && countActiveOwners(state, workspaceId) <= 1) {
        return { ok: false, status: 400, detail: "不能禁用最后一个 Owner" };
      }
      if (role) membership.role = role;
      if (status) membership.status = status;
      membership.updated_at = new Date().toISOString();
      await saveState(state);
      return { ok: true, member: (await this.listMembers(workspaceId)).members.find((item) => item.membership_id === membershipId) };
    },
    publicConfig() {
      const production = env.NODE_ENV === "production";
      return {
        providers: oidcPublicConfig(env).enabled ? ["email_password", "oidc"] : ["email_password"],
        oidc: oidcPublicConfig(env),
        roles: publicRoles(),
        demo_users: production
          ? []
          : [
              { email: env.RUNSQL_ADMIN_EMAIL || "admin@runsql.local", password_hint: env.RUNSQL_ADMIN_PASSWORD ? "env" : "RunSQL@2026", role: "owner" },
              { email: "analyst@runsql.local", password_hint: "RunSQLAnalyst@2026", role: "analyst" },
              { email: "dev@runsql.local", password_hint: "RunSQLDev@2026", role: "developer" }
            ]
      };
    }
  };

  async function loadState() {
    if (!statePromise) {
      statePromise = (async () => {
        const persisted = await repository.read();
        if (persisted) return normalizeState(persisted);
        {
          const seeded = await seedState(env);
          await saveState(seeded);
          return seeded;
        }
      })();
    }
    return statePromise;
  }

  async function saveState(state) {
    state.sessions = pruneSessions(state.sessions);
    await repository.write(state);
  }

  async function oidcDiscovery() {
    if (!oidcDiscoveryPromise) {
      oidcDiscoveryPromise = (async () => {
        const config = oidcConfig(env);
        if (config.authorizationEndpoint && config.tokenEndpoint) {
          return {
            issuer: config.issuer,
            authorization_endpoint: config.authorizationEndpoint,
            token_endpoint: config.tokenEndpoint,
            userinfo_endpoint: config.userinfoEndpoint
          };
        }
        const issuer = config.issuer.replace(/\/$/, "");
        const response = await fetch(`${issuer}/.well-known/openid-configuration`);
        if (!response.ok) throw new Error(`OIDC discovery failed: ${response.status}`);
        return response.json();
      })();
    }
    return oidcDiscoveryPromise;
  }

  async function createSessionForMembership(state, { user, membership, workspace }) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date().toISOString();
    state.sessions = pruneSessions(state.sessions);
    state.sessions.push({
      id: makeId("sess"),
      token_hash: hashToken(token),
      user_id: user.id,
      workspace_id: membership.workspace_id,
      created_at: now,
      last_seen_at: now,
      expires_at: new Date(Date.now() + sessionTtlMs).toISOString()
    });
    await saveState(state);
    return { ok: true, token, session: sessionPayload({ user, membership, workspace }) };
  }

  async function provisionOidcUser(profile, config) {
    if (!profile.email) return { ok: false, status: 400, detail: "OIDC profile missing email" };
    if (!emailDomainAllowed(profile.email, config.allowedDomains)) {
      return { ok: false, status: 403, detail: "该邮箱域名不允许登录" };
    }
    const state = await loadState();
    const workspace = state.workspaces[0] ?? {
      id: "ws_default",
      name: env.RUNSQL_WORKSPACE_NAME || "Run SQL Workspace",
      status: "active",
      created_at: new Date().toISOString()
    };
    if (!state.workspaces.some((item) => item.id === workspace.id)) state.workspaces.push(workspace);
    let user = state.users.find((item) => normalizeEmail(item.email) === normalizeEmail(profile.email));
    if (!user && !config.autoProvision) return { ok: false, status: 403, detail: "用户未预先开通" };
    const now = new Date().toISOString();
    if (!user) {
      user = {
        id: makeId("usr"),
        email: profile.email,
        name: profile.name || profile.email,
        status: "active",
        password: `oidc:${profile.issuer}:${profile.sub}`,
        created_at: now,
        updated_at: now
      };
      state.users.push(user);
    } else {
      user.name = profile.name || user.name || user.email;
      user.status = user.status || "active";
      user.updated_at = now;
    }
    let membership = state.memberships.find((item) => item.user_id === user.id && item.workspace_id === workspace.id);
    if (!membership) {
      membership = {
        id: makeId("mem"),
        user_id: user.id,
        workspace_id: workspace.id,
        role: config.defaultRole,
        status: "active",
        created_at: now,
        updated_at: now
      };
      state.memberships.push(membership);
    }
    if (membership.status !== "active") return { ok: false, status: 403, detail: "用户已被禁用" };
    return { ok: true, state, user, membership, workspace };
  }
}

export function parseAuthCookie(header = "") {
  return String(header)
    .split(";")
    .map((item) => item.trim())
    .map((item) => {
      const index = item.indexOf("=");
      return index < 0 ? ["", ""] : [item.slice(0, index), decodeURIComponent(item.slice(index + 1))];
    })
    .find(([name]) => name === cookieName)?.[1] ?? "";
}

export function sessionCookie(token, { secure = false } = {}) {
  return [
    `${cookieName}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(sessionTtlMs / 1000)}`,
    secure ? "Secure" : ""
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearSessionCookie() {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function hasPermission(session, permission) {
  return Boolean(session?.permissions?.includes(permission));
}

export function applyAuthToBody(body = {}, session) {
  if (!session) return body;
  return {
    ...body,
    user_id: session.user.id,
    org_id: session.workspace.id,
    workspace_id: session.workspace.id,
    auth_role: session.role,
    data_policy: session.data_policy
  };
}

export function filterCatalogByPolicy(catalog = { tables: [], terms: [] }, policy = {}) {
  const allow = Array.isArray(policy.table_allow) ? policy.table_allow : [];
  const denyColumns = new Set((policy.column_deny ?? []).map((item) => String(item).toLowerCase()));
  return {
    ...catalog,
    tables: (catalog.tables ?? [])
      .filter((table) => tableAllowed(`${table.schema_name}.${table.table_name}`, allow))
      .map((table) => ({
        ...table,
        columns: (table.columns ?? []).filter(
          (column) =>
            !denyColumns.has(`${table.schema_name}.${table.table_name}.${column.name}`.toLowerCase()) &&
            !denyColumns.has(`${table.table_name}.${column.name}`.toLowerCase()) &&
            !denyColumns.has(column.name.toLowerCase())
        )
      }))
  };
}

export function createAuthorizedToolRouter(toolRouter, { session, validateSqlAgainstCatalog, catalog }) {
  return {
    register(name, handler) {
      return toolRouter.register(name, handler);
    },
    has(name) {
      return toolRouter.has(name);
    },
    list() {
      return toolRouter.list();
    },
    async call(name, input = {}) {
      if (name === "sql.execute") {
        if (!hasPermission(session, "can_execute_sql")) {
          return { ok: false, error: { code: "permission_denied", message: "当前用户没有执行 SQL 权限" } };
        }
        const validation = validateSqlAgainstCatalog(input.sql, catalog);
        if (!validation.ok) {
          return { ok: false, error: { code: "schema_validation_failed", message: validation.reason } };
        }
        return toolRouter.call(name, { ...input, __auth: session });
      }
      return toolRouter.call(name, input);
    }
  };
}

function sessionPayload({ user, membership, workspace }) {
  const permissions = roleDefinitions[membership.role]?.permissions ?? [];
  return {
    user: publicUser(user),
    workspace: { id: workspace?.id ?? membership.workspace_id, name: workspace?.name ?? "Workspace" },
    role: membership.role,
    role_label: roleDefinitions[membership.role]?.label ?? membership.role,
    permissions,
    data_policy: dataPoliciesByRole[membership.role] ?? dataPoliciesByRole.viewer
  };
}

function oidcPublicConfig(env = process.env) {
  const enabled = oidcEnabled(env);
  return {
    enabled,
    label: stringOrEmpty(env.RUNSQL_OIDC_LABEL) || stringOrEmpty(env.RUNSQL_OIDC_PROVIDER_NAME) || "企业 SSO",
    login_url: enabled ? "/api/auth/oidc/login" : ""
  };
}

function oidcConfig(env = process.env, baseUrl = "") {
  const redirectUri =
    stringOrEmpty(env.RUNSQL_OIDC_REDIRECT_URI) || `${stringOrEmpty(baseUrl).replace(/\/$/, "")}/api/auth/oidc/callback`;
  const defaultRole = roleDefinitions[stringOrEmpty(env.RUNSQL_OIDC_DEFAULT_ROLE)] ? stringOrEmpty(env.RUNSQL_OIDC_DEFAULT_ROLE) : "analyst";
  return {
    enabled: oidcEnabled(env),
    issuer: stringOrEmpty(env.RUNSQL_OIDC_ISSUER_URL ?? env.OIDC_ISSUER_URL),
    authorizationEndpoint: stringOrEmpty(env.RUNSQL_OIDC_AUTHORIZATION_ENDPOINT ?? env.OIDC_AUTHORIZATION_ENDPOINT),
    tokenEndpoint: stringOrEmpty(env.RUNSQL_OIDC_TOKEN_ENDPOINT ?? env.OIDC_TOKEN_ENDPOINT),
    userinfoEndpoint: stringOrEmpty(env.RUNSQL_OIDC_USERINFO_ENDPOINT ?? env.OIDC_USERINFO_ENDPOINT),
    clientId: stringOrEmpty(env.RUNSQL_OIDC_CLIENT_ID ?? env.OIDC_CLIENT_ID),
    clientSecret: stringOrEmpty(env.RUNSQL_OIDC_CLIENT_SECRET ?? env.OIDC_CLIENT_SECRET),
    tokenAuthMethod: stringOrEmpty(env.RUNSQL_OIDC_TOKEN_AUTH_METHOD) || "client_secret_post",
    redirectUri,
    scopes: stringOrEmpty(env.RUNSQL_OIDC_SCOPES) || "openid email profile",
    emailClaim: stringOrEmpty(env.RUNSQL_OIDC_EMAIL_CLAIM) || "email",
    nameClaim: stringOrEmpty(env.RUNSQL_OIDC_NAME_CLAIM) || "name",
    autoProvision: envFlag(env.RUNSQL_OIDC_AUTO_PROVISION, true),
    allowedDomains: commaList(env.RUNSQL_OIDC_ALLOWED_DOMAINS),
    defaultRole
  };
}

function oidcEnabled(env = process.env) {
  if (env.RUNSQL_OIDC_ENABLED !== undefined) return envFlag(env.RUNSQL_OIDC_ENABLED, false);
  return Boolean(stringOrEmpty(env.RUNSQL_OIDC_ISSUER_URL ?? env.OIDC_ISSUER_URL) && stringOrEmpty(env.RUNSQL_OIDC_CLIENT_ID ?? env.OIDC_CLIENT_ID));
}

function validateOidcConfig(config) {
  if (!config.clientId) return "RUNSQL_OIDC_CLIENT_ID is required";
  if (!config.issuer && (!config.authorizationEndpoint || !config.tokenEndpoint)) {
    return "RUNSQL_OIDC_ISSUER_URL or explicit OIDC endpoints are required";
  }
  return "";
}

async function exchangeOidcCode({ config, discovery, code, pending }) {
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", code);
  body.set("redirect_uri", pending.redirect_uri);
  body.set("client_id", config.clientId);
  body.set("code_verifier", pending.code_verifier);
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (config.clientSecret && config.tokenAuthMethod === "client_secret_basic") {
    headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  } else if (config.clientSecret) {
    body.set("client_secret", config.clientSecret);
  }
  const response = await fetch(discovery.token_endpoint, { method: "POST", headers, body });
  if (!response.ok) throw new Error(`OIDC token exchange failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function loadOidcProfile({ config, discovery, tokens }) {
  const idTokenClaims = decodeJwtPayload(tokens.id_token);
  let userinfo = {};
  if (tokens.access_token && (discovery.userinfo_endpoint || config.userinfoEndpoint)) {
    const response = await fetch(discovery.userinfo_endpoint || config.userinfoEndpoint, {
      headers: { Authorization: `Bearer ${tokens.access_token}` }
    });
    if (response.ok) userinfo = await response.json();
  }
  return { ...idTokenClaims, ...userinfo, id_token_claims: idTokenClaims };
}

function normalizeOidcProfile(profile = {}, { config, pending } = {}) {
  const claims = profile.id_token_claims ?? {};
  if (claims.iss && config.issuer && String(claims.iss).replace(/\/$/, "") !== config.issuer.replace(/\/$/, "")) {
    throw new Error("OIDC issuer mismatch");
  }
  const audience = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (audience.length && !audience.includes(config.clientId)) throw new Error("OIDC audience mismatch");
  if (claims.nonce && pending?.nonce && claims.nonce !== pending.nonce) throw new Error("OIDC nonce mismatch");
  if (claims.exp && Number(claims.exp) * 1000 < Date.now()) throw new Error("OIDC id_token expired");
  const email = normalizeEmail(profile[config.emailClaim] ?? profile.email ?? profile.preferred_username);
  const sub = stringOrEmpty(profile.sub);
  if (!sub) throw new Error("OIDC profile missing sub");
  return {
    issuer: stringOrEmpty(claims.iss ?? config.issuer),
    sub,
    email,
    name: stringOrEmpty(profile[config.nameClaim] ?? profile.name ?? profile.given_name ?? email)
  };
}

function decodeJwtPayload(token = "") {
  const parts = String(token).split(".");
  if (parts.length < 2) return {};
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

function base64UrlSha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("base64url");
}

function pruneOidcStates(states) {
  const now = Date.now();
  for (const [key, value] of states.entries()) {
    if (!value?.created_at || now - value.created_at > 10 * 60 * 1000) states.delete(key);
  }
}

function safeReturnTo(value = "/") {
  const text = stringOrEmpty(value) || "/";
  if (!text.startsWith("/") || text.startsWith("//")) return "/";
  return text;
}

function emailDomainAllowed(email, allowedDomains = []) {
  if (!allowedDomains.length) return true;
  const domain = String(email).split("@").pop()?.toLowerCase() ?? "";
  return allowedDomains.some((item) => domain === item || domain.endsWith(`.${item}`));
}

function commaList(value) {
  return stringOrEmpty(value)
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    status: user.status
  };
}

function publicRoles() {
  return Object.fromEntries(
    Object.entries(roleDefinitions).map(([key, role]) => [key, { label: role.label, permissions: role.permissions }])
  );
}

async function seedState(env) {
  const workspaceId = "ws_default";
  const now = new Date().toISOString();
  const users = [
    await seedUser({
      email: env.RUNSQL_ADMIN_EMAIL || "admin@runsql.local",
      name: "Run SQL Owner",
      password: env.RUNSQL_ADMIN_PASSWORD || "RunSQL@2026"
    }),
    await seedUser({ email: "analyst@runsql.local", name: "Analyst", password: "RunSQLAnalyst@2026" }),
    await seedUser({ email: "dev@runsql.local", name: "Developer", password: "RunSQLDev@2026" })
  ];
  return {
    version: 1,
    created_at: now,
    workspaces: [{ id: workspaceId, name: env.RUNSQL_WORKSPACE_NAME || "Run SQL Workspace", created_at: now }],
    users,
    memberships: [
      membership(users[0], workspaceId, "owner", now),
      membership(users[1], workspaceId, "analyst", now),
      membership(users[2], workspaceId, "developer", now)
    ],
    sessions: []
  };
}

async function seedUser({ email, name, password }) {
  return {
    id: makeId("usr"),
    email,
    name,
    status: "active",
    password: await hashPassword(password),
    created_at: new Date().toISOString()
  };
}

function membership(user, workspaceId, role, now) {
  return {
    id: makeId("mem"),
    user_id: user.id,
    workspace_id: workspaceId,
    role,
    status: "active",
    created_at: now
  };
}

function normalizeState(value) {
  return {
    version: Number(value?.version ?? 1),
    created_at: value?.created_at ?? new Date().toISOString(),
    workspaces: Array.isArray(value?.workspaces) ? value.workspaces : [],
    users: Array.isArray(value?.users) ? value.users : [],
    memberships: Array.isArray(value?.memberships) ? value.memberships : [],
    sessions: pruneSessions(Array.isArray(value?.sessions) ? value.sessions : [])
  };
}

function pruneSessions(sessions = []) {
  const now = Date.now();
  return sessions.filter((session) => Date.parse(session.expires_at) > now);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt);
  return `scrypt:${salt}:${derived}`;
}

async function verifyPassword(password, stored = "") {
  const [algorithm, salt, expected] = String(stored).split(":");
  if (algorithm !== "scrypt" || !salt || !expected) return false;
  const actual = await scrypt(password, salt);
  return timingSafeEqual(actual, expected);
}

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, passwordKeyLength, (error, key) => {
      if (error) reject(error);
      else resolve(key.toString("hex"));
    });
  });
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase();
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}

function envFlag(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

function countActiveOwners(state, workspaceId) {
  return state.memberships.filter(
    (membership) => membership.workspace_id === workspaceId && membership.status === "active" && membership.role === "owner"
  ).length;
}

function tableAllowed(name, patterns = []) {
  const normalized = String(name).toLowerCase();
  return patterns.some((pattern) => {
    const text = String(pattern).toLowerCase();
    if (text === "*.*" || text === "*") return true;
    if (text.endsWith(".*")) return normalized.startsWith(text.slice(0, -1));
    return normalized === text;
  });
}
