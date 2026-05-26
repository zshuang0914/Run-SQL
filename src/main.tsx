import React from "react";
import ReactDOM from "react-dom/client";
import {
  AlertTriangle,
  BarChart3,
  ChevronDown,
  Copy,
  Database,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  PanelLeft,
  RefreshCw,
  SendHorizontal,
  ShieldCheck,
  Sparkles,
  Table2,
  TerminalSquare
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import "./styles.css";

type ColumnInfo = {
  name: string;
  data_type: string;
  comment: string;
  sample_values: string[];
};

type TableInfo = {
  schema_name: string;
  table_name: string;
  table_comment: string;
  columns: ColumnInfo[];
};

type SqlResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
  elapsed_ms: number;
};

type ChartSpec = {
  type: "bar" | "line" | "pie" | "none";
  x: string | null;
  y: string | null;
  title: string;
};

type QueryResponse = {
  intent?: "chat" | "clarify" | "blocked" | "data";
  question: string;
  sql: string;
  explanation: string;
  clarification_options?: string[];
  context: {
    tables: TableInfo[];
    terms: string[];
    confidence: number;
  };
  result: SqlResult | null;
  chart: ChartSpec;
  audit_id: number;
  warnings: string[];
  diagnostics?: {
    decision: string;
    safety_reasons: string[];
    clarification_reasons: string[];
    context_confidence: number;
    schema_validation?: {
      ok: boolean;
      reason: string;
      checked: boolean;
    };
  };
  created_at: string;
};

type Health = {
  api: string;
  starrocks: string;
  detail: string;
  catalog_tables: number;
};

type AuditItem = {
  id: number;
  created_at: string;
  question: string;
  sql: string;
  status: string;
  row_count: number;
  elapsed_ms: number;
};

type ChatMessage =
  | { id: string; role: "user"; content: string; createdAt: string }
  | { id: string; role: "assistant"; content: string; createdAt: string; response?: QueryResponse; pending?: boolean };

type Conversation = {
  id: string;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
};

const conversationsStorageKey = "run-sql.conversations.v1";
const activeConversationStorageKey = "run-sql.activeConversationId.v1";
const defaultWelcome = "把你想问的数据问题直接发给我。我会先找相关表和字段，再生成只读 SQL，并把结果以表格或图表展示出来。";
const starters = ["各品类 GMV 排名", "最近 30 天每天订单金额趋势", "各渠道新增用户数分布", "复购率最高的用户群"];
const colors = ["#2563eb", "#0891b2", "#16a34a", "#ca8a04", "#dc2626", "#7c3aed"];

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createAssistantMessage(content: string): ChatMessage {
  return {
    id: makeId(),
    role: "assistant",
    content,
    createdAt: new Date().toISOString()
  };
}

function createConversation(title = "新会话", welcome = defaultWelcome): Conversation {
  const now = new Date().toISOString();
  return {
    id: makeId(),
    title,
    updatedAt: now,
    messages: [{ ...createAssistantMessage(welcome), createdAt: now }]
  };
}

function loadConversations(): Conversation[] {
  if (typeof localStorage === "undefined") return [createConversation()];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(conversationsStorageKey) ?? "[]");
    if (!Array.isArray(parsed)) return [createConversation()];
    const conversations = parsed
      .map(normalizeStoredConversation)
      .filter((conversation): conversation is Conversation => Boolean(conversation))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return conversations.length ? conversations : [createConversation()];
  } catch {
    return [createConversation()];
  }
}

function normalizeStoredConversation(value: unknown): Conversation | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<Conversation>;
  if (!item.id || !item.title || !Array.isArray(item.messages)) return null;
  const messages = item.messages
    .filter((message): message is ChatMessage => Boolean(message) && typeof message === "object")
    .map((message) => ("pending" in message ? { ...message, pending: false } : message));
  if (!messages.length) messages.push(createAssistantMessage(defaultWelcome));
  return {
    id: String(item.id),
    title: String(item.title),
    updatedAt: item.updatedAt ? String(item.updatedAt) : new Date().toISOString(),
    messages
  };
}

function loadActiveConversationId() {
  if (typeof localStorage === "undefined") return "";
  return localStorage.getItem(activeConversationStorageKey) ?? "";
}

function persistConversations(conversations: Conversation[]) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(conversationsStorageKey, JSON.stringify(conversations.slice(0, 30)));
}

function updateConversation(
  conversations: Conversation[],
  conversationId: string,
  updater: (conversation: Conversation) => Conversation
) {
  return conversations
    .map((conversation) => (conversation.id === conversationId ? updater(conversation) : conversation))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function conversationHasUserMessages(conversation: Conversation) {
  return conversation.messages.some((message) => message.role === "user");
}

function buildConversationTitle(question: string) {
  const normalized = normalizeBusinessQuestion(question);
  return normalized.length > 22 ? `${normalized.slice(0, 22)}...` : normalized;
}

function conversationPreview(conversation: Conversation) {
  const latest = [...conversation.messages].reverse().find((message) => !("pending" in message && message.pending));
  if (!latest || latest.role === "assistant") return "等待数据问题";
  const preview = normalizeBusinessQuestion(latest.content);
  return preview.length > 28 ? `${preview.slice(0, 28)}...` : preview;
}

function formatConversationTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function isHealthyAuditStatus(status = "") {
  return ["success", "planned", "chat", "clarify"].includes(status);
}

function App() {
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [input, setInput] = React.useState("");
  const [health, setHealth] = React.useState<Health | null>(null);
  const [audits, setAudits] = React.useState<AuditItem[]>([]);
  const [conversations, setConversations] = React.useState<Conversation[]>(loadConversations);
  const [currentConversationId, setCurrentConversationId] = React.useState(loadActiveConversationId);
  const [isRunning, setIsRunning] = React.useState(false);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const currentConversation =
    conversations.find((conversation) => conversation.id === currentConversationId) ?? conversations[0];
  const messages = React.useMemo(() => currentConversation?.messages ?? [], [currentConversation]);

  const loadStatus = React.useCallback(async () => {
    const [healthRes, auditRes] = await Promise.all([fetch("/api/health"), fetch("/api/audits")]);
    setHealth(await healthRes.json());
    setAudits((await auditRes.json()).items);
  }, []);

  React.useEffect(() => {
    void loadStatus().catch(() => undefined);
  }, [loadStatus]);

  React.useEffect(() => {
    const hasCurrentConversation = conversations.some((conversation) => conversation.id === currentConversationId);
    if ((!currentConversationId || !hasCurrentConversation) && conversations.length) {
      setCurrentConversationId(conversations[0].id);
    }
  }, [conversations, currentConversationId]);

  React.useEffect(() => {
    persistConversations(conversations);
  }, [conversations]);

  React.useEffect(() => {
    if (currentConversationId && typeof localStorage !== "undefined") {
      localStorage.setItem(activeConversationStorageKey, currentConversationId);
    }
  }, [currentConversationId]);

  React.useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  async function submitQuestion(nextQuestion = input.trim()) {
    const question = nextQuestion.trim();
    if (!question || isRunning) return;
    const activeConversationId = currentConversation?.id;
    if (!activeConversationId) return;
    setInput("");
    setIsRunning(true);
    const userMessage: ChatMessage = {
      id: makeId(),
      role: "user",
      content: question,
      createdAt: new Date().toISOString()
    };
    const pendingId = makeId();
    const pendingMessage: ChatMessage = {
      id: pendingId,
      role: "assistant",
      content: "正在理解你的需求...",
      createdAt: new Date().toISOString(),
      pending: true
    };
    setConversations((items) =>
      updateConversation(items, activeConversationId, (conversation) => ({
        ...conversation,
        title: conversationHasUserMessages(conversation) ? conversation.title : buildConversationTitle(question),
        updatedAt: new Date().toISOString(),
        messages: [...conversation.messages, userMessage, pendingMessage]
      }))
    );
    try {
      const res = await fetch("/api/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, execute: true })
      });
      if (!res.ok) throw new Error(await res.text());
      const payload = (await res.json()) as QueryResponse;
      setConversations((items) =>
        updateConversation(items, activeConversationId, (conversation) => ({
          ...conversation,
          updatedAt: new Date().toISOString(),
          messages: conversation.messages.map((message) =>
            message.id === pendingId
              ? {
                  id: pendingId,
                  role: "assistant",
                  content: buildAnswerText(payload),
                  createdAt: new Date().toISOString(),
                  response: payload
                }
              : message
          )
        }))
      );
      await loadStatus();
    } catch (error) {
      setConversations((items) =>
        updateConversation(items, activeConversationId, (conversation) => ({
          ...conversation,
          updatedAt: new Date().toISOString(),
          messages: conversation.messages.map((message) =>
            message.id === pendingId
              ? {
                  id: pendingId,
                  role: "assistant",
                  content: error instanceof Error ? error.message : "查询失败",
                  createdAt: new Date().toISOString(),
                  response: undefined
                }
              : message
          )
        }))
      );
    } finally {
      setIsRunning(false);
      inputRef.current?.focus();
    }
  }

  async function refreshCatalog() {
    setIsRefreshing(true);
    try {
      await fetch("/api/catalog/refresh", { method: "POST" });
      await loadStatus();
    } finally {
      setIsRefreshing(false);
    }
  }

  function startNewChat() {
    const conversation = createConversation("新会话", "新的数据对话已开始。问一个业务问题，我会给出 SQL、结果和可视化。");
    setConversations((items) => [conversation, ...items]);
    setCurrentConversationId(conversation.id);
    setInput("");
    inputRef.current?.focus();
  }

  function explainResponse(response: QueryResponse) {
    addLocalAssistantMessage("解释口径", buildBusinessDefinition(response));
  }

  function trendResponse(response: QueryResponse) {
    const trendQuestion = buildTrendQuestion(response.question);
    void submitQuestion(trendQuestion);
  }

  function addLocalAssistantMessage(userContent: string, assistantContent: string) {
    const now = new Date().toISOString();
    const activeConversationId = currentConversation?.id;
    if (!activeConversationId) return;
    setConversations((items) =>
      updateConversation(items, activeConversationId, (conversation) => ({
        ...conversation,
        updatedAt: now,
        messages: [
          ...conversation.messages,
          {
            id: makeId(),
            role: "user",
            content: userContent,
            createdAt: now
          },
          {
            id: makeId(),
            role: "assistant",
            content: assistantContent,
            createdAt: now
          }
        ]
      }))
    );
  }

  return (
    <main className={`chat-shell ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
      <aside className="app-sidebar" aria-label="Conversation sidebar">
        <div className="sidebar-top">
          <button className="icon-button" onClick={() => setSidebarOpen(false)} title="收起侧边栏">
            <PanelLeft size={18} />
          </button>
          <button className="new-chat" onClick={startNewChat}>
            <MessageSquarePlus size={16} />
            新会话
          </button>
        </div>

        <div className="source-panel">
          <div className="source-title">
            <Database size={16} />
            <span>StarRocks</span>
          </div>
          <StatusLine label="API" value={health?.api ?? "checking"} ok={health?.api === "ok"} />
          <StatusLine label="DB" value={health?.starrocks ?? "checking"} ok={health?.starrocks === "ok"} />
          <StatusLine label="Catalog" value={`${health?.catalog_tables ?? 0} tables`} ok={(health?.catalog_tables ?? 0) > 0} />
          <StatusLine label="Last run" value={audits[0]?.status ?? "idle"} ok={isHealthyAuditStatus(audits[0]?.status)} />
          <button className="refresh-button" onClick={refreshCatalog} disabled={isRefreshing}>
            {isRefreshing ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
            Refresh schema
          </button>
        </div>

        <div className="conversation-section-title">
          <MessageSquare size={15} />
          <span>会话</span>
        </div>
        <nav className="conversation-list" aria-label="Conversations">
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              className={`conversation-item ${conversation.id === currentConversation?.id ? "active" : ""}`}
              onClick={() => setCurrentConversationId(conversation.id)}
            >
              <span className="conversation-title">{conversation.title}</span>
              <span className="conversation-meta">
                <span>{conversationPreview(conversation)}</span>
                <time>{formatConversationTime(conversation.updatedAt)}</time>
              </span>
            </button>
          ))}
          {conversations.length === 0 && <p className="muted">还没有会话。</p>}
        </nav>
      </aside>

      <section className="chat-main">
        <header className="chat-header">
          {!sidebarOpen && (
            <button className="icon-button" onClick={() => setSidebarOpen(true)} title="展开侧边栏">
              <PanelLeft size={18} />
            </button>
          )}
          <div>
            <h1>Run SQL</h1>
            <p>Ask data questions. If the request is ambiguous, the app will ask for the missing metric or time range first.</p>
          </div>
          <div className="guard-pill">
            <ShieldCheck size={16} />
            Read-only
          </div>
        </header>

        <div className="message-scroll" ref={scrollRef}>
          <div className="message-stack">
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                onExplain={explainResponse}
                onTrend={trendResponse}
                onFollowUp={(question) => void submitQuestion(question)}
              />
            ))}
          </div>
        </div>

        <footer className="composer-area">
          {messages.length <= 1 && (
            <div className="starter-row">
              {starters.map((starter) => (
                <button key={starter} onClick={() => void submitQuestion(starter)}>
                  <Sparkles size={15} />
                  {starter}
                </button>
              ))}
            </div>
          )}
          <div className="composer">
            <textarea
              ref={inputRef}
              value={input}
              rows={1}
              placeholder="问一个数据问题，例如：各品类 GMV 排名"
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void submitQuestion();
                }
              }}
            />
            <button className="send-button" onClick={() => void submitQuestion()} disabled={isRunning || input.trim().length < 2}>
              {isRunning ? <Loader2 className="spin" size={18} /> : <SendHorizontal size={18} />}
            </button>
          </div>
          <p className="composer-note">SQL is generated only after the question is specific enough, then executed through the read-only gateway.</p>
        </footer>
      </section>
    </main>
  );
}

function MessageBubble({
  message,
  onExplain,
  onTrend,
  onFollowUp
}: {
  message: ChatMessage;
  onExplain: (response: QueryResponse) => void;
  onTrend: (response: QueryResponse) => void;
  onFollowUp: (question: string) => void;
}) {
  if (message.role === "user") {
    return (
      <article className="message user-message">
        <div className="message-content">{message.content}</div>
      </article>
    );
  }
  return (
    <article className="message assistant-message">
      <div className="assistant-avatar">
        {message.pending ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}
      </div>
      <div className="assistant-body">
        <p>{message.content}</p>
        {message.response && message.response.intent === "clarify" && (
          <ClarifyActions options={message.response.clarification_options ?? []} onFollowUp={onFollowUp} />
        )}
        {message.response && message.response.intent === "data" && (
          <AnswerArtifacts response={message.response} onExplain={onExplain} onTrend={onTrend} onFollowUp={onFollowUp} />
        )}
      </div>
    </article>
  );
}

function ClarifyActions({ options, onFollowUp }: { options: string[]; onFollowUp: (question: string) => void }) {
  if (!options.length) return null;
  return (
    <div className="followups clarify-followups">
      {options.map((option) => (
        <button key={option} onClick={() => onFollowUp(option)}>
          {option}
        </button>
      ))}
    </div>
  );
}

function AnswerArtifacts({
  response,
  onExplain,
  onTrend,
  onFollowUp
}: {
  response: QueryResponse;
  onExplain: (response: QueryResponse) => void;
  onTrend: (response: QueryResponse) => void;
  onFollowUp: (question: string) => void;
}) {
  const [activeTab, setActiveTab] = React.useState<"chart" | "table" | "sql" | "context">(
    response.result?.rows.length ? (response.chart.type === "none" ? "table" : "chart") : "sql"
  );

  const tabs = [
    { id: "chart", label: "Chart", icon: <BarChart3 size={15} />, disabled: response.chart.type === "none" },
    { id: "table", label: "Table", icon: <Table2 size={15} />, disabled: !response.result },
    { id: "sql", label: "SQL", icon: <TerminalSquare size={15} />, disabled: false },
    { id: "context", label: "Context", icon: <Database size={15} />, disabled: false }
  ] as const;

  return (
    <div className="artifact">
      <div className="artifact-summary">
        <span>{response.result ? `${response.result.row_count} rows` : "No rows"}</span>
        <span>{Math.round(response.context.confidence * 100)}% schema match</span>
        {response.result && <span>{response.result.elapsed_ms} ms</span>}
      </div>

      {response.warnings.length > 0 && (
        <div className="warning-list">
          {response.warnings.map((warning) => (
            <div className="inline-warning" key={warning}>
              <AlertTriangle size={14} />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      )}

      <div className="artifact-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={activeTab === tab.id ? "active" : ""}
            disabled={tab.disabled}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      <div className="artifact-panel">
        {activeTab === "chart" && <ChartView response={response} />}
        {activeTab === "table" && <ResultTable result={response.result} />}
        {activeTab === "sql" && <SqlBlock sql={response.sql} />}
        {activeTab === "context" && <ContextView response={response} />}
      </div>

      <div className="followups">
        {buildFollowUpActions(response).map((action) => (
          <button
            key={action.label}
            onClick={() => {
              if (action.kind === "explain") onExplain(response);
              else if (action.kind === "trend") onTrend(response);
              else onFollowUp(action.question);
            }}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SqlBlock({ sql }: { sql: string }) {
  const [copied, setCopied] = React.useState(false);
  async function copySql() {
    await navigator.clipboard.writeText(sql);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }
  return (
    <div className="sql-artifact">
      <button onClick={copySql}>
        <Copy size={14} />
        {copied ? "Copied" : "Copy"}
      </button>
      <pre>{sql || "No SQL generated."}</pre>
    </div>
  );
}

function ContextView({ response }: { response: QueryResponse }) {
  return (
    <div className="context-list">
      {response.context.tables.map((table) => (
        <details key={`${table.schema_name}.${table.table_name}`} open>
          <summary>
            <ChevronDown size={15} />
            {table.schema_name}.{table.table_name}
          </summary>
          <div className="context-columns">
            {table.columns.slice(0, 12).map((column) => (
              <div key={column.name}>
                <span>{column.name}</span>
                <small>{column.data_type}</small>
              </div>
            ))}
          </div>
        </details>
      ))}
      {response.context.terms.length > 0 && (
        <div className="term-list">
          {response.context.terms.map((term) => (
            <span key={term}>{term}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function ChartView({ response }: { response: QueryResponse }) {
  const result = response.result;
  const chart = response.chart;
  if (!result || chart.type === "none" || !chart.x || !chart.y) {
    return <div className="empty-artifact">No chartable result.</div>;
  }
  const data = result.rows.slice(0, 50);
  if (chart.type === "line") {
    return (
      <ResponsiveContainer width="100%" height={320}>
        <LineChart data={data}>
          <CartesianGrid stroke="#eef2f7" />
          <XAxis dataKey={chart.x} tick={{ fontSize: 12 }} />
          <YAxis tick={{ fontSize: 12 }} />
          <Tooltip />
          <Line type="monotone" dataKey={chart.y} stroke="#2563eb" strokeWidth={2.5} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    );
  }
  if (chart.type === "pie") {
    return (
      <ResponsiveContainer width="100%" height={320}>
        <PieChart>
          <Tooltip />
          <Pie data={data} dataKey={chart.y} nameKey={chart.x} outerRadius={116} label>
            {data.map((_, index) => (
              <Cell key={index} fill={colors[index % colors.length]} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={320}>
      <BarChart data={data}>
        <CartesianGrid stroke="#eef2f7" />
        <XAxis dataKey={chart.x} tick={{ fontSize: 12 }} />
        <YAxis tick={{ fontSize: 12 }} />
        <Tooltip />
        <Bar dataKey={chart.y} fill="#2563eb" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function ResultTable({ result }: { result: SqlResult | null }) {
  if (!result) return <div className="empty-artifact">No executed result.</div>;
  return (
    <div className="result-table-wrap">
      <table>
        <thead>
          <tr>
            {result.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.slice(0, 100).map((row, rowIndex) => (
            <tr key={rowIndex}>
              {result.columns.map((column) => (
                <td key={column}>{formatCell(row[column])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatusLine({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="status-line">
      <span>{label}</span>
      <strong className={ok ? "good" : "needs-attention"}>{value}</strong>
    </div>
  );
}

function buildAnswerText(response: QueryResponse) {
  if (response.intent === "chat" || response.intent === "clarify" || response.intent === "blocked") return response.explanation;
  if (response.result) {
    return response.result.row_count > 0
      ? `已生成并执行 SQL，返回 ${response.result.row_count} 行。你可以查看图表、表格、SQL 和召回上下文。`
      : "SQL 已执行，但结果为空。你可以检查 SQL 或查看召回上下文。";
  }
  return "已生成 SQL 草案，但没有执行结果。请检查 warning 和 SQL。";
}

function normalizeBusinessQuestion(question: string) {
  let normalized = question.trim();
  const prefixes = [
    { pattern: /^解释这段\s*SQL\s*的业务口径[:：]\s*/i, replacement: "" },
    { pattern: /^把这个查询按最近\s*\d+\s*天趋势展示[:：]\s*/i, replacement: "" },
    { pattern: /^基于这个结果继续下钻[:：]\s*/i, replacement: "" },
    { pattern: /^请按最近\s*\d+\s*天每天趋势展示[:：]\s*/i, replacement: "" },
    { pattern: /^基于[「"](.+?)[」"]的结果，按主要维度继续下钻分析\s*$/i, replacement: "$1" }
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of prefixes) {
      const next = normalized.replace(prefix.pattern, prefix.replacement).trim();
      if (next !== normalized) {
        normalized = next;
        changed = true;
      }
    }
  }
  return normalized;
}

function buildTrendQuestion(question: string) {
  const base = normalizeBusinessQuestion(question);
  return `请按最近30天每天趋势展示：${base}`;
}

function isDailyTrendQuestion(question: string) {
  const base = normalizeBusinessQuestion(question);
  return /(?:最近|近)\s*\d+\s*天/.test(base) && /每天|每日|按天|日趋势|趋势/.test(base);
}

function buildDrillQuestion(question: string) {
  const base = normalizeBusinessQuestion(question);
  return `基于「${base}」的结果，按主要维度继续下钻分析`;
}

function buildFollowUpActions(response: QueryResponse) {
  const actions: Array<{ label: string; kind: "explain" | "trend" | "query"; question: string }> = [
    { label: "解释口径", kind: "explain", question: "" }
  ];

  if (isDailyTrendQuestion(response.question)) {
    const dimension = pickBreakdownDimension(response);
    if (dimension) {
      actions.push({
        label: `按${dimension.label}拆分`,
        kind: "query",
        question: buildDimensionBreakdownQuestion(response.question, dimension)
      });
    } else {
      actions.push({
        label: "找异常日期",
        kind: "query",
        question: `基于「${normalizeBusinessQuestion(response.question)}」的趋势结果，找出波动最大的日期并解释可能原因`
      });
    }
  } else {
    actions.push({ label: "看趋势", kind: "trend", question: "" });
  }

  actions.push({ label: "继续下钻", kind: "query", question: buildDrillQuestion(response.question) });
  return actions;
}

function pickBreakdownDimension(response: QueryResponse) {
  const sqlColumns = new Set(
    response.sql
      .match(/`([^`]+)`/g)
      ?.map((item) => item.replace(/`/g, "").toLowerCase()) ?? []
  );
  const usedTables = new Set(
    [...response.sql.matchAll(/\b(?:FROM|JOIN)\s+`?([\w]+)`?\.`?([\w]+)`?/gi)].map((match) => `${match[1]}.${match[2]}`)
  );
  const candidates = response.context.tables
    .filter((table) => usedTables.size === 0 || usedTables.has(`${table.schema_name}.${table.table_name}`))
    .flatMap((table) => table.columns.map((column) => ({ table, column, score: scoreDimensionColumn(column) })))
    .filter(({ column, score }) => score > 0 && !sqlColumns.has(column.name.toLowerCase()))
    .sort((a, b) => b.score - a.score);

  const best = candidates[0];
  if (!best) return null;
  return {
    tableName: `${best.table.schema_name}.${best.table.table_name}`,
    columnName: best.column.name,
    label: dimensionLabel(best.column)
  };
}

function scoreDimensionColumn(column: ColumnInfo) {
  const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
  if (/date|time|id$|_id|amount|count|num|rate|price|score|days|etl/.test(text)) return 0;
  const hints = [
    { pattern: /category|分类|类目|品类/, score: 100 },
    { pattern: /channel|渠道|来源/, score: 90 },
    { pattern: /brand|品牌/, score: 80 },
    { pattern: /city|province|城市|省/, score: 70 },
    { pattern: /member|level|等级|分层|segment/, score: 60 },
    { pattern: /type|类型|状态|status/, score: 40 }
  ];
  return hints.find((hint) => hint.pattern.test(text))?.score ?? 0;
}

function dimensionLabel(column: ColumnInfo) {
  const text = `${column.name} ${column.comment ?? ""}`.toLowerCase();
  if (/category|分类|类目|品类/.test(text)) return "品类";
  if (/channel|渠道|来源/.test(text)) return "渠道";
  if (/brand|品牌/.test(text)) return "品牌";
  if (/city|城市/.test(text)) return "城市";
  if (/province|省/.test(text)) return "省份";
  if (/member|level|等级/.test(text)) return "会员等级";
  if (/segment|分层/.test(text)) return "用户分层";
  if (/status|状态/.test(text)) return "状态";
  if (/type|类型/.test(text)) return "类型";
  return column.comment || column.name;
}

function buildDimensionBreakdownQuestion(
  question: string,
  dimension: { tableName: string; columnName: string; label: string }
) {
  const base = normalizeBusinessQuestion(question);
  return `基于「${base}」的趋势结果，按${dimension.label}（${dimension.tableName}.${dimension.columnName}）拆分对比`;
}

function buildBusinessDefinition(response: QueryResponse) {
  const table = response.sql.match(/\bFROM\s+`?([\w]+)`?\.`?([\w]+)`?/i);
  const metric = response.sql.match(/SUM\(`?([\w]+)`?\)\s+AS\s+`?([\w]+)`?/i);
  const dateRange = response.sql.match(/BETWEEN\s+DATE_SUB\('([^']+)',\s*INTERVAL\s+(\d+)\s+DAY\)\s+AND\s+'([^']+)'/i);
  const groupBy = response.sql.match(/GROUP BY\s+([^\n\r]+)/i);
  const lines = ["这条 SQL 的业务口径如下："];

  if (table) lines.push(`- 数据源：${table[1]}.${table[2]}。`);
  if (dateRange) {
    lines.push(`- 时间范围：${dateRange[3]} 往前 ${Number(dateRange[2]) + 1} 天，包含首尾日期。`);
  }
  if (groupBy) {
    lines.push(`- 统计粒度：按 ${groupBy[1].replace(/[`]/g, "").trim()} 分组。`);
  }
  if (metric) {
    lines.push(`- 指标口径：对 ${metric[1]} 求和，输出为 ${metric[2]}。`);
  }
  if (response.result) {
    lines.push(`- 执行结果：返回 ${response.result.row_count} 行，用时 ${response.result.elapsed_ms} ms。`);
  }
  lines.push("- 注意：这里只解释当前已生成 SQL，不会再次生成或执行新 SQL。");
  return lines.join("\n");
}

function formatCell(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return new Intl.NumberFormat().format(value);
  return String(value);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
