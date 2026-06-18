import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import mysql from "mysql2/promise";

function normalizeLimit(limit = 100, maxLimit = 1000) {
  return Math.min(Math.max(Number(limit) || 100, 1), maxLimit);
}

async function ensureParentDir(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

export function createJsonDocumentRepository({ filePath, mode = 0o600 } = {}) {
  if (!filePath) throw new Error("filePath is required");
  return {
    filePath,
    async read() {
      try {
        return JSON.parse(await fs.readFile(filePath, "utf8"));
      } catch {
        return null;
      }
    },
    async write(value) {
      await ensureParentDir(filePath);
      await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode });
    }
  };
}

export function createJsonlRepository({ filePath, maxLimit = 1000 } = {}) {
  if (!filePath) throw new Error("filePath is required");
  return {
    filePath,
    async append(item) {
      await ensureParentDir(filePath);
      await fs.appendFile(filePath, `${JSON.stringify(item)}\n`, "utf8");
      return item;
    },
    async list({ limit = 100 } = {}) {
      const lines = await readJsonlLines(filePath);
      return lines
        .slice(-normalizeLimit(limit, maxLimit))
        .reverse()
        .map((line) => JSON.parse(line));
    },
    async listAll() {
      return (await readJsonlLines(filePath)).map((line) => JSON.parse(line));
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const items = await this.listAll();
      const kept = [];
      const removed = [];
      for (const item of items) {
        if (predicate(item)) removed.push(item);
        else kept.push(item);
      }
      if (removed.length) await writeJsonlItems(filePath, kept);
      return { removed: removed.length, items: removed };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId) return null;
      return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
    },
    async upsert(item, field = "id") {
      const id = stringOrEmpty(item?.[field]);
      if (!id) throw new Error(`${field} is required`);
      const items = await this.listAll();
      const index = items.findIndex((existing) => stringOrEmpty(existing?.[field]) === id);
      const next = index >= 0 ? { ...items[index], ...item } : item;
      if (index >= 0) items[index] = next;
      else items.push(next);
      await writeJsonlItems(filePath, items);
      return next;
    },
    async removeById(id, field = "id") {
      return this.removeWhere((item) => stringOrEmpty(item?.[field]) === stringOrEmpty(id));
    }
  };
}

export function createRunSqlRepositories({ dataDir } = {}) {
  if (!dataDir) throw new Error("dataDir is required");
  const paths = {
    auth: path.join(dataDir, "auth.json"),
    audit: path.join(dataDir, "audit.jsonl"),
    feedback: path.join(dataDir, "feedback.jsonl"),
    usage: path.join(dataDir, "usage.jsonl"),
    dataSources: path.join(dataDir, "data-sources.jsonl"),
    dbPrincipals: path.join(dataDir, "db-principals.jsonl"),
    permissionGrants: path.join(dataDir, "permission-grants.jsonl"),
    permissionRequests: path.join(dataDir, "permission-requests.jsonl"),
    permissionTemplates: path.join(dataDir, "permission-templates.jsonl"),
    conversations: path.join(dataDir, "conversations.jsonl"),
    messages: path.join(dataDir, "messages.jsonl"),
    artifacts: path.join(dataDir, "artifacts.jsonl"),
    groups: path.join(dataDir, "groups.jsonl"),
    groupMembers: path.join(dataDir, "group-members.jsonl"),
    learning: path.join(dataDir, "learnings.jsonl"),
    reflectionQueue: path.join(dataDir, "reflection-queue.jsonl")
  };
  if (repositoryProvider() === "mysql") return createMysqlRunSqlRepositories({ paths });
  return {
    provider: "json",
    paths,
    async initialize() {},
    auth: createJsonDocumentRepository({ filePath: paths.auth }),
    audit: createJsonlRepository({ filePath: paths.audit }),
    feedback: createJsonlRepository({ filePath: paths.feedback }),
    usage: createJsonlRepository({ filePath: paths.usage }),
    dataSources: createJsonlRepository({ filePath: paths.dataSources }),
    dbPrincipals: createJsonlRepository({ filePath: paths.dbPrincipals }),
    permissionGrants: createJsonlRepository({ filePath: paths.permissionGrants }),
    permissionRequests: createJsonlRepository({ filePath: paths.permissionRequests }),
    permissionTemplates: createJsonlRepository({ filePath: paths.permissionTemplates }),
    conversations: createJsonlRepository({ filePath: paths.conversations }),
    messages: createJsonlRepository({ filePath: paths.messages }),
    artifacts: createJsonlRepository({ filePath: paths.artifacts }),
    groups: createJsonlRepository({ filePath: paths.groups }),
    groupMembers: createJsonlRepository({ filePath: paths.groupMembers }),
    learning: createJsonlRepository({ filePath: paths.learning }),
    reflectionQueue: createJsonlRepository({ filePath: paths.reflectionQueue })
  };
}

function createMysqlRunSqlRepositories({ paths } = {}) {
  const store = createMysqlStore();
  return {
    provider: "mysql",
    paths,
    async initialize() {
      await store.initialize();
    },
    async close() {
      await store.close();
    },
    auth: createMysqlAuthRepository(store),
    audit: createMysqlEventRepository(store, { table: "audit_events", eventIdField: "id" }),
    feedback: createMysqlEventRepository(store, { table: "feedback", eventIdField: "id" }),
    usage: createMysqlEventRepository(store, { table: "usage_events", eventIdField: "id" }),
    learning: createMysqlEventRepository(store, { table: "repository_events", repositoryName: "learning", eventIdField: "id" }),
    reflectionQueue: createMysqlEventRepository(store, {
      table: "repository_events",
      repositoryName: "reflection_queue",
      eventIdField: "id"
    }),
    dataSources: createMysqlEventRepository(store, { table: "data_sources", eventIdField: "id" }),
    dbPrincipals: createMysqlEventRepository(store, { table: "db_principals", eventIdField: "id" }),
    permissionGrants: createMysqlEventRepository(store, { table: "permission_grants", eventIdField: "id" }),
    permissionRequests: createMysqlEventRepository(store, {
      table: "repository_events",
      repositoryName: "permission_requests",
      eventIdField: "id"
    }),
    permissionTemplates: createMysqlEventRepository(store, {
      table: "repository_events",
      repositoryName: "permission_templates",
      eventIdField: "id"
    }),
    conversations: createMysqlConversationRepository(store),
    messages: createMysqlMessageRepository(store),
    artifacts: createMysqlArtifactRepository(store),
    groups: createMysqlGroupRepository(store),
    groupMembers: createMysqlGroupMemberRepository(store)
  };
}

function createMysqlStore({ env = process.env } = {}) {
  const config = mysqlControlPlaneConfig(env);
  let pool = null;
  let initPromise = null;

  return {
    config,
    async initialize() {
      if (!initPromise) {
        initPromise = (async () => {
          if (config.autoCreateDatabase) await ensureMysqlDatabase(config);
          pool = mysql.createPool(poolConfig(config));
          if (config.autoMigrate) await runMysqlMigrations(pool);
          else for (const statement of mysqlSchemaStatements()) await pool.query(statement);
        })();
      }
      return initPromise;
    },
    async query(sql, params = []) {
      await this.initialize();
      return pool.query(sql, params);
    },
    async getConnection() {
      await this.initialize();
      return pool.getConnection();
    },
    async close() {
      if (pool) await pool.end();
      pool = null;
      initPromise = null;
    }
  };
}

function createMysqlAuthRepository(store) {
  return {
    async read() {
      const [workspaceRows] = await store.query("SELECT * FROM workspaces ORDER BY created_at ASC, id ASC");
      const [userRows] = await store.query("SELECT * FROM users ORDER BY created_at ASC, id ASC");
      const [membershipRows] = await store.query("SELECT * FROM workspace_members ORDER BY created_at ASC, id ASC");
      const [sessionRows] = await store.query("SELECT * FROM sessions WHERE expires_at > NOW(3) ORDER BY created_at ASC, id ASC");
      if (!workspaceRows.length && !userRows.length && !membershipRows.length) return null;
      return {
        version: 1,
        created_at: oldestCreatedAt([...workspaceRows, ...userRows, ...membershipRows]),
        workspaces: workspaceRows.map((row) => ({
          id: row.id,
          name: row.name,
          status: row.status,
          created_at: fromMysqlDateTime(row.created_at),
          updated_at: fromMysqlDateTime(row.updated_at)
        })),
        users: userRows.map((row) => ({
          id: row.id,
          email: row.email,
          name: row.name,
          status: row.status,
          password: row.password_hash,
          created_at: fromMysqlDateTime(row.created_at),
          updated_at: fromMysqlDateTime(row.updated_at)
        })),
        memberships: membershipRows.map((row) => ({
          id: row.id,
          user_id: row.user_id,
          workspace_id: row.workspace_id,
          role: row.role,
          status: row.status,
          created_at: fromMysqlDateTime(row.created_at),
          updated_at: fromMysqlDateTime(row.updated_at)
        })),
        sessions: sessionRows.map((row) => ({
          id: row.id,
          token_hash: row.token_hash,
          user_id: row.user_id,
          workspace_id: row.workspace_id,
          created_at: fromMysqlDateTime(row.created_at),
          last_seen_at: fromMysqlDateTime(row.last_seen_at),
          expires_at: fromMysqlDateTime(row.expires_at)
        }))
      };
    },
    async write(state) {
      const connection = await store.getConnection();
      try {
        await connection.beginTransaction();
        for (const workspace of state.workspaces ?? []) await upsertWorkspace(connection, workspace);
        for (const user of state.users ?? []) await upsertUser(connection, user);
        for (const membership of state.memberships ?? []) await upsertMembership(connection, membership);
        await connection.query("DELETE FROM sessions");
        for (const session of state.sessions ?? []) await upsertSession(connection, session);
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }
  };
}

function createMysqlEventRepository(store, { table, repositoryName = "", eventIdField = "id" } = {}) {
  return {
    async append(item) {
      await insertMysqlEvent(store, { table, repositoryName, eventIdField, item });
      return item;
    },
    async list({ limit = 100 } = {}) {
      const rows = await listMysqlEventRows(store, { table, repositoryName, limit, descending: true });
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async listAll() {
      const rows = await listMysqlEventRows(store, { table, repositoryName, limit: 100000, descending: false });
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const rows = await listMysqlEventRows(store, { table, repositoryName, limit: 100000, descending: false });
      const removedRows = rows.filter((row) => predicate(parseMysqlJson(row.payload)));
      if (removedRows.length) await deleteMysqlEventRows(store, { table, recordIds: removedRows.map((row) => row.record_id) });
      return { removed: removedRows.length, items: removedRows.map((row) => parseMysqlJson(row.payload)).filter(Boolean) };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId) return null;
      return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
    },
    async upsert(item, field = "id") {
      if (!stringOrEmpty(item?.[field])) throw new Error(`${field} is required`);
      await insertMysqlEvent(store, { table, repositoryName, eventIdField: field, item });
      return (await this.findById(item[field], field)) ?? item;
    },
    async removeById(id, field = "id") {
      const removed = await removeMysqlEventById(store, { table, repositoryName, field, id });
      return removed;
    }
  };
}

function createMysqlConversationRepository(store) {
  return {
    async append(item) {
      return this.upsert(item);
    },
    async list({ limit = 100 } = {}) {
      const [rows] = await store.query("SELECT payload FROM conversations ORDER BY updated_at DESC, record_id DESC LIMIT ?", [
        normalizeLimit(limit, 100000)
      ]);
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async listAll() {
      const [rows] = await store.query("SELECT payload FROM conversations ORDER BY updated_at ASC, record_id ASC");
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const [rows] = await store.query("SELECT record_id, payload FROM conversations ORDER BY record_id ASC");
      const removedRows = rows.filter((row) => predicate(parseMysqlJson(row.payload)));
      if (removedRows.length) await deleteMysqlEventRows(store, { table: "conversations", recordIds: removedRows.map((row) => row.record_id) });
      return { removed: removedRows.length, items: removedRows.map((row) => parseMysqlJson(row.payload)).filter(Boolean) };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId) return null;
      if (field !== "id") return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
      const [rows] = await store.query("SELECT payload FROM conversations WHERE id = ? LIMIT 1", [normalizedId]);
      return rows[0] ? parseMysqlJson(rows[0].payload) : null;
    },
    async upsert(item, field = "id") {
      if (field !== "id") throw new Error("conversations repository only supports id upsert");
      const id = stringOrEmpty(item?.id);
      if (!id) throw new Error("id is required");
      await store.query(
        `INSERT INTO conversations
         (id, workspace_id, user_id, title, status, created_at, updated_at, last_message_at, message_count, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE title=VALUES(title), status=VALUES(status), updated_at=VALUES(updated_at),
           last_message_at=VALUES(last_message_at), message_count=VALUES(message_count), payload=VALUES(payload)`,
        [
          id,
          stringOrEmpty(item.workspace_id ?? item.org_id) || "ws_default",
          stringOrEmpty(item.user_id) || "anonymous",
          stringOrEmpty(item.title) || "新会话",
          stringOrEmpty(item.status) || "active",
          toMysqlDateTime(item.created_at),
          toMysqlDateTime(item.updated_at),
          nullableMysqlDateTime(item.last_message_at),
          Number(item.message_count) || 0,
          jsonValue(item)
        ]
      );
      return (await this.findById(id)) ?? item;
    },
    async removeById(id, field = "id") {
      return this.removeWhere((item) => stringOrEmpty(item?.[field]) === stringOrEmpty(id));
    }
  };
}

function createMysqlMessageRepository(store) {
  return {
    async append(item) {
      return this.upsert(item);
    },
    async list({ limit = 100 } = {}) {
      const [rows] = await store.query("SELECT payload FROM messages ORDER BY created_at DESC, record_id DESC LIMIT ?", [
        normalizeLimit(limit, 100000)
      ]);
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async listAll() {
      const [rows] = await store.query("SELECT payload FROM messages ORDER BY created_at ASC, record_id ASC");
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const [rows] = await store.query("SELECT record_id, payload FROM messages ORDER BY record_id ASC");
      const removedRows = rows.filter((row) => predicate(parseMysqlJson(row.payload)));
      if (removedRows.length) await deleteMysqlEventRows(store, { table: "messages", recordIds: removedRows.map((row) => row.record_id) });
      return { removed: removedRows.length, items: removedRows.map((row) => parseMysqlJson(row.payload)).filter(Boolean) };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId) return null;
      if (field !== "id") return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
      const [rows] = await store.query("SELECT payload FROM messages WHERE id = ? LIMIT 1", [normalizedId]);
      return rows[0] ? parseMysqlJson(rows[0].payload) : null;
    },
    async upsert(item, field = "id") {
      if (field !== "id") throw new Error("messages repository only supports id upsert");
      const id = stringOrEmpty(item?.id);
      if (!id) throw new Error("id is required");
      await store.query(
        `INSERT INTO messages (id, conversation_id, workspace_id, user_id, role, created_at, updated_at, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE conversation_id=VALUES(conversation_id), workspace_id=VALUES(workspace_id),
           user_id=VALUES(user_id), role=VALUES(role), updated_at=VALUES(updated_at), payload=VALUES(payload)`,
        [
          id,
          stringOrEmpty(item.conversation_id) || "",
          stringOrEmpty(item.workspace_id ?? item.org_id) || "ws_default",
          stringOrEmpty(item.user_id) || "anonymous",
          stringOrEmpty(item.role) || "assistant",
          toMysqlDateTime(item.created_at),
          nullableMysqlDateTime(item.updated_at),
          jsonValue(item)
        ]
      );
      return (await this.findById(id)) ?? item;
    },
    async removeById(id, field = "id") {
      return this.removeWhere((item) => stringOrEmpty(item?.[field]) === stringOrEmpty(id));
    }
  };
}

function createMysqlArtifactRepository(store) {
  return {
    async append(item) {
      return this.upsert(item);
    },
    async list({ limit = 100 } = {}) {
      const [rows] = await store.query("SELECT payload FROM message_artifacts ORDER BY created_at DESC, record_id DESC LIMIT ?", [
        normalizeLimit(limit, 100000)
      ]);
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async listAll() {
      const [rows] = await store.query("SELECT payload FROM message_artifacts ORDER BY created_at ASC, record_id ASC");
      return rows.map((row) => parseMysqlJson(row.payload)).filter(Boolean);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const [rows] = await store.query("SELECT record_id, payload FROM message_artifacts ORDER BY record_id ASC");
      const removedRows = rows.filter((row) => predicate(parseMysqlJson(row.payload)));
      if (removedRows.length) {
        await deleteMysqlEventRows(store, { table: "message_artifacts", recordIds: removedRows.map((row) => row.record_id) });
      }
      return { removed: removedRows.length, items: removedRows.map((row) => parseMysqlJson(row.payload)).filter(Boolean) };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId) return null;
      if (field !== "id") return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
      const [rows] = await store.query("SELECT payload FROM message_artifacts WHERE id = ? LIMIT 1", [normalizedId]);
      return rows[0] ? parseMysqlJson(rows[0].payload) : null;
    },
    async upsert(item, field = "id") {
      if (field !== "id") throw new Error("artifacts repository only supports id upsert");
      const id = stringOrEmpty(item?.id);
      if (!id) throw new Error("id is required");
      await store.query(
        `INSERT INTO message_artifacts
         (id, conversation_id, message_id, workspace_id, user_id, artifact_type, created_at, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE conversation_id=VALUES(conversation_id), message_id=VALUES(message_id),
           workspace_id=VALUES(workspace_id), user_id=VALUES(user_id), artifact_type=VALUES(artifact_type), payload=VALUES(payload)`,
        [
          id,
          stringOrEmpty(item.conversation_id) || "",
          stringOrEmpty(item.message_id) || "",
          stringOrEmpty(item.workspace_id ?? item.org_id) || "ws_default",
          stringOrEmpty(item.user_id) || "anonymous",
          stringOrEmpty(item.artifact_type ?? item.type) || "unknown",
          toMysqlDateTime(item.created_at),
          jsonValue(item)
        ]
      );
      return (await this.findById(id)) ?? item;
    },
    async removeById(id, field = "id") {
      return this.removeWhere((item) => stringOrEmpty(item?.[field]) === stringOrEmpty(id));
    }
  };
}

function createMysqlGroupRepository(store) {
  return {
    async append(item) {
      return this.upsert(item);
    },
    async list({ limit = 100 } = {}) {
      const [rows] = await store.query("SELECT * FROM `groups` ORDER BY created_at DESC, id DESC LIMIT ?", [
        normalizeLimit(limit, 100000)
      ]);
      return rows.map(groupFromRow);
    },
    async listAll() {
      const [rows] = await store.query("SELECT * FROM `groups` ORDER BY created_at ASC, id ASC");
      return rows.map(groupFromRow);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const items = await this.listAll();
      const removed = items.filter(predicate);
      if (removed.length) {
        const placeholders = removed.map(() => "?").join(",");
        await store.query(`DELETE FROM \`groups\` WHERE id IN (${placeholders})`, removed.map((item) => item.id));
      }
      return { removed: removed.length, items: removed };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId || field !== "id") return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
      const [rows] = await store.query("SELECT * FROM `groups` WHERE id = ? LIMIT 1", [normalizedId]);
      return rows[0] ? groupFromRow(rows[0]) : null;
    },
    async upsert(item, field = "id") {
      if (field !== "id") throw new Error("groups repository only supports id upsert");
      const id = stringOrEmpty(item?.id);
      if (!id) throw new Error("id is required");
      await store.query(
        `INSERT INTO \`groups\` (id, workspace_id, name, description, status, created_at, updated_at, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name=VALUES(name), description=VALUES(description), status=VALUES(status),
           updated_at=VALUES(updated_at), metadata=VALUES(metadata)`,
        [
          id,
          stringOrEmpty(item.workspace_id ?? item.org_id) || "ws_default",
          stringOrEmpty(item.name) || "Group",
          nullableString(item.description),
          stringOrEmpty(item.status) || "active",
          toMysqlDateTime(item.created_at),
          nullableMysqlDateTime(item.updated_at),
          jsonValue(item.metadata ?? {})
        ]
      );
      return (await this.findById(id)) ?? item;
    },
    async removeById(id, field = "id") {
      const existing = await this.findById(id, field);
      if (!existing) return { removed: 0, items: [] };
      await store.query("DELETE FROM `groups` WHERE id = ?", [existing.id]);
      return { removed: 1, items: [existing] };
    }
  };
}

function createMysqlGroupMemberRepository(store) {
  return {
    async append(item) {
      return this.upsert(item);
    },
    async list({ limit = 100 } = {}) {
      const [rows] = await store.query("SELECT * FROM group_members ORDER BY created_at DESC, id DESC LIMIT ?", [
        normalizeLimit(limit, 100000)
      ]);
      return rows.map(groupMemberFromRow);
    },
    async listAll() {
      const [rows] = await store.query("SELECT * FROM group_members ORDER BY created_at ASC, id ASC");
      return rows.map(groupMemberFromRow);
    },
    async maxNumericId(field = "id") {
      const items = await this.listAll();
      return items.reduce((maxId, item) => Math.max(maxId, Number(item?.[field]) || 0), 0);
    },
    async removeWhere(predicate) {
      const items = await this.listAll();
      const removed = items.filter(predicate);
      if (removed.length) {
        const placeholders = removed.map(() => "?").join(",");
        await store.query(`DELETE FROM group_members WHERE id IN (${placeholders})`, removed.map((item) => item.id));
      }
      return { removed: removed.length, items: removed };
    },
    async findById(id, field = "id") {
      const normalizedId = stringOrEmpty(id);
      if (!normalizedId || field !== "id") return (await this.listAll()).find((item) => stringOrEmpty(item?.[field]) === normalizedId) ?? null;
      const [rows] = await store.query("SELECT * FROM group_members WHERE id = ? LIMIT 1", [normalizedId]);
      return rows[0] ? groupMemberFromRow(rows[0]) : null;
    },
    async upsert(item, field = "id") {
      if (field !== "id") throw new Error("group members repository only supports id upsert");
      const id = stringOrEmpty(item?.id);
      if (!id) throw new Error("id is required");
      await store.query(
        `INSERT INTO group_members (id, workspace_id, group_id, user_id, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE id=VALUES(id), workspace_id=VALUES(workspace_id), created_at=VALUES(created_at)`,
        [
          id,
          stringOrEmpty(item.workspace_id ?? item.org_id) || "ws_default",
          stringOrEmpty(item.group_id),
          stringOrEmpty(item.user_id),
          toMysqlDateTime(item.created_at)
        ]
      );
      return (await this.findById(id)) ?? item;
    },
    async removeById(id, field = "id") {
      const existing = await this.findById(id, field);
      if (!existing) return { removed: 0, items: [] };
      await store.query("DELETE FROM group_members WHERE id = ?", [existing.id]);
      return { removed: 1, items: [existing] };
    }
  };
}

async function readJsonlLines(filePath) {
  try {
    return (await fs.readFile(filePath, "utf8")).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

async function writeJsonlItems(filePath, items) {
  await ensureParentDir(filePath);
  const body = items.length ? `${items.map((item) => JSON.stringify(item)).join("\n")}\n` : "";
  await fs.writeFile(filePath, body, "utf8");
}

function repositoryProvider(env = process.env) {
  return String(env.RUNSQL_REPOSITORY_PROVIDER ?? env.RUNSQL_CONTROL_PLANE_PROVIDER ?? env.RUNSQL_APP_DB_PROVIDER ?? "json")
    .trim()
    .toLowerCase();
}

function mysqlControlPlaneConfig(env = process.env) {
  const socketPath = stringOrEmpty(env.RUNSQL_MYSQL_SOCKET ?? env.RUNSQL_APP_MYSQL_SOCKET ?? env.MYSQL_SOCKET);
  return {
    host: stringOrEmpty(env.RUNSQL_MYSQL_HOST ?? env.RUNSQL_APP_MYSQL_HOST ?? env.MYSQL_HOST) || "127.0.0.1",
    port: Number(env.RUNSQL_MYSQL_PORT ?? env.RUNSQL_APP_MYSQL_PORT ?? env.MYSQL_PORT ?? 3306) || 3306,
    socketPath: socketPath || undefined,
    user: stringOrEmpty(env.RUNSQL_MYSQL_USER ?? env.RUNSQL_APP_MYSQL_USER ?? env.MYSQL_USER) || "root",
    password: stringOrEmpty(env.RUNSQL_MYSQL_PASSWORD ?? env.RUNSQL_APP_MYSQL_PASSWORD ?? env.MYSQL_PASSWORD),
    database:
      stringOrEmpty(env.RUNSQL_MYSQL_DATABASE ?? env.RUNSQL_APP_MYSQL_DATABASE ?? env.MYSQL_DATABASE) || "run_sql_control",
    connectionLimit: Number(env.RUNSQL_MYSQL_CONNECTION_LIMIT ?? 10) || 10,
    autoCreateDatabase: envFlag(env.RUNSQL_MYSQL_AUTO_CREATE_DATABASE, false),
    autoMigrate: envFlag(env.RUNSQL_MYSQL_AUTO_MIGRATE, true)
  };
}

function poolConfig(config) {
  const base = {
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: config.connectionLimit,
    charset: "utf8mb4",
    namedPlaceholders: false,
    multipleStatements: false,
    timezone: "Z"
  };
  if (config.socketPath) return { ...base, socketPath: config.socketPath };
  return { ...base, host: config.host, port: config.port };
}

async function ensureMysqlDatabase(config) {
  const connection = await mysql.createConnection({ ...poolConfig({ ...config, database: undefined }), database: undefined });
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${escapeIdentifier(config.database)}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await connection.end();
  }
}

async function runMysqlMigrations(connection) {
  await connection.query(mysqlSchemaMigrationsStatement());
  const migrations = mysqlMigrationDefinitions();
  const [rows] = await connection.query("SELECT migration_id, checksum FROM schema_migrations");
  const applied = new Map(rows.map((row) => [row.migration_id, row.checksum]));
  for (const migration of migrations) {
    const checksum = migrationChecksum(migration.statements);
    const previousChecksum = applied.get(migration.id);
    if (previousChecksum && previousChecksum !== checksum) {
      throw new Error(`MySQL migration checksum mismatch for ${migration.id}`);
    }
    if (previousChecksum) continue;
    for (const statement of migration.statements) await connection.query(statement);
    await connection.query(
      `INSERT INTO schema_migrations (migration_id, name, checksum, applied_at, statement_count)
       VALUES (?, ?, ?, ?, ?)`,
      [migration.id, migration.name, checksum, toMysqlDateTime(new Date()), migration.statements.length]
    );
  }
}

function mysqlSchemaMigrationsStatement() {
  return `CREATE TABLE IF NOT EXISTS schema_migrations (
    migration_id VARCHAR(120) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME(3) NOT NULL,
    statement_count INT UNSIGNED NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
}

export function mysqlMigrationDefinitions() {
  return [
    {
      id: "0001_initial_control_plane",
      name: "Initial Run SQL control-plane schema",
      statements: mysqlSchemaStatements()
    },
    {
      id: "0002_conversation_history",
      name: "Persist user conversations, messages, and artifacts",
      statements: mysqlConversationSchemaStatements()
    }
  ];
}

function migrationChecksum(statements) {
  return createHash("sha256").update(statements.join("\n\n")).digest("hex");
}

function mysqlSchemaStatements() {
  return [
    `CREATE TABLE IF NOT EXISTS workspaces (
      id VARCHAR(80) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      INDEX idx_workspaces_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(80) PRIMARY KEY,
      email VARCHAR(320) NOT NULL,
      name VARCHAR(255) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      password_hash VARCHAR(255) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      UNIQUE KEY uq_users_email (email),
      INDEX idx_users_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS workspace_members (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      role VARCHAR(64) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      UNIQUE KEY uq_workspace_members_user (workspace_id, user_id),
      INDEX idx_workspace_members_workspace (workspace_id, status),
      INDEX idx_workspace_members_user (user_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id VARCHAR(80) PRIMARY KEY,
      token_hash CHAR(64) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      last_seen_at DATETIME(3) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_sessions_token_hash (token_hash),
      INDEX idx_sessions_user (user_id),
      INDEX idx_sessions_expires_at (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS roles (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      name VARCHAR(128) NOT NULL,
      label VARCHAR(255) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      UNIQUE KEY uq_roles_name (workspace_id, name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS role_permissions (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      role_id VARCHAR(80) NOT NULL,
      permission VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_role_permissions_permission (role_id, permission),
      INDEX idx_role_permissions_workspace (workspace_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS \`groups\` (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      UNIQUE KEY uq_groups_name (workspace_id, name),
      INDEX idx_groups_workspace (workspace_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS group_members (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      group_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_group_members_user (group_id, user_id),
      INDEX idx_group_members_workspace (workspace_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS resource_acl (
      id VARCHAR(80) PRIMARY KEY,
      workspace_id VARCHAR(80) NOT NULL,
      subject_type VARCHAR(32) NOT NULL,
      subject_id VARCHAR(80) NOT NULL,
      resource_type VARCHAR(64) NOT NULL,
      resource_id VARCHAR(120) NOT NULL,
      action VARCHAR(64) NOT NULL DEFAULT 'read',
      effect VARCHAR(16) NOT NULL DEFAULT 'allow',
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_resource_acl_rule (workspace_id, subject_type, subject_id, resource_type, resource_id, action),
      INDEX idx_resource_acl_resource (workspace_id, resource_type, resource_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS data_sources (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(80) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      name VARCHAR(255) NOT NULL,
      type VARCHAR(64) NOT NULL DEFAULT 'starrocks',
      host VARCHAR(255) NULL,
      port INT NULL,
      database_name VARCHAR(255) NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_data_sources_id (id),
      INDEX idx_data_sources_workspace (workspace_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS db_principals (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(80) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      data_source_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NULL,
      group_id VARCHAR(80) NULL,
      db_username VARCHAR(255) NOT NULL,
      encrypted_db_password TEXT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      metadata JSON NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_db_principals_id (id),
      INDEX idx_db_principals_user (workspace_id, user_id, status),
      INDEX idx_db_principals_group (workspace_id, group_id, status),
      INDEX idx_db_principals_source (data_source_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS permission_grants (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(80) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      subject_type VARCHAR(32) NOT NULL,
      subject_id VARCHAR(80) NOT NULL,
      data_source_id VARCHAR(80) NOT NULL DEFAULT '',
      database_name VARCHAR(191) NOT NULL,
      table_name VARCHAR(191) NULL,
      column_name VARCHAR(191) NULL,
      action VARCHAR(64) NOT NULL DEFAULT 'select',
      effect VARCHAR(16) NOT NULL DEFAULT 'allow',
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_permission_grants_id (id),
      INDEX idx_permission_grants_subject (workspace_id, subject_type, subject_id, status),
      INDEX idx_permission_grants_resource (workspace_id, database_name, table_name, column_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS audit_events (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id_numeric BIGINT NULL,
      workspace_id VARCHAR(80) NULL,
      user_id VARCHAR(80) NULL,
      conversation_id VARCHAR(120) NULL,
      run_id VARCHAR(120) NULL,
      event_type VARCHAR(80) NULL,
      created_at DATETIME(3) NOT NULL,
      payload JSON NOT NULL,
      INDEX idx_audit_events_id_numeric (id_numeric),
      INDEX idx_audit_events_workspace (workspace_id, created_at),
      INDEX idx_audit_events_user (user_id, created_at),
      INDEX idx_audit_events_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS feedback (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      feedback_id VARCHAR(120) NOT NULL,
      workspace_id VARCHAR(80) NULL,
      user_id VARCHAR(80) NULL,
      conversation_id VARCHAR(120) NULL,
      message_id VARCHAR(120) NULL,
      reaction VARCHAR(16) NULL,
      created_at DATETIME(3) NOT NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_feedback_id (feedback_id),
      INDEX idx_feedback_message (workspace_id, user_id, conversation_id, message_id),
      INDEX idx_feedback_workspace (workspace_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS usage_events (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      usage_id VARCHAR(120) NOT NULL,
      workspace_id VARCHAR(80) NULL,
      user_id VARCHAR(80) NULL,
      conversation_id VARCHAR(120) NULL,
      run_id VARCHAR(120) NULL,
      provider VARCHAR(120) NULL,
      model VARCHAR(255) NULL,
      feature_name VARCHAR(120) NULL,
      status VARCHAR(32) NULL,
      created_at DATETIME(3) NOT NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_usage_id (usage_id),
      INDEX idx_usage_workspace (workspace_id, created_at),
      INDEX idx_usage_user (user_id, created_at),
      INDEX idx_usage_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS repository_events (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      repository_name VARCHAR(80) NOT NULL,
      event_id VARCHAR(120) NULL,
      numeric_id BIGINT NULL,
      workspace_id VARCHAR(80) NULL,
      user_id VARCHAR(80) NULL,
      created_at DATETIME(3) NOT NULL,
      payload JSON NOT NULL,
      INDEX idx_repository_events_repo (repository_name, record_id),
      INDEX idx_repository_events_workspace (repository_name, workspace_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  ];
}

function mysqlConversationSchemaStatements() {
  return [
    `CREATE TABLE IF NOT EXISTS conversations (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(120) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      title VARCHAR(255) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      last_message_at DATETIME(3) NULL,
      message_count INT UNSIGNED NOT NULL DEFAULT 0,
      payload JSON NOT NULL,
      UNIQUE KEY uq_conversations_id (id),
      INDEX idx_conversations_user (workspace_id, user_id, status, updated_at),
      INDEX idx_conversations_workspace (workspace_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS messages (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(120) NOT NULL,
      conversation_id VARCHAR(120) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      role VARCHAR(32) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_messages_id (id),
      INDEX idx_messages_conversation (workspace_id, conversation_id, created_at),
      INDEX idx_messages_user (workspace_id, user_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS message_artifacts (
      record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(120) NOT NULL,
      conversation_id VARCHAR(120) NOT NULL,
      message_id VARCHAR(120) NOT NULL,
      workspace_id VARCHAR(80) NOT NULL,
      user_id VARCHAR(80) NOT NULL,
      artifact_type VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      payload JSON NOT NULL,
      UNIQUE KEY uq_message_artifacts_id (id),
      INDEX idx_message_artifacts_message (workspace_id, conversation_id, message_id),
      INDEX idx_message_artifacts_type (workspace_id, artifact_type, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  ];
}

async function upsertWorkspace(connection, workspace) {
  await connection.query(
    `INSERT INTO workspaces (id, name, status, created_at, updated_at, metadata)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name=VALUES(name), status=VALUES(status), updated_at=VALUES(updated_at), metadata=VALUES(metadata)`,
    [
      workspace.id,
      workspace.name ?? "Workspace",
      workspace.status ?? "active",
      toMysqlDateTime(workspace.created_at),
      nullableMysqlDateTime(workspace.updated_at),
      jsonValue(workspace.metadata ?? {})
    ]
  );
}

async function upsertUser(connection, user) {
  await connection.query(
    `INSERT INTO users (id, email, name, status, password_hash, created_at, updated_at, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE email=VALUES(email), name=VALUES(name), status=VALUES(status),
       password_hash=VALUES(password_hash), updated_at=VALUES(updated_at), metadata=VALUES(metadata)`,
    [
      user.id,
      user.email,
      user.name ?? "",
      user.status ?? "active",
      user.password ?? user.password_hash ?? "",
      toMysqlDateTime(user.created_at),
      nullableMysqlDateTime(user.updated_at),
      jsonValue(user.metadata ?? {})
    ]
  );
}

async function upsertMembership(connection, membership) {
  await connection.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE role=VALUES(role), status=VALUES(status), updated_at=VALUES(updated_at), metadata=VALUES(metadata)`,
    [
      membership.id,
      membership.workspace_id,
      membership.user_id,
      membership.role,
      membership.status ?? "active",
      toMysqlDateTime(membership.created_at),
      nullableMysqlDateTime(membership.updated_at),
      jsonValue(membership.metadata ?? {})
    ]
  );
}

async function upsertSession(connection, session) {
  await connection.query(
    `INSERT INTO sessions (id, token_hash, user_id, workspace_id, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE last_seen_at=VALUES(last_seen_at), expires_at=VALUES(expires_at)`,
    [
      session.id,
      session.token_hash,
      session.user_id,
      session.workspace_id,
      toMysqlDateTime(session.created_at),
      toMysqlDateTime(session.last_seen_at),
      toMysqlDateTime(session.expires_at)
    ]
  );
}

async function insertMysqlEvent(store, { table, repositoryName, eventIdField, item }) {
  const payload = jsonValue(item);
  const createdAt = toMysqlDateTime(item?.created_at);
  if (table === "audit_events") {
    await store.query(
      `INSERT INTO audit_events (id_numeric, workspace_id, user_id, conversation_id, run_id, event_type, created_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(item?.[eventIdField]) || null,
        nullableString(item?.workspace_id ?? item?.org_id),
        nullableString(item?.user_id),
        nullableString(item?.conversation_id),
        nullableString(item?.run_id ?? item?.agent_run_id),
        nullableString(item?.type ?? item?.intent ?? item?.status),
        createdAt,
        payload
      ]
    );
    return;
  }
  if (table === "feedback") {
    await store.query(
      `INSERT INTO feedback (feedback_id, workspace_id, user_id, conversation_id, message_id, reaction, created_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        nullableString(item?.[eventIdField]) ?? `feedback_${Date.now()}`,
        nullableString(item?.workspace_id ?? item?.org_id),
        nullableString(item?.user_id),
        nullableString(item?.conversation_id),
        nullableString(item?.message_id),
        nullableString(item?.reaction),
        createdAt,
        payload
      ]
    );
    return;
  }
  if (table === "usage_events") {
    await store.query(
      `INSERT INTO usage_events (usage_id, workspace_id, user_id, conversation_id, run_id, provider, model, feature_name, status, created_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        nullableString(item?.[eventIdField]) ?? `usage_${Date.now()}`,
        nullableString(item?.workspace_id ?? item?.org_id),
        nullableString(item?.user_id),
        nullableString(item?.conversation_id),
        nullableString(item?.run_id),
        nullableString(item?.provider),
        nullableString(item?.model),
        nullableString(item?.feature),
        nullableString(item?.status),
        createdAt,
        payload
      ]
    );
    return;
  }
  if (table === "data_sources") {
    await store.query(
      `INSERT INTO data_sources (id, workspace_id, name, type, host, port, database_name, status, created_at, updated_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), type=VALUES(type), host=VALUES(host), port=VALUES(port),
         database_name=VALUES(database_name), status=VALUES(status), updated_at=VALUES(updated_at), payload=VALUES(payload)`,
      [
        nullableString(item?.id) ?? `ds_${Date.now()}`,
        nullableString(item?.workspace_id ?? item?.org_id) ?? "ws_default",
        nullableString(item?.name) ?? "Data Source",
        nullableString(item?.type) ?? "starrocks",
        nullableString(item?.host),
        Number(item?.port) || null,
        nullableString(item?.database_name ?? item?.database),
        nullableString(item?.status) ?? "active",
        createdAt,
        nullableMysqlDateTime(item?.updated_at),
        payload
      ]
    );
    return;
  }
  if (table === "db_principals") {
    await store.query(
      `INSERT INTO db_principals
       (id, workspace_id, data_source_id, user_id, group_id, db_username, encrypted_db_password, status, created_at, updated_at, metadata, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE data_source_id=VALUES(data_source_id), user_id=VALUES(user_id), group_id=VALUES(group_id),
         db_username=VALUES(db_username), encrypted_db_password=VALUES(encrypted_db_password), status=VALUES(status),
         updated_at=VALUES(updated_at), metadata=VALUES(metadata), payload=VALUES(payload)`,
      [
        nullableString(item?.id) ?? `principal_${Date.now()}`,
        nullableString(item?.workspace_id ?? item?.org_id) ?? "ws_default",
        nullableString(item?.data_source_id) ?? "",
        nullableString(item?.user_id),
        nullableString(item?.group_id),
        nullableString(item?.db_username) ?? "",
        nullableString(item?.encrypted_db_password),
        nullableString(item?.status) ?? "active",
        createdAt,
        nullableMysqlDateTime(item?.updated_at),
        jsonValue(item?.metadata ?? {}),
        payload
      ]
    );
    return;
  }
  if (table === "permission_grants") {
    await store.query(
      `INSERT INTO permission_grants
       (id, workspace_id, subject_type, subject_id, data_source_id, database_name, table_name, column_name, action, effect, status, created_at, updated_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE subject_type=VALUES(subject_type), subject_id=VALUES(subject_id), data_source_id=VALUES(data_source_id),
         database_name=VALUES(database_name), table_name=VALUES(table_name), column_name=VALUES(column_name), action=VALUES(action),
         effect=VALUES(effect), status=VALUES(status), updated_at=VALUES(updated_at), payload=VALUES(payload)`,
      [
        nullableString(item?.id) ?? `grant_${Date.now()}`,
        nullableString(item?.workspace_id ?? item?.org_id) ?? "ws_default",
        nullableString(item?.subject_type) ?? "user",
        nullableString(item?.subject_id ?? item?.user_id) ?? "",
        nullableString(item?.data_source_id) ?? "",
        nullableString(item?.database_name ?? item?.schema_name) ?? "*",
        nullableString(item?.table_name),
        nullableString(item?.column_name),
        nullableString(item?.action) ?? "select",
        nullableString(item?.effect) ?? "allow",
        nullableString(item?.status) ?? "active",
        createdAt,
        nullableMysqlDateTime(item?.updated_at),
        payload
      ]
    );
    return;
  }
  await store.query(
    `INSERT INTO repository_events (repository_name, event_id, numeric_id, workspace_id, user_id, created_at, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      repositoryName,
      nullableString(item?.[eventIdField]),
      Number(item?.[eventIdField]) || null,
      nullableString(item?.workspace_id ?? item?.org_id),
      nullableString(item?.user_id),
      createdAt,
      payload
    ]
  );
}

async function listMysqlEventRows(store, { table, repositoryName, limit, descending }) {
  const normalizedLimit = normalizeLimit(limit, 100000);
  const order = descending ? "DESC" : "ASC";
  if (table === "repository_events") {
    const [rows] = await store.query(
      `SELECT record_id, payload FROM repository_events WHERE repository_name = ? ORDER BY record_id ${order} LIMIT ?`,
      [repositoryName, normalizedLimit]
    );
    return rows;
  }
  const [rows] = await store.query(`SELECT record_id, payload FROM \`${table}\` ORDER BY record_id ${order} LIMIT ?`, [
    normalizedLimit
  ]);
  return rows;
}

async function deleteMysqlEventRows(store, { table, recordIds }) {
  if (!recordIds.length) return;
  const placeholders = recordIds.map(() => "?").join(",");
  await store.query(`DELETE FROM \`${table}\` WHERE record_id IN (${placeholders})`, recordIds);
}

async function removeMysqlEventById(store, { table, repositoryName, field, id }) {
  const normalizedId = stringOrEmpty(id);
  if (!normalizedId) return { removed: 0, items: [] };
  const existingRows = await listMysqlEventRows(store, { table, repositoryName, limit: 100000, descending: false });
  const matched = existingRows.filter((row) => stringOrEmpty(parseMysqlJson(row.payload)?.[field]) === normalizedId);
  if (!matched.length) return { removed: 0, items: [] };
  await deleteMysqlEventRows(store, { table, recordIds: matched.map((row) => row.record_id) });
  return { removed: matched.length, items: matched.map((row) => parseMysqlJson(row.payload)).filter(Boolean) };
}

function parseMysqlJson(value) {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return parseMysqlJson(value.toString("utf8"));
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

function groupFromRow(row) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    description: row.description ?? "",
    status: row.status,
    created_at: fromMysqlDateTime(row.created_at),
    updated_at: fromMysqlDateTime(row.updated_at),
    metadata: parseMysqlJson(row.metadata) ?? {}
  };
}

function groupMemberFromRow(row) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    group_id: row.group_id,
    user_id: row.user_id,
    created_at: fromMysqlDateTime(row.created_at)
  };
}

function jsonValue(value) {
  return JSON.stringify(value ?? null);
}

function oldestCreatedAt(rows = []) {
  const dates = rows.map((row) => Date.parse(fromMysqlDateTime(row.created_at))).filter(Number.isFinite).sort((a, b) => a - b);
  return dates.length ? new Date(dates[0]).toISOString() : new Date().toISOString();
}

function toMysqlDateTime(value) {
  const date = value ? new Date(value) : new Date();
  const safeDate = Number.isFinite(date.valueOf()) ? date : new Date();
  return safeDate.toISOString().slice(0, 23).replace("T", " ");
}

function nullableMysqlDateTime(value) {
  return value ? toMysqlDateTime(value) : null;
}

function fromMysqlDateTime(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  if (text.includes("T")) return new Date(text).toISOString();
  return new Date(`${text.replace(" ", "T")}Z`).toISOString();
}

function nullableString(value) {
  const text = stringOrEmpty(value);
  return text ? text : null;
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}

function envFlag(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function escapeIdentifier(value) {
  return String(value).replace(/`/g, "``");
}
