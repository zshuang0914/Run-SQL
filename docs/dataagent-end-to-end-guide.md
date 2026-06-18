# Run SQL DataAgent 项目端到端说明

更新时间：2026-06-17  
适用范围：当前 `Run-SQL` 仓库。  
阅读目标：以后只看这份文档，也能理解这个 DataAgent 项目的产品定位、技术选型、实现流程、请求链路、治理边界和后续演进方向。

## 1. 项目定位

Run SQL 不是一个通用聊天机器人，也不是一个让大模型自由连数据库的 demo。当前项目更准确的定位是：

> 面向企业数据分析场景的受治理 DataAgent。用户用自然语言提问，系统通过语义层、RAG、SQL 生成、SQL critic、只读执行、权限控制、审计和反馈闭环，安全地查询 StarRocks/MySQL 协议数据仓库。

核心目标有四个：

1. 让业务用户能直接问数据问题。
2. 让生成 SQL 前后都有确定性安全闸门。
3. 让企业管理员能管理用户、角色、数据源、数据库账号和权限申请。
4. 让每次 Agent 行为可追踪、可审计、可评测、可改进。

当前项目已经具备企业试点所需的主要骨架：

- 前端：React 数据分析工作台、登录、会话、本地对话、结果卡片、图表、反馈、控制面。
- 后端：Express API、Agent Runtime、LangGraph NL2SQL 工作流、技能注册、工具路由。
- 数据库：StarRocks/MySQL 协议查询，catalog 从 `information_schema` 读取。
- 知识库：Qdrant 或本地向量索引，包含表、字段、业务术语、semantic field、血缘、可选记忆。
- 治理：RBAC、DB principal、permission grant、权限申请、只读 SQL、schema validation、SQL critic、prompt safety。
- 记忆：短期会话记忆、长期 agent memory、候选审批、冲突降级。
- 可观测：audit、trace、usage、token/cost、Langfuse/LangSmith 接口。
- 测试：后端测试覆盖安全、语义、权限、RAG、LangGraph、记忆、仓库层、工具层。

## 2. 技术选型总览

| 模块 | 当前技术 | 为什么选它 | 当前实现位置 |
|---|---|---|---|
| 前端应用 | Vite + React + TypeScript | 启动快，适合本地数据工具；React 方便做复杂工作台状态；TypeScript 降低 UI 类型错误 | `src/main.tsx`, `src/styles.css`, `vite.config.ts` |
| 知识库控制台 | 独立 Vite 入口 | 把普通用户聊天 UI 和开发者 RAG 排障 UI 分开，避免内部细节污染业务体验 | `knowledge-ui/src/main.tsx`, `vite.knowledge.config.ts` |
| 后端 API | Node.js + Express | 与 Vite/React 技术栈一致；轻量；适合快速暴露 REST/SSE；便于和 mysql2、LangGraph、Qdrant SDK 集成 | `server/index.mjs` |
| 数据仓库连接 | `mysql2/promise` | StarRocks 兼容 MySQL 协议；可以直接读 `information_schema` 和执行 SELECT | `server/index.mjs`, `server/tools/sql-executor.mjs` |
| LLM 接入 | OpenAI-compatible Chat Completions | 兼容 DashScope/Qwen、DeepSeek、OpenAI-compatible provider；减少 provider 绑定 | `server/index.mjs`, `server/tools/sql-generator.mjs` |
| 默认模型 | Qwen/DashScope | 中文业务问题、中文字段注释、中文口径场景更贴近 | `llmConfig()` in `server/index.mjs` |
| 备用模型 | DeepSeek fallback | 主模型失败时降级，避免单点模型不可用 | `llmFallbackModels()` and `callChatCompletion()` |
| Agent 编排 | LangGraph `StateGraph` | NL2SQL 不是一次 LLM 调用，而是多节点、可 checkpoint、可中断、可恢复的流程 | `server/skills/nl2sql-graph.mjs` |
| Agent 外壳 | 自研 Runtime | 保持产品边界：run、trace、step、artifact、observability 都由 Run SQL 控制 | `server/agent/runtime.mjs` |
| 工具协议 | 本地 tool router，MCP-compatible 形态 | 当前先走进程内函数，后续可以平滑替换为 MCP 或远程服务 | `server/tools/run-sql-tool-router.mjs` |
| 向量库 | Qdrant，local fallback | Qdrant 支持 payload filter，适合按 workspace、catalog fingerprint、embedding model 隔离 | `server/rag/qdrant-rag.mjs`, `server/rag/vector-rag.mjs` |
| Embedding | OpenAI-compatible embedding endpoint | 与 LLM provider 配置风格一致，默认可用 DashScope embedding | `server/rag/embedding.mjs` |
| 控制面持久化 | JSON/JSONL dev，MySQL prod | 本地开发简单，生产有可查询、可备份、可迁移的控制面数据库 | `server/repositories.mjs` |
| LangGraph checkpoint | Memory 或 Postgres | 本地可无依赖，生产用 Postgres 保存图状态，支持 HITL 和失败恢复 | `server/agent/langgraph-checkpoint.mjs` |
| Agent memory | JSONL 或 Postgres | 本地快速试验，生产用 Postgres 管理 approved/candidate/expired 状态 | `server/memory-store.mjs` |
| 可观测 | JSONL trace + Langfuse/LangSmith | JSONL 保证本地可用，外部平台用于生产排障和模型调用追踪 | `server/agent/trace-store.mjs`, `server/observability/*` |
| 图表 | Recharts | 简单结果可视化足够，和 React 集成好 | `src/main.tsx` |
| 图标 | Lucide React | 保持工作台 UI 清晰，不手写 SVG | `src/main.tsx` |
| 本地依赖 | Docker Compose | 一键启动 Qdrant、LangGraph Postgres 等依赖 | `docker-compose.yml` |

## 3. 为什么不是直接使用通用 Agent 框架

企业 DataAgent 的难点不是“会不会调用工具”，而是：

- 不能写库、删表、改权限。
- 不能引用不存在的表字段。
- 不能把用户无权限的数据泄露出来。
- 不能把 ROI、退款率、客单价这类业务口径算错。
- 不能让一次点赞或一条历史 SQL 直接污染线上 prompt。
- 必须能审计：谁问了什么、生成了什么、执行了什么、用了多少 token、错在哪一步。

所以本项目采用的是“受治理核心 + 可替换工具”的结构：

- Agent Runtime 负责流程外壳。
- NL2SQL skill 负责数据查询主链路。
- Tool router 只暴露 allowlist 工具。
- SQL executor 是唯一执行边界。
- 权限和只读校验不依赖大模型自觉。
- 记忆进入 prompt 前必须经过状态治理。

这样可以借鉴 LibreChat/Open WebUI/LobeChat 的工程形态，但不把 SQL 执行权交给通用工具市场。

## 4. 仓库阅读地图

| 路径 | 作用 |
|---|---|
| `README.md` | 快速启动、环境变量、功能说明 |
| `docs/enterprise-platform-architecture.md` | 企业平台方向：权限、控制面、Agent 对象模型 |
| `docs/agent-runtime-architecture.md` | Agent Runtime 和技能/工具抽象设计 |
| `docs/dataagent-end-to-end-guide.md` | 本文档，端到端读项目用 |
| `server/index.mjs` | API 入口、依赖装配、auth、query handler、admin/memory/rag/agent 路由 |
| `server/agent/runtime.mjs` | Agent run 外壳：run id、trace、step、status、observability |
| `server/agent/langgraph-checkpoint.mjs` | LangGraph checkpoint provider 和 thread id 规则 |
| `server/skills/run-sql-skills.mjs` | 组装 Run SQL 的技能注册表 |
| `server/skills/nl2sql-skill.mjs` | NL2SQL skill，对外暴露 run/resume/retry |
| `server/skills/nl2sql-graph.mjs` | LangGraph 节点、边、状态、HITL、执行、审计 |
| `server/tools/run-sql-tool-router.mjs` | 工具 allowlist |
| `server/tools/catalog.mjs` | catalog/RAG/semantic/lineage 混合召回 |
| `server/tools/sql-generator.mjs` | SQL 生成和 SQL repair |
| `server/tools/sql-executor.mjs` | 只读执行、limit、数据库错误分类 |
| `server/security.mjs` | prompt safety、read-only SQL、schema validation |
| `server/sql-critic.mjs` | 业务口径和语义维度 critic |
| `server/semantic-layer.mjs` | 指标、维度、语义角色定义 |
| `server/auth.mjs` | 本地 auth、角色权限、authorized tool router |
| `server/db-principal.mjs` | env 级 DB principal fallback |
| `server/repositories.mjs` | JSONL/MySQL repository provider |
| `server/agent-context.mjs` | approved agent memory 召回和问题改写 |
| `server/memory.mjs` | 会话短期记忆和历史上下文压缩 |
| `server/memory-store.mjs` | verified query 和 agent memory 存储 |
| `server/memory-writer.mjs` | 运行后/反馈后的记忆候选抽取和治理 |
| `server/rag/*` | embedding、Qdrant、本地向量索引、检索融合 |
| `server/warehouse-lineage.mjs` | 读取数仓血缘 artifact 并转为 RAG 证据 |
| `src/main.tsx` | 主聊天工作台、设置抽屉、控制面、反馈、权限申请 |
| `knowledge-ui/src/main.tsx` | Qdrant 知识库开发者控制台 |
| `server/*.test.mjs` | 后端测试，基本就是项目真实能力清单 |

## 5. 本地启动流程

最小启动：

```bash
cp .env.example .env
npm install
docker compose up -d langgraph-postgres qdrant
npm run dev
```

服务地址：

- 主聊天工作台：http://localhost:5173
- 知识库控制台：http://localhost:5174
- API：http://localhost:8001
- Qdrant Dashboard：http://127.0.0.1:6333/dashboard

常用命令：

```bash
npm run test:backend
npm run typecheck
npm run lint
npm run build
npm run eval:rag
npm run db:rebuild-demo
```

当前验证结果：

- `npm run test:backend`：182 个测试通过。
- `npm run typecheck`：通过。
- `npm run lint`：通过。
- `npm run build`：通过，主前端 bundle 有体积警告。

## 6. 从 0 到 1 的建设顺序

如果重新实现这个项目，推荐按下面顺序理解。

### 6.1 先确定产品边界

目标不是“LLM 自由连数据库”，而是“企业受治理数据查询”。

因此项目最早要定三条红线：

1. 只有 `run_sql` 这种受控执行入口可以碰数据库。
2. SQL 必须只读，且必须通过 catalog/schema validation。
3. 大模型只能生成候选 SQL，不能绕过安全和权限。

这三条红线落在：

- `server/security.mjs`
- `server/sql-critic.mjs`
- `server/tools/sql-executor.mjs`
- `server/auth.mjs`

### 6.2 搭建前后端基础

选择 Vite + React + Express 的原因：

- 单仓库开发简单。
- 前端工作台状态复杂，React 合适。
- Express 适合快速暴露 REST 和 SSE。
- Node.js 可以直接复用 LangGraph、Qdrant、mysql2、Langfuse/LangSmith SDK。

当前入口：

- 前端：`src/main.tsx`
- 后端：`server/index.mjs`
- 构建配置：`vite.config.ts`
- 知识库单独入口：`vite.knowledge.config.ts`

### 6.3 先读真实 catalog，而不是让模型猜表

`loadCatalog()` 会从 StarRocks/MySQL 的 `information_schema.TABLES` 和 `information_schema.COLUMNS` 读取表、字段、注释，然后写入本地 `server/data/catalog.json`。

关键代码：

- `loadCatalog()` in `server/index.mjs`
- `resolveCatalogSchemas()` in `server/index.mjs`

为什么这样做：

- 企业数仓表名和字段名经常不是自然语言。
- 大模型如果没有真实 catalog，很容易幻觉字段。
- catalog 是后续 RAG、SQL 生成、schema validation、SQL critic 的共同事实源。

### 6.4 建语义层

语义层定义了高频指标和维度：

- GMV
- 订单金额
- 营销 ROI
- 退款率
- 退款订单数
- 客单价
- 行为事件转化
- 支付渠道、下单渠道、投放渠道、访问/注册渠道、品类、品牌、城市、地区、门店、用户分层等

关键代码：

- `METRIC_DEFINITIONS` in `server/semantic-layer.mjs`
- `DIMENSION_DEFINITIONS` in `server/semantic-layer.mjs`
- `analyzeSemanticQuestion()` in `server/semantic-layer.mjs`
- `buildSemanticIndex()` in `server/semantic-layer.mjs`

为什么需要语义层：

- “GMV”默认应该优先实付金额 `actual_amount`。
- “ROI”不能 `SUM(roi)`，必须 `SUM(revenue) / SUM(spend)`。
- “退款率”要区分金额退款率和订单退款率。
- “支付渠道”不能用普通 `channel_name` 或下单渠道冒充。

语义层不会直接执行 SQL，它提供：

- `metrics`
- `dimensions`
- `requiredSemanticRoles`
- `forbiddenFallbackRoles`
- `criticRules`
- `assumptions`

这些会进入 SQL prompt 和 SQL critic。

### 6.5 做混合检索，而不是只做向量检索

catalog tool 的召回不是单纯向量相似度，而是多路融合：

1. 根据问题和 semantic hints 构造检索 query。
2. 从 Qdrant 做 dense search。
3. 从 catalog 文档做 lexical sparse search。
4. 用 RRF 融合 dense/sparse。
5. 加上 planner intent score。
6. 加上 semantic role score。
7. 加上 lineage score。
8. 最后 rerank 出 SQL 上下文表。

关键代码：

- `createCatalogTool()` in `server/tools/catalog.mjs`
- `buildRetrievalQueries()` in `server/rag/retrieval.mjs`
- `reciprocalRankFusion()` in `server/rag/retrieval.mjs`
- `rerankTablesForSqlContext()` in `server/rag/retrieval.mjs`
- `createQdrantRag()` in `server/rag/qdrant-rag.mjs`
- `createVectorRag()` in `server/rag/vector-rag.mjs`

为什么这样选：

- 中文业务词和字段名可能只有局部重叠，lexical 有用。
- 字段注释、表注释、业务术语适合 embedding。
- Qdrant payload filter 可以按 workspace、catalog fingerprint、embedding model 隔离。
- RRF 可以避免单一路召回误伤。

### 6.6 做确定性安全校验

安全分三段。

第一段是用户输入前：

- prompt override
- hidden prompt/secret exfiltration
- mutating SQL intent
- multi-statement injection
- Unicode/invisible character/空格拆词规避

实现：

- `analyzePromptSafety()` in `server/security.mjs`
- `planUserRequest()` in `server/index.mjs`

第二段是 SQL 基础安全：

- 只允许 `SELECT / WITH / SHOW / DESCRIBE / EXPLAIN`
- 禁止 `INSERT / UPDATE / DELETE / DROP / GRANT / REVOKE / TRUNCATE` 等变更词
- 禁止多语句
- 自动补 `LIMIT`

实现：

- `validateReadOnlySql()` in `server/security.mjs`
- `ensureLimit()` in `server/security.mjs`

第三段是 schema validation：

- 解析 `FROM/JOIN/DESCRIBE`
- 支持 CTE、别名、派生表
- 校验表是否存在
- 校验字段是否存在
- 识别 SQL 内置函数，不把函数名误当列

实现：

- `validateSqlAgainstCatalog()` in `server/security.mjs`

### 6.7 做 SQL critic，而不是只相信 LLM 输出

SQL critic 聚合三类判断：

1. read-only guard
2. schema validation
3. semantic/business rule validation

关键代码：

- `critiqueSql()` in `server/sql-critic.mjs`

已覆盖的口径风险包括：

- ROI 不能 `SUM(roi)` 或 `AVG(roi)`。
- 客单价必须金额除以订单数，不能用用户数当分母。
- 退款率必须有金额分子分母或订单分子分母。
- 退款订单数必须 `COUNT(DISTINCT order_id)`。
- 行为转化必须基于 `event_type`。
- 趋势问题必须按日期字段分组。
- 品牌不能被渠道字段替代。
- 指定支付渠道时必须引用对应语义角色字段。

为什么这一步重要：

企业 DataAgent 最大风险不是语法错，而是业务口径错。SQL 可以执行成功，但答案是错的，这比执行失败更危险。

### 6.8 接入 LLM 生成 SQL

SQL 生成器只负责候选 SQL，不负责最终放行。

实现：

- `createSqlGeneratorTool()` in `server/tools/sql-generator.mjs`
- `generateSql()` in `server/tools/sql-generator.mjs`
- `repairSql()` in `server/tools/sql-generator.mjs`

输入给模型的内容包括：

- 相关 schema：由 `catalogTool.renderContext(context)` 生成。
- 语义层约束：由 `renderSemanticHintsForPrompt()` 生成。
- 结构化 query plan：由 `renderQueryPlanForPrompt()` 生成。
- 用户问题：作为 JSON 字符串传入，减少 prompt 注入影响。

LLM 配置：

- 主模型：`DASHSCOPE_API_KEY / QWEN_API_KEY / OPENAI_API_KEY`
- 主 endpoint：`OPENAI_BASE_URL` 或 Qwen/DashScope 兼容 URL
- fallback：`LLM_FALLBACK_MODELS`，默认含 DeepSeek fallback

失败策略：

- 没有 API key 时 fail closed，不生成猜测 SQL。
- LLM 调用失败时返回 `llm_unavailable`，不会执行空 SQL 或半成品 SQL。

### 6.9 把 NL2SQL 做成 LangGraph

一次数据查询不是线性函数，而是一张图。

当前工作流：

```mermaid
flowchart TD
  A["context_resolve"] --> B["query_plan"]
  B --> C["sql_generate"]
  C --> D{"SQL generated?"}
  D -->|yes| E["sql_validate"]
  D -->|error| H["result_analyze"]
  E --> F{"critic findings?"}
  F -->|fixable| G["sql_repair"]
  F -->|pass or unfixable| I["sql_repair_skipped"]
  G --> J["human_review"]
  I --> J
  E -->|validation error| H
  J --> K{"approved or not required?"}
  K -->|yes| L["sql_execute"]
  K -->|rejected or blocked| H
  L --> H
  H --> M["audit"]
  M --> N["end"]
```

关键代码：

- `NL2SQL_WORKFLOW_STEPS` in `server/skills/nl2sql-graph.mjs`
- `NL2SQL_GRAPH_SPEC` in `server/skills/nl2sql-graph.mjs`
- `createNl2SqlGraph()` in `server/skills/nl2sql-graph.mjs`
- `createNl2SqlSkill()` in `server/skills/nl2sql-skill.mjs`

每个节点职责：

| 节点 | 作用 | 主要调用 |
|---|---|---|
| `context_resolve` | 加载 catalog，召回 schema、terms、memory、lineage，解析 semantic hints | `catalog.search_tables`, `semantic.resolve_question` |
| `query_plan` | 绑定指标、维度、时间窗口、候选表、join key 和假设 | `buildQueryPlan()` |
| `sql_generate` | 基于上下文生成候选 SQL | `sql.generate` |
| `sql_validate` | 只读、schema、口径 critic | `sql.critic` |
| `sql_repair` | 对可修复 findings 再走一次 LLM 修复 | `sql.repair` |
| `human_review` | 根据策略中断等待人工审批 | LangGraph `interrupt()` |
| `sql_execute` | 通过唯一执行工具执行 SQL | `sql.execute` |
| `result_analyze` | 生成图表建议、行数、耗时等结果元数据 | `result_analysis` skill |
| `audit` | 持久化审计记录 | `recordAudit()` |

为什么选择 LangGraph：

- 支持 checkpoint，可以从失败节点恢复。
- 支持 `interrupt()`，可做人工 SQL 审批。
- 节点状态清晰，便于 trace 和测试。
- 比一个大函数更适合企业审批、回放和恢复。

### 6.10 加 Agent Runtime 外壳

LangGraph 负责 NL2SQL，Agent Runtime 负责“这次 Agent run”。

实现：

- `createAgentRuntime()` in `server/agent/runtime.mjs`
- `buildAgentSteps()` in `server/agent/steps.mjs`
- `createTracingToolRouter()` in `server/agent/tool-router.mjs`
- `createTraceStore()` in `server/agent/trace-store.mjs`

Runtime 做的事情：

1. 生成 `run_id`。
2. 记录 `run_started`。
3. 调用 `handleQuery()`。
4. 从响应 diagnostics 生成标准 steps。
5. 记录 `step_completed`。
6. 汇总 run status：`success / clarify / blocked / error`。
7. 记录 `run_completed` 或 `run_failed`。
8. 写 JSONL trace 和外部 observability。

为什么不直接把 LangGraph 暴露给前端：

- 前端需要稳定的产品对象：run、step、artifact、response。
- 内部图状态以后可能变化，API 不应该跟着大变。
- 普通用户不应该看到内部节点，开发者才看 trace。

### 6.11 加认证、角色和控制面

本地 auth 当前是 email/password + cookie session。

实现：

- `createAuthService()` in `server/auth.mjs`
- `roleDefinitions` in `server/auth.mjs`
- `requireAuth()` and `requireQueryAuth()` in `server/index.mjs`

主要角色：

- `owner`
- `admin`
- `developer`
- `analyst`
- `viewer`
- `auditor`

关键权限：

- `can_query`
- `can_execute_sql`
- `can_view_sql`
- `can_view_trace`
- `can_view_usage`
- `can_view_audit`
- `can_manage_eval`
- `can_manage_members`
- `can_manage_data_source`
- `can_manage_groups`
- `can_manage_db_principals`
- `can_manage_permission_grants`

控制面对象：

- data source
- group
- group member
- db principal
- permission grant
- permission request

相关 API：

- `GET /api/admin/control-plane`
- `POST /api/admin/data-sources`
- `POST /api/admin/groups`
- `POST /api/admin/groups/:id/members`
- `POST /api/admin/db-principals`
- `POST /api/admin/permission-grants`
- `POST /api/permission-requests`
- `PATCH /api/admin/permission-requests/:id`

重要边界：

控制面 `permission_grant` 是 Run SQL 的管理和解释元数据，不替代数据库自己的权限 enforcement。真正执行 SQL 时，仍然使用当前用户或用户组映射到的 DB principal 连接数据库。

### 6.12 加 DB principal

执行 SQL 时，系统优先找控制面的数据库账号：

1. 当前用户绑定的 DB principal。
2. 当前用户所在用户组绑定的 DB principal。
3. 环境变量中按 user/email/role 配置的 principal。
4. 全局 StarRocks 账号。

实现：

- `resolveDatabasePrincipal()` in `server/index.mjs`
- `resolveControlPlanePrincipal()` in `server/index.mjs`
- `databasePrincipalFromControlPlane()` in `server/index.mjs`
- env fallback：`resolveStarRocksPrincipal()` in `server/db-principal.mjs`

数据库密码加密：

- 使用 `aes-256-gcm`
- key 来自 `RUNSQL_CREDENTIAL_SECRET` 等环境变量 hash
- 实现：`encryptSecret()` and `decryptSecret()` in `server/index.mjs`

为什么这样设计：

- 不能用一个全局超级账号替所有用户查数。
- 企业权限应该由数据库账号本身兜底。
- 当权限不足时，数据库返回 error，系统转换成安全的权限申请信息。

### 6.13 加权限不足闭环

当数据库返回权限错误：

1. `sql-executor` 分类为 `data_permission_denied`。
2. `sql_execute` 节点不把 SQL 返回给用户。
3. 系统从已校验 SQL 和 query plan 中提取需要申请的库、表、字段。
4. 响应里返回 `diagnostics.permission_request`。
5. 前端显示权限申请卡片。
6. 用户提交 `POST /api/permission-requests`。
7. 管理员在控制面批准或拒绝。
8. 批准时生成最小范围 permission grants。

实现：

- `classifySqlExecutionError()` in `server/tools/sql-executor.mjs`
- `buildPermissionRequest()` in `server/skills/nl2sql-graph.mjs`
- `renderPermissionDeniedMessage()` in `server/skills/nl2sql-graph.mjs`
- `createPermissionRequest()` in `server/index.mjs`
- `reviewPermissionRequest()` in `server/index.mjs`
- `permissionRequestGrantInputs()` in `server/index.mjs`
- UI：`PermissionRequestCard` and `ControlPlanePanel` in `src/main.tsx`

### 6.14 加记忆系统

记忆分两类。

第一类是请求内短期会话记忆：

- 前端发送最近对话历史。
- 后端把“按渠道拆一下”“继续看趋势”改写成完整问题。

实现：

- `buildRequestHistory()` in `src/main.tsx`
- `buildRequestMemory()` in `server/memory.mjs`
- `rewriteDataFollowUpQuestion()` in `server/memory.mjs`

第二类是受治理长期 agent memory：

- `user_preference`
- `business_definition`
- `semantic_correction`
- `task_state`
- `verified_query`

实现：

- `buildAgentContext()` in `server/agent-context.mjs`
- `createMemoryStore()` in `server/memory-store.mjs`
- `writeAgentMemoriesForRun()` in `server/memory-writer.mjs`
- `writeAgentMemoriesForFeedback()` in `server/memory-writer.mjs`

写入规则：

- `task_state` 可自动短期 approved，用于同一线程追问。
- 低风险 `user_preference` 可 approved。
- `business_definition` 默认 candidate。
- `semantic_correction` 默认 candidate。
- 冲突的偏好会降级 candidate，不覆盖线上上下文。
- 旧 verified query 默认不进入线上 prompt，除非显式开启相关开关。

为什么这样做：

记忆可以提高多轮体验，但企业场景不能把用户随口一句、一次点赞、一次历史 SQL 直接变成生产事实。

### 6.15 加反馈和评测闭环

用户可对回答点赞/点踩。

实现：

- 前端：`MessageFeedbackBar` in `src/main.tsx`
- API：`POST /api/feedback`
- 后端：`recordFeedback()` in `server/index.mjs`

点赞：

- 只记录反馈。
- 默认不生成线上 SQL 模板记忆。
- 旧 query pattern/verified query 逻辑需要显式开关。

点踩：

- 生成 reflection item。
- 根据原因分类为 schema、semantic、SQL、presentation、latency 等失败类型。
- 可能生成 semantic correction candidate，但不自动 approved。

实现：

- `buildReflectionItem()` in `server/index.mjs`
- `classifyFeedbackFailure()` in `server/index.mjs`
- `writeAgentMemoriesForFeedback()` in `server/memory-writer.mjs`

### 6.16 加观测和成本

每次 LLM 调用都会记录：

- provider
- model
- feature
- mode
- status
- token usage
- pricing
- cost
- user/workspace/conversation/run 归属

实现：

- `recordLlmUsage()` in `server/index.mjs`
- `createUsageLedger()` in `server/usage-ledger.mjs`
- `GET /api/usage`

每次 Agent run 会记录：

- run started/completed
- skill started/completed
- workflow step started/completed
- tool started/completed
- llm usage
- retry events

实现：

- `server/agent/runtime.mjs`
- `server/agent/trace-store.mjs`
- `GET /api/agent/traces`
- `GET /api/agent/runs`
- `GET /api/agent/failures`

汇总观测：

- `GET /api/observability`
- `observabilityPayload()` in `server/index.mjs`

外部观测：

- `server/observability/langfuse.mjs`
- `server/observability/langsmith.mjs`

## 7. 一次用户提问的端到端链路

下面是从用户点击发送，到最终结果显示在 UI 的完整路径。

```mermaid
sequenceDiagram
  participant U as User
  participant FE as React UI
  participant API as Express API
  participant RT as Agent Runtime
  participant MEM as Memory
  participant REG as Skill Registry
  participant G as LangGraph NL2SQL
  participant TOOLS as Tool Router
  participant RAG as Qdrant/Catalog/Lineage
  participant LLM as LLM Provider
  participant DB as StarRocks
  participant AUD as Audit/Usage/Trace

  U->>FE: 输入数据问题
  FE->>API: POST /api/agent/query/stream
  API->>API: cookie session + requireQueryAuth
  API->>RT: runAgentQuery
  RT->>AUD: run_started
  RT->>API: handleQuery
  API->>MEM: buildRequestMemory + buildAgentContext
  API->>LLM: intent planner when needed
  API->>REG: select skill by plan.action
  REG->>G: nl2sql.run
  G->>TOOLS: catalog.search_tables
  TOOLS->>RAG: hybrid retrieval
  G->>TOOLS: semantic.resolve_question
  G->>TOOLS: sql.generate
  TOOLS->>LLM: JSON SQL generation
  G->>TOOLS: sql.critic
  G->>TOOLS: sql.repair when needed
  G->>G: human_review interrupt when policy requires
  G->>TOOLS: sql.execute
  TOOLS->>DB: read-only SQL with user's DB principal
  DB-->>TOOLS: rows or permission error
  G->>AUD: record audit
  REG-->>API: skill result
  API->>MEM: write task_state / candidates
  API-->>RT: query response
  RT->>AUD: steps + run_completed
  RT-->>FE: SSE result
  FE-->>U: explanation + SQL/table/chart/permission card
```

### 7.1 前端发送请求

用户在 `src/main.tsx` 的聊天框提交问题。

`submitQuestion()` 会构造：

- `question`
- `execute: true`
- `user_id`
- `conversation_id`
- `conversation_history`

然后调用：

```ts
readAgentRunStream({
  question,
  execute: true,
  user_id: currentUserId,
  conversation_id: activeConversationId,
  conversation_history: buildRequestHistory(currentConversation)
})
```

请求目标：

```http
POST /api/agent/query/stream
```

选择 stream 的原因：

- 可以实时发送 run_started、step_completed、text_delta。
- 前端能展示“正在理解需求”等状态。
- 最终仍然返回完整 AgentRun。

### 7.2 后端认证和授权

Express middleware 先从 cookie 读取 `run_sql_session`：

- `parseAuthCookie()` in `server/auth.mjs`
- `authService.sessionFromToken()` in `server/auth.mjs`

查询接口使用：

- `requireQueryAuth()` in `server/index.mjs`

校验：

1. 必须登录。
2. 必须有 `can_query`。
3. 如果 `execute !== false`，必须有 `can_execute_sql`。

然后 `authenticatedBody(req)` 把用户、workspace、role、data policy 注入 body。

### 7.3 Agent Runtime 创建一次 run

`POST /api/agent/query/stream` 调用：

```js
runAgentQuery(authenticatedBody(req), {
  handleQuery,
  traceStore: agentTraceStore,
  observability,
  onEvent
})
```

`runAgentQuery()` 包装 `createAgentRuntime()`。

Runtime 会：

- 生成 run id。
- 发 `run_started`。
- 调用 `handleQuery()`。
- 根据响应构造标准 steps。
- 发 `step_completed`。
- 最后返回完整 `run`。

### 7.4 进入 handleQuery

核心入口：

- `handleQuery()` in `server/index.mjs`

主要步骤：

1. 校验问题长度。
2. 建 usage context。
3. 解析 LangGraph thread id。
4. 构建短期会话记忆。
5. 构建长期 agent context。
6. 规划用户意图。
7. 根据 plan 选择技能。
8. 用 authorized tool router 执行技能。
9. 写入 agent memory。
10. 把 usage、memory、agent context、skill elapsed 写入 diagnostics。

### 7.5 记忆改写问题

短期记忆：

- 当前问题：`question`
- 前端最近对话：`conversation_history`
- 上一轮数据响应：`last_data_response`
- 上一轮澄清响应：`last_clarify_response`

典型改写：

- 用户问：“按渠道拆一下”
- 上一轮是：“最近30天 GMV 趋势”
- 改写为：“最近30天 GMV 按渠道拆分”

长期 agent context：

- 查 user 级 `user_preference`
- 查 thread 级 `task_state`
- 搜 workspace 级 `business_definition` 和 `semantic_correction`

典型改写：

- 用户偏好：“没说时间默认最近7天”
- 用户问：“GMV 按渠道排名”
- 改写为：“最近7天 GMV 按渠道排名”

### 7.6 意图规划

入口：

- `planUserRequest()` in `server/index.mjs`

先做 prompt safety：

```js
const safety = analyzePromptSafety(question);
```

如果 unsafe，直接返回 `blocked`。

再做 fallback intent：

- `classifyUserIntentFallback()` in `server/intent.mjs`
- `analyzeQuestionAmbiguity()` in `server/clarify.mjs`

如果问题明确是 chat，直接 chat。

如果数据问题缺少指标、时间、维度或分析目标，返回 clarify。

只有明确的数据请求进入 `data_query`。

必要时调用 LLM planner，但 planner 只输出：

```json
{"action":"chat|data_query|clarify","answer":"...","clarification":"...","reason":"..."}
```

它不生成 SQL。

### 7.7 Skill registry 选择技能

当前技能注册：

- `createRunSqlSkillRegistry()` in `server/skills/run-sql-skills.mjs`

技能选择：

- `createSkillRegistry()` in `server/skills/skill-registry.mjs`

如果 plan action 是：

- `chat`：走 chat skill。
- `clarify`：走 clarify skill。
- `data_query`：走 nl2sql skill。

### 7.8 NL2SQL context_resolve

节点：

- `resolveContextNode()` in `server/skills/nl2sql-graph.mjs`

做的事：

1. 如果 catalog 为空，尝试 `loadCatalog(false)`。
2. 调用 `catalog.search_tables`。
3. 调用 `semantic.resolve_question`。
4. 把短期会话记忆和 agent memory 作为 evidence 合并进 context。

输出：

- `context.tables`
- `context.terms`
- `context.memories`
- `context.lineage`
- `context.retrieval`
- `context.confidence`
- `semanticHints`

### 7.9 NL2SQL query_plan

节点：

- `buildQueryPlanNode()` in `server/skills/nl2sql-graph.mjs`

做的事：

- 将 semantic hints 和 context 转成结构化 plan。
- 找 metric candidate columns。
- 找 dimension candidate columns。
- 找 time columns。
- 找 join candidates。
- 加入 assumptions。

输出：

- `queryPlan.metrics`
- `queryPlan.dimensions`
- `queryPlan.time_window`
- `queryPlan.shape`
- `queryPlan.tables`
- `queryPlan.join_candidates`
- `queryPlan.assumptions`
- `queryPlan.confidence`

### 7.10 NL2SQL sql_generate

节点：

- `generateSqlNode()` in `server/skills/nl2sql-graph.mjs`

调用：

- `sql.generate`
- `generateSql()` in `server/tools/sql-generator.mjs`

prompt 内容：

- system prompt：只能输出 JSON，只能用给定 schema，只能生成 StarRocks/MySQL 只读 SQL。
- schema context：表、字段、注释、样本、业务术语、记忆、血缘。
- semantic hints：指标和维度约束。
- query plan：结构化指标、维度、时间、join、假设。
- 用户问题：JSON 字符串。

输出：

- `sql`
- `explanation`
- `warnings`
- `source`

### 7.11 NL2SQL sql_validate

节点：

- `validateSqlNode()` in `server/skills/nl2sql-graph.mjs`

调用：

- `sql.critic`
- `critiqueSql()` in `server/sql-critic.mjs`

如果 read-only 不通过：

- 状态变 `blocked`。
- 不进入执行。

如果 schema 不通过：

- 产生 blocker finding。
- 可能进入 repair。

如果业务口径不通过：

- 产生 blocker finding。
- 可能进入 repair 或 blocked。

### 7.12 NL2SQL sql_repair

节点：

- `repairSqlNode()` in `server/skills/nl2sql-graph.mjs`

只有当 critic findings 可修复时才走。

调用：

- `sql.repair`
- `repairSql()` in `server/tools/sql-generator.mjs`

修复后再次调用：

- `sql.critic`

如果修复后通过，继续；否则 blocked。

### 7.13 NL2SQL human_review

节点：

- `humanReviewNode()` in `server/skills/nl2sql-graph.mjs`

配置：

- `LANGGRAPH_HITL_SQL_REVIEW=off|risky|all`
- `LANGGRAPH_HITL_MIN_CONFIDENCE`

也可以请求级强制：

- `require_human_review=true`

风险条件：

- generation warnings
- SQL 被 repair
- schema context confidence 低
- schema validation 未完整检查
- SQL 包含 join/union

当需要审批时：

- LangGraph `interrupt(review.payload)`
- 响应 `diagnostics.decision=pending_review`
- SQL 等待 `POST /api/agent/nl2sql/resume`

审批恢复：

- `resumeNl2SqlHumanReview()` in `server/index.mjs`
- `skill.resumeHumanReview()` in `server/skills/nl2sql-skill.mjs`

### 7.14 NL2SQL sql_execute

节点：

- `executeSqlNode()` in `server/skills/nl2sql-graph.mjs`

调用：

- `sql.execute`
- `executeSql()` in `server/tools/sql-executor.mjs`

执行前还会再次：

- `validateReadOnlySql(sql)`
- `ensureLimit(sql, maxResultRows)`

数据库连接使用：

- `queryDb()` in `server/index.mjs`
- `resolveDatabasePrincipal()` in `server/index.mjs`

如果执行成功：

- 返回 columns、rows、row_count、truncated、elapsed_ms。

如果权限不足：

- 清空响应里的 `sql`。
- 生成权限申请 payload。
- 状态 blocked。

### 7.15 NL2SQL result_analyze

节点：

- `analyzeResultNode()` in `server/skills/nl2sql-graph.mjs`

调用：

- `createResultAnalysisSkill()` in `server/skills/result-analysis-skill.mjs`

当前主要做：

- 推断图表类型。
- 记录 row_count。
- 记录 elapsed_ms。
- 标记 has_result。

图表规则：

- 无结果或列太少：none。
- 有日期/时间 x：line。
- 普通类别 x：bar。
- 包含占比/比例/分布且行数少：pie。

实现：

- `inferChart()` in `server/index.mjs`

### 7.16 NL2SQL audit

节点：

- `auditNode()` in `server/skills/nl2sql-graph.mjs`

审计内容：

- question
- sql
- status
- row_count
- elapsed_ms
- warnings
- context confidence
- original question
- semantic hints
- query plan
- schema validation
- sql critic
- repair
- human review
- permission request
- runtime
- skill

实现：

- `recordAudit()` in `server/index.mjs`
- repository：`repositories.audit`

### 7.17 响应回前端

`buildSkillResult()` in `server/skills/nl2sql-skill.mjs` 构造最终 response：

```ts
{
  intent: "data",
  question,
  sql,
  explanation,
  context,
  result,
  chart,
  audit_id,
  warnings,
  diagnostics,
  created_at
}
```

前端收到 AgentRun 后：

- `buildAnswerText(payload)` 生成可读回复。
- 保存 `response` 和 `agentRun` 到当前消息。
- 渲染 SQL、表格、图表、context、warnings、permission request、usage。

关键 UI：

- `MessageList`
- `MessageContent`
- `ResultCard`
- `ChartRenderer`
- `PermissionRequestCard`
- `MessageFeedbackBar`

都在 `src/main.tsx`。

### 7.18 查询后的记忆写入

`handleQuery()` 在技能完成后调用：

```js
writeAgentMemoriesForRun(...)
```

常见写入：

- 当前线程的 `task_state`。
- 用户显式要求“记住”的偏好。

反馈后调用：

```js
writeAgentMemoriesForFeedback(...)
```

常见写入：

- 用户偏好候选。
- 业务定义候选。
- 语义修正候选。
- 点踩 reflection item。

## 8. 数据和持久化层

### 8.1 开发模式

默认 provider 是 JSON/JSONL：

- `server/data/auth.json`
- `server/data/audit.jsonl`
- `server/data/feedback.jsonl`
- `server/data/usage.jsonl`
- `server/data/data-sources.jsonl`
- `server/data/db-principals.jsonl`
- `server/data/permission-grants.jsonl`
- `server/data/permission-requests.jsonl`
- `server/data/groups.jsonl`
- `server/data/group-members.jsonl`
- `server/data/learnings.jsonl`
- `server/data/reflection-queue.jsonl`
- `server/data/memory-store.jsonl`
- `server/data/agent-runs.jsonl`
- `server/data/catalog.json`
- `server/data/rag-index.json` when using local vector store

优点：

- 本地启动简单。
- 方便看日志。
- 测试隔离容易。

缺点：

- 不适合生产并发。
- 不适合复杂查询和备份。

### 8.2 生产控制面

设置：

```bash
RUNSQL_REPOSITORY_PROVIDER=mysql
RUNSQL_MYSQL_HOST=127.0.0.1
RUNSQL_MYSQL_PORT=3306
RUNSQL_MYSQL_USER=root
RUNSQL_MYSQL_PASSWORD=
RUNSQL_MYSQL_DATABASE=run_sql_control
RUNSQL_MYSQL_AUTO_MIGRATE=true
RUNSQL_CREDENTIAL_SECRET=replace-with-stable-secret
```

MySQL 控制面启动时会执行版本化 migration，并把已应用版本写入 `schema_migrations`。也可以手动执行：

```bash
npm run db:migrate
```

MySQL schema 包括：

- `workspaces`
- `users`
- `workspace_members`
- `sessions`
- `roles`
- `role_permissions`
- `groups`
- `group_members`
- `resource_acl`
- `data_sources`
- `db_principals`
- `permission_grants`
- `audit_events`
- `feedback`
- `usage_events`
- `repository_events`
- `schema_migrations`

DB principal 密码由 `RUNSQL_CREDENTIAL_SECRET` 加密。如果生产环境需要轮换 secret，先执行：

```bash
npm run secrets:rotate -- --from <old-secret> --to <new-secret> --yes
```

脚本会重写已保存的 DB principal 密文。完成后再更新 `RUNSQL_CREDENTIAL_SECRET` 并重启 API。

### 8.3 LangGraph checkpoint

配置：

```bash
LANGGRAPH_CHECKPOINT_PROVIDER=postgres
LANGGRAPH_CHECKPOINT_POSTGRES_URL=postgresql://...
```

本地可以 fallback 到 memory。

作用：

- HITL 审批后从中断点恢复。
- 可重试 transient failure。
- 保留 graph state，避免从头重跑 schema 召回和 SQL 生成。

### 8.4 Agent memory store

配置：

```bash
MEMORY_STORE_PROVIDER=postgres
MEMORY_STORE_POSTGRES_URL=postgresql://...
```

核心表：

- `runsql_memory_items`
- `runsql_agent_memory_items`

状态：

- `candidate`
- `evaluated`
- `approved`
- `rejected`
- `deprecated`

## 9. 知识库和 RAG

### 9.1 文档来源

RAG 文档由这些来源组成：

1. table document：表名、表注释、字段名、字段类型、字段注释、样本。
2. column document：单字段粒度。
3. term document：业务术语。
4. semantic field document：语义角色字段，如支付渠道、品牌、品类。
5. lineage document：数仓血缘、上游、粒度、加工模式、字段来源。
6. 可选 verified query memory document。

构造代码：

- `buildRagDocuments()` in `server/rag/vector-rag.mjs`
- `extraRagDocuments()` in `server/index.mjs`
- `warehouseLineage.ragDocuments()` in `server/warehouse-lineage.mjs`

### 9.2 Qdrant 过滤策略

每个 point payload 包含：

- `workspace_id`
- `kind`
- `schema_name`
- `table_name`
- `column_name`
- `semantic_role`
- `job_id`
- `layer`
- `embedding_model`
- `catalog_fingerprint`

搜索时必须匹配：

- 当前 workspace
- 当前 catalog fingerprint
- 当前 embedding model

实现：

- `qdrantFilter()` in `server/rag/qdrant-rag.mjs`

这能避免：

- 旧 catalog 的向量污染新 catalog。
- 不同 embedding model 的向量空间混用。
- 不同 workspace 互相召回。

### 9.3 知识库排障接口

需要 `can_view_trace` 或 `can_manage_data_source`：

```http
GET /api/rag/stats
GET /api/rag/search?q=...
GET /api/rag/points?kind=column
POST /api/rag/refresh
```

独立 UI：

- `knowledge-ui/src/main.tsx`
- http://localhost:5174

## 10. 企业权限模型

### 10.1 应用权限

应用层决定“用户能在 Run SQL 里做什么”。

例如：

- analyst 能查询和执行 SQL。
- developer 能看 trace、usage、audit、eval。
- auditor 只能看审计/trace/usage。
- owner/admin 能管理用户、数据源、DB principal、permission grant。

实现：

- `roleDefinitions` in `server/auth.mjs`

### 10.2 数据库执行权限

数据库层决定“用户真的能查哪些库表字段”。

Run SQL 在执行时用该用户或用户组的数据库账号连接 StarRocks：

- 用户 principal 优先。
- 用户组 principal 其次。
- env fallback 最后。

如果数据库拒绝，系统不会把 SQL 暴露给用户，而是生成权限申请。

### 10.3 控制面 grant 的作用

`permission_grants` 当前主要用于：

- 管理员登记谁应该拥有哪个库/表/字段的 select 权限。
- 权限申请审批后生成最小粒度 grant。
- 前端控制面展示和审计。

它不是数据库 GRANT 的替代品。生产环境要么：

- 由 DBA 根据 grant 同步真实数据库权限。
- 或后续增加自动执行数据库 GRANT 的受控流程。

## 11. 前端产品流程

### 11.1 登录

前端启动后：

1. `GET /api/auth/config`
2. `GET /api/auth/session`
3. 如果未登录，显示 LoginPage。
4. 登录后按 `workspace:user` 切换本地会话存储 scope。

代码：

- `loadAuth()` in `src/main.tsx`
- `LoginPage` in `src/main.tsx`

### 11.2 聊天工作台

核心状态：

- conversations
- currentConversationId
- messages
- health
- audits
- usage
- adminMembers
- adminControlPlane
- adminFeedback

会话现在有后端持久化：

- `conversations`
- `messages`
- `message_artifacts`

前端仍保留 `localStorage` 作为本地兜底和滚动位置存储：

- `run-sql.conversations.v1.<workspace:user>`
- `run-sql.activeConversationId.v1.<workspace:user>`
- `run-sql.conversationScroll.v1.<workspace:user>`

登录后会优先读取 `/api/conversations`，按 workspace/user 隔离；如果后端为空，会把本地已有会话迁移到后端。

### 11.3 设置抽屉

设置里按权限显示：

- 个人信息
- 使用量
- 成员权限
- 控制面
- 反馈后台

实现：

- `SettingsDrawer`
- `UsagePanel`
- `AdminMembersPanel`
- `ControlPlanePanel`
- `FeedbackAdminPanel`

### 11.4 控制面

管理员能在 UI 里做：

- 新增用户组。
- 把用户加入用户组。
- 新增数据源。
- 绑定用户或用户组的数据库账号。
- 登记库/表/字段 permission grant。
- 审批权限申请。

实现：

- `ControlPlanePanel` in `src/main.tsx`

### 11.5 权限申请

当后端返回：

```json
diagnostics.permission_request
```

前端显示：

- 需要哪些库。
- 需要哪些表。
- 需要哪些字段。
- 提交申请按钮。

实现：

- `PermissionRequestCard` in `src/main.tsx`

## 12. 关键环境变量

### 12.1 LLM

```bash
DASHSCOPE_API_KEY=
OPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
OPENAI_MODEL=qwen3.7-plus
LLM_FALLBACK_MODELS=deepseek-v4-flash
DEEPSEEK_API_KEY=
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
NL2SQL_LLM_TIMEOUT_MS=300000
```

### 12.2 StarRocks

```bash
STARROCKS_HOST=localhost
STARROCKS_PORT=9030
STARROCKS_USER=root
STARROCKS_PASSWORD=
STARROCKS_DATABASE=sr
MAX_RESULT_ROWS=500
```

支持按用户、邮箱、角色配置 env 级 principal：

```bash
RUNSQL_STARROCKS_USER_EMAIL_ANALYST_RUNSQL_LOCAL=
RUNSQL_STARROCKS_PASSWORD_EMAIL_ANALYST_RUNSQL_LOCAL=
RUNSQL_STARROCKS_DATABASE_EMAIL_ANALYST_RUNSQL_LOCAL=
```

控制面 principal 优先级高于 env fallback。

### 12.3 Qdrant 和 embedding

```bash
VECTOR_DB_PROVIDER=qdrant
QDRANT_URL=http://127.0.0.1:6333
QDRANT_API_KEY=
QDRANT_COLLECTION=run_sql_knowledge
QDRANT_WORKSPACE_ID=run-sql-default
RAG_EMBEDDING_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
RAG_EMBEDDING_MODEL=text-embedding-v4
```

### 12.4 LangGraph

```bash
LANGGRAPH_CHECKPOINT_PROVIDER=postgres
LANGGRAPH_CHECKPOINT_POSTGRES_URL=postgresql://...
LANGGRAPH_HITL_SQL_REVIEW=off
LANGGRAPH_RETRY_ON_FAILURE=true
LANGGRAPH_AUTO_RETRY=true
LANGGRAPH_RETRY_MAX_ATTEMPTS=2
```

### 12.5 记忆

```bash
MEMORY_STORE_PROVIDER=postgres
MEMORY_STORE_POSTGRES_URL=postgresql://...
AGENT_MEMORY_TOP_K=8
AGENT_MEMORY_AUTO_WRITE=true
AGENT_MEMORY_TASK_TTL_HOURS=168
ENABLE_VERIFIED_QUERY_MEMORY=false
ENABLE_LEGACY_QUERY_PATTERN_MEMORY=false
```

### 12.6 控制面

```bash
RUNSQL_REPOSITORY_PROVIDER=mysql
RUNSQL_MYSQL_HOST=127.0.0.1
RUNSQL_MYSQL_PORT=3306
RUNSQL_MYSQL_USER=root
RUNSQL_MYSQL_PASSWORD=
RUNSQL_MYSQL_DATABASE=run_sql_control
RUNSQL_MYSQL_AUTO_CREATE_DATABASE=false
RUNSQL_CREDENTIAL_SECRET=replace-with-openssl-rand-hex-32
```

## 13. 测试覆盖怎么看

这个项目的测试就是能力地图。

主要测试文件：

| 文件 | 覆盖 |
|---|---|
| `server/security.test.mjs` | prompt safety、只读 SQL、schema validation |
| `server/sql-critic.test.mjs` | ROI、退款率、客单价、支付渠道等 critic |
| `server/planner.test.mjs` | 确定性语义 planner |
| `server/query-api.test.mjs` | `/api/query` 契约、澄清、安全、规划、记忆、fallback |
| `server/agent-runtime.test.mjs` | Agent run、trace、retry metadata |
| `server/nl2sql-skill.test.mjs` | LangGraph workflow、HITL、retry、权限隐藏 SQL |
| `server/langgraph-checkpoint.test.mjs` | checkpoint manager |
| `server/rag-retrieval.test.mjs` | query expansion、lexical、RRF、rerank |
| `server/qdrant-rag.test.mjs` | Qdrant upsert/search/filter |
| `server/memory-store.test.mjs` | 记忆状态、隔离、过期、catalog fingerprint |
| `server/repositories.test.mjs` | JSON/MySQL repository boundary |
| `server/auth.test.mjs` | 登录、权限、data policy |
| `server/db-principal.test.mjs` | DB principal 解析优先级 |
| `server/tools.test.mjs` | catalog/generator/executor/router |

推荐每次改核心链路都跑：

```bash
npm run test:backend
npm run typecheck
npm run lint
npm run build
```

## 14. 当前边界和未完成项

这部分很重要，避免把项目理解成已经完全生产化。

### 已经比较完整

- NL2SQL 主链路。
- 安全拦截。
- schema validation。
- SQL critic。
- LangGraph checkpoint/HITL/retry。
- Qdrant RAG。
- 记忆治理。
- 控制面基础。
- DB principal 映射。
- 权限申请闭环。
- conversation/message/artifact 后端持久化。
- audit/usage/trace。
- admin audit review 和失败 run checkpoint 重试入口。
- 单个 agent run 的详情/回放页面：step 时间线、trace events、SQL/result artifacts、失败节点、重试记录和 JSON 导出。
- 前端工作台和管理 UI。

### 还需要补齐

1. LDAP/SCIM/group sync。
   当前已支持本地 email/password 和可选 OIDC/SSO；企业组织架构自动同步还未实现。

2. Artifact diff 和评测回放。
   当前 `/admin/runs/:run_id` 已有单 run 回放和 JSON 导出；下一步可以把多次 retry 的 SQL/result 做结构化 diff，并一键转成 eval case。

3. 数据库真实授权自动化。
   当前 permission grant 是控制面元数据，真实权限仍依赖 DB principal。

4. 更多数据源适配。
   当前主要是 StarRocks/MySQL 协议。

5. 大规模 eval。
   已有测试和 RAG eval，但企业落地需要按业务域建立 golden set。

7. 部署运维。
   需要生产 Docker/K8s、监控告警、备份恢复、密钥轮换、限流、审计留存。

8. 前端 code splitting。
   当前 `npm run build` 主 bundle 有超过 500 kB 的警告。

9. MCP adapter。
   文档中已有方向，当前工具还是本地 in-process router。

## 15. 推荐阅读顺序

如果你之后通过文档和代码重新进入项目，建议顺序如下：

1. 先读本文档第 1 到 7 章，建立整体链路。
2. 读 `server/index.mjs` 的依赖装配和 `handleQuery()`。
3. 读 `server/skills/nl2sql-graph.mjs`，理解每个节点。
4. 读 `server/tools/catalog.mjs`，理解 schema/RAG 召回。
5. 读 `server/semantic-layer.mjs` 和 `server/sql-critic.mjs`，理解口径治理。
6. 读 `server/security.mjs`，理解只读和 schema validation。
7. 读 `server/auth.mjs`、`server/repositories.mjs`、`server/index.mjs` 控制面相关函数，理解企业权限。
8. 读 `server/agent-context.mjs`、`server/memory-store.mjs`、`server/memory-writer.mjs`，理解记忆治理。
9. 读 `src/main.tsx`，理解前端如何提交、展示、反馈和管理控制面。
10. 最后读测试文件，用测试确认真实边界。

## 16. 一句话总结

Run SQL 当前的 DataAgent 架构是：

> React 工作台负责用户体验，Express API 负责认证、上下文和技能调度，Agent Runtime 负责 run/trace，LangGraph 负责 NL2SQL 工作流，tool router 只暴露受控工具，Qdrant/RAG/semantic layer 提供上下文，SQL critic 和只读/schema validation 兜住安全与口径，DB principal 和权限申请兜住企业权限，audit/usage/memory/feedback 形成可观测和持续改进闭环。

理解这个项目时，最重要的是抓住一条主线：**大模型只产生候选，真正的企业可信度来自确定性治理、权限边界、可审计链路和持续评测。**

## 17. 面试常见问题与回答

这一节是面试时可以直接使用的回答口径。涉及用户量、token、QPS 这类真实运营指标时，建议保持诚实：如果项目还在 POC 或企业试点阶段，就明确说明“还没有正式线上流量”，然后讲清楚项目已经如何做统计、如何支撑上线后的指标观测。

### 17.1 做这个项目的意义是什么？价值点在哪？

推荐回答：

这个项目的意义是解决企业数据分析里一个很常见的问题：业务方有大量临时、长尾的数据问题，但每次都依赖数据分析师手写 SQL，效率低，而且口径、安全和权限都不好统一。传统 BI 适合固定报表，但覆盖不了“最近 30 天各支付渠道退款率排名”“营销 ROI 按天趋势”“这个结果继续按品类拆一下”这类临时分析问题。

所以我做的是一个受治理的 DataAgent。它不是简单地让大模型连数据库，而是把自然语言问题转成一个受控的数据查询流程：先理解意图，再召回真实 schema 和业务口径，再生成 SQL，再经过只读校验、schema 校验、SQL critic、权限校验，最后才执行并返回表格、图表和审计记录。

核心价值点有四个：

1. 提高取数效率：把大量重复的临时 SQL 查询变成自然语言自助查询。
2. 降低业务使用门槛：业务同学不用知道具体表名、字段名和 join 关系，也能问数据。
3. 保证企业安全边界：不会直接让大模型自由执行 SQL，所有 SQL 都要经过只读、schema、口径和权限校验。
4. 形成可持续改进闭环：每次查询都有 trace、audit、usage、feedback 和 memory，后续可以基于失败案例不断补充评测和语义规则。

如果面试官追问“和普通 NL2SQL demo 有什么区别”，可以这样补充：

普通 NL2SQL demo 通常只关注“能不能生成 SQL”。这个项目更关注“企业敢不敢用”。所以我做了 DB principal、权限申请、SQL 隐藏、human-in-the-loop、LangGraph checkpoint、Qdrant RAG、语义层、SQL critic、审计和 token 成本统计。这些才是企业 DataAgent 真正落地时必须面对的问题。

### 17.2 这个项目做了多久？

推荐回答：

从当前仓库迭代记录看，主要实现周期大概是从 2026 年 5 月下旬到 2026 年 6 月中旬，约三周左右。第一阶段先把 NL2SQL 主链路跑通，包括 catalog 读取、schema 召回、SQL 生成、只读校验和执行；第二阶段补语义层、安全规则、SQL critic 和测试；第三阶段再往企业落地方向扩展，包括 Agent Runtime、LangGraph checkpoint、human review、失败重试、Qdrant RAG、控制面、DB principal、权限申请、记忆治理、usage 和 observability。

可以把周期拆成：

1. 第一周：完成自然语言到 SQL 的基础闭环，接 StarRocks/MySQL 协议，做 catalog 和只读执行。
2. 第二周：补强语义层、RAG、prompt safety、schema validation、SQL critic 和回归测试。
3. 第三周：补企业化能力，包括用户权限、控制面、DB principal、LangGraph 工作流、checkpoint、HITL、记忆和观测。

如果需要更稳妥的口径：

“核心 POC 大概三周完成，但前面的架构思考和后续打磨不完全算在编码周期里。这个项目不是一次性 demo，而是按企业落地需要逐步迭代出来的。”

### 17.3 项目最终达到了什么效果？是减少人力、提高效率，还是自动化？

推荐回答：

最终效果是把“业务提问到 SQL 查询再到结果解释”的流程自动化了一大部分，但不是完全替代数据分析师。它更准确的价值是提高效率、减少重复取数人力，并把数据查询流程标准化、可审计化。

在当前版本里，一个用户可以直接问自然语言问题，系统会自动完成：

1. 判断是聊天、澄清还是数据查询。
2. 对模糊问题先追问，而不是盲目生成 SQL。
3. 召回相关表、字段、业务术语、语义角色和数仓血缘。
4. 识别 GMV、退款率、ROI、客单价等业务口径。
5. 生成候选 SQL。
6. 做只读校验、schema 校验和 SQL critic。
7. 对可修复 SQL 做 repair。
8. 对高风险 SQL 支持人工审批。
9. 使用当前用户或用户组的 DB principal 执行。
10. 返回表格、图表、解释、诊断信息和审计记录。
11. 接收用户反馈，并沉淀为 eval、reflection 或候选记忆。

从效果上看：

- 对业务用户：降低取数门槛，不用每次找分析师问表和字段。
- 对数据分析师：减少重复 SQL 和临时取数，把精力放到复杂分析、口径治理和数据建模。
- 对企业：查询行为可审计，权限边界清晰，成本和 token 可统计。
- 对系统本身：通过反馈和评测持续改进口径、召回和 SQL 质量。

如果用一句话总结：

“它不是为了裁掉分析师，而是把低价值、重复性的临时取数自动化，让分析师从 SQL 搬运转向口径建设和复杂分析。”

当前项目已经通过 `182` 个后端测试，覆盖了 prompt safety、schema validation、SQL critic、RAG、记忆、权限、LangGraph checkpoint、HITL 和重试等关键路径。这说明它已经不是纯 demo，而是具备企业试点的工程基础。

### 17.4 每天用户量是多少？token 消耗量是多少？

推荐回答：

这个项目当前更接近企业内部 POC/试点系统，还没有大规模正式线上 DAU，所以我不会虚报一个很大的日活数字。它不是 C 端高流量产品，主要面向企业内部分析师、运营、财务、营销等数据使用者。现阶段我更关注的是单次查询链路是否可靠、SQL 是否安全、业务口径是否正确，以及后续上线后能否准确统计使用量和成本。

虽然还没有正式线上用户量，但项目里已经实现了 usage ledger，可以按下面维度统计 token 和成本：

- `user_id`
- `org_id / workspace_id`
- `conversation_id`
- `message_id`
- `run_id`
- provider
- model
- feature
- input tokens
- output tokens
- cached input tokens
- reasoning tokens
- cost

相关实现：

- `recordLlmUsage()` in `server/index.mjs`
- `createUsageLedger()` in `server/usage-ledger.mjs`
- `GET /api/usage`
- 前端 `UsagePanel` in `src/main.tsx`

一次数据查询通常会消耗几类 token：

1. 意图规划 token：只有 fallback 不够明确时才会调用 intent planner。
2. SQL 生成 token：主要消耗来自 schema context、semantic hints、query plan 和用户问题。
3. SQL repair token：只有 critic 发现可修复问题时才会额外调用。
4. 普通聊天 token：非数据问题走 chat skill。

如果面试官继续问“大概一个 query 消耗多少”，可以这样回答：

“这个取决于召回的 schema 上下文大小和是否触发 repair。一般数据查询最主要的 token 在 SQL generation 这一步，因为 prompt 里会包含相关表字段、业务术语、语义约束和 query plan。项目里我没有用口头估算替代真实监控，而是把 token 统计做进了 usage ledger，上线后可以直接按用户、模型和功能聚合。”

如果必须给一个保守估计，可以说明这是估计值：

“在 POC 场景里，一个普通数据查询通常是 1 到 2 次 LLM 调用；如果 schema 上下文不大，大致是几千 token 级别。如果触发 repair、复杂多表 join 或上下文很长，token 会更高。真实数字以 `/api/usage` 统计为准。”

### 17.5 QPS 是多少？有高并发场景吗？

推荐回答：

当前项目不是高并发 C 端系统，它的目标场景是企业内部数据分析工作台，典型特点是低 QPS、单次请求链路较长、对正确性和安全性的要求高于吞吐量。所以我没有把它包装成一个高 QPS 服务，而是优先保证：SQL 不越权、不写库、不幻觉字段、业务口径正确、失败可恢复、过程可审计。

从架构上看，当前系统可以并发处理多个请求，因为后端是 Express，Agent run 是异步的，RAG、LLM 和 DB 调用也都是异步流程。但真正的瓶颈不在 Node.js 本身，而在：

1. LLM provider 的并发和限流。
2. embedding/Qdrant 召回延迟。
3. StarRocks 查询耗时。
4. LangGraph checkpoint 和 memory store 的数据库连接。
5. 当前 `queryDb()` 还是按请求创建连接，高并发下应改成连接池。

所以面试时我会这样说：

“这个项目目前没有真实高并发生产场景，也没有压测出一个可以对外承诺的 QPS。因为它面向的是企业内部分析，不是秒杀或推荐流量服务。我的设计重点是正确性、安全和可审计。如果要上线到更大规模，我会从连接池、限流、队列、缓存、水平扩展和模型并发控制这几块做压测和优化。”

如果面试官问“那你怎么支持高并发”，可以补充生产优化方案：

1. API 层保持无状态，支持多实例水平扩展。
2. LangGraph checkpoint 用托管 Postgres，避免进程内状态。
3. control plane repository 用 MySQL，配置连接池。
4. `queryDb()` 改为按 data source/principal 维度复用连接池。
5. 对 catalog、semantic index、lineage、RAG stats 做缓存。
6. 对 LLM 调用做限流、超时、fallback 和排队。
7. 对长 SQL 查询加超时、取消和结果分页。
8. 对 `/api/agent/query/stream` 保持 SSE，但限制单用户并发 run 数。
9. 用 usage 和 trace 数据观察 p95/p99 latency、失败率和 token 成本。
10. 用业务 golden set 做质量回归，而不是只看 QPS。

一句话回答：

“现在它是企业内部低并发、高正确性的数据 Agent。高并发不是当前阶段的核心指标；如果进入生产推广阶段，我会先做压测，再围绕 LLM 限流、DB 连接池、缓存和水平扩展优化。”
