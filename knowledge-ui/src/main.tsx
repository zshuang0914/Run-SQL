import React from "react";
import ReactDOM from "react-dom/client";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  ListChecks,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
  XCircle
} from "lucide-react";
import "./styles.css";

type AuthSession = {
  user: { id: string; email: string; name: string };
  workspace: { id: string; name: string };
  role_label: string;
  permissions: string[];
};

type RagStats = {
  provider?: string;
  collection?: string;
  documents?: number;
  embedding_provider?: string;
  embedding_model?: string;
  catalog_fingerprint?: string | null;
  url?: string;
  workspace_id?: string;
  refreshed_at?: string | null;
  error?: string;
};

type Health = {
  api: string;
  starrocks: string;
  catalog_tables: number;
  vector_store?: RagStats;
};

type RagSearchItem = {
  score: number;
  document: {
    id?: string;
    kind?: string;
    title?: string;
    text?: string;
    metadata?: {
      schema_name?: string;
      table_name?: string;
      column_name?: string;
      semantic_role?: string;
      job_id?: string;
      layer?: string;
    };
  };
};

type RagPointRow = {
  point_id: string;
  doc_id: string;
  kind: string;
  schema_name: string;
  table_name: string;
  column_name: string;
  semantic_role: string;
  job_id: string;
  layer: string;
  title: string;
  text: string;
  workspace_id: string;
  embedding_model: string;
  catalog_fingerprint: string;
};

type AgentStep = {
  index: number;
  name: string;
  status: "completed" | "blocked" | "skipped" | "error" | string;
  message: string;
  duration_ms: number;
  diagnostics?: Record<string, unknown>;
};

type AgentTraceEvent = {
  run_id: string;
  created_at: string;
  type: string;
  phase?: string;
  status?: string;
  step_name?: string;
  tool_name?: string;
  skill_name?: string;
  feature?: string;
  model?: string;
  elapsed_ms?: number;
  input_summary?: string;
  output_summary?: string;
  diagnostics?: Record<string, unknown>;
  error?: string;
};

type AgentRun = {
  id: string;
  question: string;
  status: string;
  phase: string;
  started_at: string;
  completed_at: string;
  elapsed_ms: number;
  skill_name: string;
  langfuse_trace_id?: string | null;
  langsmith_trace_id?: string | null;
  langsmith_project_url?: string | null;
  langsmith_trace_url?: string | null;
  steps: AgentStep[];
  trace_events: AgentTraceEvent[];
};

type MemoryStatus = "candidate" | "evaluated" | "approved" | "rejected" | "deprecated" | string;

type MemoryEvaluation = {
  status?: string;
  risk_level?: string;
  auto_approved?: boolean;
  catalog_fingerprint?: string;
  evaluated_at?: string;
  checks?: Record<string, boolean>;
  failures?: string[];
  warnings?: string[];
  execution?: Record<string, unknown>;
  read_only?: Record<string, unknown>;
  schema_validation?: Record<string, unknown>;
  sql_critic?: { ok?: boolean; findings?: unknown[] };
  review?: { reviewer?: string; comment?: string; reviewed_at?: string };
  [key: string]: unknown;
};

type MemoryItem = {
  id: string;
  workspace_id: string;
  user_id: string;
  memory_type: string;
  status: MemoryStatus;
  question: string;
  question_pattern: string;
  sql: string;
  sql_pattern: string;
  intent: string;
  metric: string;
  dimensions: string[];
  preferred_tables: string[];
  preferred_columns: string[];
  constraints: string[];
  evidence: Record<string, unknown>;
  evaluation: MemoryEvaluation;
  source: Record<string, unknown>;
  tags: string[];
  catalog_fingerprint: string;
  risk_level: string;
  auto_approved: boolean;
  use_count: number;
  created_at: string;
  updated_at: string;
  approved_at?: string | null;
  last_used_at?: string | null;
  expires_at?: string | null;
};

type MemoryPayload = {
  generated_at: string;
  stats: {
    provider?: string;
    active_provider?: string;
    total?: number;
    verified_query_total?: number;
    by_status?: Record<string, number>;
    errors?: Array<{ message?: string; at?: string }>;
  };
  verified_queries: MemoryItem[];
};

type AuthConfig = {
  demo_users: Array<{ email: string; password_hint: string; role: string }>;
};

async function fetchJson<T>(url: string, options: Parameters<typeof fetch>[1] = {}) {
  const response = await fetch(url, { ...options, credentials: "include" });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as T;
}

function App() {
  const [session, setSession] = React.useState<AuthSession | null>(null);
  const [config, setConfig] = React.useState<AuthConfig | null>(null);
  const [health, setHealth] = React.useState<Health | null>(null);
  const [isAuthLoading, setIsAuthLoading] = React.useState(true);

  const loadSession = React.useCallback(async () => {
    setIsAuthLoading(true);
    try {
      const [authConfig, authSession, healthPayload] = await Promise.all([
        fetchJson<AuthConfig>("/api/auth/config"),
        fetchJson<{ authenticated: boolean; session: AuthSession | null }>("/api/auth/session"),
        fetchJson<Health>("/api/health").catch(() => null)
      ]);
      setConfig(authConfig);
      setSession(authSession.authenticated ? authSession.session : null);
      setHealth(healthPayload);
    } finally {
      setIsAuthLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadSession();
  }, [loadSession]);

  async function login(email: string, password: string) {
    const payload = await fetchJson<{ authenticated: boolean; session: AuthSession }>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    setSession(payload.session);
    setHealth(await fetchJson<Health>("/api/health").catch(() => null));
  }

  async function logout() {
    await fetchJson("/api/auth/logout", { method: "POST" }).catch(() => null);
    setSession(null);
  }

  if (isAuthLoading) return <LoadingScreen />;
  if (!session) return <LoginPage config={config} onLogin={login} />;
  if (!session.permissions.includes("can_view_trace")) {
    return <AccessDenied session={session} onLogout={logout} />;
  }

  return <KnowledgeApp session={session} initialHealth={health} onLogout={logout} />;
}

function LoadingScreen() {
  return (
    <main className="center-shell">
      <Loader2 className="spin" size={26} />
      <span>Loading knowledge console</span>
    </main>
  );
}

function LoginPage({ config, onLogin }: { config: AuthConfig | null; onLogin: (email: string, password: string) => Promise<void> }) {
  const firstDemo = config?.demo_users?.[0];
  const [email, setEmail] = React.useState(firstDemo?.email ?? "admin@runsql.local");
  const [password, setPassword] = React.useState(firstDemo?.password_hint === "env" ? "" : firstDemo?.password_hint ?? "RunSQL@2026");
  const [error, setError] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setIsSubmitting(true);
    try {
      await onLogin(email, password);
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark">
          <Database size={20} />
        </div>
        <h1>Run SQL Knowledge</h1>
        <p>独立的向量知识库管理台，用于查看 Qdrant 状态、刷新索引和验证召回结果。</p>
        <form onSubmit={submit}>
          <label>
            邮箱
            <input value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" />
          </label>
          <label>
            密码
            <input
              value={password}
              type="password"
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && <InlineError message={error} />}
          <button disabled={isSubmitting || !email || !password}>
            {isSubmitting ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
            登录
          </button>
        </form>
      </section>
    </main>
  );
}

function AccessDenied({ session, onLogout }: { session: AuthSession; onLogout: () => void }) {
  return (
    <main className="center-shell">
      <AlertTriangle size={28} />
      <strong>{session.user.name || session.user.email}</strong>
      <span>当前角色没有知识库管理权限。</span>
      <button onClick={onLogout}>
        <LogOut size={16} />
        退出登录
      </button>
    </main>
  );
}

function KnowledgeApp({
  session,
  initialHealth,
  onLogout
}: {
  session: AuthSession;
  initialHealth: Health | null;
  onLogout: () => void;
}) {
  const [stats, setStats] = React.useState<RagStats | null>(initialHealth?.vector_store ?? null);
  const [query, setQuery] = React.useState("最近30天各支付渠道退款率");
  const [kind, setKind] = React.useState("");
  const [schemaName, setSchemaName] = React.useState("");
  const [tableName, setTableName] = React.useState("");
  const [columnName, setColumnName] = React.useState("");
  const [semanticRole, setSemanticRole] = React.useState("");
  const [items, setItems] = React.useState<RagSearchItem[]>([]);
  const [pointRows, setPointRows] = React.useState<RagPointRow[]>([]);
  const [pointOffset, setPointOffset] = React.useState<string | null>(null);
  const [currentPointOffset, setCurrentPointOffset] = React.useState<string | null>(null);
  const [pointOffsetStack, setPointOffsetStack] = React.useState<string[]>([]);
  const [activeSection, setActiveSection] = React.useState<"knowledge" | "memory" | "trace">("knowledge");
  const [activeView, setActiveView] = React.useState<"table" | "search">("table");
  const [runs, setRuns] = React.useState<AgentRun[]>([]);
  const [selectedRunId, setSelectedRunId] = React.useState("");
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null;
  const [memoryPayload, setMemoryPayload] = React.useState<MemoryPayload | null>(null);
  const [memoryStatus, setMemoryStatus] = React.useState("");
  const [selectedMemoryId, setSelectedMemoryId] = React.useState("");
  const selectedMemory =
    memoryPayload?.verified_queries.find((item) => item.id === selectedMemoryId) ?? memoryPayload?.verified_queries[0] ?? null;
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    void loadPoints({ offset: null, resetStack: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (activeSection === "trace") void loadRuns();
  }, [activeSection]);

  React.useEffect(() => {
    if (activeSection === "memory" && session.permissions.includes("can_manage_eval")) void loadMemories();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, memoryStatus]);

  async function loadStats() {
    const payload = await fetchJson<RagStats>("/api/rag/stats");
    setStats(payload);
    return payload;
  }

  async function refreshKnowledge() {
    setIsLoading(true);
    setError("");
    try {
      const payload = await fetchJson<RagStats>("/api/rag/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true })
      });
      setStats(payload);
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function searchKnowledge(event?: React.FormEvent) {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setIsLoading(true);
    setError("");
    try {
      await loadStats().catch(() => null);
      const params = new URLSearchParams({ q: trimmed, top_k: "20" });
      if (kind) params.set("kind", kind);
      if (schemaName.trim()) params.set("schema_name", schemaName.trim());
      if (tableName.trim()) params.set("table_name", tableName.trim());
      if (columnName.trim()) params.set("column_name", columnName.trim());
      if (semanticRole.trim()) params.set("semantic_role", semanticRole.trim());
      const payload = await fetchJson<{ items: RagSearchItem[] }>(`/api/rag/search?${params.toString()}`);
      setItems(payload.items ?? []);
      await loadStats().catch(() => null);
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function loadPoints({ offset = null, resetStack = false }: { offset?: string | null; resetStack?: boolean } = {}) {
    setIsLoading(true);
    setError("");
    try {
      await loadStats().catch(() => null);
      const params = new URLSearchParams({ limit: "50" });
      if (offset) params.set("offset", offset);
      if (kind) params.set("kind", kind);
      if (schemaName.trim()) params.set("schema_name", schemaName.trim());
      if (tableName.trim()) params.set("table_name", tableName.trim());
      if (columnName.trim()) params.set("column_name", columnName.trim());
      if (semanticRole.trim()) params.set("semantic_role", semanticRole.trim());
      const payload = await fetchJson<{ items: RagPointRow[]; next_offset: string | null }>(`/api/rag/points?${params.toString()}`);
      setPointRows(payload.items ?? []);
      setPointOffset(payload.next_offset ?? null);
      setCurrentPointOffset(offset);
      if (resetStack) setPointOffsetStack([]);
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function loadRuns() {
    setIsLoading(true);
    setError("");
    try {
      const payload = await fetchJson<{ items: AgentRun[] }>("/api/agent/runs?limit=30");
      const items = payload.items ?? [];
      setRuns(items);
      setSelectedRunId((current) => (current && items.some((run) => run.id === current) ? current : items[0]?.id ?? ""));
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function loadMemories() {
    setIsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "200" });
      if (memoryStatus) params.set("status", memoryStatus);
      const payload = await fetchJson<MemoryPayload>(`/api/memory/verified-queries?${params.toString()}`);
      const items = payload.verified_queries ?? [];
      setMemoryPayload(payload);
      setSelectedMemoryId((current) => (current && items.some((item) => item.id === current) ? current : items[0]?.id ?? ""));
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function updateMemoryStatus(id: string, status: "approved" | "rejected" | "deprecated") {
    setIsLoading(true);
    setError("");
    try {
      const comment = status === "approved" ? "人工复核通过" : status === "rejected" ? "人工复核拒绝" : "人工废弃旧记忆";
      const payload = await fetchJson<{ item: MemoryItem }>(`/api/memory/verified-queries/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, comment })
      });
      setMemoryPayload((current) => {
        if (!current) return current;
        const nextItems = current.verified_queries.map((item) => (item.id === id ? payload.item : item));
        return { ...current, verified_queries: nextItems };
      });
      if (memoryStatus && payload.item.status !== memoryStatus) void loadMemories();
    } catch (err) {
      setError(userFacingError(err));
    } finally {
      setIsLoading(false);
    }
  }

  function nextPointPage() {
    if (!pointOffset) return;
    setPointOffsetStack((items) => [...items, currentPointOffset ?? ""]);
    void loadPoints({ offset: pointOffset });
  }

  function previousPointPage() {
    setPointOffsetStack((items) => {
      const next = items.slice(0, -1);
      const previousOffset = items.at(-1) || null;
      void loadPoints({ offset: previousOffset });
      return next;
    });
  }

  return (
    <main className="app-shell">
      <aside className="app-sidebar">
        <div>
          <div className="brand-row">
            <Database size={22} />
            <span>Run SQL Knowledge</span>
          </div>
          <nav>
            <button className={activeSection === "knowledge" ? "active" : ""} onClick={() => setActiveSection("knowledge")}>
              <Database size={16} />
              知识库
            </button>
            <button className={activeSection === "trace" ? "active" : ""} onClick={() => setActiveSection("trace")}>
              <Activity size={16} />
              Trace
            </button>
            {session.permissions.includes("can_manage_eval") && (
              <button className={activeSection === "memory" ? "active" : ""} onClick={() => setActiveSection("memory")}>
                <SlidersHorizontal size={16} />
                记忆治理
              </button>
            )}
            <a href="http://127.0.0.1:5173">返回 Run SQL</a>
            <a href="http://127.0.0.1:6333/dashboard" target="_blank" rel="noreferrer">
              Qdrant Console
            </a>
          </nav>
        </div>
        <div className="user-card">
          <strong>{session.user.name || session.user.email}</strong>
          <span>{session.role_label}</span>
          <button onClick={onLogout}>
            <LogOut size={15} />
            退出
          </button>
        </div>
      </aside>

      <section className="content-shell">
        {activeSection === "knowledge" ? (
          <>
            <header className="page-header">
              <div>
                <h1>知识库管理台</h1>
                <p>查看 Qdrant 向量索引、刷新 catalog 知识、验证问题召回结果。</p>
              </div>
              <button onClick={refreshKnowledge} disabled={isLoading || !session.permissions.includes("can_manage_data_source")}>
                {isLoading ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
                刷新索引
              </button>
            </header>

            <section className="stats-grid">
              <MetricTile label="Provider" value={stats?.provider ?? "unknown"} />
              <MetricTile label="Collection" value={stats?.collection ?? "-"} />
              <MetricTile label="Points" value={formatCompactNumber(stats?.documents ?? 0)} />
              <MetricTile label="Model" value={stats?.embedding_model ?? "-"} />
              <MetricTile label="Workspace" value={stats?.workspace_id ?? "-"} />
              <MetricTile label="Fingerprint" value={compactFingerprint(stats?.catalog_fingerprint)} />
            </section>

            {stats?.error && <InlineError message={stats.error} />}
            {error && <InlineError message={error} />}

            <section className="search-card">
              <div className="view-tabs">
                <button className={activeView === "table" ? "active" : ""} type="button" onClick={() => setActiveView("table")}>
                  <Table2 size={16} />
                  数据表
                </button>
                <button className={activeView === "search" ? "active" : ""} type="button" onClick={() => setActiveView("search")}>
                  <Search size={16} />
                  语义检索
                </button>
              </div>
              <form
                onSubmit={(event) => {
                  if (activeView === "search") void searchKnowledge(event);
                  else {
                    event.preventDefault();
                    void loadPoints({ offset: null, resetStack: true });
                  }
                }}
              >
                <label className="query-input">
                  <Search size={18} />
                  <input
                    value={query}
                    disabled={activeView === "table"}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={activeView === "table" ? "数据表模式使用右侧结构化筛选" : "输入数据问题或业务术语"}
                  />
                </label>
                <select value={kind} onChange={(event) => setKind(event.target.value)}>
                  <option value="">全部类型</option>
                  <option value="table">表</option>
                  <option value="column">字段</option>
                  <option value="semantic_field">语义字段</option>
                  <option value="lineage_table">血缘表</option>
                  <option value="lineage_column">字段血缘</option>
                  <option value="term">业务术语</option>
                </select>
                <input value={schemaName} onChange={(event) => setSchemaName(event.target.value)} placeholder="schema，可选" />
                <input value={tableName} onChange={(event) => setTableName(event.target.value)} placeholder="table，可选" />
                <input value={columnName} onChange={(event) => setColumnName(event.target.value)} placeholder="column，可选" />
                <input value={semanticRole} onChange={(event) => setSemanticRole(event.target.value)} placeholder="semantic role，可选" />
                <button disabled={isLoading}>
                  {isLoading ? <Loader2 className="spin" size={16} /> : activeView === "table" ? <Table2 size={16} /> : <Search size={16} />}
                  {activeView === "table" ? "查询" : "检索"}
                </button>
              </form>
            </section>

            {activeView === "table" ? (
              <PointTable
                rows={pointRows}
                hasNext={Boolean(pointOffset)}
                hasPrevious={pointOffsetStack.length > 0}
                onNext={nextPointPage}
                onPrevious={previousPointPage}
              />
            ) : (
              <KnowledgeResults items={items} />
            )}
          </>
        ) : activeSection === "memory" ? (
          <MemoryGovernance
            payload={memoryPayload}
            selectedMemory={selectedMemory}
            statusFilter={memoryStatus}
            isLoading={isLoading}
            error={error}
            onRefresh={loadMemories}
            onSelect={setSelectedMemoryId}
            onStatusFilterChange={setMemoryStatus}
            onUpdateStatus={updateMemoryStatus}
          />
        ) : (
          <TraceConsole runs={runs} selectedRun={selectedRun} isLoading={isLoading} error={error} onRefresh={loadRuns} onSelect={setSelectedRunId} />
        )}
      </section>
    </main>
  );
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric-tile">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}

function KnowledgeResults({ items }: { items: RagSearchItem[] }) {
  if (!items.length) {
    return (
      <section className="empty-state">
        <Table2 size={24} />
        <span>输入问题后查看召回结果。</span>
      </section>
    );
  }
  return (
    <section className="result-card">
      <div className="result-row result-head">
        <span>Score</span>
        <span>类型</span>
        <span>Schema</span>
        <span>Table</span>
        <span>Column</span>
        <span>语义角色</span>
      </div>
      {items.map((item) => {
        const metadata = item.document.metadata ?? {};
        return (
          <details className="result-item" key={item.document.id ?? `${item.document.title}-${item.score}`}>
            <summary className="result-row">
              <strong>{Math.round(item.score * 100)}%</strong>
              <span>{knowledgeKindLabel(item.document.kind)}</span>
              <span>{metadata.schema_name ?? "-"}</span>
              <span title={metadata.table_name}>{metadata.table_name ?? "-"}</span>
              <span title={metadata.column_name}>{metadata.column_name ?? "-"}</span>
              <span>{metadata.semantic_role ?? "-"}</span>
            </summary>
            <div className="result-detail">
              <div>
                <strong>{item.document.title}</strong>
                <p>{item.document.text}</p>
              </div>
              <pre>{JSON.stringify(item.document, null, 2)}</pre>
            </div>
          </details>
        );
      })}
    </section>
  );
}

function PointTable({
  rows,
  hasNext,
  hasPrevious,
  onNext,
  onPrevious
}: {
  rows: RagPointRow[];
  hasNext: boolean;
  hasPrevious: boolean;
  onNext: () => void;
  onPrevious: () => void;
}) {
  if (!rows.length) {
    return (
      <section className="empty-state">
        <Table2 size={24} />
        <span>没有匹配的 point。</span>
      </section>
    );
  }
  return (
    <section className="point-table-card">
      <div className="point-table-toolbar">
        <span>结构化 Points</span>
        <div>
          <button type="button" onClick={onPrevious} disabled={!hasPrevious}>
            上一页
          </button>
          <button type="button" onClick={onNext} disabled={!hasNext}>
            下一页
          </button>
        </div>
      </div>
      <div className="point-table-scroll">
        <table className="point-table">
          <thead>
            <tr>
              <th>point_id</th>
              <th>kind</th>
              <th>schema</th>
              <th>table</th>
              <th>column</th>
              <th>semantic_role</th>
              <th>job</th>
              <th>layer</th>
              <th>title</th>
              <th>text</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.point_id}>
                <td title={row.point_id}>{row.point_id}</td>
                <td>{knowledgeKindLabel(row.kind)}</td>
                <td>{row.schema_name || "-"}</td>
                <td title={row.table_name}>{row.table_name || "-"}</td>
                <td title={row.column_name}>{row.column_name || "-"}</td>
                <td>{row.semantic_role || "-"}</td>
                <td title={row.job_id}>{row.job_id || "-"}</td>
                <td>{row.layer || "-"}</td>
                <td title={row.title}>{row.title || "-"}</td>
                <td title={row.text}>{row.text || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function MemoryGovernance({
  payload,
  selectedMemory,
  statusFilter,
  isLoading,
  error,
  onRefresh,
  onSelect,
  onStatusFilterChange,
  onUpdateStatus
}: {
  payload: MemoryPayload | null;
  selectedMemory: MemoryItem | null;
  statusFilter: string;
  isLoading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onSelect: (id: string) => void;
  onStatusFilterChange: (status: string) => void;
  onUpdateStatus: (id: string, status: "approved" | "rejected" | "deprecated") => Promise<void>;
}) {
  const items = payload?.verified_queries ?? [];
  return (
    <>
      <header className="page-header">
        <div>
          <h1>记忆治理</h1>
          <p>查看 verified query 的自动评估、风险等级和召回资格，人工处理待复核记忆。</p>
        </div>
        <button onClick={() => void onRefresh()} disabled={isLoading}>
          {isLoading ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
          刷新记忆
        </button>
      </header>

      <section className="memory-summary-grid">
        <MetricTile label="Store" value={payload?.stats.active_provider ?? payload?.stats.provider ?? "-"} />
        <MetricTile label="Total" value={formatCompactNumber(payload?.stats.total ?? 0)} />
        <MetricTile label="Candidate" value={formatCompactNumber(payload?.stats.by_status?.candidate ?? 0)} />
        <MetricTile label="Evaluated" value={formatCompactNumber(payload?.stats.by_status?.evaluated ?? 0)} />
        <MetricTile label="Approved" value={formatCompactNumber(payload?.stats.by_status?.approved ?? 0)} />
        <MetricTile label="Rejected" value={formatCompactNumber(payload?.stats.by_status?.rejected ?? 0)} />
      </section>

      {error && <InlineError message={error} />}
      {payload?.stats.errors?.length ? <InlineError message={payload.stats.errors.at(-1)?.message ?? "memory store has errors"} /> : null}

      <section className="memory-toolbar">
        <label>
          状态
          <select value={statusFilter} onChange={(event) => onStatusFilterChange(event.target.value)}>
            <option value="">全部</option>
            <option value="candidate">candidate</option>
            <option value="evaluated">evaluated</option>
            <option value="approved">approved</option>
            <option value="rejected">rejected</option>
            <option value="deprecated">deprecated</option>
          </select>
        </label>
        <span>{items.length ? `当前列表 ${items.length} 条` : "当前筛选没有记忆"}</span>
      </section>

      <section className="memory-console">
        <MemoryList items={items} selectedId={selectedMemory?.id ?? ""} onSelect={onSelect} />
        <MemoryDetail memory={selectedMemory} isLoading={isLoading} onUpdateStatus={onUpdateStatus} />
      </section>
    </>
  );
}

function MemoryList({ items, selectedId, onSelect }: { items: MemoryItem[]; selectedId: string; onSelect: (id: string) => void }) {
  if (!items.length) {
    return (
      <section className="memory-list-panel empty-memory-list">
        <SlidersHorizontal size={24} />
        <span>没有匹配的记忆。</span>
      </section>
    );
  }
  return (
    <section className="memory-list-panel">
      {items.map((item) => (
        <button key={item.id} className={item.id === selectedId ? "active" : ""} type="button" onClick={() => onSelect(item.id)}>
          <span className="memory-list-title">{item.question_pattern || item.question || item.id}</span>
          <span className="memory-list-meta">
            <MemoryStatusBadge status={item.status} />
            <RiskBadge risk={item.risk_level || item.evaluation?.risk_level} />
            {item.auto_approved ? <em>auto</em> : null}
          </span>
          <small>
            {formatDateTime(item.updated_at)} · used {item.use_count ?? 0}
          </small>
        </button>
      ))}
    </section>
  );
}

function MemoryDetail({
  memory,
  isLoading,
  onUpdateStatus
}: {
  memory: MemoryItem | null;
  isLoading: boolean;
  onUpdateStatus: (id: string, status: "approved" | "rejected" | "deprecated") => Promise<void>;
}) {
  if (!memory) {
    return (
      <section className="memory-detail-panel">
        <div className="empty-state">
          <SlidersHorizontal size={24} />
          <span>选择一条记忆查看评估详情。</span>
        </div>
      </section>
    );
  }

  const evaluation = memory.evaluation ?? {};
  const canApprove = memory.status !== "approved" && memory.status !== "deprecated";
  const canReject = memory.status !== "rejected" && memory.status !== "approved" && memory.status !== "deprecated";
  const canDeprecate = memory.status === "approved";

  return (
    <section className="memory-detail-panel">
      <div className="memory-detail-header">
        <div>
          <div className="memory-badge-row">
            <MemoryStatusBadge status={memory.status} />
            <RiskBadge risk={memory.risk_level || evaluation.risk_level} />
            {memory.auto_approved ? <span className="auto-badge">自动批准</span> : <span className="manual-badge">需治理</span>}
          </div>
          <h2>{memory.question_pattern || memory.question || memory.id}</h2>
          <p>{memory.question}</p>
        </div>
        <div className="memory-actions">
          <button type="button" disabled={!canApprove || isLoading} onClick={() => void onUpdateStatus(memory.id, "approved")}>
            <CheckCircle2 size={16} />
            批准
          </button>
          <button type="button" className="secondary" disabled={!canReject || isLoading} onClick={() => void onUpdateStatus(memory.id, "rejected")}>
            <XCircle size={16} />
            拒绝
          </button>
          <button type="button" className="secondary" disabled={!canDeprecate || isLoading} onClick={() => void onUpdateStatus(memory.id, "deprecated")}>
            废弃
          </button>
        </div>
      </div>

      <div className="memory-meta-grid">
        <MetricTile label="Metric" value={memory.metric || "-"} />
        <MetricTile label="Intent" value={memory.intent || "-"} />
        <MetricTile label="Fingerprint" value={compactFingerprint(memory.catalog_fingerprint || evaluation.catalog_fingerprint)} />
        <MetricTile label="Use Count" value={String(memory.use_count ?? 0)} />
      </div>

      <section className="memory-section">
        <h3>自动评估</h3>
        <div className="evaluation-banner">
          <strong>{evaluationStatusLabel(evaluation.status)}</strong>
          <span>{evaluation.evaluated_at ? formatDateTime(String(evaluation.evaluated_at)) : "未记录评估时间"}</span>
        </div>
        <CheckGrid checks={evaluation.checks ?? {}} />
        <FailureList failures={evaluation.failures ?? []} warnings={evaluation.warnings ?? []} />
      </section>

      <section className="memory-section">
        <h3>表和字段</h3>
        <FieldChips label="Tables" values={memory.preferred_tables} />
        <FieldChips label="Columns" values={memory.preferred_columns} />
        <FieldChips label="Dimensions" values={memory.dimensions} />
      </section>

      <section className="memory-section">
        <h3>SQL</h3>
        <pre className="sql-preview">{memory.sql || memory.sql_pattern || "No SQL recorded."}</pre>
      </section>

      <section className="memory-diagnostics-grid">
        <DiagnosticBlock title="SQL Critic" value={evaluation.sql_critic} />
        <DiagnosticBlock title="Schema Validation" value={evaluation.schema_validation} />
        <DiagnosticBlock title="Execution" value={evaluation.execution} />
        <DiagnosticBlock title="Source" value={{ source: memory.source, evidence: memory.evidence, review: evaluation.review }} />
      </section>
    </section>
  );
}

function MemoryStatusBadge({ status }: { status?: string }) {
  return <span className={`memory-status ${status || "unknown"}`}>{status || "unknown"}</span>;
}

function RiskBadge({ risk }: { risk?: string }) {
  const normalized = String(risk || "unknown");
  return <span className={`risk-badge ${normalized}`}>{normalized}</span>;
}

function CheckGrid({ checks }: { checks: Record<string, boolean> }) {
  const entries = Object.entries(checks);
  if (!entries.length) return <p className="muted-line">暂无自动评估 checks。</p>;
  return (
    <div className="check-grid">
      {entries.map(([name, ok]) => (
        <span key={name} className={ok ? "ok" : "failed"}>
          {ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          {memoryCheckLabel(name)}
        </span>
      ))}
    </div>
  );
}

function FailureList({ failures, warnings }: { failures: string[]; warnings: string[] }) {
  if (!failures.length && !warnings.length) return <p className="muted-line">没有失败项或 warning。</p>;
  return (
    <div className="failure-list">
      {failures.map((failure) => (
        <span key={`failure-${failure}`}>
          <AlertTriangle size={14} />
          {memoryCheckLabel(failure)}
        </span>
      ))}
      {warnings.map((warning) => (
        <span key={`warning-${warning}`}>
          <AlertTriangle size={14} />
          {warning}
        </span>
      ))}
    </div>
  );
}

function FieldChips({ label, values }: { label: string; values: string[] }) {
  return (
    <div className="field-chip-row">
      <strong>{label}</strong>
      <div>
        {values.length ? values.map((value) => <span key={value}>{value}</span>) : <em>-</em>}
      </div>
    </div>
  );
}

function DiagnosticBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="diagnostic-block">
      <summary>{title}</summary>
      <pre>{prettyJson(value ?? {})}</pre>
    </details>
  );
}

function TraceConsole({
  runs,
  selectedRun,
  isLoading,
  error,
  onRefresh,
  onSelect
}: {
  runs: AgentRun[];
  selectedRun: AgentRun | null;
  isLoading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onSelect: (runId: string) => void;
}) {
  const langSmithTraceId = selectedRun?.langsmith_trace_id ?? "";
  const langSmithUrl = selectedRun?.langsmith_trace_url || selectedRun?.langsmith_project_url || "";
  return (
    <>
      <header className="page-header">
        <div>
          <h1>Trace 后台</h1>
          <p>快速定位用户问题和 run；完整链路、LLM 调用和团队协作在 LangSmith 查看。</p>
        </div>
        <button onClick={() => void onRefresh()} disabled={isLoading}>
          {isLoading ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
          刷新 Trace
        </button>
      </header>
      {error && <InlineError message={error} />}
      <section className="trace-console">
        <div className="run-list">
          {runs.length ? (
            runs.map((run) => (
              <button key={run.id} className={selectedRun?.id === run.id ? "active" : ""} onClick={() => onSelect(run.id)}>
                <strong>{run.question || run.skill_name || run.id}</strong>
                <span>
                  {runStatusLabel(run.status)} · {formatDateTime(run.completed_at || run.started_at)}
                </span>
              </button>
            ))
          ) : (
            <div className="empty-run-list">
              <Activity size={22} />
              <span>暂无 trace run。</span>
            </div>
          )}
        </div>
        <div className="trace-detail-card">
          {selectedRun ? (
            <>
              <div className="trace-metadata">
                <MetricTile label="Status" value={runStatusLabel(selectedRun.status)} />
                <MetricTile label="Elapsed" value={formatMs(selectedRun.elapsed_ms)} />
                <MetricTile label="Skill" value={selectedRun.skill_name || "-"} />
                <MetricTile label="Run ID" value={compactId(selectedRun.id)} />
                <MetricTile label="LangSmith" value={compactId(langSmithTraceId || selectedRun.langfuse_trace_id || "")} />
              </div>
              <section className="trace-question">
                <span>用户问题</span>
                <strong>{selectedRun.question || "-"}</strong>
              </section>
              <section className="trace-hand-off">
                <div>
                  <strong>详细排查交给 LangSmith</strong>
                  <span>本页只保留本地索引和关键步骤，方便按用户问题快速定位。</span>
                </div>
                <div className="trace-actions">
                  {langSmithUrl ? (
                    <a href={langSmithUrl} target="_blank" rel="noreferrer">
                      <ExternalLink size={16} />
                      {selectedRun.langsmith_trace_url ? "打开 LangSmith Trace" : "打开 LangSmith"}
                    </a>
                  ) : (
                    <span className="trace-muted">未配置 LangSmith 链接</span>
                  )}
                  <button type="button" disabled={!langSmithTraceId} onClick={() => void copyText(langSmithTraceId)}>
                    <Copy size={16} />
                    复制 Trace ID
                  </button>
                </div>
              </section>
              <section className="trace-section">
                <h2>
                  <ListChecks size={18} />
                  本地步骤摘要
                </h2>
                <div className="trace-step-list">
                  {selectedRun.steps.map((step) => (
                    <details key={`${step.index}-${step.name}`} open={step.status === "blocked" || step.status === "error"}>
                      <summary>
                        <span className={`status-dot ${step.status}`} />
                        <strong>{stepLabel(step.name)}</strong>
                        <em>{step.message}</em>
                        <small>{stepStatusLabel(step.status)}</small>
                      </summary>
                      <p>{step.message}</p>
                      {hasPayload(step.diagnostics) && <pre>{prettyJson(step.diagnostics)}</pre>}
                    </details>
                  ))}
                </div>
              </section>
              <details className="trace-local-events">
                <summary>
                  <Activity size={18} />
                  本地事件备份
                  <span>{selectedRun.trace_events.length} events</span>
                </summary>
                <div className="trace-event-list">
                  {selectedRun.trace_events.map((event, index) => (
                    <details key={`${event.created_at}-${event.type}-${index}`}>
                      <summary>
                        <span className={`status-dot ${event.status ?? ""}`} />
                        <strong>{traceEventLabel(event)}</strong>
                        <em>{event.tool_name ?? event.step_name ?? event.skill_name ?? event.phase ?? ""}</em>
                        <small>{formatDateTime(event.created_at)}</small>
                      </summary>
                      {(event.input_summary || event.output_summary || event.error) && (
                        <p>{[event.input_summary, event.output_summary, event.error].filter(Boolean).join(" / ")}</p>
                      )}
                      {hasPayload(event.diagnostics) && <pre>{prettyJson(event.diagnostics)}</pre>}
                    </details>
                  ))}
                </div>
              </details>
            </>
          ) : (
            <section className="empty-state">
              <Activity size={24} />
              <span>选择一个 run 查看步骤。</span>
            </section>
          )}
        </div>
      </section>
    </>
  );
}

async function copyText(value: string) {
  if (!value) return;
  await navigator.clipboard?.writeText(value).catch(() => undefined);
}

function InlineError({ message }: { message: string }) {
  return (
    <div className="inline-error">
      <AlertTriangle size={16} />
      <span>{message}</span>
    </div>
  );
}

function userFacingError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/请先登录|401/.test(message)) return "请先登录。";
  if (/当前用户没有权限|403/.test(message)) return "当前用户没有知识库管理权限。";
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "后端服务连接失败。";
  return message || "请求失败";
}

function formatCompactNumber(value: unknown) {
  return new Intl.NumberFormat("zh-CN", {
    notation: toNumber(value) >= 100000 ? "compact" : "standard",
    maximumFractionDigits: 1
  }).format(toNumber(value));
}

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compactFingerprint(value?: string | null) {
  if (!value) return "-";
  return value.length > 14 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
}

function compactId(value?: string | null) {
  if (!value) return "-";
  return value.length > 16 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
}

function formatMs(value: unknown) {
  const ms = toNumber(value);
  return ms > 0 ? `${Math.round(ms)} ms` : "-";
}

function formatDateTime(value?: string) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

function knowledgeKindLabel(kind = "") {
  const labels: Record<string, string> = {
    table: "表",
    column: "字段",
    semantic_field: "语义字段",
    lineage_table: "血缘表",
    lineage_column: "字段血缘",
    term: "术语"
  };
  return labels[kind] ?? kind ?? "-";
}

function evaluationStatusLabel(status?: string) {
  const labels: Record<string, string> = {
    passed: "自动评估通过",
    failed: "自动评估未通过",
    needs_review: "需要人工复核",
    error: "评估异常"
  };
  return labels[String(status || "")] ?? status ?? "未评估";
}

function memoryCheckLabel(name = "") {
  const labels: Record<string, string> = {
    read_only_guard: "只读校验",
    schema_validation: "Schema 校验",
    sql_critic: "SQL Critic",
    execution_observed: "已观察执行结果",
    context_confidence: "上下文置信度",
    catalog_fingerprint: "Catalog 指纹",
    referenced_tables: "引用表完整",
    warnings_allowed: "无阻断 warning"
  };
  return labels[name] ?? name;
}

function runStatusLabel(status = "") {
  const labels: Record<string, string> = {
    success: "成功",
    completed: "完成",
    clarify: "待澄清",
    blocked: "阻断",
    error: "错误",
    running: "运行中"
  };
  return labels[status] ?? status ?? "-";
}

function stepStatusLabel(status = "") {
  const labels: Record<string, string> = {
    completed: "完成",
    blocked: "阻断",
    skipped: "跳过",
    error: "错误"
  };
  return labels[status] ?? status ?? "-";
}

function stepLabel(name = "") {
  const labels: Record<string, string> = {
    safety: "安全检查",
    intent: "意图判断",
    clarify: "澄清",
    retrieve: "Schema 召回",
    semantic_layer: "语义层",
    generate_sql: "SQL 生成",
    schema_validation: "Schema 校验",
    critic: "SQL Critic",
    execute: "执行 SQL",
    analyze: "结果整理"
  };
  return labels[name] ?? name;
}

function traceEventLabel(event: AgentTraceEvent) {
  const labels: Record<string, string> = {
    run_started: "Run 开始",
    run_completed: "Run 完成",
    run_failed: "Run 失败",
    step_completed: event.step_name ? stepLabel(event.step_name) : "步骤完成",
    memory_resolved: "记忆解析",
    skill_started: "技能开始",
    skill_completed: "技能完成",
    tool_started: "工具开始",
    tool_completed: "工具完成",
    llm_usage: "LLM 用量",
    llm_completed: "LLM 完成",
    llm_failed: "LLM 失败"
  };
  return labels[event.type] ?? event.type;
}

function hasPayload(value: unknown) {
  return Boolean(value && typeof value === "object" && Object.keys(value as Record<string, unknown>).length > 0);
}

function prettyJson(value: unknown) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
