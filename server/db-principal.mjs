const envPrefixes = ["RUNSQL_STARROCKS", "RUNSQL_DB"];

export function resolveStarRocksPrincipal({ auth = null, env = process.env } = {}) {
  const scoped = resolveScopedPrincipal({ auth, env });
  const user = scoped.user || stringOrEmpty(env.STARROCKS_USER) || "root";
  const password = scoped.password ?? stringOrEmpty(env.STARROCKS_PASSWORD);
  const database = scoped.database ?? stringOrEmpty(env.STARROCKS_DATABASE);
  return {
    user,
    password,
    database,
    source: scoped.source || "default",
    scoped: Boolean(scoped.source)
  };
}

export function publicStarRocksPrincipal(principal = {}) {
  return {
    user: stringOrEmpty(principal.user),
    database: stringOrEmpty(principal.database),
    source: stringOrEmpty(principal.source) || "default",
    scoped: Boolean(principal.scoped)
  };
}

function resolveScopedPrincipal({ auth = null, env = {} } = {}) {
  const candidates = [
    ["ID", auth?.user?.id],
    ["EMAIL", auth?.user?.email],
    ["ROLE", auth?.role]
  ];
  for (const [scope, value] of candidates) {
    const suffix = envSuffix(value);
    if (!suffix) continue;
    for (const prefix of envPrefixes) {
      const user = stringOrEmpty(env[`${prefix}_USER_${scope}_${suffix}`]);
      const password = stringOrEmpty(env[`${prefix}_PASSWORD_${scope}_${suffix}`]);
      const database = stringOrEmpty(env[`${prefix}_DATABASE_${scope}_${suffix}`]);
      if (user || password || database) {
        return {
          user,
          password: password || undefined,
          database: database || undefined,
          source: `${prefix.toLowerCase()}:${scope.toLowerCase()}:${suffix.toLowerCase()}`
        };
      }
    }
  }
  return {};
}

function envSuffix(value) {
  return stringOrEmpty(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
