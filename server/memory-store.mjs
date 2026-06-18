import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const allowedStatuses = new Set(["candidate", "evaluated", "approved", "rejected", "deprecated"]);
const agentMemoryTypes = new Set(["user_preference", "business_definition", "semantic_correction", "task_state", "verified_query"]);
const namespaceTypes = new Set(["workspace", "user", "thread"]);

export function createMemoryStore({ env = process.env, jsonlPath = "", now = () => new Date() } = {}) {
  const requestedProvider = normalizeProvider(
    env.MEMORY_STORE_PROVIDER ?? env.RUNSQL_MEMORY_STORE_PROVIDER ?? env.LANGGRAPH_CHECKPOINT_PROVIDER ?? "jsonl"
  );
  const errors = [];
  let activeProvider = requestedProvider;
  let initialized = false;
  let pool = null;
  const fallbackPath = jsonlPath || path.join(process.cwd(), "server", "data", "memory-store.jsonl");

  return {
    async initialize() {
      if (initialized) return;
      initialized = true;
      if (requestedProvider !== "postgres") {
        activeProvider = "jsonl";
        return;
      }
      try {
        pool = await createPgPool(env);
        await setupPostgres(pool);
        activeProvider = "postgres";
      } catch (error) {
        rememberError(errors, error);
        activeProvider = "jsonl";
        pool = null;
      }
    },

    status() {
      return {
        provider: requestedProvider,
        active_provider: activeProvider,
        configured: requestedProvider === "jsonl" || Boolean(postgresUrl(env)),
        errors: errors.slice(-5)
      };
    },

    async stats({ workspaceId = "" } = {}) {
      await this.initialize();
      const items = await listItems({ pool, activeProvider, fallbackPath, workspaceId, limit: 5000 });
      const byStatus = {};
      for (const item of items) byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
      const agentItems = await listAgentItems({ pool, activeProvider, fallbackPath, workspaceId, limit: 5000 });
      const agentByType = {};
      const agentByStatus = {};
      for (const item of agentItems) {
        agentByType[item.memory_type] = (agentByType[item.memory_type] ?? 0) + 1;
        agentByStatus[item.status] = (agentByStatus[item.status] ?? 0) + 1;
      }
      return {
        ...this.status(),
        total: items.length,
        verified_query_total: items.filter((item) => item.memory_type === "verified_query").length,
        by_status: byStatus,
        agent_memory_total: agentItems.length,
        agent_memory_by_type: agentByType,
        agent_memory_by_status: agentByStatus
      };
    },

    async saveAgentMemoryItem(memory = {}, options = {}) {
      await this.initialize();
      const item = normalizeAgentMemoryItem(memory, { ...options, now });
      return upsertAgentItem({ pool, activeProvider, fallbackPath, item });
    },

    async updateAgentMemoryStatus(id, { status, reviewer = "", comment = "", patch = {} } = {}) {
      await this.initialize();
      const nextStatus = normalizeStatus(status);
      if (!nextStatus) throw new Error("status must be candidate, evaluated, approved, rejected, or deprecated");
      const existing = await findAgentItemById({ pool, activeProvider, fallbackPath, id });
      if (!existing) throw new Error(`agent memory item not found: ${id}`);
      const timestamp = now().toISOString();
      const updated = normalizeAgentMemoryItem(
        {
          ...existing,
          ...objectOrEmpty(patch),
          status: nextStatus,
          approved_at: nextStatus === "approved" ? existing.approved_at || timestamp : existing.approved_at || null,
          source: {
            ...(existing.source ?? {}),
            review: {
              reviewer: String(reviewer ?? ""),
              comment: String(comment ?? ""),
              reviewed_at: timestamp
            }
          },
          updated_at: timestamp
        },
        { now }
      );
      return writeAgentItem({ pool, activeProvider, fallbackPath, item: updated });
    },

    async listAgentMemoryItems({
      workspaceId = "",
      namespaceType = "",
      namespaceId = "",
      memoryType = "",
      status = "",
      statuses = null,
      limit = 100
    } = {}) {
      await this.initialize();
      return listAgentItems({
        pool,
        activeProvider,
        fallbackPath,
        workspaceId,
        namespaceType,
        namespaceId,
        memoryType,
        status,
        statuses,
        limit
      });
    },

    async searchAgentMemoryItems(
      query,
      { workspaceId = "", userId = "", threadId = "", memoryTypes = [], statuses = ["approved"], topK = 8 } = {}
    ) {
      await this.initialize();
      const candidates = await listAgentItems({
        pool,
        activeProvider,
        fallbackPath,
        workspaceId,
        statuses,
        limit: 5000
      });
      const scoped = candidates
        .filter((item) => !memoryTypes.length || memoryTypes.includes(item.memory_type))
        .filter((item) => namespaceMatches(item, { workspaceId, userId, threadId }))
        .filter((item) => isAgentMemoryUsable(item, { now }));
      return rankAgentMemories(String(query ?? ""), scoped).slice(0, Math.min(Math.max(Number(topK) || 8, 1), 50));
    },

    async markAgentMemoryUsed(ids = []) {
      await this.initialize();
      const uniqueIds = [...new Set(ids.map(String).filter(Boolean))];
      if (!uniqueIds.length) return;
      if (activeProvider === "postgres" && pool) {
        await pool.query(
          `UPDATE runsql_agent_memory_items
           SET use_count = use_count + 1, last_used_at = NOW(), updated_at = NOW()
           WHERE id = ANY($1::text[])`,
          [uniqueIds]
        );
        return;
      }
      const items = await readJsonlState(fallbackPath);
      const nowText = now().toISOString();
      for (const item of items.filter((entry) => uniqueIds.includes(entry.id))) {
        await appendJsonl(fallbackPath, {
          ...item,
          use_count: Number(item.use_count ?? 0) + 1,
          last_used_at: nowText,
          updated_at: nowText
        });
      }
    },

    async saveVerifiedQueryCandidate(candidate = {}, { workspaceId = "", userId = "" } = {}) {
      await this.initialize();
      const item = normalizeVerifiedQuery(candidate, {
        workspaceId: workspaceId || candidate.workspace_id || "run-sql-default",
        userId: userId || candidate.user_id || "",
        now
      });
      return upsertItem({ pool, activeProvider, fallbackPath, item });
    },

    async updateStatus(id, { status, reviewer = "", comment = "", evaluation = {} } = {}) {
      await this.initialize();
      const nextStatus = normalizeStatus(status);
      if (!nextStatus) throw new Error("status must be candidate, evaluated, approved, rejected, or deprecated");
      const existing = await findItemById({ pool, activeProvider, fallbackPath, id });
      if (!existing) throw new Error(`memory item not found: ${id}`);
      const timestamp = now().toISOString();
      const evaluationPatch = evaluation && typeof evaluation === "object" ? evaluation : {};
      const updated = {
        ...existing,
        status: nextStatus,
        updated_at: timestamp,
        approved_at: nextStatus === "approved" ? existing.approved_at || timestamp : existing.approved_at || null,
        catalog_fingerprint: stringOrEmpty(
          evaluationPatch.catalog_fingerprint ?? evaluationPatch.schema?.catalog_fingerprint ?? existing.catalog_fingerprint
        ),
        risk_level: stringOrEmpty(evaluationPatch.risk_level ?? existing.risk_level) || "high",
        auto_approved: Boolean(evaluationPatch.auto_approved ?? existing.auto_approved ?? false),
        evaluation: {
          ...(existing.evaluation ?? {}),
          ...evaluationPatch,
          review: {
            reviewer: String(reviewer ?? ""),
            comment: String(comment ?? ""),
            reviewed_at: timestamp
          }
        }
      };
      return writeItem({ pool, activeProvider, fallbackPath, item: updated });
    },

    async listVerifiedQueries({ workspaceId = "", status = "", limit = 100 } = {}) {
      await this.initialize();
      return listItems({
        pool,
        activeProvider,
        fallbackPath,
        workspaceId,
        memoryType: "verified_query",
        status,
        limit
      });
    },

    async searchVerifiedQueries(question, { workspaceId = "", statuses = ["approved"], topK = 5, catalogFingerprint = "" } = {}) {
      await this.initialize();
      const candidates = await listItems({
        pool,
        activeProvider,
        fallbackPath,
        workspaceId,
        memoryType: "verified_query",
        statuses,
        limit: 1000
      });
      const currentFingerprint = stringOrEmpty(catalogFingerprint);
      const validCandidates = candidates.filter((item) => isMemoryUsable(item, { catalogFingerprint: currentFingerprint, now }));
      return rankMemories(String(question ?? ""), validCandidates).slice(0, Math.min(Math.max(Number(topK) || 5, 1), 20));
    },

    async markUsed(ids = []) {
      await this.initialize();
      const uniqueIds = [...new Set(ids.map(String).filter(Boolean))];
      if (!uniqueIds.length) return;
      if (activeProvider === "postgres" && pool) {
        await pool.query(
          `UPDATE runsql_memory_items
           SET use_count = use_count + 1, last_used_at = NOW(), updated_at = NOW()
           WHERE id = ANY($1::text[])`,
          [uniqueIds]
        );
        return;
      }
      const items = await readJsonlState(fallbackPath);
      const nowText = now().toISOString();
      for (const item of items.filter((entry) => uniqueIds.includes(entry.id))) {
        await appendJsonl(fallbackPath, {
          ...item,
          use_count: Number(item.use_count ?? 0) + 1,
          last_used_at: nowText,
          updated_at: nowText
        });
      }
    },

    async ragDocuments({ workspaceId = "", statuses = ["approved"], catalogFingerprint = "" } = {}) {
      const items = await this.listVerifiedQueries({ workspaceId, status: statuses.join(","), limit: 1000 });
      const currentFingerprint = stringOrEmpty(catalogFingerprint);
      return items
        .filter((item) => statuses.includes(item.status))
        .filter((item) => isMemoryUsable(item, { catalogFingerprint: currentFingerprint, now }))
        .map((item) => ({
          id: `memory:${item.id}`,
          kind: "verified_query_memory",
          title: item.question_pattern || item.question,
          text: renderMemoryDocument(item),
          metadata: {
            memory_id: item.id,
            memory_status: item.status,
            workspace_id: item.workspace_id,
            catalog_fingerprint: item.catalog_fingerprint || "",
            risk_level: item.risk_level || "",
            auto_approved: item.auto_approved ? "true" : "false",
            metric: item.metric || "",
            preferred_tables: (item.preferred_tables ?? []).join(","),
            preferred_columns: (item.preferred_columns ?? []).join(",")
          }
        }));
    }
  };
}

function normalizeVerifiedQuery(candidate, { workspaceId, userId, now }) {
  const timestamp = now().toISOString();
  const question = stringOrEmpty(candidate.original_question ?? candidate.question ?? candidate.question_pattern);
  const questionPattern = stringOrEmpty(candidate.question_pattern ?? question);
  const sql = stringOrEmpty(candidate.sql ?? candidate.sql_pattern);
  const sqlPattern = stringOrEmpty(candidate.sql_pattern ?? sql);
  const contentHash = createHash("sha256").update([workspaceId, questionPattern, sqlPattern].join("\n")).digest("hex");
  return {
    id: stringOrEmpty(candidate.id) || `mem_${Date.now().toString(36)}_${contentHash.slice(0, 10)}`,
    workspace_id: workspaceId,
    user_id: userId,
    memory_type: "verified_query",
    status: normalizeStatus(candidate.status) || "candidate",
    question,
    question_pattern: questionPattern,
    sql,
    sql_pattern: sqlPattern,
    intent: stringOrEmpty(candidate.intent),
    metric: stringOrEmpty(candidate.metric),
    dimensions: stringArray(candidate.dimensions),
    preferred_tables: stringArray(candidate.preferred_tables),
    preferred_columns: stringArray(candidate.preferred_columns),
    constraints: stringArray(candidate.constraints),
    evidence: objectOrEmpty(candidate.evidence),
    evaluation: objectOrEmpty(candidate.evaluation),
    source: objectOrEmpty(candidate.source),
    tags: stringArray(candidate.tags),
    catalog_fingerprint: stringOrEmpty(candidate.catalog_fingerprint ?? candidate.evaluation?.catalog_fingerprint),
    risk_level: stringOrEmpty(candidate.risk_level ?? candidate.evaluation?.risk_level) || "high",
    auto_approved: Boolean(candidate.auto_approved ?? candidate.evaluation?.auto_approved ?? false),
    content_hash: contentHash,
    use_count: Number(candidate.use_count ?? 0) || 0,
    created_at: stringOrEmpty(candidate.created_at) || timestamp,
    updated_at: timestamp,
    approved_at: candidate.status === "approved" ? stringOrEmpty(candidate.approved_at) || timestamp : stringOrEmpty(candidate.approved_at) || null,
    expires_at: stringOrEmpty(candidate.expires_at) || null
  };
}

async function createPgPool(env) {
  const connectionString = postgresUrl(env);
  if (!connectionString) throw new Error("MEMORY_STORE_PROVIDER=postgres requires MEMORY_STORE_POSTGRES_URL or DATABASE_URL.");
  const { Pool } = await import("pg");
  return new Pool({ connectionString, max: Number(env.MEMORY_STORE_POSTGRES_MAX_CONNECTIONS ?? 5) || 5 });
}

function postgresUrl(env) {
  return stringOrEmpty(
    env.MEMORY_STORE_POSTGRES_URL ||
      env.RUNSQL_MEMORY_STORE_POSTGRES_URL ||
      env.LANGGRAPH_CHECKPOINT_POSTGRES_URL ||
      env.LANGGRAPH_POSTGRES_URL ||
      env.DATABASE_URL ||
      env.POSTGRES_URL
  );
}

async function setupPostgres(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS runsql_memory_items (
      id text PRIMARY KEY,
      workspace_id text NOT NULL,
      user_id text NOT NULL DEFAULT '',
      memory_type text NOT NULL,
      status text NOT NULL,
      question text NOT NULL,
      question_pattern text NOT NULL,
      sql text NOT NULL,
      sql_pattern text NOT NULL,
      intent text NOT NULL DEFAULT '',
      metric text NOT NULL DEFAULT '',
      dimensions jsonb NOT NULL DEFAULT '[]'::jsonb,
      preferred_tables jsonb NOT NULL DEFAULT '[]'::jsonb,
      preferred_columns jsonb NOT NULL DEFAULT '[]'::jsonb,
      constraints jsonb NOT NULL DEFAULT '[]'::jsonb,
      evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
      evaluation jsonb NOT NULL DEFAULT '{}'::jsonb,
      source jsonb NOT NULL DEFAULT '{}'::jsonb,
      tags jsonb NOT NULL DEFAULT '[]'::jsonb,
      catalog_fingerprint text NOT NULL DEFAULT '',
      risk_level text NOT NULL DEFAULT 'high',
      auto_approved boolean NOT NULL DEFAULT false,
      content_hash text NOT NULL,
      use_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      approved_at timestamptz,
      last_used_at timestamptz,
      expires_at timestamptz
    )
  `);
  await pool.query("ALTER TABLE runsql_memory_items ADD COLUMN IF NOT EXISTS catalog_fingerprint text NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE runsql_memory_items ADD COLUMN IF NOT EXISTS risk_level text NOT NULL DEFAULT 'high'");
  await pool.query("ALTER TABLE runsql_memory_items ADD COLUMN IF NOT EXISTS auto_approved boolean NOT NULL DEFAULT false");
  await pool.query(
    "CREATE UNIQUE INDEX IF NOT EXISTS runsql_memory_items_content_idx ON runsql_memory_items (workspace_id, memory_type, content_hash)"
  );
  await pool.query("CREATE INDEX IF NOT EXISTS runsql_memory_items_lookup_idx ON runsql_memory_items (workspace_id, memory_type, status)");
  await pool.query(
    "CREATE INDEX IF NOT EXISTS runsql_memory_items_fingerprint_idx ON runsql_memory_items (workspace_id, memory_type, status, catalog_fingerprint)"
  );
  await pool.query("CREATE INDEX IF NOT EXISTS runsql_memory_items_updated_idx ON runsql_memory_items (updated_at DESC)");
  await setupAgentMemoryPostgres(pool);
  await migrateVerifiedQueriesToAgentMemory(pool);
}

async function setupAgentMemoryPostgres(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS runsql_agent_memory_items (
      id text PRIMARY KEY,
      workspace_id text NOT NULL,
      namespace_type text NOT NULL,
      namespace_id text NOT NULL,
      user_id text NOT NULL DEFAULT '',
      thread_id text NOT NULL DEFAULT '',
      memory_type text NOT NULL,
      status text NOT NULL,
      title text NOT NULL,
      text text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      source jsonb NOT NULL DEFAULT '{}'::jsonb,
      tags jsonb NOT NULL DEFAULT '[]'::jsonb,
      confidence double precision NOT NULL DEFAULT 1,
      risk_level text NOT NULL DEFAULT 'medium',
      content_hash text NOT NULL,
      use_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      approved_at timestamptz,
      last_used_at timestamptz,
      expires_at timestamptz
    )
  `);
  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS runsql_agent_memory_items_content_idx
     ON runsql_agent_memory_items (workspace_id, namespace_type, namespace_id, memory_type, content_hash)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS runsql_agent_memory_items_lookup_idx
     ON runsql_agent_memory_items (workspace_id, namespace_type, namespace_id, memory_type, status)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS runsql_agent_memory_items_workspace_idx
     ON runsql_agent_memory_items (workspace_id, memory_type, status, updated_at DESC)`
  );
  await pool.query("CREATE INDEX IF NOT EXISTS runsql_agent_memory_items_updated_idx ON runsql_agent_memory_items (updated_at DESC)");
}

async function migrateVerifiedQueriesToAgentMemory(pool) {
  await pool.query(`
    INSERT INTO runsql_agent_memory_items (
      id, workspace_id, namespace_type, namespace_id, user_id, thread_id, memory_type, status, title, text,
      payload, source, tags, confidence, risk_level, content_hash, use_count, created_at, updated_at,
      approved_at, last_used_at, expires_at
    )
    SELECT
      'legacy:' || id,
      workspace_id,
      'workspace',
      workspace_id,
      user_id,
      '',
      'verified_query',
      status,
      COALESCE(NULLIF(question_pattern, ''), NULLIF(question, ''), 'Verified query'),
      CONCAT_WS(E'\n',
        NULLIF('问题: ' || question, '问题: '),
        NULLIF('问题模式: ' || question_pattern, '问题模式: '),
        NULLIF('意图: ' || intent, '意图: '),
        NULLIF('指标: ' || metric, '指标: '),
        NULLIF('SQL: ' || sql_pattern, 'SQL: ')
      ),
      jsonb_build_object(
        'question', question,
        'question_pattern', question_pattern,
        'sql', sql,
        'sql_pattern', sql_pattern,
        'intent', intent,
        'metric', metric,
        'dimensions', dimensions,
        'preferred_tables', preferred_tables,
        'preferred_columns', preferred_columns,
        'catalog_fingerprint', catalog_fingerprint,
        'legacy_table', 'runsql_memory_items'
      ),
      source,
      tags,
      1,
      risk_level,
      'legacy:' || content_hash,
      use_count,
      created_at,
      updated_at,
      approved_at,
      last_used_at,
      expires_at
    FROM runsql_memory_items
    WHERE memory_type = 'verified_query'
    ON CONFLICT (workspace_id, namespace_type, namespace_id, memory_type, content_hash) DO NOTHING
  `);
}

async function upsertItem({ pool, activeProvider, fallbackPath, item }) {
  if (activeProvider === "postgres" && pool) {
    const row = await pgUpsertItem(pool, item);
    return fromPgRow(row);
  }
  const existing = (await readJsonlState(fallbackPath)).find(
    (entry) => entry.workspace_id === item.workspace_id && entry.memory_type === item.memory_type && entry.content_hash === item.content_hash
  );
  const merged = existing && existing.status === "approved" ? preserveApprovedMemory(existing, item) : item;
  await appendJsonl(fallbackPath, merged);
  return merged;
}

function preserveApprovedMemory(existing, incoming) {
  return {
    ...incoming,
    id: existing.id,
    status: "approved",
    approved_at: existing.approved_at || incoming.approved_at,
    catalog_fingerprint: existing.catalog_fingerprint || incoming.catalog_fingerprint || "",
    risk_level: existing.risk_level || incoming.risk_level || "high",
    auto_approved: Boolean(existing.auto_approved ?? incoming.auto_approved ?? false),
    evaluation: {
      ...(incoming.evaluation ?? {}),
      ...(existing.evaluation ?? {})
    },
    use_count: Number(existing.use_count ?? incoming.use_count ?? 0) || 0,
    last_used_at: existing.last_used_at || incoming.last_used_at || null
  };
}

async function writeItem({ pool, activeProvider, fallbackPath, item }) {
  if (activeProvider === "postgres" && pool) {
    const row = await pgUpsertItem(pool, item);
    return fromPgRow(row);
  }
  await appendJsonl(fallbackPath, item);
  return item;
}

async function pgUpsertItem(pool, item) {
  const params = [
    item.id,
    item.workspace_id,
    item.user_id,
    item.memory_type,
    item.status,
    item.question,
    item.question_pattern,
    item.sql,
    item.sql_pattern,
    item.intent,
    item.metric,
    JSON.stringify(item.dimensions),
    JSON.stringify(item.preferred_tables),
    JSON.stringify(item.preferred_columns),
    JSON.stringify(item.constraints),
    JSON.stringify(item.evidence),
    JSON.stringify(item.evaluation),
    JSON.stringify(item.source),
    JSON.stringify(item.tags),
    item.catalog_fingerprint,
    item.risk_level,
    item.auto_approved,
    item.content_hash,
    item.use_count,
    item.created_at,
    item.updated_at,
    item.approved_at,
    item.expires_at
  ];
  const result = await pool.query(
    `INSERT INTO runsql_memory_items (
      id, workspace_id, user_id, memory_type, status, question, question_pattern, sql, sql_pattern,
      intent, metric, dimensions, preferred_tables, preferred_columns, constraints, evidence, evaluation,
      source, tags, catalog_fingerprint, risk_level, auto_approved, content_hash, use_count, created_at, updated_at, approved_at, expires_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15::jsonb,
      $16::jsonb, $17::jsonb, $18::jsonb, $19::jsonb, $20, $21, $22, $23, $24, $25, $26, $27, $28
    )
    ON CONFLICT (workspace_id, memory_type, content_hash) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      status = CASE WHEN runsql_memory_items.status = 'approved' THEN runsql_memory_items.status ELSE EXCLUDED.status END,
      question = EXCLUDED.question,
      question_pattern = EXCLUDED.question_pattern,
      sql = EXCLUDED.sql,
      sql_pattern = EXCLUDED.sql_pattern,
      intent = EXCLUDED.intent,
      metric = EXCLUDED.metric,
      dimensions = EXCLUDED.dimensions,
      preferred_tables = EXCLUDED.preferred_tables,
      preferred_columns = EXCLUDED.preferred_columns,
      constraints = EXCLUDED.constraints,
      evidence = EXCLUDED.evidence,
      evaluation = CASE
        WHEN runsql_memory_items.status = 'approved' THEN EXCLUDED.evaluation || runsql_memory_items.evaluation
        ELSE runsql_memory_items.evaluation || EXCLUDED.evaluation
      END,
      source = EXCLUDED.source,
      tags = EXCLUDED.tags,
      catalog_fingerprint = CASE
        WHEN runsql_memory_items.status = 'approved' THEN COALESCE(NULLIF(runsql_memory_items.catalog_fingerprint, ''), EXCLUDED.catalog_fingerprint)
        ELSE EXCLUDED.catalog_fingerprint
      END,
      risk_level = CASE
        WHEN runsql_memory_items.status = 'approved' THEN COALESCE(NULLIF(runsql_memory_items.risk_level, ''), EXCLUDED.risk_level, 'high')
        ELSE EXCLUDED.risk_level
      END,
      auto_approved = CASE
        WHEN runsql_memory_items.status = 'approved' THEN runsql_memory_items.auto_approved
        ELSE EXCLUDED.auto_approved
      END,
      updated_at = EXCLUDED.updated_at,
      approved_at = COALESCE(runsql_memory_items.approved_at, EXCLUDED.approved_at),
      expires_at = EXCLUDED.expires_at
    RETURNING *`,
    params
  );
  return result.rows[0];
}

async function listItems({ pool, activeProvider, fallbackPath, workspaceId = "", memoryType = "", status = "", statuses = null, limit = 100 }) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 100, 1), 5000);
  const statusList = statuses ?? String(status || "").split(",").map((item) => item.trim()).filter(Boolean);
  if (activeProvider === "postgres" && pool) {
    const where = [];
    const params = [];
    if (workspaceId) {
      params.push(workspaceId);
      where.push(`workspace_id = $${params.length}`);
    }
    if (memoryType) {
      params.push(memoryType);
      where.push(`memory_type = $${params.length}`);
    }
    if (statusList.length) {
      params.push(statusList);
      where.push(`status = ANY($${params.length}::text[])`);
    }
    params.push(normalizedLimit);
    const result = await pool.query(
      `SELECT * FROM runsql_memory_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY updated_at DESC LIMIT $${params.length}`,
      params
    );
    return result.rows.map(fromPgRow);
  }
  return (await readJsonlState(fallbackPath))
    .filter((item) => !workspaceId || item.workspace_id === workspaceId)
    .filter((item) => !memoryType || item.memory_type === memoryType)
    .filter((item) => !statusList.length || statusList.includes(item.status))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, normalizedLimit);
}

async function findItemById({ pool, activeProvider, fallbackPath, id }) {
  if (activeProvider === "postgres" && pool) {
    const result = await pool.query("SELECT * FROM runsql_memory_items WHERE id = $1 LIMIT 1", [id]);
    return result.rows[0] ? fromPgRow(result.rows[0]) : null;
  }
  return (await readJsonlState(fallbackPath)).find((item) => item.id === id) ?? null;
}

function fromPgRow(row) {
  return {
    ...row,
    dimensions: jsonArray(row.dimensions),
    preferred_tables: jsonArray(row.preferred_tables),
    preferred_columns: jsonArray(row.preferred_columns),
    constraints: jsonArray(row.constraints),
    evidence: objectOrEmpty(row.evidence),
    evaluation: objectOrEmpty(row.evaluation),
    source: objectOrEmpty(row.source),
    tags: jsonArray(row.tags),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    approved_at: row.approved_at instanceof Date ? row.approved_at.toISOString() : row.approved_at,
    last_used_at: row.last_used_at instanceof Date ? row.last_used_at.toISOString() : row.last_used_at,
    expires_at: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at
  };
}

async function upsertAgentItem({ pool, activeProvider, fallbackPath, item }) {
  if (activeProvider === "postgres" && pool) {
    const row = await pgUpsertAgentItem(pool, item);
    return fromPgAgentMemoryRow(row);
  }
  const existing = (await readJsonlState(fallbackPath)).find(
    (entry) =>
      isAgentMemoryRecord(entry) &&
      entry.workspace_id === item.workspace_id &&
      entry.namespace_type === item.namespace_type &&
      entry.namespace_id === item.namespace_id &&
      entry.memory_type === item.memory_type &&
      entry.content_hash === item.content_hash
  );
  const merged = existing && existing.status === "approved" ? preserveApprovedAgentMemory(existing, item) : item;
  await appendJsonl(fallbackPath, merged);
  return merged;
}

async function writeAgentItem({ pool, activeProvider, fallbackPath, item }) {
  if (activeProvider === "postgres" && pool) {
    const row = await pgUpsertAgentItem(pool, item);
    return fromPgAgentMemoryRow(row);
  }
  await appendJsonl(fallbackPath, item);
  return item;
}

function preserveApprovedAgentMemory(existing, incoming) {
  return {
    ...incoming,
    id: existing.id,
    status: "approved",
    approved_at: existing.approved_at || incoming.approved_at,
    confidence: Number(existing.confidence ?? incoming.confidence ?? 1) || 1,
    risk_level: existing.risk_level || incoming.risk_level || "medium",
    use_count: Number(existing.use_count ?? incoming.use_count ?? 0) || 0,
    last_used_at: existing.last_used_at || incoming.last_used_at || null,
    source: {
      ...(incoming.source ?? {}),
      ...(existing.source ?? {})
    }
  };
}

async function pgUpsertAgentItem(pool, item) {
  const params = [
    item.id,
    item.workspace_id,
    item.namespace_type,
    item.namespace_id,
    item.user_id,
    item.thread_id,
    item.memory_type,
    item.status,
    item.title,
    item.text,
    JSON.stringify(item.payload),
    JSON.stringify(item.source),
    JSON.stringify(item.tags),
    item.confidence,
    item.risk_level,
    item.content_hash,
    item.use_count,
    item.created_at,
    item.updated_at,
    item.approved_at,
    item.expires_at
  ];
  const result = await pool.query(
    `INSERT INTO runsql_agent_memory_items (
      id, workspace_id, namespace_type, namespace_id, user_id, thread_id, memory_type, status, title, text,
      payload, source, tags, confidence, risk_level, content_hash, use_count, created_at, updated_at, approved_at, expires_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18, $19, $20, $21
    )
    ON CONFLICT (workspace_id, namespace_type, namespace_id, memory_type, content_hash) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      thread_id = EXCLUDED.thread_id,
      status = CASE WHEN runsql_agent_memory_items.status = 'approved' THEN runsql_agent_memory_items.status ELSE EXCLUDED.status END,
      title = EXCLUDED.title,
      text = EXCLUDED.text,
      payload = EXCLUDED.payload,
      source = CASE
        WHEN runsql_agent_memory_items.status = 'approved' THEN EXCLUDED.source || runsql_agent_memory_items.source
        ELSE runsql_agent_memory_items.source || EXCLUDED.source
      END,
      tags = EXCLUDED.tags,
      confidence = CASE
        WHEN runsql_agent_memory_items.status = 'approved' THEN GREATEST(runsql_agent_memory_items.confidence, EXCLUDED.confidence)
        ELSE EXCLUDED.confidence
      END,
      risk_level = CASE
        WHEN runsql_agent_memory_items.status = 'approved' THEN COALESCE(NULLIF(runsql_agent_memory_items.risk_level, ''), EXCLUDED.risk_level, 'medium')
        ELSE EXCLUDED.risk_level
      END,
      updated_at = EXCLUDED.updated_at,
      approved_at = COALESCE(runsql_agent_memory_items.approved_at, EXCLUDED.approved_at),
      expires_at = EXCLUDED.expires_at
    RETURNING *`,
    params
  );
  return result.rows[0];
}

async function listAgentItems({
  pool,
  activeProvider,
  fallbackPath,
  workspaceId = "",
  namespaceType = "",
  namespaceId = "",
  memoryType = "",
  status = "",
  statuses = null,
  limit = 100
}) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 100, 1), 5000);
  const statusList = statuses ?? String(status || "").split(",").map((item) => item.trim()).filter(Boolean);
  if (activeProvider === "postgres" && pool) {
    const where = [];
    const params = [];
    if (workspaceId) {
      params.push(workspaceId);
      where.push(`workspace_id = $${params.length}`);
    }
    if (namespaceType) {
      params.push(namespaceType);
      where.push(`namespace_type = $${params.length}`);
    }
    if (namespaceId) {
      params.push(namespaceId);
      where.push(`namespace_id = $${params.length}`);
    }
    if (memoryType) {
      params.push(memoryType);
      where.push(`memory_type = $${params.length}`);
    }
    if (statusList.length) {
      params.push(statusList);
      where.push(`status = ANY($${params.length}::text[])`);
    }
    params.push(normalizedLimit);
    const result = await pool.query(
      `SELECT * FROM runsql_agent_memory_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY updated_at DESC LIMIT $${params.length}`,
      params
    );
    return result.rows.map(fromPgAgentMemoryRow);
  }
  return (await readJsonlState(fallbackPath))
    .filter(isAgentMemoryRecord)
    .filter((item) => !workspaceId || item.workspace_id === workspaceId)
    .filter((item) => !namespaceType || item.namespace_type === namespaceType)
    .filter((item) => !namespaceId || item.namespace_id === namespaceId)
    .filter((item) => !memoryType || item.memory_type === memoryType)
    .filter((item) => !statusList.length || statusList.includes(item.status))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, normalizedLimit);
}

async function findAgentItemById({ pool, activeProvider, fallbackPath, id }) {
  if (activeProvider === "postgres" && pool) {
    const result = await pool.query("SELECT * FROM runsql_agent_memory_items WHERE id = $1 LIMIT 1", [id]);
    return result.rows[0] ? fromPgAgentMemoryRow(result.rows[0]) : null;
  }
  return (await readJsonlState(fallbackPath)).filter(isAgentMemoryRecord).find((item) => item.id === id) ?? null;
}

function fromPgAgentMemoryRow(row) {
  return {
    ...row,
    payload: objectOrEmpty(row.payload),
    source: objectOrEmpty(row.source),
    tags: jsonArray(row.tags),
    confidence: Number(row.confidence ?? 0) || 0,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    approved_at: row.approved_at instanceof Date ? row.approved_at.toISOString() : row.approved_at,
    last_used_at: row.last_used_at instanceof Date ? row.last_used_at.toISOString() : row.last_used_at,
    expires_at: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at
  };
}

function normalizeAgentMemoryItem(memory, { workspaceId = "", userId = "", threadId = "", namespaceType = "", namespaceId = "", now }) {
  const timestamp = now().toISOString();
  const memoryType = normalizeAgentMemoryType(memory.memory_type ?? memory.memoryType);
  if (!memoryType) throw new Error("memory_type must be user_preference, business_definition, semantic_correction, task_state, or verified_query");
  const workspace = stringOrEmpty(workspaceId || memory.workspace_id || memory.workspaceId) || "run-sql-default";
  const scope = normalizeNamespaceType(namespaceType || memory.namespace_type || memory.namespaceType || memory.scope) || defaultNamespaceType(memoryType);
  const normalizedUserId = stringOrEmpty(userId || memory.user_id || memory.userId);
  const normalizedThreadId = stringOrEmpty(threadId || memory.thread_id || memory.threadId);
  const scopeId =
    stringOrEmpty(namespaceId || memory.namespace_id || memory.namespaceId) ||
    (scope === "workspace" ? workspace : scope === "user" ? normalizedUserId : normalizedThreadId);
  if (!scopeId) throw new Error(`namespace_id is required for ${scope} agent memory`);
  const title = stringOrEmpty(memory.title) || defaultAgentMemoryTitle(memoryType);
  const text = stringOrEmpty(memory.text ?? memory.body ?? memory.content);
  if (!text) throw new Error("text is required for agent memory");
  const status = normalizeStatus(memory.status) || "approved";
  const payload = objectOrEmpty(memory.payload);
  const tags = stringArray(memory.tags);
  const hashInput = [workspace, scope, scopeId, memoryType, title, text, stableJson(payload)].join("\n");
  const contentHash = stringOrEmpty(memory.content_hash) || createHash("sha256").update(hashInput).digest("hex");
  return {
    id: stringOrEmpty(memory.id) || `agent_mem_${Date.now().toString(36)}_${contentHash.slice(0, 10)}`,
    workspace_id: workspace,
    namespace_type: scope,
    namespace_id: scopeId,
    user_id: normalizedUserId,
    thread_id: normalizedThreadId,
    memory_type: memoryType,
    status,
    title,
    text,
    payload,
    source: objectOrEmpty(memory.source),
    tags,
    confidence: clamp01(Number(memory.confidence ?? 1) || 1),
    risk_level: stringOrEmpty(memory.risk_level ?? memory.riskLevel) || "medium",
    content_hash: contentHash,
    use_count: Number(memory.use_count ?? 0) || 0,
    created_at: stringOrEmpty(memory.created_at) || timestamp,
    updated_at: stringOrEmpty(memory.updated_at) || timestamp,
    approved_at: status === "approved" ? stringOrEmpty(memory.approved_at) || timestamp : stringOrEmpty(memory.approved_at) || null,
    last_used_at: stringOrEmpty(memory.last_used_at) || null,
    expires_at: stringOrEmpty(memory.expires_at) || null,
    agent_memory_item: true
  };
}

async function readJsonlState(filePath) {
  const byId = new Map();
  try {
    const lines = (await fs.readFile(filePath, "utf8")).split("\n").filter(Boolean);
    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        if (item?.id) byId.set(item.id, item);
      } catch {
        // Ignore malformed local fallback lines.
      }
    }
  } catch {
    return [];
  }
  return [...byId.values()];
}

async function appendJsonl(filePath, item) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(item)}\n`, "utf8");
}

function rankMemories(question, memories) {
  const questionTokens = new Set(tokenize(question));
  if (!questionTokens.size) return [];
  return memories
    .map((item) => {
      const text = [
        item.question,
        item.question_pattern,
        item.intent,
        item.metric,
        ...(item.dimensions ?? []),
        ...(item.preferred_tables ?? []),
        ...(item.preferred_columns ?? []),
        item.sql_pattern
      ]
        .filter(Boolean)
        .join(" ");
      const tokens = tokenize(text);
      const overlap = tokens.filter((token) => questionTokens.has(token)).length;
      const tableBoost = (item.preferred_tables ?? []).some((table) => question.toLowerCase().includes(String(table).toLowerCase())) ? 1 : 0;
      const score = tokens.length ? overlap / Math.sqrt(tokens.length) + tableBoost : 0;
      return { ...item, score: Number(score.toFixed(4)) };
    })
    .filter((item) => item.score > 0.1)
    .sort((a, b) => b.score - a.score || b.use_count - a.use_count);
}

function renderMemoryDocument(item) {
  return [
    `已验证问题: ${item.question_pattern || item.question}`,
    item.risk_level ? `风险等级: ${item.risk_level}` : "",
    item.intent ? `意图: ${item.intent}` : "",
    item.metric ? `指标: ${item.metric}` : "",
    item.dimensions?.length ? `维度: ${item.dimensions.join(", ")}` : "",
    item.preferred_tables?.length ? `表: ${item.preferred_tables.join(", ")}` : "",
    item.preferred_columns?.length ? `字段: ${item.preferred_columns.join(", ")}` : "",
    `SQL: ${item.sql_pattern || item.sql}`
  ]
    .filter(Boolean)
    .join("\n");
}

function isMemoryUsable(item, { catalogFingerprint, now }) {
  if (item.expires_at && Date.parse(item.expires_at) <= now().getTime()) return false;
  if (catalogFingerprint && item.catalog_fingerprint && item.catalog_fingerprint !== catalogFingerprint) return false;
  return true;
}

function rankAgentMemories(query, memories) {
  const queryTokens = new Set(tokenize(query));
  return memories
    .map((item) => {
      const text = [item.title, item.text, stableJson(item.payload), ...(item.tags ?? [])].filter(Boolean).join(" ");
      const tokens = tokenize(text);
      const overlap = queryTokens.size ? tokens.filter((token) => queryTokens.has(token)).length : 0;
      const lexical = tokens.length ? overlap / Math.sqrt(tokens.length) : 0;
      const scopeBoost = item.namespace_type === "thread" ? 0.25 : item.namespace_type === "user" ? 0.16 : 0.08;
      const typeBoost = item.memory_type === "semantic_correction" ? 0.14 : item.memory_type === "business_definition" ? 0.1 : 0;
      const score = lexical + scopeBoost + typeBoost + clamp01(Number(item.confidence ?? 1)) * 0.08 + Math.min(Number(item.use_count ?? 0), 10) * 0.005;
      return { ...item, score: Number(score.toFixed(4)) };
    })
    .filter((item) => item.score > 0.08)
    .sort((a, b) => b.score - a.score || String(b.updated_at).localeCompare(String(a.updated_at)));
}

function namespaceMatches(item, { workspaceId = "", userId = "", threadId = "" } = {}) {
  if (workspaceId && item.workspace_id !== workspaceId) return false;
  if (item.namespace_type === "workspace") return !item.namespace_id || item.namespace_id === workspaceId;
  if (item.namespace_type === "user") return Boolean(userId) && item.namespace_id === userId;
  if (item.namespace_type === "thread") return Boolean(threadId) && item.namespace_id === threadId;
  return false;
}

function isAgentMemoryUsable(item, { now }) {
  if (!agentMemoryTypes.has(item.memory_type)) return false;
  if (item.expires_at && Date.parse(item.expires_at) <= now().getTime()) return false;
  return true;
}

function isAgentMemoryRecord(item) {
  return Boolean(item?.agent_memory_item || item?.namespace_type) && agentMemoryTypes.has(item?.memory_type);
}

function normalizeAgentMemoryType(value) {
  const normalized = stringOrEmpty(value).toLowerCase();
  return agentMemoryTypes.has(normalized) ? normalized : "";
}

function normalizeNamespaceType(value) {
  const normalized = stringOrEmpty(value).toLowerCase();
  return namespaceTypes.has(normalized) ? normalized : "";
}

function defaultNamespaceType(memoryType) {
  if (memoryType === "user_preference") return "user";
  if (memoryType === "task_state") return "thread";
  return "workspace";
}

function defaultAgentMemoryTitle(memoryType) {
  if (memoryType === "user_preference") return "用户偏好";
  if (memoryType === "business_definition") return "业务定义";
  if (memoryType === "semantic_correction") return "语义修正";
  if (memoryType === "task_state") return "任务状态";
  if (memoryType === "verified_query") return "历史已验证查询";
  return "Agent 记忆";
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

function stableJson(value) {
  if (!value || typeof value !== "object") return "";
  return JSON.stringify(sortJson(value));
}

function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortJson(value[key])]));
}

function tokenize(text) {
  const lowered = String(text ?? "").toLowerCase();
  const english = lowered.match(/[a-z0-9_]+/g) ?? [];
  const chinese = lowered.match(/[\u4e00-\u9fff]/g) ?? [];
  const grams = [];
  for (let index = 0; index < lowered.length - 1; index += 1) {
    const gram = lowered.slice(index, index + 2);
    if (/^[\u4e00-\u9fff]{2}$/.test(gram)) grams.push(gram);
  }
  return [...english, ...chinese, ...grams];
}

function normalizeProvider(value) {
  const normalized = stringOrEmpty(value).toLowerCase();
  if (normalized === "pg") return "postgres";
  if (normalized === "postgresql") return "postgres";
  return normalized === "postgres" ? "postgres" : "jsonl";
}

function normalizeStatus(value) {
  const status = stringOrEmpty(value).toLowerCase();
  return allowedStatuses.has(status) ? status : "";
}

function stringArray(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
}

function jsonArray(value) {
  if (Array.isArray(value)) return value;
  return [];
}

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}

function rememberError(errors, error) {
  errors.push({
    message: error instanceof Error ? error.message : String(error),
    at: new Date().toISOString()
  });
}
