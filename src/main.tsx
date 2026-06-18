import React from "react";
import ReactDOM from "react-dom/client";
import {
  AlertTriangle,
  BarChart3,
  Brain,
  Check,
  ChevronDown,
  Coins,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileJson,
  Gauge,
  Search,
  Settings,
  Slash,
  LogOut,
  Loader2,
  MessageSquarePlus,
  PanelLeft,
  RefreshCw,
  SendHorizontal,
  ShieldCheck,
  Sparkles,
  Table2,
  TerminalSquare,
  ThumbsDown,
  ThumbsUp,
  X,
  UserCircle,
  Users
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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

type SemanticHints = {
  metrics?: Array<{ id: string; label?: string }>;
  dimensions?: Array<{ id: string; label?: string }>;
};

type UsageCost = {
  currency: string;
  total: number;
};

type UsageSummary = {
  calls: number;
  succeeded: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_input_tokens: number;
  reasoning_tokens: number;
  priced_calls: number;
  unpriced_calls: number;
  cost_by_currency: UsageCost[];
};

type UsageGroup = UsageSummary & {
  key: string;
};

type UsageResponse = {
  generated_at: string;
  window: {
    source: string;
    limit: number;
    observed_events: number;
  };
  summary: UsageSummary;
  by_user: UsageGroup[];
  by_model: UsageGroup[];
  by_feature: UsageGroup[];
};

type AuthUser = {
  id: string;
  email: string;
  name: string;
  status: string;
};

type AuthSession = {
  user: AuthUser;
  workspace: { id: string; name: string };
  role: string;
  role_label: string;
  permissions: string[];
  data_policy: {
    table_allow: string[];
    column_deny: string[];
    row_filters: string[];
    max_result_rows: number;
    can_download_result: boolean;
  };
};

type AuthConfig = {
  providers: string[];
  oidc?: {
    enabled: boolean;
    label: string;
    login_url: string;
  };
  roles: Record<string, { label: string; permissions: string[] }>;
  demo_users: Array<{ email: string; password_hint: string; role: string }>;
};

type AdminMembersResponse = {
  workspace?: { id: string; name: string };
  roles: Record<string, { label: string; permissions: string[] }>;
  members: Array<{
    membership_id: string;
    user_id: string;
    email: string;
    name: string;
    role: string;
    status: string;
    created_at: string;
  }>;
};

type FeedbackRecord = {
  id: string;
  created_at: string;
  user_id?: string;
  org_id?: string;
  workspace_id?: string;
  conversation_id?: string;
  message_id?: string;
  audit_id?: number | null;
  agent_run_id?: string;
  reaction: "up" | "down";
  reasons?: string[];
  comment?: string;
  question?: string;
  intent?: string;
  sql?: string;
  diagnostics?: {
    decision?: string;
    row_count?: number;
    elapsed_ms?: number;
    context_confidence?: number;
  };
};

type FeedbackAdminResponse = {
  feedback: FeedbackRecord[];
  learning_candidates?: unknown[];
  reflection_queue?: unknown[];
};

type AdminAuditReviewResponse = {
  generated_at: string;
  workspace_id: string;
  permissions: {
    can_view_trace: boolean;
    can_view_usage: boolean;
    can_manage_eval: boolean;
  };
  summary: {
    audits: number;
    runs: number;
    failures: number;
    feedback: number;
    usage_calls: number;
    usage_tokens: number;
    run_success: number;
    run_error: number;
  };
  audits: AuditItem[];
  runs: AgentRun[];
  failures: AgentRun[];
  feedback: FeedbackRecord[];
  usage: UsageSummary;
};

type ControlPlaneMutationResponse = {
  control_plane: ControlPlaneResponse;
};

type PermissionRequestPayload = {
  databases: string[];
  tables: string[];
  columns: string[];
};

type PermissionRequestItem = PermissionRequestPayload & {
  id: string;
  workspace_id?: string;
  user_id?: string;
  user_email?: string;
  subject_type?: string;
  subject_id?: string;
  status: "pending" | "approved" | "rejected";
  assignee_user_id?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  due_at?: string;
  overdue?: boolean;
  escalation_level?: string;
  reason?: string;
  question?: string;
  audit_id?: string;
  conversation_id?: string;
  message_id?: string;
  created_at?: string;
  updated_at?: string;
  reviewer?: string;
  review_comment?: string;
  reviewed_at?: string | null;
  grant_ids?: string[];
};

type ControlPlaneResponse = {
  generated_at: string;
  provider: string;
  workspace_id: string;
  counts: {
    data_sources: number;
    db_principals: number;
    permission_grants: number;
    permission_requests?: number;
    permission_templates?: number;
    groups?: number;
    group_members?: number;
  };
  data_sources: Array<{
    id?: string;
    name?: string;
    type?: string;
    host?: string;
    port?: number;
    database_name?: string;
    status?: string;
  }>;
  groups: Array<{
    id?: string;
    name?: string;
    description?: string;
    status?: string;
    member_count?: number;
  }>;
  group_members: Array<{
    id?: string;
    group_id?: string;
    user_id?: string;
  }>;
  db_principals: Array<{
    id?: string;
    data_source_id?: string;
    user_id?: string;
    group_id?: string;
    db_username?: string;
    status?: string;
    has_password?: boolean;
  }>;
  permission_grants: Array<{
    id?: string;
    subject_type?: string;
    subject_id?: string;
    data_source_id?: string;
    database_name?: string;
    table_name?: string;
    column_name?: string;
    action?: string;
    effect?: string;
    status?: string;
  }>;
  permission_requests?: PermissionRequestItem[];
  permission_templates?: Array<{
    id?: string;
    name?: string;
    description?: string;
    data_source_id?: string;
    databases?: string[];
    tables?: string[];
    columns?: string[];
    action?: string;
    effect?: string;
    status?: string;
  }>;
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
    memories?: Array<{ id?: string; kind: string; title: string; score: number; text: string }>;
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
    semantic_hints?: SemanticHints;
    schema_validation?: {
      ok: boolean;
      reason: string;
      checked: boolean;
    };
    sql_critic?: {
      ok: boolean;
      findings: Array<{ severity: string; code: string; message: string }>;
    };
    usage?: UsageSummary;
    permission_request?: PermissionRequestPayload;
    memory?: {
      original_question: string;
      effective_question: string;
      used_conversation_memory: boolean;
      recent_messages: number;
      approved_patterns: number;
      last_data_question: string;
    };
  };
  created_at: string;
};

type AgentStep = {
  index: number;
  name: string;
  status: "completed" | "blocked" | "skipped" | "error";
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
  usage?: UsageSummary | Record<string, unknown> | null;
  cost?: Record<string, unknown> | null;
  error?: string;
  step?: AgentStep;
  original_question?: string;
  effective_question?: string;
};

type AgentRun = {
  id: string;
  langfuse_trace_id?: string | null;
  langsmith_trace_id?: string | null;
  langsmith_trace_url?: string | null;
  langsmith_project_url?: string | null;
  status: "running" | "success" | "clarify" | "blocked" | "error" | "unknown";
  phase: string;
  run_type?: string;
  decision?: string;
  question: string;
  conversation_id?: string;
  thread_id?: string;
  started_at: string;
  completed_at?: string;
  elapsed_ms: number;
  failure?: { node?: string; category?: string; message?: string } | null;
  steps: AgentStep[];
  trace_events?: AgentTraceEvent[];
  response?: QueryResponse;
};

type MessageArtifact = {
  id: string;
  artifact_type: "sql" | "result" | "chart" | "agent_run" | string;
  created_at?: string;
  conversation_id?: string;
  message_id?: string;
  user_id?: string;
  workspace_id?: string;
  sql?: string;
  result?: SqlResult | null;
  chart?: ChartSpec | Record<string, unknown> | null;
  agent_run_id?: string;
  agent_run?: AgentRun;
};

type AgentRunDetailResponse = {
  generated_at: string;
  workspace_id: string;
  run: AgentRun;
  trace_events: AgentTraceEvent[];
  conversation: Conversation | null;
  artifacts: MessageArtifact[];
  audits: AuditItem[];
  feedback: FeedbackRecord[];
  retry_history: AgentRun[];
  failure?: AgentRun["failure"];
};

type RequestHistoryMessage = {
  role: "user" | "assistant";
  content: string;
  response?: {
    intent?: QueryResponse["intent"];
    question: string;
    sql: string;
    explanation: string;
    result: {
      columns: string[];
      rows: Record<string, unknown>[];
      row_count: number;
    } | null;
    diagnostics?: {
      decision?: string;
      semantic_hints?: SemanticHints;
    };
  };
};

type MessageFeedback = {
  reaction: "up" | "down";
  reasons?: string[];
  comment?: string;
  submittedAt: string;
};

type Health = {
  api: string;
  starrocks: string;
  detail: string;
  catalog_tables: number;
};

type AgentMemoryItem = {
  id: string;
  workspace_id: string;
  namespace_type: "workspace" | "user" | "thread";
  namespace_id: string;
  user_id?: string;
  thread_id?: string;
  memory_type: "user_preference" | "business_definition" | "semantic_correction" | "task_state" | "verified_query";
  status: "candidate" | "evaluated" | "approved" | "rejected" | "deprecated";
  title: string;
  text: string;
  payload?: Record<string, unknown>;
  source?: {
    kind?: string;
    governance?: {
      auto_approved?: boolean;
      requires_review?: boolean;
      conflicts?: Array<{ id: string; title: string; text: string }>;
    };
    review?: {
      reviewer?: string;
      comment?: string;
      reviewed_at?: string;
    };
  };
  tags?: string[];
  confidence: number;
  risk_level: string;
  use_count: number;
  created_at: string;
  updated_at: string;
  approved_at?: string | null;
  last_used_at?: string | null;
  expires_at?: string | null;
};

type AgentMemoryPayload = {
  generated_at: string;
  stats: {
    agent_memory_total?: number;
    agent_memory_by_type?: Record<string, number>;
    agent_memory_by_status?: Record<string, number>;
  };
  items: AgentMemoryItem[];
};

type AuditItem = {
  id: number;
  created_at: string;
  question: string;
  sql: string;
  status: string;
  row_count: number;
  elapsed_ms: number;
  run_id?: string;
  agent_run_id?: string;
  conversation_id?: string;
};

type ChatMessage =
  | { id: string; role: "user"; content: string; createdAt: string }
  | {
      id: string;
      role: "assistant";
      content: string;
      createdAt: string;
      response?: QueryResponse;
      agentRun?: AgentRun;
      pending?: boolean;
      feedback?: MessageFeedback;
    };

type Conversation = {
  id: string;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
};

type ConversationHistoryResponse = {
  generated_at: string;
  provider: string;
  conversations: Conversation[];
};

const conversationsStorageKey = "run-sql.conversations.v1";
const activeConversationStorageKey = "run-sql.activeConversationId.v1";
const conversationScrollStorageKey = "run-sql.conversationScroll.v1";
const userIdStorageKey = "run-sql.userId.v1";
const anonymousConversationScope = "anonymous";
const defaultWelcome = "把你想问的数据问题直接发给我。我会先找相关表和字段，再生成只读 SQL，并把结果以表格或图表展示出来。";
const starters = ["各品类 GMV 排名", "最近 30 天每天订单金额趋势", "各渠道新增用户数分布", "复购率最高的用户群"];
const positiveFeedbackReasons = [
  "解决了我的问题",
  "遵循了我的指示",
  "代码/输出质量好",
  "快速高效",
  "有帮助的自主行为",
  "其他"
];
const negativeFeedbackReasons = ["不正确或不完整", "没有遵循我的指示", "偏题 / 超出范围", "丢失上下文", "速度慢或有故障", "其他"];
const feedbackReasonsByReaction: Record<MessageFeedback["reaction"], string[]> = {
  up: positiveFeedbackReasons,
  down: negativeFeedbackReasons
};
const colors = ["#2563eb", "#0891b2", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0f766e", "#9333ea"];
const chartPalette = {
  blue: "#2563eb",
  blueDark: "#1d4ed8",
  cyan: "#0891b2",
  green: "#16a34a",
  amber: "#d97706",
  red: "#dc2626",
  violet: "#7c3aed",
  axis: "#64748b",
  grid: "#e8edf5",
  surface: "#ffffff"
};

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

function scopedStorageKey(baseKey: string, scope = anonymousConversationScope) {
  const normalized = String(scope || anonymousConversationScope).replace(/[^a-zA-Z0-9_.:-]/g, "_");
  return `${baseKey}.${normalized}`;
}

function conversationStorageScope(session: AuthSession | null) {
  if (!session) return anonymousConversationScope;
  return `${session.workspace.id}:${session.user.id}`;
}

function loadConversations(scope = anonymousConversationScope): Conversation[] {
  if (typeof localStorage === "undefined") return [createConversation()];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(conversationsStorageKey, scope)) ?? "[]");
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

function loadActiveConversationId(scope = anonymousConversationScope) {
  if (typeof localStorage === "undefined") return "";
  return localStorage.getItem(scopedStorageKey(activeConversationStorageKey, scope)) ?? "";
}

type ConversationScrollState = {
  top: number;
  max: number;
  ratio: number;
  atBottom: boolean;
  updatedAt: string;
};

function loadConversationScrollStates(scope = anonymousConversationScope): Record<string, ConversationScrollState> {
  if (typeof localStorage === "undefined") return {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(conversationScrollStorageKey, scope)) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const states: Record<string, ConversationScrollState> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const item = value as Partial<ConversationScrollState>;
      const top = Number(item.top ?? 0);
      const max = Number(item.max ?? 0);
      const ratio = Number(item.ratio ?? 0);
      states[id] = {
        top: Number.isFinite(top) ? Math.max(0, top) : 0,
        max: Number.isFinite(max) ? Math.max(0, max) : 0,
        ratio: Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0,
        atBottom: Boolean(item.atBottom),
        updatedAt: item.updatedAt ? String(item.updatedAt) : new Date().toISOString()
      };
    }
    return states;
  } catch {
    return {};
  }
}

function persistConversationScrollStates(states: Record<string, ConversationScrollState>, scope = anonymousConversationScope) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(scopedStorageKey(conversationScrollStorageKey, scope), JSON.stringify(states));
}

function loadLocalUserId() {
  if (typeof localStorage === "undefined") return "anonymous";
  const existing = localStorage.getItem(userIdStorageKey);
  if (existing) return existing;
  const next = `local_${makeId().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`;
  localStorage.setItem(userIdStorageKey, next);
  return next;
}

function persistConversations(conversations: Conversation[], scope = anonymousConversationScope) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(scopedStorageKey(conversationsStorageKey, scope), JSON.stringify(conversations.slice(0, 30)));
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

function buildRequestHistory(conversation: Conversation | undefined): RequestHistoryMessage[] {
  if (!conversation) return [];
  return conversation.messages
    .filter((message) => !("pending" in message && message.pending))
    .slice(-10)
    .map((message) => {
      if (message.role === "user") {
        return {
          role: "user" as const,
          content: message.content.slice(0, 2000)
        };
      }
      return {
        role: "assistant" as const,
        content: message.content.slice(0, 2000),
        ...(message.response ? { response: compactResponseForMemory(message.response) } : {})
      };
    });
}

function compactResponseForMemory(response: QueryResponse): RequestHistoryMessage["response"] {
  return {
    intent: response.intent,
    question: response.question,
    sql: response.sql,
    explanation: response.explanation,
    result: response.result
      ? {
          columns: response.result.columns.slice(0, 24),
          rows: response.result.rows.slice(0, 3),
          row_count: response.result.row_count
        }
      : null,
    diagnostics: {
      decision: response.diagnostics?.decision,
      semantic_hints: response.diagnostics?.semantic_hints
    }
  };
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

async function readAgentRunStream(
  body: {
    question: string;
    execute: boolean;
    user_id: string;
    conversation_id: string;
    conversation_history: RequestHistoryMessage[];
  },
  onStep: (step: AgentStep) => void,
  onAnswerDelta: (delta: string, text: string) => void
) {
  const res = await fetch("/api/agent/query/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(await res.text());
  if (!res.body) {
    const run = (await res.json()) as AgentRun;
    run.steps.forEach(onStep);
    return run;
  }

  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  let buffer = "";
  let finalRun: AgentRun | null = null;
  let answerText = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const event = parseSseEvent(part);
      if (event.name === "step_completed") onStep(event.data as AgentStep);
      if (event.name === "text_delta" || event.name === "answer_delta") {
        const delta = String(event.data?.delta ?? "");
        answerText = String(event.data?.text ?? `${answerText}${delta}`);
        onAnswerDelta(delta, answerText);
      }
      if (event.name === "result") finalRun = event.data as AgentRun;
    }
  }

  if (!finalRun) throw new Error("Agent run did not return a final result.");
  return finalRun;
}

function parseSseEvent(chunk: string) {
  const lines = chunk.split("\n");
  const name = lines.find((line) => line.startsWith("event:"))?.slice("event:".length).trim() ?? "message";
  const dataText = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart())
    .join("\n");
  return { name, data: dataText ? JSON.parse(dataText) : null };
}

function hasUiPermission(session: AuthSession | null, permission: string) {
  return Boolean(session?.permissions.includes(permission));
}

function userFacingError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "后端服务连接失败。请确认 API 服务正在运行后重试。";
  }
  return message || "查询失败";
}

type FetchOptions = Parameters<typeof fetch>[1];

async function fetchJson<T>(url: string, options: FetchOptions = {}) {
  const response = await fetch(url, { ...options, credentials: "include" });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as T;
}

async function fetchJsonOrNull<T>(url: string, options: FetchOptions = {}) {
  try {
    return await fetchJson<T>(url, options);
  } catch {
    return null;
  }
}

function isAdminMemoryPath() {
  return typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/admin/memory";
}

function adminRunIdFromPath() {
  if (typeof window === "undefined") return "";
  const match = window.location.pathname.replace(/\/+$/, "").match(/^\/admin\/runs\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : "";
}

function App() {
  const [session, setSession] = React.useState<AuthSession | null>(null);
  const [authConfig, setAuthConfig] = React.useState<AuthConfig | null>(null);
  const [isAuthLoading, setIsAuthLoading] = React.useState(true);
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [health, setHealth] = React.useState<Health | null>(null);
  const [audits, setAudits] = React.useState<AuditItem[]>([]);
  const [usage, setUsage] = React.useState<UsageResponse | null>(null);
  const [adminMembers, setAdminMembers] = React.useState<AdminMembersResponse | null>(null);
  const [adminFeedback, setAdminFeedback] = React.useState<FeedbackAdminResponse | null>(null);
  const [adminControlPlane, setAdminControlPlane] = React.useState<ControlPlaneResponse | null>(null);
  const [adminAuditReview, setAdminAuditReview] = React.useState<AdminAuditReviewResponse | null>(null);
  const [localUserId] = React.useState(loadLocalUserId);
  const [conversationScope, setConversationScope] = React.useState(anonymousConversationScope);
  const [conversations, setConversations] = React.useState<Conversation[]>(() => loadConversations(anonymousConversationScope));
  const [currentConversationId, setCurrentConversationId] = React.useState(() => loadActiveConversationId(anonymousConversationScope));
  const [isRunning, setIsRunning] = React.useState(false);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const messageStackRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = React.useRef(false);
  const conversationScopeRef = React.useRef(anonymousConversationScope);
  const scrollStatesRef = React.useRef<Record<string, ConversationScrollState>>(loadConversationScrollStates(anonymousConversationScope));
  const restoringScrollRef = React.useRef(false);
  const currentConversation =
    conversations.find((conversation) => conversation.id === currentConversationId) ?? conversations[0];
  const messages = React.useMemo(() => currentConversation?.messages ?? [], [currentConversation]);
  const currentUserId = session?.user.id ?? localUserId;

  const switchConversationScope = React.useCallback((nextSession: AuthSession | null) => {
    const nextScope = conversationStorageScope(nextSession);
    const nextConversations = loadConversations(nextScope);
    const nextActiveConversationId = loadActiveConversationId(nextScope);
    conversationScopeRef.current = nextScope;
    scrollStatesRef.current = loadConversationScrollStates(nextScope);
    setConversationScope(nextScope);
    setConversations(nextConversations);
    setCurrentConversationId(
      nextActiveConversationId && nextConversations.some((conversation) => conversation.id === nextActiveConversationId)
        ? nextActiveConversationId
        : nextConversations[0]?.id ?? ""
    );
  }, []);

  const saveRemoteConversation = React.useCallback(async (conversation: Conversation) => {
    const payload = await fetchJson<{ conversation: Conversation }>(`/api/conversations/${encodeURIComponent(conversation.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(conversation)
    });
    return normalizeStoredConversation(payload.conversation);
  }, []);

  const loadRemoteConversations = React.useCallback(async (nextSession: AuthSession | null) => {
    if (!nextSession) return;
    const scope = conversationStorageScope(nextSession);
    const payload = await fetchJson<ConversationHistoryResponse>("/api/conversations?limit=30");
    const remoteConversations = payload.conversations
      .map(normalizeStoredConversation)
      .filter((conversation): conversation is Conversation => Boolean(conversation))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    if (remoteConversations.length) {
      setConversations(remoteConversations);
      setCurrentConversationId(remoteConversations[0].id);
      persistConversations(remoteConversations, scope);
      return;
    }
    const localConversations = loadConversations(scope);
    for (const conversation of localConversations.filter(conversationHasUserMessages)) {
      await saveRemoteConversation(conversation).catch(() => undefined);
    }
  }, [saveRemoteConversation]);

  function updateConversationState(
    conversationId: string,
    updater: (conversation: Conversation) => Conversation,
    { persistRemote = false } = {}
  ) {
    let updatedConversation: Conversation | null = null;
    setConversations((items) => {
      const next = updateConversation(items, conversationId, updater);
      updatedConversation = next.find((conversation) => conversation.id === conversationId) ?? null;
      return next;
    });
    if (persistRemote && updatedConversation) void saveRemoteConversation(updatedConversation).catch(() => undefined);
    return updatedConversation;
  }

  const loadAuth = React.useCallback(async () => {
    setIsAuthLoading(true);
    try {
      const [config, sessionPayload] = await Promise.all([
        fetchJson<AuthConfig>("/api/auth/config"),
        fetchJson<{ authenticated: boolean; session: AuthSession | null }>("/api/auth/session")
      ]);
      const nextSession = sessionPayload.authenticated ? sessionPayload.session : null;
      setAuthConfig(config);
      setSession(nextSession);
      switchConversationScope(nextSession);
      await loadRemoteConversations(nextSession).catch(() => undefined);
    } finally {
      setIsAuthLoading(false);
    }
  }, [loadRemoteConversations, switchConversationScope]);

  const loadStatus = React.useCallback(async () => {
    const [healthPayload, auditPayload, usagePayloadResult, membersPayload, feedbackPayload, controlPlanePayload, auditReviewPayload] = await Promise.all([
      fetchJson<Health>("/api/health"),
      hasUiPermission(session, "can_view_audit") ? fetchJsonOrNull<{ items: AuditItem[] }>("/api/audits") : Promise.resolve(null),
      session ? fetchJsonOrNull<UsageResponse>("/api/usage?limit=1000") : Promise.resolve(null),
      hasUiPermission(session, "can_manage_members")
        ? fetchJsonOrNull<AdminMembersResponse>("/api/admin/members")
        : Promise.resolve(null),
      hasUiPermission(session, "can_manage_eval")
        ? fetchJsonOrNull<FeedbackAdminResponse>("/api/feedback?limit=50")
        : Promise.resolve(null),
      hasUiPermission(session, "can_manage_data_source")
        ? fetchJsonOrNull<ControlPlaneResponse>("/api/admin/control-plane")
        : Promise.resolve(null),
      hasUiPermission(session, "can_view_audit")
        ? fetchJsonOrNull<AdminAuditReviewResponse>("/api/admin/audit-review?limit=50")
        : Promise.resolve(null)
    ]);
    setHealth(healthPayload);
    setAudits(auditPayload?.items ?? []);
    setUsage(usagePayloadResult);
    setAdminMembers(membersPayload);
    setAdminFeedback(feedbackPayload);
    setAdminControlPlane(controlPlanePayload);
    setAdminAuditReview(auditReviewPayload);
  }, [session]);

  React.useEffect(() => {
    void loadAuth().catch(() => setIsAuthLoading(false));
  }, [loadAuth]);

  React.useEffect(() => {
    if (!("scrollRestoration" in window.history)) return undefined;
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => {
      window.history.scrollRestoration = previous;
    };
  }, []);

  React.useEffect(() => {
    if (session) void loadStatus().catch(() => undefined);
    else void fetchJson<Health>("/api/health").then(setHealth).catch(() => undefined);
  }, [loadStatus, session]);

  React.useEffect(() => {
    const hasCurrentConversation = conversations.some((conversation) => conversation.id === currentConversationId);
    if ((!currentConversationId || !hasCurrentConversation) && conversations.length) {
      setCurrentConversationId(conversations[0].id);
    }
  }, [conversations, currentConversationId]);

  React.useEffect(() => {
    persistConversations(conversations, conversationScope);
  }, [conversationScope, conversations]);

  React.useEffect(() => {
    if (currentConversationId && typeof localStorage !== "undefined") {
      localStorage.setItem(scopedStorageKey(activeConversationStorageKey, conversationScope), currentConversationId);
    }
  }, [conversationScope, currentConversationId]);

  const saveCurrentScrollState = React.useCallback(() => {
    const viewport = scrollRef.current;
    const conversationId = currentConversation?.id;
    if (!viewport || !conversationId || restoringScrollRef.current) return;
    const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const top = Math.min(max, Math.max(0, viewport.scrollTop));
    const state: ConversationScrollState = {
      top,
      max,
      ratio: max > 0 ? top / max : 1,
      atBottom: max - top < 80,
      updatedAt: new Date().toISOString()
    };
    scrollStatesRef.current = { ...scrollStatesRef.current, [conversationId]: state };
    persistConversationScrollStates(scrollStatesRef.current, conversationScopeRef.current);
  }, [currentConversation?.id]);

  function markConversationAtBottom(conversationId: string) {
    scrollStatesRef.current = {
      ...scrollStatesRef.current,
      [conversationId]: {
        top: Number.MAX_SAFE_INTEGER,
        max: Number.MAX_SAFE_INTEGER,
        ratio: 1,
        atBottom: true,
        updatedAt: new Date().toISOString()
      }
    };
    persistConversationScrollStates(scrollStatesRef.current, conversationScopeRef.current);
  }

  React.useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const messageStack = messageStackRef.current;
    const conversationId = currentConversation?.id;
    if (!viewport || !conversationId) return undefined;
    restoringScrollRef.current = true;

    const restoreScroll = () => {
      const saved = scrollStatesRef.current[conversationId];
      const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (!saved || saved.atBottom) {
        viewport.scrollTop = viewport.scrollHeight;
      } else {
        viewport.scrollTop = Math.min(max, Math.max(0, Math.round(saved.top)));
      }
    };

    restoreScroll();
    const frames = [
      requestAnimationFrame(restoreScroll),
      requestAnimationFrame(() => requestAnimationFrame(restoreScroll))
    ];
    const timers = [80, 180, 420, 900].map((delay) => window.setTimeout(restoreScroll, delay));
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && messageStack) {
      observer = new ResizeObserver(restoreScroll);
      observer.observe(messageStack);
    }
    const releaseTimer = window.setTimeout(() => {
      restoringScrollRef.current = false;
      observer?.disconnect();
      observer = null;
    }, 960);
    return () => {
      frames.forEach(cancelAnimationFrame);
      timers.forEach(window.clearTimeout);
      window.clearTimeout(releaseTimer);
      observer?.disconnect();
      restoringScrollRef.current = false;
      saveCurrentScrollState();
    };
  }, [session?.user.id, currentConversation?.id, messages.length, saveCurrentScrollState]);

  React.useEffect(() => {
    const saveBeforeLeaving = () => saveCurrentScrollState();
    window.addEventListener("pagehide", saveBeforeLeaving);
    window.addEventListener("beforeunload", saveBeforeLeaving);
    return () => {
      window.removeEventListener("pagehide", saveBeforeLeaving);
      window.removeEventListener("beforeunload", saveBeforeLeaving);
      saveCurrentScrollState();
    };
  }, [saveCurrentScrollState]);

  async function login(email: string, password: string) {
    const payload = await fetchJson<{ authenticated: boolean; session: AuthSession }>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    setSession(payload.session);
    switchConversationScope(payload.session);
    await loadRemoteConversations(payload.session).catch(() => undefined);
  }

  async function logout() {
    await fetchJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }).catch(() => ({ ok: true }));
    setSession(null);
    setUsage(null);
    setAudits([]);
    setAdminMembers(null);
    setAdminControlPlane(null);
    setAdminAuditReview(null);
    switchConversationScope(null);
  }

  if (isAuthLoading) {
    return <LoadingScreen />;
  }

  if (!session) {
    return <LoginPage config={authConfig} health={health} onLogin={login} />;
  }

  if (isAdminMemoryPath()) {
    return <MemoryAdminPage session={session} onLogout={() => void logout()} />;
  }

  const adminRunId = adminRunIdFromPath();
  if (adminRunId) {
    return <RunDetailPage session={session} runId={adminRunId} onLogout={() => void logout()} />;
  }

  async function submitQuestion(nextQuestion = input.trim()) {
    const question = nextQuestion.trim();
    if (!question || isRunning) return;
    const activeConversationId = currentConversation?.id;
    if (!activeConversationId) return;
    markConversationAtBottom(activeConversationId);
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
    updateConversationState(activeConversationId, (conversation) => ({
        ...conversation,
        title: conversationHasUserMessages(conversation) ? conversation.title : buildConversationTitle(question),
        updatedAt: new Date().toISOString(),
        messages: [...conversation.messages, userMessage, pendingMessage]
      }));
    try {
      const run = await readAgentRunStream(
        {
          question,
          execute: true,
          user_id: currentUserId,
          conversation_id: activeConversationId,
          conversation_history: buildRequestHistory(currentConversation)
        },
        () => undefined,
        (_delta, text) => {
          updateConversationState(activeConversationId, (conversation) => ({
              ...conversation,
              updatedAt: new Date().toISOString(),
              messages: conversation.messages.map((message) =>
                message.id === pendingId && message.role === "assistant"
                  ? {
                      ...message,
                      content: text
                    }
                  : message
              )
            }));
        }
      );
      const payload = run.response;
      if (!payload) throw new Error("Agent run did not return a response");
      updateConversationState(
        activeConversationId,
        (conversation) => ({
          ...conversation,
          updatedAt: new Date().toISOString(),
          messages: conversation.messages.map((message) =>
            message.id === pendingId
              ? {
                  id: pendingId,
                  role: "assistant",
                  content: buildAnswerText(payload),
                  createdAt: new Date().toISOString(),
                  response: payload,
                  agentRun: run
                }
              : message
          )
        }),
        { persistRemote: true }
      );
      await loadStatus();
    } catch (error) {
      const errorMessage = userFacingError(error);
      updateConversationState(
        activeConversationId,
        (conversation) => ({
          ...conversation,
          updatedAt: new Date().toISOString(),
          messages: conversation.messages.map((message) =>
            message.id === pendingId
              ? {
                  id: pendingId,
                  role: "assistant",
                  content: errorMessage,
                  createdAt: new Date().toISOString(),
                  response: undefined
                }
              : message
          )
        }),
        { persistRemote: true }
      );
    } finally {
      setIsRunning(false);
      inputRef.current?.focus();
    }
  }

  async function refreshCatalog() {
    setIsRefreshing(true);
    try {
      await fetchJson<{ tables: number }>("/api/catalog/refresh", { method: "POST" });
      await loadStatus();
    } finally {
      setIsRefreshing(false);
    }
  }

  function startNewChat() {
    const conversation = createConversation("新会话", "新的数据对话已开始。问一个业务问题，我会给出 SQL、结果和可视化。");
    markConversationAtBottom(conversation.id);
    setConversations((items) => [conversation, ...items]);
    setCurrentConversationId(conversation.id);
    void saveRemoteConversation(conversation).catch(() => undefined);
    setInput("");
    inputRef.current?.focus();
  }

  async function submitMessageFeedback(message: ChatMessage, reaction: "up" | "down", reasons: string[] = [], comment = "") {
    if (message.role !== "assistant" || !message.response || !currentConversation?.id) return;
    const feedback: MessageFeedback = {
      reaction,
      reasons,
      comment,
      submittedAt: new Date().toISOString()
    };
    const conversationId = currentConversation.id;
    updateConversationState(
      conversationId,
      (conversation) => ({
        ...conversation,
        updatedAt: new Date().toISOString(),
        messages: conversation.messages.map((item) =>
          item.id === message.id && item.role === "assistant" ? { ...item, feedback } : item
        )
      }),
      { persistRemote: true }
    );
    const recorded = await fetchJson<{ ok: boolean; feedback?: FeedbackRecord }>("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: conversationId,
        message_id: message.id,
        audit_id: message.response.audit_id,
        agent_run_id: message.agentRun?.id,
        reaction,
        reasons,
        comment,
        question: message.response.question,
        response: message.response
      })
    });
    if (recorded.feedback && hasUiPermission(session, "can_manage_eval")) {
      setAdminFeedback((current) => ({
        feedback: [
          recorded.feedback!,
          ...(current?.feedback ?? []).filter(
            (item) => item.id !== recorded.feedback!.id && item.message_id !== recorded.feedback!.message_id
          )
        ].slice(0, 50),
        learning_candidates: current?.learning_candidates ?? [],
        reflection_queue: current?.reflection_queue ?? []
      }));
    }
  }

  async function cancelMessageFeedback(message: ChatMessage) {
    if (message.role !== "assistant" || !currentConversation?.id) return;
    const conversationId = currentConversation.id;
    updateConversationState(
      conversationId,
      (conversation) => ({
        ...conversation,
        updatedAt: new Date().toISOString(),
        messages: conversation.messages.map((item) =>
          item.id === message.id && item.role === "assistant" ? { ...item, feedback: undefined } : item
        )
      }),
      { persistRemote: true }
    );
    setAdminFeedback((current) =>
      current
        ? {
            ...current,
            feedback: current.feedback.filter((item) => item.message_id !== message.id)
          }
        : current
    );
    await fetchJson<{ ok: boolean; removed: number }>("/api/feedback", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: conversationId,
        message_id: message.id
      })
    });
  }

  return (
    <main className={`chat-shell ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
      <aside className="app-sidebar" aria-label="Conversation sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark">
            <TerminalSquare size={18} />
          </div>
          <div>
            <strong>Run SQL</strong>
            <span>{session.workspace.name}</span>
          </div>
        </div>

        <div className="sidebar-top">
          <button className="icon-button" onClick={() => setSidebarOpen(false)} title="收起侧边栏">
            <PanelLeft size={18} />
          </button>
          <button className="new-chat" onClick={startNewChat}>
            <MessageSquarePlus size={16} />
            新会话
          </button>
        </div>

        <div className="sidebar-nav-grid">
          <button className="sidebar-nav-item active" type="button">
            <Brain size={17} />
            数据问答
          </button>
          <button className="sidebar-nav-item" type="button">
            <Search size={17} />
            搜索会话
          </button>
        </div>

        <div className="sidebar-context">
          <div>
            <span>执行身份</span>
            <strong>{session.user.email}</strong>
          </div>
          <div>
            <span>角色</span>
            <strong>{session.role_label}</strong>
          </div>
        </div>

        <div className="conversation-section-title">
          <span>最近</span>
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

        <UserPanel session={session} onOpenSettings={() => setSettingsOpen(true)} />
      </aside>

      <section className="workbench">
        <section className="chat-main">
          <header className="chat-header">
            {!sidebarOpen && (
              <button className="icon-button" onClick={() => setSidebarOpen(true)} title="展开侧边栏">
                <PanelLeft size={18} />
              </button>
            )}
            <div className="chat-title-block">
              <span>Data Agent</span>
              <h1>Run SQL</h1>
              <p>自然语言查询、只读 SQL、按用户身份执行。</p>
            </div>
            <div className="header-status">
              <div>
                <span>DB</span>
                <strong className={health?.starrocks === "ok" ? "good" : "needs-attention"}>{health?.starrocks ?? "checking"}</strong>
              </div>
              <div>
                <span>Catalog</span>
                <strong>{health?.catalog_tables ?? 0}</strong>
              </div>
              <div className="guard-pill">
                <ShieldCheck size={15} />
                只读
              </div>
            </div>
            <button className="icon-button mobile-settings-button" onClick={() => setSettingsOpen(true)} title="设置">
              <Settings size={18} />
            </button>
          </header>

          <div
            className="message-scroll"
            ref={scrollRef}
            onScroll={saveCurrentScrollState}
          >
            <div className="message-stack" ref={messageStackRef}>
              {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                onFollowUp={(question) => void submitQuestion(question)}
                onFeedback={(targetMessage, reaction, reasons, comment) =>
                  void submitMessageFeedback(targetMessage, reaction, reasons, comment)
                }
                onCancelFeedback={(targetMessage) => void cancelMessageFeedback(targetMessage)}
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
                placeholder="问一个数据问题..."
                onChange={(event) => setInput(event.target.value)}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                }}
                onKeyDown={(event) => {
                  const nativeEvent = event.nativeEvent as KeyboardEvent & { isComposing?: boolean };
                  if (event.key === "Enter" && !event.shiftKey && !nativeEvent.isComposing && !isComposingRef.current) {
                    event.preventDefault();
                    void submitQuestion();
                  }
                }}
              />
              <button className="send-button" onClick={() => void submitQuestion()} disabled={isRunning || input.trim().length < 2}>
                {isRunning ? <Loader2 className="spin" size={18} /> : <SendHorizontal size={18} />}
              </button>
            </div>
            <p className="composer-note">SQL 执行会继承当前登录用户的数据库权限。</p>
          </footer>
        </section>

        <ContextRail
          session={session}
          health={health}
          audits={audits}
          isRefreshing={isRefreshing}
          onOpenSettings={() => setSettingsOpen(true)}
          onRefreshCatalog={refreshCatalog}
        />
      </section>

      {settingsOpen && (
        <SettingsDrawer
          session={session}
          health={health}
          audits={audits}
          usage={usage}
          currentUserId={currentUserId}
          adminMembers={adminMembers}
          adminFeedback={adminFeedback}
          adminControlPlane={adminControlPlane}
          adminAuditReview={adminAuditReview}
          isRefreshing={isRefreshing}
          onClose={() => setSettingsOpen(false)}
          onLogout={() => void logout()}
          onRefreshCatalog={refreshCatalog}
          onRoleChange={async (membershipId, role) => {
            await fetchJson(`/api/admin/members/${membershipId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ role })
            });
            await loadStatus();
          }}
          onControlPlaneChange={setAdminControlPlane}
        />
      )}
    </main>
  );
}

function ContextRail({
  session,
  health,
  audits,
  isRefreshing,
  onOpenSettings,
  onRefreshCatalog
}: {
  session: AuthSession;
  health: Health | null;
  audits: AuditItem[];
  isRefreshing: boolean;
  onOpenSettings: () => void;
  onRefreshCatalog: () => Promise<void>;
}) {
  return (
    <aside className="context-rail" aria-label="运行上下文">
      <section className="rail-section rail-identity">
        <div className="rail-heading">
          <ShieldCheck size={16} />
          <span>执行身份</span>
        </div>
        <strong>{session.user.email}</strong>
        <span>{session.role_label}</span>
      </section>

      <section className="rail-section">
        <div className="rail-heading">
          <Gauge size={16} />
          <span>系统状态</span>
        </div>
        <StatusLine label="API" value={health?.api ?? "checking"} ok={health?.api === "ok"} />
        <StatusLine label="DB" value={health?.starrocks ?? "checking"} ok={health?.starrocks === "ok"} />
        <StatusLine label="Catalog" value={`${health?.catalog_tables ?? 0} tables`} ok={(health?.catalog_tables ?? 0) > 0} />
        <StatusLine label="Last run" value={audits[0]?.status ?? "idle"} ok={isHealthyAuditStatus(audits[0]?.status)} />
      </section>

      <section className="rail-section">
        <div className="rail-heading">
          <Database size={16} />
          <span>权限边界</span>
        </div>
        <div className="rail-checklist">
          <span>{session.permissions.includes("can_execute_sql") ? "SQL 执行" : "禁止执行"}</span>
          <span>{session.permissions.includes("can_view_trace") ? "Trace 可见" : "Trace 隐藏"}</span>
          <span>用户记忆隔离</span>
        </div>
      </section>

      <div className="rail-actions">
        {hasUiPermission(session, "can_manage_data_source") && (
          <button className="refresh-button" onClick={() => void onRefreshCatalog()} disabled={isRefreshing}>
            {isRefreshing ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
            刷新 Schema
          </button>
        )}
        <button className="settings-button" onClick={onOpenSettings}>
          <Settings size={15} />
          设置
        </button>
      </div>
    </aside>
  );
}

function LoadingScreen() {
  return (
    <main className="auth-shell">
      <section className="auth-card loading-card">
        <Loader2 className="spin" size={20} />
        <span>正在进入 Run SQL...</span>
      </section>
    </main>
  );
}

function LoginPage({
  config,
  health,
  onLogin
}: {
  config: AuthConfig | null;
  health: Health | null;
  onLogin: (email: string, password: string) => Promise<void>;
}) {
  const firstDemo = config?.demo_users[0];
  const [email, setEmail] = React.useState(firstDemo?.email ?? "");
  const [password, setPassword] = React.useState(firstDemo?.password_hint === "env" ? "" : firstDemo?.password_hint ?? "");
  const [error, setError] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const oidcEnabled = Boolean(config?.oidc?.enabled && config.oidc.login_url);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get("auth_error");
    if (authError) setError(authError);
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setIsSubmitting(true);
    try {
      await onLogin(email, password);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message.replace(/^\{"detail":"?|"?\}$/g, "") : "登录失败");
    } finally {
      setIsSubmitting(false);
    }
  }

  function fillDemo(user: { email: string; password_hint: string }) {
    setEmail(user.email);
    setPassword(user.password_hint === "env" ? "" : user.password_hint);
    setError("");
  }

  function startSsoLogin() {
    if (!config?.oidc?.login_url) return;
    const returnTo = `${window.location.pathname}${window.location.search}`.replace(/\?auth_error=[^&]*/, "");
    window.location.href = `${config.oidc.login_url}?return_to=${encodeURIComponent(returnTo || "/")}`;
  }

  return (
    <main className="auth-shell">
      <section className="auth-intro">
        <div className="auth-logo">
          <Sparkles size={22} />
        </div>
        <h1>Run SQL</h1>
        <p>企业数据智能体工作台。登录后系统会按用户、角色和数据权限记录查询、成本、反馈和 trace。</p>
        <div className="auth-status">
          <StatusLine label="API" value={health?.api ?? "checking"} ok={health?.api === "ok"} />
          <StatusLine label="DB" value={health?.starrocks ?? "checking"} ok={health?.starrocks === "ok"} />
          <StatusLine label="Catalog" value={`${health?.catalog_tables ?? 0} tables`} ok={(health?.catalog_tables ?? 0) > 0} />
        </div>
      </section>

      <section className="auth-card">
        <div className="auth-card-head">
          <h2>登录</h2>
          <span>Workspace Access</span>
        </div>
        {oidcEnabled && (
          <button className="auth-sso-button" type="button" onClick={startSsoLogin}>
            <ShieldCheck size={16} />
            使用{config?.oidc?.label || "企业 SSO"}登录
          </button>
        )}
        <form className="auth-form" onSubmit={(event) => void submit(event)}>
          <label>
            工作邮箱
            <input value={email} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label>
            密码
            <input
              value={password}
              type="password"
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {error && <div className="auth-error">{error}</div>}
          <button className="auth-submit" disabled={isSubmitting || !email || !password}>
            {isSubmitting ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
            登录工作台
          </button>
        </form>
        {config?.demo_users?.length ? (
          <div className="demo-users">
            <span>本地开发账号</span>
            {config.demo_users.map((user) => (
              <button key={user.email} onClick={() => fillDemo(user)}>
                <strong>{user.role}</strong>
                <em>{user.email}</em>
              </button>
            ))}
          </div>
        ) : null}
      </section>
    </main>
  );
}

function UserPanel({ session, onOpenSettings }: { session: AuthSession; onOpenSettings: () => void }) {
  return (
    <div className="user-panel sidebar-user-panel">
      <div className="user-identity">
        <UserCircle size={18} />
        <div>
          <strong>{session.user.name || session.user.email}</strong>
          <span>{session.role_label}</span>
        </div>
      </div>
      <button className="icon-button" onClick={onOpenSettings} title="设置">
        <Settings size={17} />
      </button>
    </div>
  );
}

function SettingsDrawer({
  session,
  health,
  audits,
  usage,
  currentUserId,
  adminMembers,
  adminFeedback,
  adminControlPlane,
  adminAuditReview,
  isRefreshing,
  onClose,
  onLogout,
  onRefreshCatalog,
  onRoleChange,
  onControlPlaneChange
}: {
  session: AuthSession;
  health: Health | null;
  audits: AuditItem[];
  usage: UsageResponse | null;
  currentUserId: string;
  adminMembers: AdminMembersResponse | null;
  adminFeedback: FeedbackAdminResponse | null;
  adminControlPlane: ControlPlaneResponse | null;
  adminAuditReview: AdminAuditReviewResponse | null;
  isRefreshing: boolean;
  onClose: () => void;
  onLogout: () => void;
  onRefreshCatalog: () => Promise<void>;
  onRoleChange: (membershipId: string, role: string) => Promise<void>;
  onControlPlaneChange: (payload: ControlPlaneResponse) => void;
}) {
  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="设置">
      <section className="settings-drawer">
        <header className="settings-header">
          <div>
            <h2>设置</h2>
            <p>{session.workspace.name}</p>
          </div>
          <button className="icon-button" onClick={onClose} title="关闭设置">
            <X size={18} />
          </button>
        </header>

        <div className="settings-body">
          <section className="settings-section">
            <div className="settings-section-title">
              <UserCircle size={17} />
              <span>账号</span>
            </div>
            <div className="settings-account">
              <div>
                <strong>{session.user.name || session.user.email}</strong>
                <span>{session.user.email}</span>
              </div>
              <div className="role-chip">
                <ShieldCheck size={14} />
                {session.role_label}
              </div>
            </div>
            <div className="permission-row">
              <span>{session.permissions.includes("can_execute_sql") ? "可执行 SQL" : "不可执行 SQL"}</span>
              <span>{session.permissions.includes("can_view_trace") ? "可看 Trace" : "普通用户"}</span>
            </div>
            <button className="logout-button" onClick={onLogout}>
              <LogOut size={15} />
              退出登录
            </button>
          </section>

          <section className="settings-section">
            <div className="settings-section-title">
              <Database size={17} />
              <span>数据源</span>
            </div>
            <StatusLine label="API" value={health?.api ?? "checking"} ok={health?.api === "ok"} />
            <StatusLine label="DB" value={health?.starrocks ?? "checking"} ok={health?.starrocks === "ok"} />
            <StatusLine label="Catalog" value={`${health?.catalog_tables ?? 0} tables`} ok={(health?.catalog_tables ?? 0) > 0} />
            <StatusLine label="Last run" value={audits[0]?.status ?? "idle"} ok={isHealthyAuditStatus(audits[0]?.status)} />
            {hasUiPermission(session, "can_manage_data_source") && (
              <button className="refresh-button" onClick={() => void onRefreshCatalog()} disabled={isRefreshing}>
                {isRefreshing ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
                刷新 Schema
              </button>
            )}
          </section>

          <section className="settings-section">
            <UsagePanel usage={usage} currentUserId={currentUserId} />
          </section>

          {hasUiPermission(session, "can_view_audit") && adminAuditReview && (
            <AuditReviewPanel data={adminAuditReview} canRetry={hasUiPermission(session, "can_execute_sql")} />
          )}

          {hasUiPermission(session, "can_manage_members") && adminMembers && (
            <AdminMembersPanel data={adminMembers} currentUserId={session.user.id} onRoleChange={onRoleChange} />
          )}

          {hasUiPermission(session, "can_manage_data_source") && adminControlPlane && (
            <ControlPlanePanel
              data={adminControlPlane}
              members={adminMembers?.members ?? []}
              canManagePrincipals={hasUiPermission(session, "can_manage_db_principals")}
              canManageGrants={hasUiPermission(session, "can_manage_permission_grants")}
              onChange={onControlPlaneChange}
            />
          )}

          {hasUiPermission(session, "can_manage_eval") && adminFeedback && <FeedbackAdminPanel data={adminFeedback} />}
        </div>
      </section>
    </div>
  );
}

function MemoryAdminPage({ session, onLogout }: { session: AuthSession; onLogout: () => void }) {
  const canManageMemory = hasUiPermission(session, "can_manage_eval");
  return (
    <main className="admin-shell">
      <header className="admin-header">
        <div>
          <span>Run SQL Admin</span>
          <h1>记忆治理后台</h1>
          <p>审批候选记忆，防止错误上下文进入生产 Agent。</p>
        </div>
        <nav>
          <a href="/">返回主应用</a>
          <button onClick={onLogout}>
            <LogOut size={15} />
            退出登录
          </button>
        </nav>
      </header>

      <section className="admin-identity-bar">
        <div>
          <strong>{session.workspace.name}</strong>
          <span>{session.user.email}</span>
        </div>
        <div className="role-chip">
          <ShieldCheck size={14} />
          {session.role_label}
        </div>
      </section>

      {canManageMemory ? (
        <MemoryReviewPanel />
      ) : (
        <section className="admin-denied">
          <ShieldCheck size={22} />
          <h2>没有记忆治理权限</h2>
          <p>请使用 Owner、Admin 或具备 `can_manage_eval` 权限的开发账号访问这个后台页面。</p>
        </section>
      )}
    </main>
  );
}

function RunDetailPage({ session, runId, onLogout }: { session: AuthSession; runId: string; onLogout: () => void }) {
  const canViewTrace = hasUiPermission(session, "can_view_trace");
  return (
    <main className="admin-shell run-detail-shell">
      <header className="admin-header">
        <div>
          <span>Run SQL Admin</span>
          <h1>Agent Run 回放</h1>
          <p>查看单次运行的 step 时间线、trace events、SQL/result artifacts、失败节点、重试记录和导出。</p>
        </div>
        <nav>
          <a href="/">返回主应用</a>
          <button onClick={onLogout}>
            <LogOut size={15} />
            退出登录
          </button>
        </nav>
      </header>

      <section className="admin-identity-bar">
        <div>
          <strong>{session.workspace.name}</strong>
          <span>
            {session.user.email} · {runId}
          </span>
        </div>
        <div className="role-chip">
          <ShieldCheck size={14} />
          {session.role_label}
        </div>
      </section>

      {canViewTrace ? (
        <RunDetailPanel runId={runId} canRetry={hasUiPermission(session, "can_execute_sql")} />
      ) : (
        <section className="admin-denied">
          <ShieldCheck size={22} />
          <h2>没有运行回放权限</h2>
          <p>请使用 Owner、Admin、Developer 或具备 `can_view_trace` 权限的账号访问这个页面。</p>
        </section>
      )}
    </main>
  );
}

function RunDetailPanel({ runId, canRetry }: { runId: string; canRetry: boolean }) {
  const [payload, setPayload] = React.useState<AgentRunDetailResponse | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isExporting, setIsExporting] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const [error, setError] = React.useState("");

  const loadRun = React.useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      setPayload(await fetchJson<AgentRunDetailResponse>(`/api/admin/agent-runs/${encodeURIComponent(runId)}`));
    } catch (loadError) {
      setError(userFacingError(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [runId]);

  React.useEffect(() => {
    void loadRun();
  }, [loadRun]);

  async function exportRun() {
    setIsExporting(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/agent-runs/${encodeURIComponent(runId)}/export`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `agent-run-${runId}.json`;
      link.click();
      URL.revokeObjectURL(objectUrl);
    } catch (exportError) {
      setError(userFacingError(exportError));
    } finally {
      setIsExporting(false);
    }
  }

  async function retryRun() {
    const run = payload?.run;
    const threadId = run?.thread_id || run?.conversation_id;
    if (!run || !threadId) {
      setError("这个 run 缺少 thread_id/conversation_id，不能从 checkpoint 恢复。");
      return;
    }
    setRetrying(true);
    setNotice("");
    setError("");
    try {
      await fetchJson("/api/agent/nl2sql/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thread_id: threadId, conversation_id: run.conversation_id })
      });
      setNotice("已提交 checkpoint 重试，稍后刷新可看到新的 retry run。");
      await loadRun();
    } catch (retryError) {
      setError(userFacingError(retryError));
    } finally {
      setRetrying(false);
    }
  }

  if (isLoading && !payload) {
    return (
      <section className="run-detail-empty">
        <Loader2 className="spin" size={18} />
        正在加载 run 回放
      </section>
    );
  }

  if (!payload) {
    return (
      <section className="admin-denied">
        <AlertTriangle size={22} />
        <h2>未找到这个 run</h2>
        <p>{error || "请确认 run_id 是否正确，或 trace 是否仍在本地保留窗口内。"}</p>
      </section>
    );
  }

  const run = payload.run;
  return (
    <section className="run-detail-panel">
      <div className="run-detail-hero">
        <div>
          <RunStatusPill status={run.status} />
          <h2>{run.question || run.id}</h2>
          <div className="run-detail-meta">
            <span>{run.run_type || "query"}</span>
            <span>{run.phase || "unknown phase"}</span>
            <span>{formatDurationMs(run.elapsed_ms)}</span>
            <span>{formatAbsoluteDate(run.completed_at || run.started_at)}</span>
          </div>
        </div>
        <div className="run-detail-actions">
          {run.langsmith_trace_url ? (
            <a href={run.langsmith_trace_url} target="_blank" rel="noreferrer">
              <ExternalLink size={15} />
              LangSmith
            </a>
          ) : null}
          {canRetry && (run.status === "error" || run.failure) ? (
            <button onClick={() => void retryRun()} disabled={retrying}>
              {retrying ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
              重试
            </button>
          ) : null}
          <button onClick={() => void exportRun()} disabled={isExporting}>
            {isExporting ? <Loader2 className="spin" size={15} /> : <Download size={15} />}
            导出 JSON
          </button>
        </div>
      </div>

      {notice && <div className="settings-success">{notice}</div>}
      {error && <div className="settings-error">{error}</div>}

      {payload.failure ? <RunFailureCard failure={payload.failure} /> : null}

      <div className="run-detail-grid">
        <RunTimeline steps={run.steps ?? []} />
        <RunRetryHistory runs={payload.retry_history} />
      </div>

      <RunArtifacts artifacts={payload.artifacts} />

      <div className="run-detail-grid wide">
        <RunTraceEvents events={payload.trace_events} />
        <RunConversation conversation={payload.conversation} />
      </div>

      <RunAuditFeedback audits={payload.audits} feedback={payload.feedback} />
    </section>
  );
}

function RunStatusPill({ status }: { status: AgentRun["status"] }) {
  const bad = status === "error" || status === "blocked";
  const running = status === "running";
  return <span className={`run-status-pill ${bad ? "bad" : running ? "running" : "ok"}`}>{status || "unknown"}</span>;
}

function RunFailureCard({ failure }: { failure: NonNullable<AgentRun["failure"]> }) {
  return (
    <article className="run-failure-card">
      <div>
        <AlertTriangle size={18} />
        <strong>失败节点</strong>
      </div>
      <p>{failure.message || "运行失败，但没有记录详细错误信息。"}</p>
      <div className="run-detail-meta">
        {failure.node ? <span>node: {failure.node}</span> : null}
        {failure.category ? <span>category: {failure.category}</span> : null}
      </div>
    </article>
  );
}

function RunTimeline({ steps }: { steps: AgentStep[] }) {
  return (
    <section className="run-detail-card">
      <header>
        <div>
          <Gauge size={16} />
          <strong>Step 时间线</strong>
        </div>
        <span>{formatCount(steps.length)}</span>
      </header>
      <div className="run-timeline">
        {steps.map((step) => (
          <article className="run-step-card" key={`${step.index}:${step.name}`}>
            <div className={`trace-dot ${step.status}`} />
            <div>
              <strong>{step.name}</strong>
              <span>
                {step.status} · {formatDurationMs(step.duration_ms)}
              </span>
              {step.message ? <p>{step.message}</p> : null}
              {step.diagnostics ? <pre>{formatJson(step.diagnostics)}</pre> : null}
            </div>
          </article>
        ))}
        {!steps.length && <div className="run-detail-empty compact">暂无 step 记录。</div>}
      </div>
    </section>
  );
}

function RunRetryHistory({ runs }: { runs: AgentRun[] }) {
  return (
    <section className="run-detail-card">
      <header>
        <div>
          <RefreshCw size={16} />
          <strong>重试记录</strong>
        </div>
        <span>{formatCount(runs.length)}</span>
      </header>
      <div className="run-retry-list">
        {runs.map((run) => (
          <a href={`/admin/runs/${encodeURIComponent(run.id)}`} key={run.id}>
            <RunStatusPill status={run.status} />
            <span>{truncateLabel(run.id, 28)}</span>
            <em>{formatRelativeDate(run.completed_at || run.started_at)}</em>
          </a>
        ))}
        {!runs.length && <div className="run-detail-empty compact">暂无 checkpoint 重试记录。</div>}
      </div>
    </section>
  );
}

function RunArtifacts({ artifacts }: { artifacts: MessageArtifact[] }) {
  const sqlArtifacts = artifacts.filter((item) => item.artifact_type === "sql" || item.sql);
  const resultArtifacts = artifacts.filter((item) => item.artifact_type === "result" || item.result);
  const otherArtifacts = artifacts.filter((item) => !sqlArtifacts.includes(item) && !resultArtifacts.includes(item));
  return (
    <section className="run-detail-card run-artifacts-card">
      <header>
        <div>
          <Database size={16} />
          <strong>SQL / Result Artifacts</strong>
        </div>
        <span>{formatCount(artifacts.length)}</span>
      </header>
      <div className="run-artifact-grid">
        {sqlArtifacts.map((artifact) => (
          <RunArtifactCard artifact={artifact} key={artifact.id} />
        ))}
        {resultArtifacts.map((artifact) => (
          <RunArtifactCard artifact={artifact} key={artifact.id} />
        ))}
        {otherArtifacts.map((artifact) => (
          <RunArtifactCard artifact={artifact} key={artifact.id} />
        ))}
        {!artifacts.length && <div className="run-detail-empty compact">暂无持久化 artifact。</div>}
      </div>
    </section>
  );
}

function RunArtifactCard({ artifact }: { artifact: MessageArtifact }) {
  const [copied, setCopied] = React.useState(false);
  const sql = artifact.sql || (artifact.artifact_type === "sql" ? formatCell((artifact as Record<string, unknown>).content) : "");
  async function copyArtifact() {
    const text = sql || formatJson(artifact.result ?? artifact.chart ?? artifact.agent_run ?? artifact);
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 900);
  }
  return (
    <article className="run-artifact-card">
      <header>
        <div>
          <FileJson size={15} />
          <strong>{artifact.artifact_type}</strong>
          <span>{artifact.created_at ? formatRelativeDate(artifact.created_at) : artifact.id}</span>
        </div>
        <button onClick={() => void copyArtifact()} title="复制 artifact">
          <Copy size={14} />
          {copied ? "已复制" : "复制"}
        </button>
      </header>
      {sql ? <pre className="run-sql-code">{sql}</pre> : null}
      {artifact.result ? <ResultTable result={artifact.result} /> : null}
      {artifact.chart ? <pre>{formatJson(artifact.chart)}</pre> : null}
      {artifact.agent_run_id ? (
        <a className="run-artifact-link" href={`/admin/runs/${encodeURIComponent(artifact.agent_run_id)}`}>
          打开关联 run
        </a>
      ) : null}
      {!sql && !artifact.result && !artifact.chart && !artifact.agent_run_id ? <pre>{formatJson(artifact)}</pre> : null}
    </article>
  );
}

function RunTraceEvents({ events }: { events: AgentTraceEvent[] }) {
  return (
    <section className="run-detail-card">
      <header>
        <div>
          <TerminalSquare size={16} />
          <strong>Trace Events</strong>
        </div>
        <span>{formatCount(events.length)}</span>
      </header>
      <div className="run-trace-list">
        {events.map((event, index) => (
          <article className="run-trace-event" key={`${event.created_at}:${event.type}:${index}`}>
            <div>
              <strong>{event.type}</strong>
              <time>{formatAbsoluteDate(event.created_at)}</time>
            </div>
            <p>
              {[event.phase, event.step_name, event.tool_name, event.skill_name, event.status].filter(Boolean).join(" · ") ||
                "无额外标签"}
            </p>
            {(event.input_summary || event.output_summary || event.error) && (
              <span>{truncateLabel(event.error || event.output_summary || event.input_summary, 160)}</span>
            )}
            {(event.diagnostics || event.usage || event.cost || event.step) && (
              <details>
                <summary>事件载荷</summary>
                <pre>{formatJson({ diagnostics: event.diagnostics, usage: event.usage, cost: event.cost, step: event.step })}</pre>
              </details>
            )}
          </article>
        ))}
        {!events.length && <div className="run-detail-empty compact">暂无 trace event。</div>}
      </div>
    </section>
  );
}

function RunConversation({ conversation }: { conversation: Conversation | null }) {
  return (
    <section className="run-detail-card">
      <header>
        <div>
          <MessageSquarePlus size={16} />
          <strong>关联会话</strong>
        </div>
        <span>{conversation ? formatCount(conversation.messages.length) : "0"}</span>
      </header>
      {conversation ? (
        <div className="run-conversation-list">
          <strong>{conversation.title}</strong>
          {conversation.messages.map((message) => (
            <article className={`run-conversation-message ${message.role}`} key={message.id}>
              <span>{message.role}</span>
              <p>{message.content}</p>
            </article>
          ))}
        </div>
      ) : (
        <div className="run-detail-empty compact">没有关联到持久化会话。</div>
      )}
    </section>
  );
}

function RunAuditFeedback({ audits, feedback }: { audits: AuditItem[]; feedback: FeedbackRecord[] }) {
  return (
    <section className="run-detail-card run-audit-feedback">
      <header>
        <div>
          <ShieldCheck size={16} />
          <strong>审计与反馈</strong>
        </div>
        <span>
          {formatCount(audits.length)} / {formatCount(feedback.length)}
        </span>
      </header>
      <div className="run-detail-grid">
        <div className="run-mini-list">
          <h3>审计</h3>
          {audits.map((item) => (
            <article key={item.id}>
              <span className={`audit-status ${isHealthyAuditStatus(item.status) ? "ok" : "bad"}`}>{item.status}</span>
              <strong>{truncateLabel(item.question || `audit #${item.id}`, 72)}</strong>
              <small>
                {formatCount(item.row_count ?? 0)} 行 · {formatDurationMs(item.elapsed_ms ?? 0)} · {formatRelativeDate(item.created_at)}
              </small>
            </article>
          ))}
          {!audits.length && <div className="run-detail-empty compact">暂无关联审计。</div>}
        </div>
        <div className="run-mini-list">
          <h3>反馈</h3>
          {feedback.map((item) => (
            <article key={item.id}>
              <span className={`feedback-reaction ${item.reaction}`}>{item.reaction === "up" ? "赞" : "踩"}</span>
              <strong>{item.reasons?.join("、") || item.comment || "无详细原因"}</strong>
              <small>{formatRelativeDate(item.created_at)}</small>
            </article>
          ))}
          {!feedback.length && <div className="run-detail-empty compact">暂无关联反馈。</div>}
        </div>
      </div>
    </section>
  );
}

function MemoryReviewPanel() {
  const [status, setStatus] = React.useState<"candidate" | "approved" | "rejected" | "deprecated" | "">("candidate");
  const [memoryType, setMemoryType] = React.useState<AgentMemoryItem["memory_type"] | "">("");
  const [payload, setPayload] = React.useState<AgentMemoryPayload | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [busyId, setBusyId] = React.useState("");
  const [error, setError] = React.useState("");
  const items = payload?.items ?? [];
  const stats = payload?.stats;

  const loadMemories = React.useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      params.set("limit", "100");
      if (status) params.set("status", status);
      if (memoryType) params.set("memory_type", memoryType);
      const next = await fetchJson<AgentMemoryPayload>(`/api/memory/items?${params.toString()}`);
      setPayload(next);
    } catch (loadError) {
      setError(userFacingError(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [memoryType, status]);

  React.useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  async function updateStatus(item: AgentMemoryItem, nextStatus: AgentMemoryItem["status"]) {
    setBusyId(item.id);
    setError("");
    try {
      await fetchJson<{ item: AgentMemoryItem }>(`/api/memory/items/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          comment:
            nextStatus === "approved"
              ? "Approved from Run SQL memory governance panel."
              : "Rejected from Run SQL memory governance panel."
        })
      });
      await loadMemories();
    } catch (updateError) {
      setError(userFacingError(updateError));
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="memory-review-panel memory-review-section">
      <div className="settings-section-title">
        <Brain size={17} />
        <span>记忆治理</span>
      </div>

      <div className="memory-review-metrics">
        <MetricPill label="总数" value={formatCount(stats?.agent_memory_total ?? items.length)} />
        <MetricPill label="候选" value={formatCount(stats?.agent_memory_by_status?.candidate ?? 0)} />
        <MetricPill label="已批准" value={formatCount(stats?.agent_memory_by_status?.approved ?? 0)} />
      </div>

      <div className="memory-review-toolbar">
        <label>
          <span>状态</span>
          <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
            <option value="">全部</option>
            <option value="candidate">候选</option>
            <option value="approved">已批准</option>
            <option value="rejected">已拒绝</option>
            <option value="deprecated">已废弃</option>
          </select>
        </label>
        <label>
          <span>类型</span>
          <select value={memoryType} onChange={(event) => setMemoryType(event.target.value as typeof memoryType)}>
            <option value="">全部类型</option>
            <option value="user_preference">用户偏好</option>
            <option value="business_definition">业务定义</option>
            <option value="semantic_correction">语义修正</option>
            <option value="task_state">任务状态</option>
            <option value="verified_query">历史查询</option>
          </select>
        </label>
        <button className="memory-refresh-button" onClick={() => void loadMemories()} disabled={isLoading}>
          {isLoading ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
        </button>
      </div>

      {error && <div className="settings-error">{error}</div>}

      <div className="memory-review-list">
        {items.map((item) => (
          <MemoryReviewItem key={item.id} item={item} busy={busyId === item.id} onUpdateStatus={updateStatus} />
        ))}
        {!isLoading && !items.length && <div className="empty-memory-review">当前筛选条件下没有记忆项。</div>}
        {isLoading && !items.length && (
          <div className="empty-memory-review">
            <Loader2 className="spin" size={16} />
            正在加载
          </div>
        )}
      </div>
    </section>
  );
}

function MemoryReviewItem({
  item,
  busy,
  onUpdateStatus
}: {
  item: AgentMemoryItem;
  busy: boolean;
  onUpdateStatus: (item: AgentMemoryItem, status: AgentMemoryItem["status"]) => Promise<void>;
}) {
  const conflicts = item.source?.governance?.conflicts ?? [];
  return (
    <article className="memory-review-item">
      <div className="memory-review-head">
        <div>
          <strong>{item.title}</strong>
          <span>
            {memoryTypeLabel(item.memory_type)} · {namespaceLabel(item.namespace_type)} · {formatRelativeDate(item.updated_at)}
          </span>
        </div>
        <StatusBadge status={item.status} />
      </div>

      <p>{item.text}</p>

      <div className="memory-review-meta">
        <span>风险 {riskLabel(item.risk_level)}</span>
        <span>置信 {Math.round((item.confidence || 0) * 100)}%</span>
        <span>使用 {formatCount(item.use_count)}</span>
      </div>

      {conflicts.length > 0 && (
        <div className="memory-conflict">
          <AlertTriangle size={14} />
          <span>发现 {conflicts.length} 条已批准记忆冲突，需人工确认后再生效。</span>
        </div>
      )}

      {item.tags?.length ? (
        <div className="memory-tags">
          {item.tags.slice(0, 6).map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
      ) : null}

      {item.status === "candidate" || item.status === "evaluated" ? (
        <div className="memory-review-actions">
          <button className="approve" onClick={() => void onUpdateStatus(item, "approved")} disabled={busy}>
            {busy ? <Loader2 className="spin" size={14} /> : <Check size={14} />}
            批准
          </button>
          <button className="reject" onClick={() => void onUpdateStatus(item, "rejected")} disabled={busy}>
            <Slash size={14} />
            拒绝
          </button>
        </div>
      ) : null}
    </article>
  );
}

function MetricPill({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function StatusBadge({ status }: { status: AgentMemoryItem["status"] }) {
  return <span className={`memory-status ${status}`}>{statusLabel(status)}</span>;
}

function AdminMembersPanel({
  data,
  currentUserId,
  onRoleChange
}: {
  data: AdminMembersResponse;
  currentUserId: string;
  onRoleChange: (membershipId: string, role: string) => Promise<void>;
}) {
  const roleOptions = Object.entries(data.roles);
  return (
    <div className="admin-panel">
      <div className="admin-title">
        <Users size={15} />
        <span>成员权限</span>
      </div>
      <div className="member-list">
        {data.members.map((member) => (
          <div className="member-row" key={member.membership_id}>
            <div>
              <strong>{member.name || member.email}</strong>
              <span>{member.email}</span>
            </div>
            <select
              value={member.role}
              disabled={member.user_id === currentUserId && member.role === "owner"}
              onChange={(event) => void onRoleChange(member.membership_id, event.target.value)}
            >
              {roleOptions.map(([role, definition]) => (
                <option key={role} value={role}>
                  {definition.label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}

function ControlPlanePanel({
  data,
  members,
  canManagePrincipals,
  canManageGrants,
  onChange
}: {
  data: ControlPlaneResponse;
  members: AdminMembersResponse["members"];
  canManagePrincipals: boolean;
  canManageGrants: boolean;
  onChange: (payload: ControlPlaneResponse) => void;
}) {
  const [error, setError] = React.useState("");
  const [busyKey, setBusyKey] = React.useState("");
  const [dataSourceForm, setDataSourceForm] = React.useState({
    name: "Default StarRocks",
    host: "localhost",
    port: "9030",
    database_name: ""
  });
  const [groupForm, setGroupForm] = React.useState({
    name: "",
    description: ""
  });
  const [groupMemberForm, setGroupMemberForm] = React.useState({
    group_id: data.groups?.[0]?.id ?? "",
    user_id: members[0]?.user_id ?? ""
  });
  const [principalSubjectType, setPrincipalSubjectType] = React.useState<"user" | "group">("user");
  const [principalForm, setPrincipalForm] = React.useState({
    user_id: members[0]?.user_id ?? "",
    group_id: data.groups?.[0]?.id ?? "",
    data_source_id: data.data_sources[0]?.id ?? "",
    db_username: "",
    db_password: "",
    database_name: ""
  });
  const [grantSubjectType, setGrantSubjectType] = React.useState<"user" | "group">("user");
  const [grantForm, setGrantForm] = React.useState({
    subject_id: members[0]?.user_id ?? "",
    group_id: data.groups?.[0]?.id ?? "",
    data_source_id: data.data_sources[0]?.id ?? "",
    database_name: "",
    table_name: "",
    column_name: ""
  });
  const [templateForm, setTemplateForm] = React.useState({
    name: "",
    description: "",
    data_source_id: data.data_sources[0]?.id ?? "",
    database_name: "",
    table_name: "",
    column_name: ""
  });
  const groups = React.useMemo(() => data.groups ?? [], [data.groups]);
  const groupMembers = React.useMemo(() => data.group_members ?? [], [data.group_members]);
  const permissionRequests = React.useMemo(() => data.permission_requests ?? [], [data.permission_requests]);
  const permissionTemplates = React.useMemo(() => data.permission_templates ?? [], [data.permission_templates]);
  const memberLabel = React.useCallback(
    (userId: string) => members.find((member) => member.user_id === userId)?.name || members.find((member) => member.user_id === userId)?.email || userId,
    [members]
  );
  const groupLabel = React.useCallback(
    (groupId: string) => groups.find((group) => group.id === groupId)?.name || groupId,
    [groups]
  );

  async function mutateControlPlane({
    key,
    url,
    method,
    body
  }: {
    key: string;
    url: string;
    method: string;
    body?: Record<string, unknown>;
  }) {
    setBusyKey(key);
    setError("");
    try {
      const response = await fetchJson<ControlPlaneMutationResponse>(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      onChange(response.control_plane);
      return true;
    } catch (mutationError) {
      setError(userFacingError(mutationError));
      return false;
    } finally {
      setBusyKey("");
    }
  }

  async function createDataSource() {
    const ok = await mutateControlPlane({
      key: "data-source",
      url: "/api/admin/data-sources",
      method: "POST",
      body: { ...dataSourceForm, type: "starrocks", port: Number(dataSourceForm.port) || 9030 }
    });
    if (ok) setDataSourceForm((current) => ({ ...current, name: "", database_name: "" }));
  }

  async function createGroup() {
    const ok = await mutateControlPlane({
      key: "group",
      url: "/api/admin/groups",
      method: "POST",
      body: groupForm
    });
    if (ok) setGroupForm({ name: "", description: "" });
  }

  async function addMemberToGroup() {
    const ok = await mutateControlPlane({
      key: "group-member",
      url: `/api/admin/groups/${encodeURIComponent(groupMemberForm.group_id)}/members`,
      method: "POST",
      body: { user_id: groupMemberForm.user_id }
    });
    if (ok) setGroupMemberForm((current) => ({ ...current, user_id: "" }));
  }

  async function createPrincipal() {
    const body =
      principalSubjectType === "group"
        ? { ...principalForm, user_id: "", group_id: principalForm.group_id }
        : { ...principalForm, user_id: principalForm.user_id, group_id: "" };
    const ok = await mutateControlPlane({
      key: "principal",
      url: "/api/admin/db-principals",
      method: "POST",
      body
    });
    if (ok) setPrincipalForm((current) => ({ ...current, db_username: "", db_password: "", database_name: "" }));
  }

  async function createGrant() {
    const subjectId = grantSubjectType === "group" ? grantForm.group_id : grantForm.subject_id;
    const ok = await mutateControlPlane({
      key: "grant",
      url: "/api/admin/permission-grants",
      method: "POST",
      body: { ...grantForm, subject_type: grantSubjectType, subject_id: subjectId, action: "select", effect: "allow" }
    });
    if (ok) setGrantForm((current) => ({ ...current, database_name: "", table_name: "", column_name: "" }));
  }

  async function createPermissionTemplate() {
    const ok = await mutateControlPlane({
      key: "permission-template",
      url: "/api/admin/permission-templates",
      method: "POST",
      body: {
        name: templateForm.name,
        description: templateForm.description,
        data_source_id: templateForm.data_source_id,
        ...permissionResourceBody(templateForm)
      }
    });
    if (ok) setTemplateForm((current) => ({ ...current, name: "", description: "", database_name: "", table_name: "", column_name: "" }));
  }

  async function applyPermissionTemplate(templateId: string, groupId: string, dataSourceId: string) {
    await mutateControlPlane({
      key: `permission-template-apply:${templateId}`,
      url: `/api/admin/permission-templates/${encodeURIComponent(templateId)}/apply`,
      method: "POST",
      body: { group_id: groupId, data_source_id: dataSourceId }
    });
  }

  async function removeItem(kind: "data-sources" | "groups" | "db-principals" | "permission-grants" | "permission-templates", id: string) {
    await mutateControlPlane({
      key: `${kind}:${id}`,
      url: `/api/admin/${kind}/${encodeURIComponent(id)}`,
      method: "DELETE"
    });
  }

  async function removeMemberFromGroup(groupId: string, userId: string) {
    await mutateControlPlane({
      key: `group-member:${groupId}:${userId}`,
      url: `/api/admin/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
      method: "DELETE"
    });
  }

  async function reviewPermissionRequest(
    id: string,
    status: "approved" | "rejected",
    options: { subject_type?: "user" | "group"; subject_id?: string; data_source_id?: string } = {}
  ) {
    await mutateControlPlane({
      key: `permission-request:${status}:${id}`,
      url: `/api/admin/permission-requests/${encodeURIComponent(id)}`,
      method: "PATCH",
      body: { status, ...options }
    });
  }

  async function updatePermissionRequestAssignment(
    id: string,
    body: { assignee_user_id?: string; priority?: string; due_at?: string }
  ) {
    await mutateControlPlane({
      key: `permission-request-assign:${id}`,
      url: `/api/admin/permission-requests/${encodeURIComponent(id)}/assignment`,
      method: "PATCH",
      body
    });
  }

  return (
    <section className="settings-section control-plane-panel">
      <div className="settings-section-title">
        <Database size={17} />
        <span>控制面</span>
      </div>

      {error && <div className="settings-error">{error}</div>}

      <div className="control-plane-metrics">
        <MetricPill label="Provider" value={data.provider} />
        <MetricPill label="数据源" value={formatCount(data.counts.data_sources)} />
        <MetricPill label="用户组" value={formatCount(data.counts.groups ?? groups.length)} />
        <MetricPill label="DB Principal" value={formatCount(data.counts.db_principals)} />
        <MetricPill label="权限 Grant" value={formatCount(data.counts.permission_grants)} />
        <MetricPill label="权限模板" value={formatCount(data.counts.permission_templates ?? permissionTemplates.length)} />
        <MetricPill label="权限申请" value={formatCount(data.counts.permission_requests ?? permissionRequests.length)} />
      </div>

      <div className="control-plane-form">
        <input
          value={groupForm.name}
          placeholder="用户组名称，例如 财务分析"
          onChange={(event) => setGroupForm((current) => ({ ...current, name: event.target.value }))}
        />
        <input
          value={groupForm.description}
          placeholder="说明，可空"
          onChange={(event) => setGroupForm((current) => ({ ...current, description: event.target.value }))}
        />
        <button onClick={() => void createGroup()} disabled={busyKey === "group"}>
          {busyKey === "group" ? <Loader2 className="spin" size={14} /> : <Users size={14} />}
          新增用户组
        </button>
      </div>

      <ControlPlaneList
        title="用户组"
        empty="还没有配置用户组。"
        items={groups.slice(0, 6).map((item) => ({
          id: item.id || item.name || "group",
          primary: item.name || item.id || "未命名用户组",
          secondary: [item.description, `${formatCount(item.member_count ?? 0)} 个成员`].filter(Boolean).join(" · "),
          status: item.status || "active"
        }))}
        onDelete={(id) => void removeItem("groups", id)}
        busyKey={busyKey}
      />

      <div className="control-plane-form">
        <select
          value={groupMemberForm.group_id}
          onChange={(event) => setGroupMemberForm((current) => ({ ...current, group_id: event.target.value }))}
        >
          <option value="">选择用户组</option>
          {groups.map((group) => (
            <option key={group.id || group.name} value={group.id || ""}>
              {group.name || group.id}
            </option>
          ))}
        </select>
        <select
          value={groupMemberForm.user_id}
          onChange={(event) => setGroupMemberForm((current) => ({ ...current, user_id: event.target.value }))}
        >
          <option value="">选择用户</option>
          {members.map((member) => (
            <option key={member.user_id} value={member.user_id}>
              {member.name || member.email}
            </option>
          ))}
        </select>
        <button onClick={() => void addMemberToGroup()} disabled={busyKey === "group-member"}>
          {busyKey === "group-member" ? <Loader2 className="spin" size={14} /> : <Users size={14} />}
          加入用户组
        </button>
      </div>

      <ControlPlaneList
        title="组成员"
        empty="还没有用户加入用户组。"
        items={groupMembers.slice(0, 8).map((item) => ({
          id: item.id || `${item.group_id}-${item.user_id}`,
          primary: groupLabel(item.group_id || ""),
          secondary: memberLabel(item.user_id || ""),
          status: "member"
        }))}
        onDelete={(id) => {
          const item = groupMembers.find((member) => (member.id || `${member.group_id}-${member.user_id}`) === id);
          if (item?.group_id && item.user_id) void removeMemberFromGroup(item.group_id, item.user_id);
        }}
        busyKey={busyKey}
      />

      <div className="control-plane-form">
        <input
          value={dataSourceForm.name}
          placeholder="数据源名称"
          onChange={(event) => setDataSourceForm((current) => ({ ...current, name: event.target.value }))}
        />
        <input
          value={dataSourceForm.host}
          placeholder="Host"
          onChange={(event) => setDataSourceForm((current) => ({ ...current, host: event.target.value }))}
        />
        <input
          value={dataSourceForm.port}
          placeholder="端口"
          inputMode="numeric"
          onChange={(event) => setDataSourceForm((current) => ({ ...current, port: event.target.value }))}
        />
        <input
          value={dataSourceForm.database_name}
          placeholder="默认库，可空"
          onChange={(event) => setDataSourceForm((current) => ({ ...current, database_name: event.target.value }))}
        />
        <button onClick={() => void createDataSource()} disabled={busyKey === "data-source"}>
          {busyKey === "data-source" ? <Loader2 className="spin" size={14} /> : <Database size={14} />}
          新增数据源
        </button>
      </div>

      <ControlPlaneList
        title="数据源"
        empty="还没有配置数据源。"
        items={data.data_sources.slice(0, 4).map((item) => ({
          id: item.id || item.name || "data-source",
          primary: item.name || item.id || "未命名数据源",
          secondary: [item.type, item.host ? `${item.host}${item.port ? `:${item.port}` : ""}` : "", item.database_name]
            .filter(Boolean)
            .join(" · "),
          status: item.status || "active"
        }))}
        onDelete={(id) => void removeItem("data-sources", id)}
        busyKey={busyKey}
      />

      {canManagePrincipals && (
        <div className="control-plane-form">
          <select value={principalSubjectType} onChange={(event) => setPrincipalSubjectType(event.target.value as "user" | "group")}>
            <option value="user">绑定用户</option>
            <option value="group">绑定用户组</option>
          </select>
          <select
            value={principalSubjectType === "group" ? principalForm.group_id : principalForm.user_id}
            onChange={(event) =>
              setPrincipalForm((current) =>
                principalSubjectType === "group"
                  ? { ...current, group_id: event.target.value }
                  : { ...current, user_id: event.target.value }
              )
            }
          >
            <option value="">{principalSubjectType === "group" ? "选择用户组" : "选择用户"}</option>
            {principalSubjectType === "group"
              ? groups.map((group) => (
                  <option key={group.id || group.name} value={group.id || ""}>
                    {group.name || group.id}
                  </option>
                ))
              : members.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.name || member.email}
                  </option>
                ))}
          </select>
          <select
            value={principalForm.data_source_id}
            onChange={(event) => setPrincipalForm((current) => ({ ...current, data_source_id: event.target.value }))}
          >
            <option value="">默认数据源</option>
            {data.data_sources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name || item.id}
              </option>
            ))}
          </select>
          <input
            value={principalForm.db_username}
            placeholder="数据库账号"
            onChange={(event) => setPrincipalForm((current) => ({ ...current, db_username: event.target.value }))}
          />
          <input
            value={principalForm.db_password}
            placeholder="数据库密码"
            type="password"
            onChange={(event) => setPrincipalForm((current) => ({ ...current, db_password: event.target.value }))}
          />
          <input
            value={principalForm.database_name}
            placeholder="默认库，可空"
            onChange={(event) => setPrincipalForm((current) => ({ ...current, database_name: event.target.value }))}
          />
          <button onClick={() => void createPrincipal()} disabled={busyKey === "principal"}>
            {busyKey === "principal" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
            绑定账号
          </button>
        </div>
      )}

      <ControlPlaneList
        title="数据库账号映射"
        empty="还没有配置用户或用户组的数据库账号。"
        items={data.db_principals.slice(0, 4).map((item) => ({
          id: item.id || item.db_username || "principal",
          primary: item.db_username || "未命名账号",
          secondary: [
            item.user_id ? `用户 ${memberLabel(item.user_id)}` : "",
            item.group_id ? `用户组 ${groupLabel(item.group_id)}` : "",
            item.data_source_id ? `数据源 ${item.data_source_id}` : "",
            item.has_password ? "已配置密码" : "无密码"
          ]
            .filter(Boolean)
            .join(" · "),
          status: item.status || "active"
        }))}
        onDelete={canManagePrincipals ? (id) => void removeItem("db-principals", id) : undefined}
        busyKey={busyKey}
      />

      {canManageGrants && (
        <div className="control-plane-form">
          <select value={grantSubjectType} onChange={(event) => setGrantSubjectType(event.target.value as "user" | "group")}>
            <option value="user">授权用户</option>
            <option value="group">授权用户组</option>
          </select>
          <select
            value={grantSubjectType === "group" ? grantForm.group_id : grantForm.subject_id}
            onChange={(event) =>
              setGrantForm((current) =>
                grantSubjectType === "group"
                  ? { ...current, group_id: event.target.value }
                  : { ...current, subject_id: event.target.value }
              )
            }
          >
            <option value="">{grantSubjectType === "group" ? "选择用户组" : "选择用户"}</option>
            {grantSubjectType === "group"
              ? groups.map((group) => (
                  <option key={group.id || group.name} value={group.id || ""}>
                    {group.name || group.id}
                  </option>
                ))
              : members.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.name || member.email}
                  </option>
                ))}
          </select>
          <select
            value={grantForm.data_source_id}
            onChange={(event) => setGrantForm((current) => ({ ...current, data_source_id: event.target.value }))}
          >
            <option value="">默认数据源</option>
            {data.data_sources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name || item.id}
              </option>
            ))}
          </select>
          <input
            value={grantForm.database_name}
            placeholder="库名，例如 dws"
            onChange={(event) => setGrantForm((current) => ({ ...current, database_name: event.target.value }))}
          />
          <input
            value={grantForm.table_name}
            placeholder="表名，可空"
            onChange={(event) => setGrantForm((current) => ({ ...current, table_name: event.target.value }))}
          />
          <input
            value={grantForm.column_name}
            placeholder="字段名，可空"
            onChange={(event) => setGrantForm((current) => ({ ...current, column_name: event.target.value }))}
          />
          <button onClick={() => void createGrant()} disabled={busyKey === "grant"}>
            {busyKey === "grant" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
            登记权限
          </button>
        </div>
      )}

      <ControlPlaneList
        title="数据权限"
        empty="还没有配置控制面权限 grant。数据库执行权限仍以用户 DB principal 为准。"
        items={data.permission_grants.slice(0, 4).map((item) => ({
          id: item.id || `${item.subject_id}-${item.database_name}-${item.table_name}`,
          primary: `${item.database_name || "*"}${item.table_name ? `.${item.table_name}` : ".*"}${
            item.column_name ? `.${item.column_name}` : ""
          }`,
          secondary: [
            item.subject_type === "group" ? "用户组" : "用户",
            item.subject_type === "group" ? groupLabel(item.subject_id || "") : memberLabel(item.subject_id || ""),
            item.action || "select",
            item.effect || "allow"
          ]
            .filter(Boolean)
            .join(" · "),
          status: item.status || "active"
        }))}
        onDelete={canManageGrants ? (id) => void removeItem("permission-grants", id) : undefined}
        busyKey={busyKey}
      />

      {canManageGrants && (
        <div className="control-plane-form">
          <input
            value={templateForm.name}
            placeholder="模板名称，例如 财务日汇总"
            onChange={(event) => setTemplateForm((current) => ({ ...current, name: event.target.value }))}
          />
          <input
            value={templateForm.description}
            placeholder="说明，可空"
            onChange={(event) => setTemplateForm((current) => ({ ...current, description: event.target.value }))}
          />
          <select
            value={templateForm.data_source_id}
            onChange={(event) => setTemplateForm((current) => ({ ...current, data_source_id: event.target.value }))}
          >
            <option value="">默认数据源</option>
            {data.data_sources.map((source) => (
              <option key={source.id || source.name} value={source.id || ""}>
                {source.name || source.id}
              </option>
            ))}
          </select>
          <input
            value={templateForm.database_name}
            placeholder="库名，例如 dws"
            onChange={(event) => setTemplateForm((current) => ({ ...current, database_name: event.target.value }))}
          />
          <input
            value={templateForm.table_name}
            placeholder="表名，可空"
            onChange={(event) => setTemplateForm((current) => ({ ...current, table_name: event.target.value }))}
          />
          <input
            value={templateForm.column_name}
            placeholder="字段名，可空"
            onChange={(event) => setTemplateForm((current) => ({ ...current, column_name: event.target.value }))}
          />
          <button onClick={() => void createPermissionTemplate()} disabled={busyKey === "permission-template"}>
            {busyKey === "permission-template" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
            新增模板
          </button>
        </div>
      )}

      <PermissionTemplateList
        items={permissionTemplates.slice(0, 6)}
        groups={groups}
        dataSources={data.data_sources}
        groupLabel={groupLabel}
        busyKey={busyKey}
        canManage={canManageGrants}
        onApply={applyPermissionTemplate}
        onDelete={(id) => void removeItem("permission-templates", id)}
      />

      <PermissionRequestAdminList
        items={permissionRequests.slice(0, 8)}
        memberLabel={memberLabel}
        members={members}
        groupLabel={groupLabel}
        groups={groups}
        dataSources={data.data_sources}
        busyKey={busyKey}
        canReview={canManageGrants}
        onReview={reviewPermissionRequest}
        onAssign={updatePermissionRequestAssignment}
      />
    </section>
  );
}

function PermissionRequestAdminList({
  items,
  memberLabel,
  members,
  groupLabel,
  groups,
  dataSources,
  busyKey,
  canReview,
  onReview,
  onAssign
}: {
  items: PermissionRequestItem[];
  memberLabel: (userId: string) => string;
  members: AdminMembersResponse["members"];
  groupLabel: (groupId: string) => string;
  groups: ControlPlaneResponse["groups"];
  dataSources: ControlPlaneResponse["data_sources"];
  busyKey: string;
  canReview: boolean;
  onReview: (
    id: string,
    status: "approved" | "rejected",
    options?: { subject_type?: "user" | "group"; subject_id?: string; data_source_id?: string }
  ) => Promise<void>;
  onAssign: (id: string, body: { assignee_user_id?: string; priority?: string; due_at?: string }) => Promise<void>;
}) {
  return (
    <div className="control-plane-list permission-request-admin-list">
      <header>
        <span>权限申请</span>
        <strong>{formatCount(items.length)}</strong>
      </header>
      {items.map((item) => {
        const isBusy = busyKey.endsWith(`:${item.id}`);
        return (
          <PermissionRequestAdminRow
            key={item.id}
            item={item}
            memberLabel={memberLabel}
            members={members}
            groupLabel={groupLabel}
            groups={groups}
            dataSources={dataSources}
            isBusy={isBusy}
            canReview={canReview}
            onReview={onReview}
            onAssign={onAssign}
          />
        );
      })}
      {!items.length && <p>还没有权限申请。</p>}
    </div>
  );
}

function PermissionTemplateList({
  items,
  groups,
  dataSources,
  groupLabel,
  busyKey,
  canManage,
  onApply,
  onDelete
}: {
  items: NonNullable<ControlPlaneResponse["permission_templates"]>;
  groups: ControlPlaneResponse["groups"];
  dataSources: ControlPlaneResponse["data_sources"];
  groupLabel: (groupId: string) => string;
  busyKey: string;
  canManage: boolean;
  onApply: (templateId: string, groupId: string, dataSourceId: string) => Promise<void>;
  onDelete?: (id: string) => void;
}) {
  return (
    <div className="control-plane-list permission-template-list">
      <header>
        <span>权限模板</span>
        <strong>{formatCount(items.length)}</strong>
      </header>
      {items.map((item) => (
        <PermissionTemplateRow
          key={item.id || item.name}
          item={item}
          groups={groups}
          dataSources={dataSources}
          groupLabel={groupLabel}
          isBusy={busyKey.endsWith(`:${item.id}`) || busyKey === `permission-template-apply:${item.id}`}
          canManage={canManage}
          onApply={onApply}
          onDelete={onDelete}
        />
      ))}
      {!items.length && <p>还没有权限模板。</p>}
    </div>
  );
}

function PermissionTemplateRow({
  item,
  groups,
  dataSources,
  groupLabel,
  isBusy,
  canManage,
  onApply,
  onDelete
}: {
  item: NonNullable<ControlPlaneResponse["permission_templates"]>[number];
  groups: ControlPlaneResponse["groups"];
  dataSources: ControlPlaneResponse["data_sources"];
  groupLabel: (groupId: string) => string;
  isBusy: boolean;
  canManage: boolean;
  onApply: (templateId: string, groupId: string, dataSourceId: string) => Promise<void>;
  onDelete?: (id: string) => void;
}) {
  const [groupId, setGroupId] = React.useState(groups[0]?.id ?? "");
  const [dataSourceId, setDataSourceId] = React.useState(item.data_source_id ?? "");
  const templateId = item.id || "";
  return (
    <div className="control-plane-row permission-template-row">
      <div>
        <strong>{item.name || item.id || "未命名模板"}</strong>
        <span>{formatPermissionRequest(item)}</span>
        {item.description && <small>{truncateLabel(item.description, 72)}</small>}
        {canManage && (
          <div className="permission-request-review-controls">
            <select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
              <option value="">选择用户组</option>
              {groups.map((group) => (
                <option key={group.id || group.name} value={group.id || ""}>
                  {group.name || group.id}
                </option>
              ))}
            </select>
            <select value={dataSourceId} onChange={(event) => setDataSourceId(event.target.value)}>
              <option value="">默认数据源</option>
              {dataSources.map((source) => (
                <option key={source.id || source.name} value={source.id || ""}>
                  {source.name || source.id}
                </option>
              ))}
            </select>
            <small>{groupId ? `应用到用户组 ${groupLabel(groupId)}` : "选择用户组后可应用模板"}</small>
          </div>
        )}
      </div>
      <div className="control-plane-row-actions">
        <em>{item.status || "active"}</em>
        {canManage && (
          <>
            <button
              className="approve"
              onClick={() => void onApply(templateId, groupId, dataSourceId)}
              disabled={isBusy || !templateId || !groupId}
              title="应用到用户组"
            >
              {isBusy ? <Loader2 className="spin" size={12} /> : <Check size={12} />}
            </button>
            {onDelete && (
              <button onClick={() => onDelete(templateId)} disabled={isBusy || !templateId} title="删除模板">
                {isBusy ? <Loader2 className="spin" size={12} /> : <X size={12} />}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function PermissionRequestAdminRow({
  item,
  memberLabel,
  members,
  groupLabel,
  groups,
  dataSources,
  isBusy,
  canReview,
  onReview,
  onAssign
}: {
  item: PermissionRequestItem;
  memberLabel: (userId: string) => string;
  members: AdminMembersResponse["members"];
  groupLabel: (groupId: string) => string;
  groups: ControlPlaneResponse["groups"];
  dataSources: ControlPlaneResponse["data_sources"];
  isBusy: boolean;
  canReview: boolean;
  onReview: (
    id: string,
    status: "approved" | "rejected",
    options?: { subject_type?: "user" | "group"; subject_id?: string; data_source_id?: string }
  ) => Promise<void>;
  onAssign: (id: string, body: { assignee_user_id?: string; priority?: string; due_at?: string }) => Promise<void>;
}) {
  const [subjectType, setSubjectType] = React.useState<"user" | "group">(
    item.subject_type === "group" && item.subject_id ? "group" : "user"
  );
  const [groupId, setGroupId] = React.useState(groups[0]?.id ?? "");
  const [dataSourceId, setDataSourceId] = React.useState("");
  const [assigneeId, setAssigneeId] = React.useState(item.assignee_user_id ?? "");
  const [priority, setPriority] = React.useState<"low" | "normal" | "high" | "urgent">(item.priority ?? "normal");
  const [dueAt, setDueAt] = React.useState(dateInputValue(item.due_at));
  const requesterId = item.user_id || item.subject_id || "";
  const targetLabel =
    subjectType === "group" && groupId ? `批给用户组 ${groupLabel(groupId)}` : `批给申请人 ${memberLabel(requesterId)}`;
  const statusText = [permissionRequestPriorityLabel(item.priority || "normal"), item.overdue ? "已超时" : dueAtLabel(item.due_at)]
    .filter(Boolean)
    .join(" · ");

  function approve() {
    const subjectId = subjectType === "group" ? groupId : requesterId;
    void onReview(item.id, "approved", {
      subject_type: subjectType,
      subject_id: subjectId,
      data_source_id: dataSourceId
    });
  }

  function saveAssignment() {
    void onAssign(item.id, {
      assignee_user_id: assigneeId,
      priority,
      due_at: dueAt
    });
  }

  return (
    <div className={`control-plane-row permission-request-row ${item.overdue ? "overdue" : item.priority === "urgent" ? "urgent" : ""}`}>
      <div>
        <strong>{memberLabel(requesterId)}</strong>
        <span>{formatPermissionRequest(item)}</span>
        {item.question && <small>{truncateLabel(item.question, 72)}</small>}
        <small>
          {assigneeId ? `审批人 ${memberLabel(assigneeId)}` : "未指派"}
          {statusText ? ` · ${statusText}` : ""}
        </small>
        {item.status === "pending" && canReview && (
          <div className="permission-request-review-controls">
            <select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
              <option value="">未指派</option>
              {members.map((member) => (
                <option key={member.user_id} value={member.user_id}>
                  {member.name || member.email}
                </option>
              ))}
            </select>
            <select value={priority} onChange={(event) => setPriority(event.target.value as "low" | "normal" | "high" | "urgent")}>
              <option value="low">低优先级</option>
              <option value="normal">普通</option>
              <option value="high">高优先级</option>
              <option value="urgent">紧急</option>
            </select>
            <input type="date" value={dueAt} onChange={(event) => setDueAt(event.target.value)} />
            <button className="mini" onClick={saveAssignment} disabled={isBusy} title="保存分派">
              <UserCircle size={12} />
              保存
            </button>
            <select value={subjectType} onChange={(event) => setSubjectType(event.target.value as "user" | "group")}>
              <option value="user">批给申请人</option>
              <option value="group">批给用户组</option>
            </select>
            {subjectType === "group" && (
              <select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
                <option value="">选择用户组</option>
                {groups.map((group) => (
                  <option key={group.id || group.name} value={group.id || ""}>
                    {group.name || group.id}
                  </option>
                ))}
              </select>
            )}
            <select value={dataSourceId} onChange={(event) => setDataSourceId(event.target.value)}>
              <option value="">默认数据源</option>
              {dataSources.map((source) => (
                <option key={source.id || source.name} value={source.id || ""}>
                  {source.name || source.id}
                </option>
              ))}
            </select>
            <small>{targetLabel}</small>
          </div>
        )}
      </div>
      <div className="control-plane-row-actions">
        <em>{permissionRequestStatusLabel(item.status)}</em>
        {canReview && item.status === "pending" && (
          <>
            <button
              className="approve"
              onClick={approve}
              disabled={isBusy || (subjectType === "group" && !groupId)}
              title="批准"
            >
              {isBusy ? <Loader2 className="spin" size={12} /> : <Check size={12} />}
            </button>
            <button onClick={() => void onReview(item.id, "rejected")} disabled={isBusy} title="拒绝">
              {isBusy ? <Loader2 className="spin" size={12} /> : <X size={12} />}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function ControlPlaneList({
  title,
  empty,
  items,
  onDelete,
  busyKey
}: {
  title: string;
  empty: string;
  items: Array<{ id: string; primary: string; secondary: string; status: string }>;
  onDelete?: (id: string) => void;
  busyKey?: string;
}) {
  return (
    <div className="control-plane-list">
      <header>
        <span>{title}</span>
        <strong>{formatCount(items.length)}</strong>
      </header>
      {items.map((item) => (
        <div className="control-plane-row" key={item.id}>
          <div>
            <strong>{item.primary}</strong>
            <span>{item.secondary || "未配置详情"}</span>
          </div>
          <div className="control-plane-row-actions">
            <em>{item.status}</em>
            {onDelete && (
              <button onClick={() => onDelete(item.id)} disabled={busyKey?.endsWith(`:${item.id}`)} title="删除">
                {busyKey?.endsWith(`:${item.id}`) ? <Loader2 className="spin" size={12} /> : <X size={12} />}
              </button>
            )}
          </div>
        </div>
      ))}
      {!items.length && <p>{empty}</p>}
    </div>
  );
}

function AuditReviewPanel({ data, canRetry }: { data: AdminAuditReviewResponse; canRetry: boolean }) {
  const [retryingId, setRetryingId] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [error, setError] = React.useState("");

  async function retryRun(run: AgentRun) {
    const threadId = run.thread_id || run.conversation_id;
    if (!threadId) {
      setError("这个失败 run 缺少 thread_id/conversation_id，不能从 checkpoint 恢复。");
      return;
    }
    setRetryingId(run.id);
    setError("");
    setNotice("");
    try {
      await fetchJson("/api/agent/nl2sql/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thread_id: threadId, conversation_id: run.conversation_id })
      });
      setNotice("已提交重试，请稍后刷新审计视图查看结果。");
    } catch (retryError) {
      setError(userFacingError(retryError));
    } finally {
      setRetryingId("");
    }
  }

  return (
    <section className="settings-section audit-review-panel">
      <div className="settings-section-title">
        <Gauge size={17} />
        <span>审计与运行</span>
      </div>

      <div className="feedback-admin-metrics audit-review-metrics">
        <MetricPill label="审计" value={formatCount(data.summary.audits)} />
        <MetricPill label="Runs" value={formatCount(data.summary.runs)} />
        <MetricPill label="失败" value={formatCount(data.summary.failures)} />
        <MetricPill label="Tokens" value={formatTokenCount(data.summary.usage_tokens)} />
      </div>

      {notice && <div className="settings-success">{notice}</div>}
      {error && <div className="settings-error">{error}</div>}

      <div className="audit-review-grid">
        <AuditRunList title="失败恢复" runs={data.failures.slice(0, 4)} canRetry={canRetry} retryingId={retryingId} onRetry={retryRun} />
        <AuditRunList title="最近运行" runs={data.runs.slice(0, 5)} canRetry={false} retryingId={retryingId} onRetry={retryRun} />
      </div>

      <div className="feedback-admin-list audit-event-list">
        {data.audits.slice(0, 8).map((item) => (
          <article className="feedback-admin-item" key={item.id}>
            <header>
              <span className={`audit-status ${isHealthyAuditStatus(item.status) ? "ok" : "bad"}`}>{item.status}</span>
              <time>{formatRelativeDate(item.created_at)}</time>
            </header>
            <strong>{truncateLabel(item.question || "未记录问题", 56)}</strong>
            <div className="feedback-admin-meta">
              <span>{formatCount(item.row_count ?? 0)} 行</span>
              <span>{formatDurationMs(item.elapsed_ms ?? 0)}</span>
              {item.id ? <span>audit #{item.id}</span> : null}
            </div>
          </article>
        ))}
        {!data.audits.length && <div className="feedback-admin-empty">暂无审计记录。</div>}
      </div>
    </section>
  );
}

function AuditRunList({
  title,
  runs,
  canRetry,
  retryingId,
  onRetry
}: {
  title: string;
  runs: AgentRun[];
  canRetry: boolean;
  retryingId: string;
  onRetry: (run: AgentRun) => Promise<void>;
}) {
  return (
    <div className="control-plane-list audit-run-list">
      <header>
        <span>{title}</span>
        <strong>{formatCount(runs.length)}</strong>
      </header>
      {runs.map((run) => (
        <div className="control-plane-row audit-run-row" key={run.id}>
          <div>
            <strong>{truncateLabel(run.question || run.id, 42)}</strong>
            <span>
              {run.status} · {formatDurationMs(run.elapsed_ms)} · {formatRelativeDate(run.completed_at || run.started_at)}
            </span>
            {run.failure?.message ? <small>{truncateLabel(run.failure.message, 90)}</small> : null}
          </div>
          <div className="control-plane-row-actions">
            <a href={`/admin/runs/${encodeURIComponent(run.id)}`} title="打开 run 详情">
              详情
            </a>
            {run.langsmith_trace_url ? (
              <a href={run.langsmith_trace_url} target="_blank" rel="noreferrer" title="打开 LangSmith Trace">
                Trace
              </a>
            ) : null}
            {canRetry && (
              <button onClick={() => void onRetry(run)} disabled={retryingId === run.id} title="从 checkpoint 重试">
                {retryingId === run.id ? <Loader2 className="spin" size={12} /> : <RefreshCw size={12} />}
              </button>
            )}
          </div>
        </div>
      ))}
      {!runs.length && <p>{title === "失败恢复" ? "暂无失败 run。" : "暂无运行记录。"}</p>}
    </div>
  );
}

function FeedbackAdminPanel({ data }: { data: FeedbackAdminResponse }) {
  const items = data.feedback ?? [];
  const upCount = items.filter((item) => item.reaction === "up").length;
  const downCount = items.filter((item) => item.reaction === "down").length;
  return (
    <section className="settings-section feedback-admin-panel">
      <div className="settings-section-title">
        <MessageSquarePlus size={17} />
        <span>反馈后台</span>
      </div>

      <div className="feedback-admin-metrics">
        <MetricPill label="最近反馈" value={formatCount(items.length)} />
        <MetricPill label="点赞" value={formatCount(upCount)} />
        <MetricPill label="点踩" value={formatCount(downCount)} />
      </div>

      <div className="feedback-admin-list">
        {items.slice(0, 8).map((item) => (
          <article className="feedback-admin-item" key={item.id}>
            <header>
              <span className={`feedback-reaction ${item.reaction}`}>{item.reaction === "up" ? "点赞" : "点踩"}</span>
              <time>{formatRelativeDate(item.created_at)}</time>
            </header>
            <strong>{truncateLabel(item.question || "未记录问题", 44)}</strong>
            {item.reasons?.length ? (
              <div className="feedback-admin-tags">
                {item.reasons.slice(0, 4).map((reason) => (
                  <span key={reason}>{reason}</span>
                ))}
              </div>
            ) : null}
            {item.comment ? <p>{truncateLabel(item.comment, 92)}</p> : null}
            <div className="feedback-admin-meta">
              <span>{compactUserId(item.user_id || "unknown")}</span>
              {item.intent ? <span>{item.intent}</span> : null}
              {item.diagnostics?.decision ? <span>{item.diagnostics.decision}</span> : null}
            </div>
          </article>
        ))}
        {!items.length && <div className="feedback-admin-empty">还没有收到反馈。</div>}
      </div>
    </section>
  );
}

function MessageBubble({
  message,
  onFollowUp,
  onFeedback,
  onCancelFeedback
}: {
  message: ChatMessage;
  onFollowUp: (question: string) => void;
  onFeedback: (message: ChatMessage, reaction: "up" | "down", reasons?: string[], comment?: string) => void;
  onCancelFeedback: (message: ChatMessage) => void;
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
          <AnswerArtifacts response={message.response} />
        )}
        {message.response?.diagnostics?.usage && <MessageUsageMeta usage={message.response.diagnostics.usage} />}
        {message.response && !message.pending && (
          <MessageFeedbackBar message={message} feedback={message.feedback} onFeedback={onFeedback} onCancelFeedback={onCancelFeedback} />
        )}
      </div>
    </article>
  );
}

function MessageFeedbackBar({
  message,
  feedback,
  onFeedback,
  onCancelFeedback
}: {
  message: ChatMessage;
  feedback?: MessageFeedback;
  onFeedback: (message: ChatMessage, reaction: "up" | "down", reasons?: string[], comment?: string) => void;
  onCancelFeedback: (message: ChatMessage) => void;
}) {
  const [draftReaction, setDraftReaction] = React.useState<MessageFeedback["reaction"]>(feedback?.reaction ?? "up");
  const [isOpen, setIsOpen] = React.useState(false);
  const [selectedReasons, setSelectedReasons] = React.useState<string[]>(feedback?.reasons ?? []);
  const [comment, setComment] = React.useState(feedback?.comment ?? "");
  const [copied, setCopied] = React.useState(false);
  const reasons = feedbackReasonsByReaction[draftReaction];
  const canSubmitFeedback = selectedReasons.length > 0 || comment.trim().length > 0;

  function toggleReason(reason: string) {
    setSelectedReasons((items) => (items.includes(reason) ? items.filter((item) => item !== reason) : [...items, reason]));
  }

  async function copyAnswer() {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  function openFeedback(reaction: MessageFeedback["reaction"]) {
    if (feedback?.reaction === reaction) {
      setIsOpen(false);
      onCancelFeedback(message);
      return;
    }
    setDraftReaction(reaction);
    setSelectedReasons(feedback?.reaction === reaction ? feedback.reasons ?? [] : []);
    setComment(feedback?.reaction === reaction ? feedback.comment ?? "" : "");
    setIsOpen(true);
  }

  function sendFeedback() {
    if (!canSubmitFeedback) return;
    onFeedback(message, draftReaction, selectedReasons, comment.trim());
    setIsOpen(false);
  }

  return (
    <div className="message-feedback">
      <div className="feedback-actions" aria-label="评价这条回答">
        <button onClick={copyAnswer} title={copied ? "已复制" : "复制回答"} aria-label={copied ? "已复制" : "复制回答"}>
          <Copy size={15} />
        </button>
        <button
          className={[feedback?.reaction === "up" ? "selected" : "", isOpen && draftReaction === "up" ? "active" : ""]
            .filter(Boolean)
            .join(" ")}
          onClick={() => openFeedback("up")}
          title={feedback?.reaction === "up" ? "取消有帮助反馈" : "有帮助"}
          aria-label={feedback?.reaction === "up" ? "取消有帮助反馈" : "有帮助"}
          aria-pressed={feedback?.reaction === "up"}
        >
          <ThumbsUp size={15} />
        </button>
        <button
          className={[feedback?.reaction === "down" ? "selected" : "", isOpen && draftReaction === "down" ? "active" : ""]
            .filter(Boolean)
            .join(" ")}
          onClick={() => openFeedback("down")}
          title={feedback?.reaction === "down" ? "取消没帮助反馈" : "没帮助"}
          aria-label={feedback?.reaction === "down" ? "取消没帮助反馈" : "没帮助"}
          aria-pressed={feedback?.reaction === "down"}
        >
          <ThumbsDown size={15} />
        </button>
        {feedback && <span>已记录</span>}
      </div>
      {isOpen && (
        <div className="feedback-panel" role="dialog" aria-label={draftReaction === "up" ? "提交正向反馈" : "提交负向反馈"}>
          <div className="feedback-panel-head">
            <strong>提交反馈</strong>
            <button onClick={() => setIsOpen(false)} title="关闭反馈" aria-label="关闭反馈">
              <X size={14} />
            </button>
          </div>
          <div className="feedback-reasons">
            {reasons.map((reason) => (
              <button
                key={reason}
                className={selectedReasons.includes(reason) ? "selected" : ""}
                onClick={() => toggleReason(reason)}
              >
                <span aria-hidden="true">+</span>
                {reason}
              </button>
            ))}
          </div>
          <textarea
            value={comment}
            rows={4}
            placeholder="填写详情（选填）"
            onChange={(event) => setComment(event.target.value)}
          />
          <p className="feedback-hint">你的反馈会进入后台，帮助管理员改进口径、SQL 和 Agent 行为。</p>
          <div className="feedback-panel-actions">
            <button onClick={() => setIsOpen(false)}>取消</button>
            <button className="primary" onClick={sendFeedback} disabled={!canSubmitFeedback}>
              提交
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MessageUsageMeta({ usage }: { usage: UsageSummary }) {
  if (!usage.calls) return null;
  return (
    <div className="message-usage">
      <Coins size={14} />
      <span>{formatTokenCount(usage.total_tokens)} tokens</span>
      <span>{formatUsageCost(usage)}</span>
    </div>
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

function AnswerArtifacts({ response }: { response: QueryResponse }) {
  const hasSql = Boolean(response.sql.trim());
  const [activeTab, setActiveTab] = React.useState<"chart" | "table" | "sql" | "context">(
    response.result?.rows.length ? (response.chart.type === "none" ? "table" : "chart") : hasSql ? "sql" : "context"
  );

  const tabs = [
    { id: "chart", label: "图表", icon: <BarChart3 size={15} />, disabled: response.chart.type === "none" },
    { id: "table", label: "表格", icon: <Table2 size={15} />, disabled: !response.result },
    { id: "sql", label: "SQL", icon: <TerminalSquare size={15} />, disabled: !hasSql },
    { id: "context", label: "上下文", icon: <Database size={15} />, disabled: false }
  ] as const;

  return (
    <div className="artifact">
      <div className="artifact-summary">
        <span>{hasSql ? (response.result ? `${response.result.row_count} 行` : "未执行") : "SQL 未生成"}</span>
        {hasSql && <span>Schema 匹配 {Math.round(response.context.confidence * 100)}%</span>}
        {hasSql && response.diagnostics?.sql_critic && (
          <span>{response.diagnostics.sql_critic.ok ? "Critic 通过" : "Critic 阻断"}</span>
        )}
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

      <PermissionRequestCallout response={response} />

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
        {activeTab === "sql" && hasSql && <SqlBlock sql={response.sql} />}
        {activeTab === "context" && <ContextView response={response} />}
      </div>
    </div>
  );
}

function PermissionRequestCallout({ response }: { response: QueryResponse }) {
  const permissionRequest = response.diagnostics?.permission_request;
  const hasResources = Boolean(
    permissionRequest?.databases?.length || permissionRequest?.tables?.length || permissionRequest?.columns?.length
  );
  const [status, setStatus] = React.useState<"idle" | "submitting" | "submitted" | "error">("idle");
  const [error, setError] = React.useState("");
  if (!hasResources || response.sql.trim()) return null;

  async function submitPermissionRequest() {
    if (!permissionRequest || status === "submitting") return;
    setStatus("submitting");
    setError("");
    try {
      await fetchJson<{ item: PermissionRequestItem }>("/api/permission-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          permission_request: permissionRequest,
          question: response.question,
          audit_id: response.audit_id,
          reason: "查询执行时触发数据库权限不足，用户从结果卡片提交申请。"
        })
      });
      setStatus("submitted");
    } catch (requestError) {
      setStatus("error");
      setError(userFacingError(requestError));
    }
  }

  return (
    <div className="permission-request-card">
      <div>
        <strong>需要申请数据权限</strong>
        <span>{formatPermissionRequest(permissionRequest)}</span>
      </div>
      <button onClick={() => void submitPermissionRequest()} disabled={status === "submitting" || status === "submitted"}>
        {status === "submitting" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
        {status === "submitted" ? "已提交" : "申请权限"}
      </button>
      {status === "error" && <p>{error}</p>}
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
      <div className="sql-toolbar">
        <span>只读 SQL</span>
        <button onClick={copySql}>
          <Copy size={14} />
          {copied ? "已复制" : "复制"}
        </button>
      </div>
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
      {response.context.memories?.length ? (
        <div className="memory-list">
          {response.context.memories.map((memory, index) => (
            <details key={memory.id ?? `${memory.kind}-${index}`}>
              <summary>
                <ChevronDown size={15} />
                {memory.title} · {memory.kind} · {Math.round(memory.score * 100)}%
              </summary>
              <p>{memory.text}</p>
            </details>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ChartView({ response }: { response: QueryResponse }) {
  const result = response.result;
  const chart = response.chart;
  if (!result || chart.type === "none" || !chart.x || !chart.y) {
    return <div className="empty-artifact">No chartable result.</div>;
  }
  const data = result.rows
    .slice(0, chart.type === "pie" ? 12 : 50)
    .map((row) => ({
      ...row,
      [chart.y as string]: toNumber(row[chart.y as string])
    }));
  const chartRows = data.filter((row) => Number.isFinite(row[chart.y as string] as number));
  if (!chartRows.length) return <div className="empty-artifact">No numeric chart data.</div>;

  const metricSummary = summarizeChartRows(chartRows, chart.x, chart.y);
  const title = chart.title || `${chart.y} by ${chart.x}`;
  const isRanking = chart.type === "bar" && (/排名|排行|top|最高|最低|最多|最少/i.test(response.question) || chartRows.length > 6);

  if (chart.type === "line") {
    return (
      <section className="chart-card" aria-label={title}>
        <ChartHeader title={title} xKey={chart.x} yKey={chart.y} summary={metricSummary} />
        <div className="chart-frame">
          <ResponsiveContainer width="100%" height={340}>
            <AreaChart data={chartRows} margin={{ top: 12, right: 18, left: 2, bottom: 4 }}>
              <defs>
                <linearGradient id="lineFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chartPalette.blue} stopOpacity={0.22} />
                  <stop offset="70%" stopColor={chartPalette.cyan} stopOpacity={0.04} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={chartPalette.grid} strokeDasharray="4 8" vertical={false} />
              <XAxis
                dataKey={chart.x}
                tick={{ fontSize: 12, fill: chartPalette.axis }}
                axisLine={false}
                tickLine={false}
                minTickGap={18}
              />
              <YAxis
                tick={{ fontSize: 12, fill: chartPalette.axis }}
                axisLine={false}
                tickLine={false}
                width={64}
                tickFormatter={formatCompactNumber}
              />
              <Tooltip content={<ChartTooltip xKey={chart.x} yKey={chart.y} />} cursor={{ stroke: "#cbd5e1", strokeWidth: 1 }} />
              <Area
                type="monotone"
                dataKey={chart.y}
                stroke={chartPalette.blue}
                strokeWidth={2.75}
                fill="url(#lineFill)"
                activeDot={{ r: 5, fill: chartPalette.blueDark, stroke: chartPalette.surface, strokeWidth: 2 }}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>
    );
  }
  if (chart.type === "pie") {
    return (
      <section className="chart-card" aria-label={title}>
        <ChartHeader title={title} xKey={chart.x} yKey={chart.y} summary={metricSummary} />
        <div className="chart-frame chart-frame-pie">
          <ResponsiveContainer width="100%" height={340}>
            <PieChart>
              <Tooltip content={<ChartTooltip xKey={chart.x} yKey={chart.y} total={metricSummary.total} />} />
              <Pie
                data={chartRows}
                dataKey={chart.y}
                nameKey={chart.x}
                innerRadius="54%"
                outerRadius="78%"
                paddingAngle={2}
                stroke="#ffffff"
                strokeWidth={2}
              >
                {chartRows.map((_, index) => (
                  <Cell key={index} fill={colors[index % colors.length]} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <div className="donut-center" aria-hidden="true">
            <strong>{formatMetricValue(metricSummary.total)}</strong>
            <span>{chart.y}</span>
          </div>
          <ChartLegend rows={chartRows} xKey={chart.x} yKey={chart.y} total={metricSummary.total} />
        </div>
      </section>
    );
  }
  return (
    <section className="chart-card" aria-label={title}>
      <ChartHeader title={title} xKey={chart.x} yKey={chart.y} summary={metricSummary} />
      <div className="chart-frame">
        <ResponsiveContainer width="100%" height={Math.max(320, Math.min(520, chartRows.length * 34 + 90))}>
          <BarChart
            data={chartRows}
            layout={isRanking ? "vertical" : "horizontal"}
            margin={isRanking ? { top: 10, right: 20, left: 18, bottom: 6 } : { top: 12, right: 18, left: 2, bottom: 4 }}
            barCategoryGap={isRanking ? 8 : 10}
          >
            <defs>
              <linearGradient id="barFill" x1="0" y1="0" x2={isRanking ? "1" : "0"} y2={isRanking ? "0" : "1"}>
                <stop offset="0%" stopColor={chartPalette.blueDark} />
                <stop offset="100%" stopColor={chartPalette.cyan} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={chartPalette.grid} strokeDasharray="4 8" horizontal={!isRanking} vertical={isRanking} />
            {isRanking ? (
              <>
                <XAxis
                  type="number"
                  tick={{ fontSize: 12, fill: chartPalette.axis }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={formatCompactNumber}
                />
                <YAxis
                  type="category"
                  dataKey={chart.x}
                  width={112}
                  tick={{ fontSize: 12, fill: chartPalette.axis }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(value) => truncateLabel(value, 12)}
                />
              </>
            ) : (
              <>
                <XAxis
                  dataKey={chart.x}
                  tick={{ fontSize: 12, fill: chartPalette.axis }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={14}
                  tickFormatter={(value) => truncateLabel(value, 10)}
                />
                <YAxis
                  tick={{ fontSize: 12, fill: chartPalette.axis }}
                  axisLine={false}
                  tickLine={false}
                  width={64}
                  tickFormatter={formatCompactNumber}
                />
              </>
            )}
            <Tooltip content={<ChartTooltip xKey={chart.x} yKey={chart.y} />} cursor={{ fill: "rgba(37, 99, 235, 0.06)" }} />
            <Bar dataKey={chart.y} fill="url(#barFill)" radius={isRanking ? [0, 7, 7, 0] : [7, 7, 0, 0]} maxBarSize={38} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function ChartHeader({
  title,
  xKey,
  yKey,
  summary
}: {
  title: string;
  xKey: string;
  yKey: string;
  summary: ReturnType<typeof summarizeChartRows>;
}) {
  return (
    <header className="chart-header">
      <div className="chart-title-block">
        <h3>{title}</h3>
        <span>
          {xKey} / {yKey}
        </span>
      </div>
      <div className="chart-stats">
        <div>
          <span>总量</span>
          <strong>{formatMetricValue(summary.total)}</strong>
        </div>
        <div>
          <span>峰值</span>
          <strong>{formatMetricValue(summary.max.value)}</strong>
        </div>
        <div>
          <span>均值</span>
          <strong>{formatMetricValue(summary.average)}</strong>
        </div>
      </div>
    </header>
  );
}

function ChartTooltip({
  active,
  payload,
  label,
  xKey,
  yKey,
  total
}: {
  active?: boolean;
  payload?: Array<{ value?: unknown; payload?: Record<string, unknown>; color?: string }>;
  label?: unknown;
  xKey: string;
  yKey: string;
  total?: number;
}) {
  if (!active || !payload?.length) return null;
  const item = payload[0];
  const value = toNumber(item.value);
  const name = item.payload?.[xKey] ?? label;
  const share = total && total > 0 ? value / total : null;
  return (
    <div className="chart-tooltip">
      <span>{formatCell(name)}</span>
      <strong>{formatMetricValue(value)}</strong>
      <small>{yKey}</small>
      {share !== null && <em>{formatPercent(share)}</em>}
    </div>
  );
}

function ChartLegend({
  rows,
  xKey,
  yKey,
  total
}: {
  rows: Record<string, unknown>[];
  xKey: string;
  yKey: string;
  total: number;
}) {
  return (
    <div className="chart-legend">
      {rows.slice(0, 8).map((row, index) => {
        const value = toNumber(row[yKey]);
        return (
          <div key={`${formatCell(row[xKey])}-${index}`}>
            <i style={{ background: colors[index % colors.length] }} />
            <span>{formatCell(row[xKey])}</span>
            <strong>{total > 0 ? formatPercent(value / total) : "0%"}</strong>
          </div>
        );
      })}
    </div>
  );
}

function summarizeChartRows(rows: Record<string, unknown>[], xKey: string, yKey: string) {
  const values = rows.map((row) => ({ label: formatCell(row[xKey]), value: toNumber(row[yKey]) }));
  const total = values.reduce((sum, item) => sum + item.value, 0);
  const max = values.reduce((best, item) => (item.value > best.value ? item : best), values[0]);
  const min = values.reduce((best, item) => (item.value < best.value ? item : best), values[0]);
  return {
    total,
    max,
    min,
    average: values.length ? total / values.length : 0
  };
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

function UsagePanel({ usage, currentUserId }: { usage: UsageResponse | null; currentUserId: string }) {
  const currentUser = usage?.by_user.find((item) => item.key === currentUserId);
  const currentSummary = currentUser ?? emptyUsageSummary();
  const topUsers = usage?.by_user.slice(0, 3) ?? [];
  return (
    <div className="usage-panel">
      <div className="usage-title">
        <Coins size={15} />
        <span>用量</span>
      </div>
      <div className="usage-metrics">
        <div>
          <span>当前用户</span>
          <strong>{formatTokenCount(currentSummary.total_tokens)}</strong>
        </div>
        <div>
          <span>成本</span>
          <strong>{formatUsageCost(currentSummary)}</strong>
        </div>
      </div>
      {topUsers.length > 0 && (
        <div className="usage-users">
          {topUsers.map((user) => (
            <div key={user.key} className={user.key === currentUserId ? "current" : ""}>
              <span>{user.key === currentUserId ? "我" : compactUserId(user.key)}</span>
              <strong>{formatTokenCount(user.total_tokens)}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function emptyUsageSummary(): UsageSummary {
  return {
    calls: 0,
    succeeded: 0,
    failed: 0,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cached_input_tokens: 0,
    reasoning_tokens: 0,
    priced_calls: 0,
    unpriced_calls: 0,
    cost_by_currency: []
  };
}

function buildAnswerText(response: QueryResponse) {
  if (response.intent === "chat" || response.intent === "clarify" || response.intent === "blocked") return response.explanation;
  if (response.result) {
    return response.result.row_count > 0
      ? `已生成并执行 SQL，返回 ${response.result.row_count} 行。你可以查看图表、表格、SQL 和召回上下文。`
      : "SQL 已执行，但结果为空。你可以检查 SQL 或召回上下文。";
  }
  if (!response.sql.trim()) return response.explanation || response.warnings[0] || "查询没有返回可执行 SQL。";
  return "已生成 SQL 草案，但没有执行结果。请检查 warning 和 SQL。";
}

function normalizeBusinessQuestion(question: string) {
  let normalized = question.trim();
  const prefixes = [
    { pattern: /^解释这段\s*SQL\s*的业务口径[:：]\s*/i, replacement: "" },
    { pattern: /^把这个查询按最近\s*\d+\s*天趋势展示[:：]\s*/i, replacement: "" },
    { pattern: /^请按最近\s*\d+\s*天每天趋势展示[:：]\s*/i, replacement: "" }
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

function memoryTypeLabel(type: AgentMemoryItem["memory_type"]) {
  const labels: Record<AgentMemoryItem["memory_type"], string> = {
    user_preference: "用户偏好",
    business_definition: "业务定义",
    semantic_correction: "语义修正",
    task_state: "任务状态",
    verified_query: "历史查询"
  };
  return labels[type] ?? type;
}

function namespaceLabel(type: AgentMemoryItem["namespace_type"]) {
  const labels: Record<AgentMemoryItem["namespace_type"], string> = {
    workspace: "工作区",
    user: "用户",
    thread: "会话"
  };
  return labels[type] ?? type;
}

function statusLabel(status: AgentMemoryItem["status"]) {
  const labels: Record<AgentMemoryItem["status"], string> = {
    candidate: "候选",
    evaluated: "已评估",
    approved: "已批准",
    rejected: "已拒绝",
    deprecated: "已废弃"
  };
  return labels[status] ?? status;
}

function permissionRequestStatusLabel(status: string) {
  const labels: Record<string, string> = {
    pending: "待审批",
    approved: "已批准",
    rejected: "已拒绝"
  };
  return labels[status] ?? status;
}

function permissionRequestPriorityLabel(priority: string) {
  const labels: Record<string, string> = {
    low: "低",
    normal: "普通",
    high: "高",
    urgent: "紧急"
  };
  return labels[priority] ?? priority;
}

function dateInputValue(value = "") {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  return new Date(time).toISOString().slice(0, 10);
}

function dueAtLabel(value = "") {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  return `截止 ${new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(new Date(time))}`;
}

function riskLabel(value: string) {
  const risk = value.toLowerCase();
  if (risk === "low") return "低";
  if (risk === "medium") return "中";
  if (risk === "high") return "高";
  return value || "未知";
}

function formatRelativeDate(value = "") {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "未知时间";
  const deltaMs = Date.now() - time;
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (deltaMs < minute) return "刚刚";
  if (deltaMs < hour) return `${Math.max(1, Math.round(deltaMs / minute))} 分钟前`;
  if (deltaMs < day) return `${Math.round(deltaMs / hour)} 小时前`;
  if (deltaMs < 7 * day) return `${Math.round(deltaMs / day)} 天前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(new Date(time));
}

function formatAbsoluteDate(value = "") {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "未知时间";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(time));
}

function formatDurationMs(value: unknown) {
  const ms = toNumber(value);
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

function formatPermissionRequest(request?: Partial<PermissionRequestPayload>) {
  if (!request) return "未识别到具体资源";
  const parts = [
    request.databases?.length ? `库 ${request.databases.join("、")}` : "",
    request.tables?.length ? `表 ${request.tables.join("、")}` : "",
    request.columns?.length ? `字段 ${request.columns.join("、")}` : ""
  ].filter(Boolean);
  return parts.length ? parts.join("；") : "未识别到具体资源";
}

function permissionResourceBody({
  database_name,
  table_name,
  column_name
}: {
  database_name?: string;
  table_name?: string;
  column_name?: string;
}) {
  const database = String(database_name ?? "").trim();
  const table = String(table_name ?? "").trim();
  const column = String(column_name ?? "").trim();
  return {
    databases: database ? [database] : [],
    tables: database && table ? [`${database}.${table}`] : [],
    columns: database && table && column ? [`${database}.${table}.${column}`] : []
  };
}

function formatCount(value: unknown) {
  return new Intl.NumberFormat("zh-CN", {
    notation: toNumber(value) >= 100000 ? "compact" : "standard",
    maximumFractionDigits: 1
  }).format(toNumber(value));
}

function formatCell(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return new Intl.NumberFormat().format(value);
  return String(value);
}

function formatJson(value: unknown) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toNumber(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatMetricValue(value: unknown) {
  const number = toNumber(value);
  const abs = Math.abs(number);
  const maximumFractionDigits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return new Intl.NumberFormat("zh-CN", {
    notation: abs >= 100000 ? "compact" : "standard",
    maximumFractionDigits
  }).format(number);
}

function formatCompactNumber(value: unknown) {
  return new Intl.NumberFormat("zh-CN", {
    notation: "compact",
    maximumFractionDigits: 1
  }).format(toNumber(value));
}

function formatPercent(value: number) {
  return new Intl.NumberFormat("zh-CN", {
    style: "percent",
    maximumFractionDigits: 1
  }).format(value);
}

function formatTokenCount(value: unknown) {
  return new Intl.NumberFormat("zh-CN", {
    notation: toNumber(value) >= 100000 ? "compact" : "standard",
    maximumFractionDigits: 1
  }).format(toNumber(value));
}

function formatUsageCost(summary: UsageSummary) {
  if (summary.cost_by_currency.length) {
    return summary.cost_by_currency.map(formatCurrencyCost).join(" / ");
  }
  return summary.calls ? "单价未配" : "0";
}

function formatCurrencyCost(cost: UsageCost) {
  const symbol = cost.currency === "USD" ? "$" : cost.currency === "CNY" ? "¥" : `${cost.currency} `;
  const digits = Math.abs(cost.total) < 1 ? 6 : 2;
  return `${symbol}${new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(cost.total)}`;
}

function compactUserId(userId: string) {
  if (userId.length <= 12) return userId;
  return `${userId.slice(0, 6)}...${userId.slice(-4)}`;
}

function truncateLabel(value: unknown, maxLength: number) {
  const text = formatCell(value);
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
