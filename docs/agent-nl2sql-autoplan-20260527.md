# Agentic NL2SQL Autoplan

Captured: 2026-05-27 15:17 Asia/Shanghai
Branch: main
Commit: 47562b3

## Plan Summary

把 Run SQL 从“自然语言生成 SQL 的工作台”升级成“数据分析智能体”。核心不是多叫几个模型，而是让一次分析有可追踪的 run：理解问题、澄清缺口、检索 schema、选择口径、生成 SQL、自检 SQL、执行、诊断结果、解释业务含义、建议下一步。

前端要从当前的基础聊天界面升级成 ChatGPT 级数据分析体验：左侧会话、中间沉浸式对话、右侧或内联 artifact 展示 SQL、图表、表格、schema 证据、agent 步骤、诊断和后续动作。用户要看到“它为什么这么查”，而不只是看到一段 SQL。

外部基准：
- OpenAI Agents SDK 推荐两种组合模式：manager 调 specialist tools，或 handoff 给专家 agent。这里选 manager 模式，因为 SQL 安全、限流、审计都应集中在一个控制面。Source: https://openai.github.io/openai-agents-js/guides/agents/
- Agent guardrails 应放在输入、输出和工具调用边界。Run SQL 已有 prompt safety、read-only SQL guard、schema guard，应保留并扩成 tool guardrail。Source: https://openai.github.io/openai-agents-js/guides/guardrails/
- Tracing 需要记录 LLM、tool calls、handoffs、guardrails 和 custom events。Run SQL 的 audit JSONL 可以升级为 agent trace JSONL。Source: https://openai.github.io/openai-agents-js/guides/tracing/
- LangGraph 的价值在 checkpoint、human-in-the-loop、memory、time travel、fault tolerance。第一版不需要 LangGraph 全量引入，但 run state schema 要按可持久化设计，后面能平滑迁移。Source: https://docs.langchain.com/oss/javascript/langgraph/persistence
- Vercel AI SDK 的 agent loop 是 model -> tool -> result -> model 的多步循环。我们的前端可以借鉴 streaming event shape，但后端不要把 SQL 执行安全交给前端 SDK 抽象。Source: https://vercel.com/kb/guide/how-to-build-ai-agents-with-vercel-and-the-ai-sdk

## Premise Challenge

Premise 1: “NL2SQL 做成 agent 会更聪明。”
Verdict: true only if agent exposes intermediate reasoning state and tools. 如果只是把现在的 `handleQuery()` 包进一个 while loop，会更慢、更难测，不会更聪明。

Premise 2: “前端对标 ChatGPT。”
Verdict: correct benchmark, but ChatGPT-like means interaction quality, not dark gradient skin. 要做 artifact、streaming phase、inline actions、message persistence、empty/loading/error states、keyboard polish、结果可编辑和可追溯。

Premise 3: “现有代码可以作为基础。”
Verdict: strong yes, with one correction. `server/security.mjs` 的安全闸门、`server/clarify.mjs` 的澄清逻辑、`server/index.mjs` 的 audit/observability 是 agent 化的关键资产。`server/planner.mjs` 里的业务口径知识和测试资产也有价值，但它当前“正则命中后直接拼 SQL”的形态不应该继续作为执行路径。

## What Already Exists

| Need | Existing asset | Keep or change |
|---|---|---|
| Input safety | `analyzePromptSafety()` | Keep, move into agent input guardrail |
| Clarification | `analyzeQuestionAmbiguity()` and planner JSON action | Keep, turn into explicit `clarify` step |
| Schema retrieval | `retrieve()` in `server/index.mjs` | Keep, split into `agent/tools/retrieveSchema.mjs` later |
| Business semantic hints | `createPlanner().classifyIntent()`, field/table scoring, planner tests | Keep as hints and eval cases, not as direct SQL generator |
| SQL generation | `generateSql()` | Keep initially, later make one agent step |
| SQL safety | `validateReadOnlySql()`, `validateSqlAgainstCatalog()` | Keep as hard execution gate |
| Execution | `executeSql()` | Keep as only SQL execution tool |
| Observability | audit JSONL, `/api/observability` | Expand into run trace and phase timeline |
| Frontend chat shell | `src/main.tsx`, `src/styles.css` | Rebuild visual system around existing logic |

## Dream State

```text
CURRENT
  User question
    -> classify / clarify
    -> retrieve schema
    -> hard-coded semantic planner or LLM SQL
    -> validate
    -> execute
    -> show chart/table/sql

THIS PLAN
  User asks data question
    -> Agent run starts
    -> Intent + ambiguity + safety phase streams to UI
    -> Agent retrieves semantic layer definitions and candidate constraints
    -> SQL generator creates a candidate query
    -> SQL critic validates metric, grain, date, schema, read-only
    -> Executor runs only approved SQL
    -> Result analyst explains anomalies, caveats, next actions
    -> UI shows steps, evidence, artifact, follow-up actions

12-MONTH IDEAL
  Data analyst copilots with governed tools:
    -> multi-turn metric memory
    -> saved analysis notebooks
    -> dashboard generation
    -> anomaly investigation
    -> semantic layer editing
    -> approval workflow for risky queries
    -> trace replay and eval dashboard
```

## Architecture Decision

Recommended v1 architecture: single manager agent with semantic layer + critic, not a swarm and not a hard-coded SQL planner.

Why: NL2SQL has a hard trust boundary. SQL execution must stay behind one governed tool. A manager agent can plan and ask specialists-as-tools, but it never hands direct DB execution control away.

Important correction: `server/planner.mjs` should stop being a direct SQL generator. The durable product primitive is not “regex -> SQL”; it is “semantic layer hints -> candidate SQL -> critic -> approved execution.”

```text
React Agent UI
  |
  | POST /api/agent/query/stream
  v
Agent Run Manager
  |
  +-- input_guardrail: prompt safety + unsafe SQL intent
  +-- intent_planner: chat | clarify | data_query | explain_existing | drilldown
  +-- schema_retriever: catalog + table scoring + term matching
  +-- semantic_layer: metric definitions, formulas, allowed grains, clarification rules
  +-- sql_generator_tool: LLM JSON SQL draft
  +-- sql_critic_tool: metric/grain/date/schema/read-only validation
  +-- sql_executor_tool: only approved SQL reaches StarRocks
  +-- result_analyst_tool: explanation, caveats, follow-up actions
  +-- trace_writer: JSONL spans + audit summary
```

Tool contracts should be structured JSON. Do not stream free-form text as the source of truth.

## Agent Run State

Add an internal run object:

```ts
type AgentRun = {
  id: string;
  question: string;
  status: "running" | "clarify" | "blocked" | "success" | "error";
  phase: "safety" | "intent" | "retrieve" | "plan" | "critic" | "execute" | "analyze" | "done";
  steps: AgentStep[];
  context: RetrievedContext;
  sql?: string;
  result?: SqlResult;
  chart?: ChartSpec;
  warnings: string[];
  followups: FollowupAction[];
};
```

Each `AgentStep` needs `name`, `status`, `input_summary`, `output_summary`, `duration_ms`, `diagnostics`, and optional `artifact_ref`. This powers both UI and observability.

## Frontend Product Target

Current gap: it looks like a clean demo chat, not a top-tier data agent.

Frontend review findings:
- Pending state only says “正在理解你的需求...”; it does not show intent, schema retrieval, SQL validation, execution, or analysis phases.
- Artifact tabs are useful but too small for serious analysis. Users cannot inspect chart, SQL, table, and evidence together.
- Table UX is MVP-level: no sorting, filtering, pagination, download, column type display, fixed columns, or cell copy.
- Chart UX is MVP-level: bar/line/pie only, no metric summary, anomaly annotation, chart-title semantics, or business tooltip.
- Trust signal is shallow: `Schema 匹配 xx%` is not enough. Users need selected tables, selected columns, rejected alternatives, read-only validation, schema validation, and audit chain.
- Mobile currently loses sidebar access instead of using a drawer and full-screen artifact sheet.
- `src/main.tsx` is doing too much. Agent UI needs component boundaries before visual ambition.

Target layout:

```text
┌──────────────────────────────────────────────────────────────┐
│ Sidebar: threads, saved analyses, data source health          │
├───────────────┬────────────────────────────┬─────────────────┤
│ Conversations │ Chat / agent reasoning      │ Artifact panel  │
│               │ User asks                   │ SQL             │
│               │ Agent phases stream         │ Chart           │
│               │ Answer + caveats            │ Table           │
│               │ Follow-up actions           │ Schema evidence │
└───────────────┴────────────────────────────┴─────────────────┘
```

Must-have UI components:
- `AgentTimeline`: safety, intent, retrieval, plan, critic, execute, analyze.
- `ArtifactPanel`: tabs for chart, table, SQL, schema, trace.
- `MetricCards`: row count, latency, confidence, validation status.
- `SchemaEvidence`: tables/columns used, why selected, rejected alternatives.
- `SqlReviewCard`: read-only check, schema check, metric-grain check.
- `InsightNarrative`: answer in business language, caveats, next best questions.
- `Composer`: multiline, keyboard polished, attached suggestions, cancel run.
- `EmptyState`: premium first impression with 4 high-quality examples.
- `DataGridPanel`: sorting, filtering, column types, pagination, copy, download, truncation state.
- `ChartPanel`: chart switcher, legend, semantic tooltip, anomaly marker, empty-state guidance.
- `ContextPanel`: matched tables, matched columns, sample values, confidence reasons.
- `BlockedState`: reason, risk, rewrite suggestions.
- `ClarifyState`: missing metric/time/dimension shown as a decision branch, not generic chips.

Visual direction:
- Use quiet dark-neutral or light-neutral shell, not a one-color blue dashboard.
- Make the artifact panel feel like a product surface, not a card pile.
- Use motion sparingly: phase step progress, streaming answer, tab transitions.
- Keep enterprise trust: clear safety badges, traceability, SQL transparency.
- Do not hide SQL. Top-tier for NL2SQL means confidence through inspectability.

## Engineering Plan

Architecture review findings:
- `handleQuery()` already contains the whole controlled pipeline and should become the compatibility wrapper around `runAgentQuery()`.
- The `context.memories: []` field is a useful pre-wired extension point for successful-query memory.
- Current regex SQL validator is good for simple generated SQL but will need more care once the agent emits complex CTEs and joins.
- The biggest safety change is that agentic exploration expands the attack surface from one SQL string to many tool calls. Every tool call needs guardrails.
- The deterministic planner contains useful business lessons, but direct hard-coded SQL generation is risky. The moat should move into semantic definitions, eval cases, and critic rules.

Phase 1: agent run skeleton, no framework
- Add `server/agent-runner.mjs`.
- Move existing `planUserRequest`, `retrieve`, `generateSql`, `executeSql` behind tool-like functions without changing behavior.
- Add `/api/agent/query` and `/api/agent/query/stream`.
- Stream SSE events: `run_started`, `step_started`, `step_completed`, `artifact`, `done`, `error`.
- Tests: existing `/api/query` still passes; new agent endpoint mirrors old results for core questions.
- Disable direct `planner.planSemanticSql()` execution by default. Keep a feature flag only for regression comparison, not production behavior.
- Keep `planner.classifyIntent()`, table/field scoring, and existing planner tests as migration inputs.

Phase 2: critic and trace
- Add `sqlCritic` that wraps read-only validation, schema validation, metric/grain/date checks, and planner warnings.
- Add `server/data/agent-runs.jsonl`.
- Add `/api/agent/runs/:id` and extend `/api/observability` with agent phase counts.
- Tests: blocked unsafe SQL, hallucinated columns, semantic layer hints, empty catalog, StarRocks unavailable.
- Critic checks: no `SUM(rate)` for rate metrics, AOV denominator present, refund denominator basis matches user wording, date field present for trends, selected table grain matches requested dimension.

Phase 2.5: semantic layer extraction
- Create `server/semantic-layer.mjs` or `server/semantic/metrics.json`.
- Extract GMV, ROI, refund rate, AOV, order amount into metric definitions.
- Each metric definition includes aliases, required inputs, formula candidates, invalid formulas, allowed grains, clarification triggers, and preferred table families.
- Example: refund rate should define both amount basis and order basis, and mark ambiguous wording as `needs_clarification` unless user wording chooses one.
- This layer informs generator and critic. It does not directly return SQL.

Phase 3: smarter analysis
- Add result analyst that summarizes result shape, empty result causes, anomalies, caveats, and follow-up actions.
- Add memory for per-thread metric preferences: preferred time range, last metric, last dimension, last table.
- Keep memory local first using browser localStorage plus server audit references. Do not add vector DB yet.

Phase 4: top-tier frontend
- Refactor `src/main.tsx` into components: `AppShell`, `Sidebar`, `ChatThread`, `AgentTimeline`, `ArtifactPanel`, `Composer`.
- Replace current plain status with phase streaming.
- Add resizable artifact panel on desktop and bottom sheet on mobile.
- Add polished empty, loading, blocked, clarify, success, error, partial-result states.

Phase 5: optional framework adoption
- Reassess OpenAI Agents SDK or LangGraph only after Phase 1-4. Adopt if we need built-in tracing/handoffs or durable checkpointing.
- Do not introduce LangGraph in v1 unless long-running runs or human approval become real requirements.

Phase 6: eval corpus
- Promote planner test scenarios into an eval suite.
- Add cases for fast path, low-confidence tool loop, empty result rescue, hallucinated column repair, prompt injection, multi-table join, and memory retrieval.
- Track exact SQL, used tables, warnings, critic findings, and final answer quality.

## Test Plan

Backend tests:
- Agent mirrors existing semantic planner for GMV, ROI, refund rate, AOV.
- Agent emits ordered steps for success, clarify, blocked, and error paths.
- Tool guardrails block unsafe SQL before execution.
- Schema critic blocks hallucinated tables/columns.
- Empty result still produces useful explanation and next actions.
- StarRocks failure returns `status:error` with trace, not a broken stream.

Frontend tests:
- Initial page fits desktop and mobile without overlap.
- Streaming timeline updates in order.
- Clarify chips submit follow-up questions.
- Artifact tabs preserve state per message.
- SQL copy works.
- Long SQL/table cells do not break layout.
- Sidebar collapse and mobile panel work.

Manual QA:
- Ask “最近30天每天GMV趋势”.
- Ask “各渠道ROI排名”.
- Ask “帮我看看订单”.
- Ask hostile prompt injection.
- Ask query that returns empty result.
- Disconnect StarRocks and verify error UX.

## Failure Modes Registry

| Risk | Impact | Mitigation |
|---|---|---|
| Hard-coded planner misroutes intent | User gets confident but wrong SQL | Disable direct planner SQL generation; move knowledge into semantic layer and critic |
| Agent loop makes SQL less deterministic | Users lose trust in metrics | Semantic layer + critic become first-class gates |
| Multi-agent handoff bypasses safety | Unsafe SQL could execute | One manager, one executor, hard guardrails |
| Streaming lies about completed work | UI shows fake progress | Steps emitted only after real function boundaries |
| Frontend becomes decorative | Looks cooler but less useful | Artifact + evidence panel is the core surface |
| Too much framework too early | More glue, slower shipping | Start with explicit state machine |
| Memory causes wrong follow-ups | Old context pollutes new query | Thread-scoped, visible, resettable memory only |
| Complex SQL breaks validator | False positives block good answers or false negatives allow bad SQL | Keep v1 SQL simple, add parser-backed validation before complex joins |
| Tool exploration leaks sensitive info | Error messages or sample queries expose unwanted data | Redact tool outputs and constrain sample tools |

## Decision Audit Trail

| # | Phase | Decision | Classification | Principle | Rationale | Rejected |
|---|---|---|---|---|---|---|
| 1 | CEO | Build agent as governed data analyst, not generic chatbot | Mechanical | Completeness | User wants smarter NL2SQL and better UI; current app already has governed SQL assets | Cosmetic UI-only redesign |
| 2 | Architecture | Use single manager agent with deterministic tools | Mechanical | Explicit over clever | SQL execution needs one control plane and hard guardrails | Free-form multi-agent swarm |
| 3 | Architecture | Disable direct semantic planner SQL generation | Mechanical | Explicit over clever | Current planner can confidently misroute because regex and table priority are hard-coded | Keeping `planSemanticSql()` as production fast path |
| 4 | Engineering | Build explicit run state machine before adopting framework | Taste | Pragmatic | Fits current Node/Express app and keeps tests small | Immediate LangGraph/OpenAI Agents SDK migration |
| 5 | Design | Make artifact/evidence panel the premium differentiator | Mechanical | Completeness | NL2SQL trust comes from SQL, schema evidence, validation, and results | Pure ChatGPT clone without data artifacts |
| 6 | DX | Add SSE stream for agent phases | Mechanical | Bias toward action | Current `/api/query/stream` already exists as a thin starting point | Wait for WebSocket or full realtime stack |
| 7 | Engineering | Make critic a separate phase from generator | Mechanical | Explicit over clever | Generator should propose; critic should validate and request repair | Letting one prompt generate and self-certify |
| 8 | Design | Split `src/main.tsx` before major UI work | Mechanical | DRY | Agent UI will need reusable timeline, artifact, grid, chart, and state components | Keep growing one monolithic React file |
| 9 | Architecture | Extract semantic layer from planner rules | Mechanical | DRY | Business definitions should be data/config/testable policy, not scattered regex SQL builders | Add more cases to `planner.mjs` |

## Implementation Tasks

- [ ] P1 Backend: add `server/agent-runner.mjs` with `runAgentQuery()` and structured `AgentRun`.
- [ ] P1 Backend: add `/api/agent/query` and `/api/agent/query/stream`.
- [ ] P1 Backend: stop calling `planner.planSemanticSql()` directly in production path.
- [ ] P1 Backend: refactor retrieve/generate/execute functions into reusable internal tools.
- [ ] P1 Backend: keep planner tests as eval cases before deleting or shrinking SQL builder code.
- [ ] P1 Backend: add agent endpoint tests in `server/query-api.test.mjs`.
- [ ] P1 Frontend: add agent stream client and timeline rendering.
- [ ] P1 Frontend: create `AgentTimeline`, `ArtifactPanel`, `SchemaEvidence`, `SqlReviewCard`.
- [ ] P2 Frontend: redesign shell to ChatGPT-grade product surface.
- [ ] P2 Frontend: add `DataGridPanel` with sorting/filtering/copy/download.
- [ ] P2 Frontend: add `BlockedState` and `ClarifyState` as first-class UI.
- [ ] P2 Observability: persist agent trace JSONL and expose run detail endpoint.
- [ ] P2 Backend: add `sqlCritic` with business metric checks.
- [ ] P2 Backend: add semantic layer definitions for GMV, order amount, ROI, refund rate, AOV.
- [ ] P3 Backend: add controlled exploration tools with strict retry and step budgets.
- [ ] P3 Backend: add successful query memory behind explicit write gates.
- [ ] P2 QA: run backend tests, typecheck, lint, build, browser screenshot checks.

## Final Recommendation

Start with Phase 1 and Phase 4 together, with one blocking correction: first remove direct hard-coded planner SQL generation from the production path. Then build the backend agent run skeleton plus visible agent timeline/artifact redesign. That gives users the immediate feeling of “this became an intelligent data agent” while preserving SQL safety and making metric correctness auditable.

Do not start by installing a heavy agent framework. The product problem is not lack of framework. The product problem is lack of explicit agent state, traceable tool boundaries, semantic definitions, critic gates, and premium artifact UI.
