# Run SQL NL2SQL Platform

Enterprise-style local NL2SQL workbench for StarRocks. It combines schema retrieval, a single governed SQL execution tool, SQL safety checks, audit logging, and a React analytics UI.

The query planner includes two pre-generation guards:

- Ambiguity guard: if a request is missing a concrete metric, time range, or comparison dimension, the app asks a clarification question before generating SQL.
- Prompt-safety guard: instruction override, hidden-prompt/secret exfiltration, multi-statement, and mutating-SQL attempts are blocked before any LLM call or SQL generation. The guard normalizes Unicode, invisible characters, spaced-out hostile keywords, and SQL-comment separators before classification.

生成 SQL 在到达 StarRocks 前还会经过两道确定性执行闸门：read-only SQL guard 拦截写入、变更和多语句提交；schema-aware catalog guard 拦截 loaded catalog 中不存在的表或字段引用。如果 catalog 为空，schema guard 会跳过阻断，确保初始化和 `SHOW DATABASES` smoke check 仍可执行。

内置 semantic planner 会优先接管高频关键口径，避免 LLM 在明确的业务问题上漂移到空宽表或错误字段。例如最近 N 天每日 GMV 趋势会固定使用订单日汇总表、显式日期窗口，并优先使用实付口径 `actual_amount AS gmv`；如果用户明确询问“订单金额”，则保留原始下单口径 `order_amount`。GMV/订单金额按渠道、品类、品牌、城市、地区、门店或用户分层拆分时，会选择 catalog 中真实匹配该维度的字段，保留最近 N 天窗口并按指标降序返回；不会因为表里只有 `channel_name` 这类泛化名称字段，就把品牌、城市或用户分层问题误按渠道聚合。品类 GMV 排名会优先使用有数据的品类订单汇总表，并在用户给出最近 N 天时保留同样的日期窗口。营销 ROI 会优先使用 `ads.ads_marketing_roi`，按渠道或按天聚合时使用 `SUM(GMV) / SUM(投放花费)` 重新计算加权 ROI，而不是直接 `SUM(roi)`；当问题要求“各营销活动”的曝光、点击、下单用户、订单金额和 ROI 时，会优先使用活动级营销汇总表，且不会因为问题里同时出现“客单价”就误路由到品类客单价 planner。退款率会区分金额退款率和订单退款率：默认按 `SUM(refund_amount) / SUM(actual_amount 或 GMV)` 计算金额退款率；用户明确询问“订单退款率”时，使用退款订单数除以总订单数；按品类、渠道或日期聚合时都重新计算分子/分母，避免直接 `SUM(refund_rate)` 或把退款金额口径误当成订单口径。客单价会按 `SUM(actual_amount 或 GMV) / 订单数` 重新计算；明细表使用 `COUNT(DISTINCT order_id)`，汇总表优先使用 `paid_order_count` 或 `order_count`，不会把购买用户数、人均价值或预计算均值当作分母。

后端通过进程内 handler 暴露 `/api/query` 契约，测试可以在不绑定 localhost、不连接 StarRocks 的情况下验证 blocked、clarify 和 planned-data 响应。

审计日志现在还能通过 `/api/observability` 聚合为轻量可观测性摘要，包含最近请求的 blocked/clarify/error/success 比率、prompt-safety reason 分布、clarification reason 分布和最近被拦截/澄清的问题样本。每个 `/api/query` 响应也会返回 `diagnostics`，便于测试和前端区分安全拦截、澄清原因与 schema 召回置信度。开发者链路追踪默认保留本地 JSONL，同时可以把 agent run、tool、LLM generation、token/cost 和用户反馈导出到 Langfuse；普通用户聊天界面不展示内部链路。

智能体现在包含受治理的会话记忆层：前端会随请求发送最近会话的压缩摘要，后端会把“按渠道拆一下”“看趋势”这类追问改写成独立数据问题。旧的 `verified_query_memory` 已从线上上下文下线，点赞不会再把历史 SQL 模板注入 prompt；后续长期记忆会按用户偏好、业务定义、任务状态和语义修正分层建设。所有上下文只作为证据，不会绕过只读网关、schema validation 或 SQL critic。

NL2SQL 主链路运行在 LangGraph `StateGraph` 上，并支持 checkpoint。默认使用 `LANGGRAPH_CHECKPOINT_PROVIDER=postgres`，本地由 `docker compose` 启动独立 `langgraph-postgres`，生产环境应替换为托管 Postgres 连接串和强密码。这样 graph state 可以跨 API 进程重启保留，为 human-in-the-loop、失败恢复和执行回放提供基础。每次 data query 会优先使用 `conversation_id` 作为 LangGraph `thread_id`，也会在响应 `diagnostics.checkpoint` 中返回当前 checkpoint 状态。

SQL 执行前的人审使用 LangGraph 原生 `interrupt`。默认 `LANGGRAPH_HITL_SQL_REVIEW=off`，不会打断现有查询；请求显式传 `require_human_review=true` 时会暂停在 `human_review` 节点。生产环境可以设置 `LANGGRAPH_HITL_SQL_REVIEW=risky`，在 schema 置信度低、SQL 有 warning、发生修复或多表 join/union 时暂停；设置为 `all` 则所有执行型 SQL 都需要审批。审批通过或拒绝后调用 `POST /api/agent/nl2sql/resume`，传入 `conversation_id` 或 `thread_id`、`decision=approve|reject`，系统会从 checkpoint 恢复，而不是重新从头生成 SQL。

临时故障恢复也走 LangGraph checkpoint。默认 `LANGGRAPH_RETRY_ON_FAILURE=true`，并把 `context_resolve`、`sql_generate`、`sql_execute` 作为可重试节点；只有请求带有稳定 `conversation_id/thread_id` 且 checkpointer 可用时才会生效。生产默认还会对 `timeout`、`network`、`rate_limit`、`service_unavailable`、`db_transient` 这类瞬时故障做自动重试，参数由 `LANGGRAPH_AUTO_RETRY`、`LANGGRAPH_RETRY_MAX_ATTEMPTS`、`LANGGRAPH_RETRY_INITIAL_DELAY_MS`、`LANGGRAPH_RETRY_BACKOFF_MULTIPLIER`、`LANGGRAPH_RETRY_MAX_DELAY_MS` 和 `LANGGRAPH_RETRY_JITTER_MS` 控制。自动重试耗尽后会返回 `diagnostics.decision=failed_retryable`、`diagnostics.failure.node/category/retry` 和 `next_actions=["retry"]`；后台服务可调用 `POST /api/agent/nl2sql/retry` 传入同一个 `conversation_id` 或 `thread_id`，系统会从失败节点继续，而不是重跑前面的 schema 召回和规划。`GET /api/agent/failures` 会列出当前失败 run，并附带 LangSmith trace 链接。

## Architecture

- Backend: Node.js + Express + mysql2, OpenAI-compatible LLM client, local schema index, JSONL audit store.
- Frontend: Vite + React + Recharts + Lucide icons.
- Database target: StarRocks/MySQL protocol on `localhost:9030`.
- Design principle: context-first retrieval plus one read-only `run_sql` tool, inspired by Vanna's streaming table/chart workflow and Vercel d0's simpler tool surface.
- Enterprise platform direction: borrow LibreChat's backend chat/agent/tool structure, Open WebUI's enterprise permission/admin model, and LobeHub/LobeChat's frontend interaction patterns while keeping Run SQL's governed SQL executor. See `docs/enterprise-platform-architecture.md`.

## Quick Start

```bash
cp .env.example .env
npm install
docker compose up -d langgraph-postgres qdrant
npm run dev
```

Open http://localhost:5173 for the Run SQL chat app. The Vite dev server proxies API requests to the NL2SQL API on http://localhost:8001.

The vector knowledge base has a separate developer console on http://localhost:5174. It is intentionally split from the user-facing Run SQL chat UI, and exposes Qdrant points as a structured table plus semantic search.

## LLM Configuration

The backend supports Qwen/DashScope or any OpenAI-compatible chat completion endpoint.

```bash
DASHSCOPE_API_KEY=your-dashscope-key
OPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
OPENAI_MODEL=qwen3.7-plus
LLM_FALLBACK_MODELS=deepseek-v4-flash
DEEPSEEK_API_KEY=your-deepseek-key
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
NL2SQL_LLM_TIMEOUT_MS=300000
```

You can also use `QWEN_API_KEY`, `QWEN_MODEL`, and `QWEN_BASE_URL`; or keep the `OPENAI_*` names for any compatible provider. `LLM_FALLBACK_MODELS` is a comma-separated backup list; the backend tries `deepseek-v4-flash` only after the primary model fails, and records each attempt in usage/tracing. When the fallback model is served by DeepSeek, set `DEEPSEEK_API_KEY` and optionally `DEEPSEEK_BASE_URL`. If no API key is configured, or every configured model fails, Run SQL fails closed and does not generate a guessed SQL.

## Vector Knowledge Base

正式环境默认使用 Qdrant 作为独立向量知识库。后端会把 StarRocks catalog、表、字段、业务术语、semantic field，以及 `run_sql_warehouse` 导出的设计态血缘写入 Qdrant，并在 schema 召回时按 `workspace_id`、`catalog_fingerprint`、`embedding_model`、`kind`、`schema_name`、`table_name` 等 payload 过滤后做向量检索。

```bash
VECTOR_DB_PROVIDER=qdrant
QDRANT_URL=http://127.0.0.1:6333
QDRANT_API_KEY=
QDRANT_COLLECTION=run_sql_knowledge
QDRANT_WORKSPACE_ID=run-sql-default
RAG_EMBEDDING_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
RAG_EMBEDDING_MODEL=text-embedding-v4

# Defaults to ../run_sql_warehouse/artifacts/lineage.merged.json
WAREHOUSE_LINEAGE_ENABLED=true
WAREHOUSE_LINEAGE_PATH=
```

Run SQL 会把 lineage 作为事实源补充进 SQL 生成上下文：表用途、产出 job、上游表、粒度、加工模式、字段来源、人工维护的字段业务含义都会进入 prompt。Marquez 仍然用于可视化和审计，不作为 Run SQL 的唯一事实源。

## Governed Agent Memory

长期记忆默认存入 Postgres；本地未配置 Postgres 时才使用 `server/data/memory-store.jsonl` 兜底。生产上下文记忆使用通用表 `runsql_agent_memory_items`，按 `workspace`、`user`、`thread` 三层 namespace 主动召回；旧的 `runsql_memory_items` / `verified_query_memory` 会迁移为 `memory_type=verified_query` 只做审计和离线实验，不再进入线上 prompt。

当前生产策略：

- 点赞只记录原始反馈和观测事件，不会自动生成 SQL 模板记忆。
- 点踩仍会进入 reflection/eval 队列；如果反馈里有明确纠错语句，会额外生成 `semantic_correction` 候选，但不会自动进入 prompt。
- 历史 `runsql_memory_items` / `verified_query` 数据只保留给审计和迁移，不进入 prompt，也不会刷新进 Qdrant。
- 线上请求会先使用短期会话记忆，再构建 `agent_context`，把“继续看趋势”“按渠道拆一下”这类追问改写成完整问题。
- 第一阶段支持 4 类生产记忆：`user_preference`、`business_definition`、`semantic_correction`、`task_state`。
- 记忆写入走旁路治理：`thread/task_state` 自动短期保存；明确的低风险 `user_preference` 可自动批准；`business_definition` 和 `semantic_correction` 默认进入候选，审批后才会影响线上生成。
- 如果新的用户偏好和已批准偏好冲突，例如默认时间范围从最近30天改成最近7天，新记录会被降级为 `candidate`，不会覆盖线上上下文。

```bash
MEMORY_STORE_PROVIDER=postgres
MEMORY_STORE_POSTGRES_URL=postgresql://runsql:runsql_checkpoint_dev@127.0.0.1:15432/runsql_langgraph
MEMORY_STORE_POSTGRES_MAX_CONNECTIONS=5
ENABLE_VERIFIED_QUERY_MEMORY=false
ENABLE_LEGACY_QUERY_PATTERN_MEMORY=false
AGENT_MEMORY_TOP_K=8
AGENT_MEMORY_AUTO_WRITE=true
AGENT_MEMORY_TASK_TTL_HOURS=168
MEMORY_AUTO_EVALUATE_VERIFIED_QUERIES=true
MEMORY_AUTO_APPROVE_VERIFIED_QUERIES=true
MEMORY_AUTO_APPROVE_REQUIRE_EXECUTION=true
MEMORY_AUTO_APPROVE_MIN_CONTEXT_CONFIDENCE=0.65
MEMORY_AUTO_APPROVE_MAX_RISK=low
MEMORY_AUTO_APPROVE_ALLOW_WARNINGS=false
```

`ENABLE_VERIFIED_QUERY_MEMORY` 和 `ENABLE_LEGACY_QUERY_PATTERN_MEMORY` 只保留给旧数据迁移或离线实验，生产环境保持 `false`。

通用记忆建议这样分层：

- `workspace/business_definition`: 工作区级业务定义，例如 “GMV 使用 actual_amount 实付金额”。
- `workspace/semantic_correction`: 工作区级语义修正，例如 “渠道退款率默认按支付渠道 pay_channel，而不是订单渠道 channel_name”。
- `user/user_preference`: 用户个人偏好，例如 “未说明时间范围时默认最近30天”。
- `thread/task_state`: 会话任务状态，例如 “当前线程正在做最近30天 GMV 按渠道分析报告”。

请求链路会在 `planUserRequest()` 前调用 `buildAgentContext()`，并在响应 `diagnostics.agent_context` 里返回命中的记忆 ID、类型计数和改写后的 `effective_question`。
请求或反馈结束后，`memory-writer` 会在旁路抽取候选记忆，响应 `diagnostics.agent_memory_writes` 会显示本次写入数量、状态和冲突数。写入失败不会阻断用户查询。

治理接口：

```bash
# 查看通用 agent 记忆
curl -b "$COOKIE" 'http://127.0.0.1:8001/api/memory/items?memory_type=semantic_correction&status=approved'

# 新增一条工作区级语义修正
curl -X POST -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"memory_type":"semantic_correction","namespace_type":"workspace","title":"渠道退款率口径","text":"渠道退款率默认按支付渠道 pay_channel，不用订单渠道 channel_name。","payload":{"trigger_terms":["渠道退款率"],"preferred_phrase":"最近30天各支付渠道退款率排名"},"status":"approved"}' \
  http://127.0.0.1:8001/api/memory/items

# 预览一段反馈会抽取出哪些候选记忆，不会直接写入
curl -X POST -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"text":"不是下单渠道，是支付渠道 pay_channel"}' \
  http://127.0.0.1:8001/api/memory/candidates/extract

# 查看历史 verified query 审计数据
curl -b "$COOKIE" 'http://127.0.0.1:8001/api/memory/verified-queries?status=candidate'

# 更新历史记录状态；默认不会进入生产召回
curl -X PATCH -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"status":"approved","comment":"golden query passed"}' \
  http://127.0.0.1:8001/api/memory/verified-queries/<memory_id>
```

本地可以用 Docker 启动 Qdrant：

```bash
docker compose up -d langgraph-postgres qdrant
```

Qdrant Web UI: http://127.0.0.1:6333/dashboard

Run SQL Knowledge Console: http://127.0.0.1:5174

The console has two views:

- `数据表`: browse Qdrant points like rows in a relational table, with filters for `kind`, `schema`, `table`, `column`, and `semantic_role`; lineage points use `kind=lineage_table` or `kind=lineage_column`.
- `语义检索`: enter a business question and inspect the vector recall results with similarity scores.

开发者排障接口：

```bash
# 查看向量库状态、collection、文档数和错误
curl -b "$COOKIE" http://127.0.0.1:8001/api/rag/stats

# 刷新 catalog 向量索引
curl -X POST -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"force":true}' http://127.0.0.1:8001/api/rag/refresh

# 搜索召回证据，可按 kind/schema/table 等 payload 过滤
curl -b "$COOKIE" \
  'http://127.0.0.1:8001/api/rag/search?q=最近30天各支付渠道退款率&kind=semantic_field&top_k=8'

# 结构化浏览 Qdrant points，像查表一样分页过滤
curl -b "$COOKIE" \
  'http://127.0.0.1:8001/api/rag/points?kind=column&schema_name=dwd&limit=50'
```

这些接口需要登录权限：`stats/search` 需要 `can_view_trace`，`refresh` 需要 `can_manage_data_source`。临时开发 fallback 可显式设置 `VECTOR_DB_PROVIDER=local`，此时才会使用 `server/data/rag-index.json`。

## Token And Cost Accounting

每次 LLM 调用都会写入 `server/data/usage.jsonl`，并挂到当前 `user_id`、`conversation_id` 和 agent `run_id`。前端会为本地浏览器生成稳定的 `user_id` 并随请求发送；接入真实登录后，把该字段替换成鉴权用户 ID 即可。接口 `GET /api/usage` 支持按 `user_id`、`org_id`、`conversation_id` 或 `run_id` 过滤，并返回 `by_user`、`by_model`、`by_feature` 聚合。

成本计算使用环境变量里的单价表，避免模型价格变更后需要改代码：

```bash
LLM_CURRENCY=CNY
LLM_INPUT_PRICE_PER_1M=your-input-price
LLM_OUTPUT_PRICE_PER_1M=your-output-price
# Optional model-specific override:
LLM_PRICING_JSON={"dashscope/qwen3.7-plus":{"currency":"CNY","input_per_1m":0,"output_per_1m":0},"deepseek/deepseek-v4-flash":{"currency":"CNY","input_per_1m":0,"output_per_1m":0}}
```

如果未配置单价，系统仍会记录准确 token，并在 UI 中显示“单价未配”。

## User Login And Permissions

后端内置一个轻量 auth adapter，用本地 `server/data/auth.json` 或 MySQL 控制面保存工作区、用户、成员角色和 session。默认使用 email/password，本地开发开箱即用；生产可以开启 OIDC/SSO。业务代码只读取统一的 `user_id`、`workspace_id`、`role`、`permissions` 和 `data_policy`。

控制面持久化默认使用本地 JSON/JSONL。设置 `RUNSQL_REPOSITORY_PROVIDER=mysql` 后，用户、会话、消息、消息 artifact、用户组、审计、反馈、用量、数据源、DB principal 和 permission grant 会落到 MySQL 控制面表。首次启用前需要先创建数据库，或者把 `RUNSQL_MYSQL_AUTO_CREATE_DATABASE=true` 给到有建库权限的账号。

```bash
RUNSQL_REPOSITORY_PROVIDER=mysql
RUNSQL_MYSQL_HOST=127.0.0.1
RUNSQL_MYSQL_PORT=3306
# RUNSQL_MYSQL_SOCKET=/tmp/mysql.sock
RUNSQL_MYSQL_USER=root
RUNSQL_MYSQL_PASSWORD=
RUNSQL_MYSQL_DATABASE=run_sql_control
RUNSQL_MYSQL_AUTO_CREATE_DATABASE=false
RUNSQL_MYSQL_AUTO_MIGRATE=true
RUNSQL_CREDENTIAL_SECRET=replace-with-openssl-rand-hex-32
```

MySQL provider 启动时默认执行版本化 migration，并在 `schema_migrations` 表记录已应用版本；也可以手动运行 `npm run db:migrate`。`RUNSQL_CREDENTIAL_SECRET` 用于加密后台维护的 DB principal 密码，必须在生产环境保持稳定；如果需要更换 secret，先运行 `npm run secrets:rotate -- --from <old-secret> --to <new-secret> --yes` 重写已保存密文，再更新 `RUNSQL_CREDENTIAL_SECRET` 并重启 API。管理员可以在设置抽屉的“控制面”里维护用户组、组成员、数据源、用户/用户组数据库账号映射和库/表/字段权限登记。SQL 执行时会优先使用控制面里匹配当前用户的 DB principal，再回退到所属用户组的 DB principal，查不到时才回退到 `.env` 的用户/角色映射或全局 StarRocks 账号。

用户可见会话通过 `/api/conversations` 后端持久化，并按当前登录 `workspace_id` 和 `user_id` 隔离。前端仍保留 localStorage 作为离线兜底和滚动位置存储；登录后优先读取后端历史，如果后端为空会把已有本地会话迁移到 repository。

当数据库返回权限不足时，Run SQL 不会把生成的 SQL 暴露给用户，而是从已校验的 SQL 和召回上下文中提取需要申请的库、表、字段。用户可以在结果卡片里提交权限申请；管理员在设置抽屉“控制面”的权限申请队列中批准或拒绝。审批时可以批给申请人，也可以批给用户组，并可指定数据源。批准后会按最小权限创建 permission grant：如果申请里包含字段，就只生成字段级 grant，不额外放大成整表 grant。

管理员还可以维护权限模板，把常用的库/表/字段范围保存成模板，然后一键应用到用户组。模板应用后同样生成组级 permission grant，适合沉淀“财务分析组”“运营分析组”这类长期稳定的数据访问包。

权限申请队列支持分派审批人、设置优先级和截止日期。待审批申请超过截止日期后会标记为超时，紧急或超时申请会在控制面里突出显示，后续可以接入邮件、企业 IM 或审批系统提醒。

首次启动会创建一个默认工作区和三类本地开发账号：

```bash
RUNSQL_WORKSPACE_NAME=Run SQL Workspace
RUNSQL_ADMIN_EMAIL=admin@runsql.local
RUNSQL_ADMIN_PASSWORD=RunSQL@2026
```

开发环境还会额外提供：

- `analyst@runsql.local` / `RunSQLAnalyst@2026`
- `dev@runsql.local` / `RunSQLDev@2026`

可选企业 SSO/OIDC：

```bash
RUNSQL_OIDC_ENABLED=true
RUNSQL_OIDC_LABEL=企业 SSO
RUNSQL_OIDC_ISSUER_URL=https://idp.example.com/oidc
RUNSQL_OIDC_CLIENT_ID=run-sql
RUNSQL_OIDC_CLIENT_SECRET=...
RUNSQL_PUBLIC_BASE_URL=https://runsql.example.com
RUNSQL_OIDC_REDIRECT_URI=https://runsql.example.com/api/auth/oidc/callback
RUNSQL_OIDC_SCOPES=openid email profile
RUNSQL_OIDC_DEFAULT_ROLE=analyst
RUNSQL_OIDC_AUTO_PROVISION=true
RUNSQL_OIDC_ALLOWED_DOMAINS=example.com
```

开启后登录页会显示企业 SSO 按钮。OIDC 用户会按邮箱映射到本地用户；如果 `RUNSQL_OIDC_AUTO_PROVISION=true`，首次登录会自动创建用户并加入默认 workspace，角色使用 `RUNSQL_OIDC_DEFAULT_ROLE`。后续可在成员权限里调整角色。

角色模型：

- `owner` / `admin`: 管理成员、数据源、审计、用量、trace、prompt/eval，并可查询和执行 SQL。
- `developer`: 可查询、执行、查看 SQL、trace、用量、审计和 eval，适合排障。
- `analyst`: 可提问、生成 SQL 和执行授权范围内的 SQL。
- `viewer`: 预留给只读共享结果。
- `auditor`: 只看审计、用量和 trace。

所有 `/api/agent/query`、`/api/query`、`/api/feedback`、`/api/usage`、`/api/audits`、`/api/agent/traces` 都会读取登录 session。查询请求会自动覆盖客户端传入的 `user_id`/`org_id`，使用真实登录用户和当前 workspace；Langfuse trace 也会写入真实 `userId` 和 `sessionId`。Catalog/RAG/语义层保持全局知识用于召回和规划；真正执行 SQL 时会按当前登录用户解析 StarRocks 执行账号，让数据库权限作为最终隔离边界。

## Developer Observability

本地兜底日志始终可用：

- `server/data/agent-runs.jsonl`: agent run、tool、step 和运行事件。
- `server/data/usage.jsonl`: 每次 LLM 调用的 token、成本、模型和用户维度。
- `server/data/feedback.jsonl`: 用户点赞/点踩原始反馈。
- `server/data/reflection-queue.jsonl`: 点踩后生成的反思与 eval 回归候选。

配置 Langfuse 或 LangSmith 后，后端会自动把一次用户提问映射成一条 trace，把 `memory.resolve`、`catalog.search_tables`、`semantic.resolve_question`、`sql.generate`、`sql.critic`、`sql.execute` 等步骤映射成 observation/run，把 LLM 调用映射成 generation/LLM run，并把点赞/点踩写成 trace feedback。两个平台可以同时开启；业务代码只写统一 observability adapter，本地 JSONL 仍然作为兜底。

```bash
LANGFUSE_PUBLIC_KEY=pk-lf-...
LANGFUSE_SECRET_KEY=sk-lf-...
LANGFUSE_BASE_URL=https://cloud.langfuse.com
ENABLE_LANGFUSE=true

LANGSMITH_API_KEY=lsv2_...
LANGSMITH_ENDPOINT=https://api.smith.langchain.com
LANGSMITH_PROJECT=run_sql
LANGSMITH_PROJECT_URL=https://smith.langchain.com
# Optional, only when you have a stable workspace-specific trace URL template.
LANGSMITH_TRACE_URL_TEMPLATE=
ENABLE_LANGSMITH=true
```

`run_id` 仍是系统内部排障 ID；Langfuse trace id 和 LangSmith root run id 都由 `run_id` 稳定生成，所以用户反馈可以在稍后准确挂回同一条 trace。未配置外部 exporter 时，所有业务路径照常运行，只写本地 JSONL。

具备 `can_view_trace` 权限的管理员和开发者可以打开 `/admin/runs/<run_id>` 查看单次运行回放：step 时间线、trace events、SQL/result artifacts、失败节点、checkpoint 重试记录、关联审计/反馈，并可通过 `/api/admin/agent-runs/<run_id>/export` 导出完整 JSON。

Knowledge Console 的 Trace 页只作为内部轻量索引：按用户问题定位 run、复制 LangSmith trace id，并跳转到 LangSmith。完整 trace tree、LLM 调用明细、评估和团队协作应以 LangSmith 为准。

## StarRocks Configuration

```bash
STARROCKS_HOST=localhost
STARROCKS_PORT=9030
STARROCKS_USER=root
STARROCKS_PASSWORD=change-me
STARROCKS_DATABASE=
# Optional execution principals. Priority: user id > email > app role > STARROCKS_USER.
RUNSQL_STARROCKS_USER_ROLE_ANALYST=sr_analyst_ro
RUNSQL_STARROCKS_PASSWORD_ROLE_ANALYST=change-me
RUNSQL_STARROCKS_USER_ROLE_DEVELOPER=sr_developer_ro
RUNSQL_STARROCKS_PASSWORD_ROLE_DEVELOPER=change-me
```

执行账号环境变量支持 `RUNSQL_STARROCKS_*` 和 `RUNSQL_DB_*` 两组前缀。后缀规则是把用户 id、email 或 role 转成大写并把非字母数字替换成 `_`，例如 `analyst@runsql.local` 对应 `RUNSQL_STARROCKS_USER_EMAIL_ANALYST_RUNSQL_LOCAL` / `RUNSQL_STARROCKS_PASSWORD_EMAIL_ANALYST_RUNSQL_LOCAL`。如果数据库返回权限错误，接口会返回安全摘要；完整权限边界以 StarRocks 账号、角色、RLS/列权限为准。

Use `POST /api/catalog/refresh` or the UI refresh button after schema changes.

## Demo Warehouse Rebuild

如果 StarRocks 里的演示数据需要重建，可以运行：

```bash
npm run db:rebuild-demo
```

该命令会清理并重建 `ods`、`dim`、`dwd`、`dwb`、`dws`、`ads` 六层演示库。只有 ODS 层由脚本随机生成原始用户、商品、订单、支付、退款、行为、投放和库存数据；后续 `dim/dwd/dwb/dws/ads` 全部通过 StarRocks SQL 从上游层加工得到，保证指标能沿着 ODS -> DWD -> DWS -> ADS 追溯。

安全约束：脚本只重建上述演示库，不会读取或输出本地 `.env`；在 `NODE_ENV=production` 下会拒绝执行，除非显式追加 `--allow-production`；当 `STARROCKS_HOST` 不是 `localhost`、`127.0.0.1` 或 `::1` 时也会拒绝执行，除非显式追加 `--allow-remote`。
