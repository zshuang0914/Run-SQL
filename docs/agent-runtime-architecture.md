# Run SQL Agent Runtime Architecture

Captured: 2026-05-28 Asia/Shanghai

## Why This Exists

Current Run SQL has an agent-shaped API, but not a real agent runtime yet. The current flow is:

```text
POST /api/agent/query
  -> runAgentQuery()
  -> handleQuery()
  -> classify / clarify / retrieve schema
  -> generate SQL
  -> critic
  -> execute
  -> return response
```

That is a controlled NL2SQL pipeline wrapped in an agent run object. It is useful, but it does not yet have independent planning, skill routing, tool discovery, iterative tool calls, or a durable trace. The next architecture should make those concepts explicit without losing the safety gates already working today.

## Target Agent Flow

```mermaid
sequenceDiagram
  participant User
  participant Agent
  participant LLM
  participant Skill
  participant MCP
  participant Tool

  User->>Agent: Query
  Agent->>Agent: Create run and load memory/context
  Agent->>LLM: Identify intent and draft task plan
  LLM-->>Agent: Plan with required capabilities
  Agent->>Agent: Select matching skills
  Agent->>Skill: Invoke skill with run context
  Skill->>Skill: Read skill policy and local context
  Skill->>LLM: Fill concrete tool parameters
  LLM-->>Skill: Tool call arguments
  Skill->>MCP: Discover/select tool
  MCP->>Tool: Execute tool API
  Tool-->>MCP: Tool result
  MCP-->>Skill: Structured result
  Skill->>Skill: Validate and format result
  Skill-->>Agent: Skill result
  Agent->>Agent: Decide continue, clarify, block, or answer
  Agent->>LLM: Generate final user-facing answer
  LLM-->>Agent: Final answer
  Agent-->>User: Answer + artifacts
```

## Product Rule

Internal agent machinery should not leak into normal chat. Users should see the answer, clarification options, blocked reason, SQL, table, chart, and evidence artifacts. Agent steps, tool calls, and traces are for diagnostics, observability, and optional developer/debug views.

## Current Implementation Status

Completed in the current cut:

- Local tool contracts are in `server/tools/*`.
- Run SQL skills are in `server/skills/*` and are selected by a skill registry.
- Agent runtime is in `server/agent/runtime.mjs`.
- Ordered agent steps live in `server/agent/steps.mjs`.
- Durable JSONL traces live in `server/agent/trace-store.mjs`.
- Tool-call tracing is wrapped by `server/agent/tool-router.mjs`.
- `/api/agent/query` and `/api/agent/query/stream` run through the Agent Runtime.
- `/api/agent/traces` exposes recent trace events for diagnostics.
- The frontend keeps agent run details internal and does not render the Agent run card to normal users.

Still pending:

- MCP adapter behind the tool router.
- Controlled repair loop after critic or execution failure.
- Payment-channel semantic and critic rules.
- Optional developer/debug trace UI.

## Core Runtime Objects

```ts
type AgentRun = {
  id: string;
  status: "running" | "success" | "clarify" | "blocked" | "error";
  phase: string;
  question: string;
  conversation_id?: string;
  plan?: AgentPlan;
  steps: AgentStep[];
  artifacts: AgentArtifact[];
  final_response?: QueryResponse;
  created_at: string;
  completed_at?: string;
};

type AgentPlan = {
  intent: "chat" | "data_query" | "clarify" | "explain_sql" | "diagnose_result";
  goal: string;
  required_skills: string[];
  tool_policy: "no_tools" | "read_only_tools" | "sql_execute_allowed";
  stop_conditions: string[];
};

type AgentStep = {
  id: string;
  skill?: string;
  tool?: string;
  status: "running" | "completed" | "blocked" | "error" | "skipped";
  input_summary: string;
  output_summary: string;
  diagnostics: Record<string, unknown>;
  started_at: string;
  completed_at?: string;
};

type AgentArtifact = {
  id: string;
  kind: "sql" | "table" | "chart" | "schema_evidence" | "critic_report" | "trace";
  title: string;
  data: unknown;
};
```

## Module Boundaries

```text
server/agent/
  runtime.mjs          Agent run loop and phase control
  planner.mjs          LLM task planning and stop condition decisions
  skill-registry.mjs   Skill lookup and routing
  trace-store.mjs      JSONL trace persistence and retrieval
  tool-router.mjs      Local tool facade, later MCP adapter

server/skills/
  nl2sql.mjs           Orchestrates schema, semantic, generation, critic, execution
  clarify.mjs          Turns ambiguity into user choices
  result-analysis.mjs  Explains result shape, caveats, anomalies, followups
  semantic-metric.mjs  Resolves metric definitions and grain rules

server/tools/
  catalog.mjs          searchTables, describeTable
  semantic.mjs         resolveMetric, listMetrics
  sql-generator.mjs    generate candidate SQL
  sql-critic.mjs       read-only, schema, metric, grain, dimension checks
  sql-executor.mjs     only approved StarRocks execution
  audit.mjs            write audit and observability events
```

## Skill Contracts

Skills are policy-bearing modules. A skill decides which tools it is allowed to call, validates tool results, and returns a structured result to the Agent. It should not write directly to the HTTP response.

```ts
type Skill = {
  name: string;
  description: string;
  canHandle(input: SkillInput): boolean;
  run(input: SkillInput, context: SkillContext): Promise<SkillResult>;
};

type SkillResult = {
  status: "success" | "clarify" | "blocked" | "error";
  summary: string;
  artifacts: AgentArtifact[];
  diagnostics: Record<string, unknown>;
  next_actions: Array<"continue" | "ask_user" | "block" | "final_answer">;
};
```

Initial skills:

| Skill | Purpose |
|---|---|
| `clarify` | Ask for missing metric, time range, dimension, or business basis. |
| `nl2sql` | Main data-query skill. Plans schema retrieval, semantic resolution, SQL generation, critic, execution. |
| `semantic_metric` | Resolves GMV, order amount, refund rate, ROI, AOV, payment-channel semantics. |
| `result_analysis` | Explains returned rows, empty results, anomalies, caveats, and follow-up questions. |
| `sql_repair` | Later phase: repair SQL after critic or execution failure. |

## Tool Contracts

Start with local tools, but make every contract MCP-compatible: JSON input, JSON output, no hidden process state required.

```ts
type ToolResult<T> = {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
  diagnostics?: Record<string, unknown>;
};
```

Recommended first tools:

```text
catalog.search_tables({ question, top_k })
catalog.describe_table({ schema_name, table_name })
semantic.resolve_question({ question })
semantic.resolve_metric({ metric_id, question })
sql.generate({ question, schema_context, semantic_hints })
sql.critic({ question, sql, catalog, semantic_hints })
sql.execute({ sql, max_rows })
audit.write_trace({ run_id, step })
```

## MCP Position

MCP should sit behind `tool-router.mjs`, not inside product logic. Product skills call logical tools. The router decides whether the implementation is:

- local in-process function
- local MCP server
- remote MCP server
- future external warehouse/catalog service

This keeps the NL2SQL skill stable even when tool transport changes.

```text
Skill
  -> toolRouter.call("catalog.search_tables", input)
    -> localCatalogTool(input) today
    -> MCP catalog server tomorrow
```

## NL2SQL Skill Flow

```mermaid
flowchart TD
  A["nl2sql skill receives question"] --> B["Resolve semantic question"]
  B --> C["Search catalog tables and columns"]
  C --> D["Build SQL generation context"]
  D --> E["Generate candidate SQL"]
  E --> F["Critic: read-only check"]
  F --> G["Critic: catalog table/column check"]
  G --> H["Critic: metric formula, grain, dimension check"]
  H --> I{"Passes critic?"}
  I -->|No| J["Return blocked or ask sql_repair"]
  I -->|Yes| K{"Execution allowed?"}
  K -->|No| L["Return planned SQL artifact"]
  K -->|Yes| M["Execute SQL"]
  M --> N["Infer chart and table artifact"]
  N --> O["Return skill result"]
```

## The Payment Channel Failure Mode

The recent failure is a good architecture test:

User asked for payment-channel refund performance. Generated SQL used `dwd_order_fact.channel_name`, which is order channel, not payment channel. Correct semantics require `dwd_payment_fact.pay_channel` and likely joining order/refund facts.

This should be caught in two places:

1. Semantic layer: `支付渠道` is not generic `渠道`.
2. SQL critic: if the question asks payment channel, generated SQL must reference `pay_channel` and `dwd_payment_fact`; `channel_name` alone is a blocker.

This is not only a planner issue. It is a missing semantic rule plus a missing critic rule.

## Migration Plan

### Phase 1: Toolize Current Pipeline

No MCP yet. Extract current functions into local tools with contracts.

- Move schema retrieval into `server/tools/catalog.mjs`.
- Move SQL generation into `server/tools/sql-generator.mjs`.
- Move SQL execution into `server/tools/sql-executor.mjs`.
- Keep existing `/api/query` behavior unchanged.
- `handleQuery()` becomes a compatibility wrapper around local tool calls.

Acceptance:

- Existing backend tests pass.
- `/api/query` response contract stays stable.
- Each tool has focused unit tests.

### Phase 2: Add Skill Registry

Add `server/agent/skill-registry.mjs` and route data queries through `nl2sql` skill.

- `runAgentQuery()` invokes Agent Runtime.
- Runtime selects `clarify`, `nl2sql`, or `result_analysis`.
- Skills return artifacts, not HTTP responses.

Acceptance:

- Agent run trace records skill names and tool calls.
- Frontend still shows only user-facing answer/artifacts.

### Phase 3: Add Critic Rules Before More Planning

Add semantic-dimension guardrails before adding richer SQL generation.

- Payment channel must use `pay_channel`.
- Brand must not fall back to channel.
- ROI must not sum/avg precomputed ROI.
- AOV must include order denominator.
- Refund rate must match amount basis vs order basis.

Acceptance:

- Failed generated SQL is blocked with actionable findings.
- The system prefers asking/blocked over confidently wrong SQL.

### Phase 4: Introduce Tool Router MCP Adapter

Keep local implementations, add a router abstraction.

- `toolRouter.call(name, input)`
- local adapter first
- MCP adapter later

Acceptance:

- One tool can be swapped to MCP without changing skill code.
- Tool results keep the same JSON contract.

### Phase 5: Agent Loop and Repair

Allow controlled multi-step loops.

- Max tool calls per run.
- Max repair attempts.
- Stop on repeated critic failure.
- Clarify when missing business basis cannot be inferred.

Acceptance:

- SQL generation can repair hallucinated columns.
- Unsafe SQL never reaches executor.
- Trace shows each attempt.

## First Code Cut

The first safe implementation cut should be:

1. Create `server/tools/catalog.mjs` and move retrieval helpers there.
2. Create `server/tools/sql-executor.mjs` and move execution helpers there.
3. Create `server/tools/sql-generator.mjs` around existing `generateSql()`.
4. Keep `handleQuery()` as the orchestrator for now.

Do not add MCP in the first cut. MCP becomes valuable after contracts are stable.
