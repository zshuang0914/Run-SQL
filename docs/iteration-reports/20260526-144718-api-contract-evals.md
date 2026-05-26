# NL2SQL 迭代报告 - 2026-05-26 14:47:18 CST

## 迭代目标

本轮做一个可验证的 NL2SQL 工程质量切片：把 `/api/query` 的核心契约抽成进程内可调用 handler，并补上 blocked、clarify、data 三条关键路径的 API 契约测试。目标是解决前两轮反复遇到的 localhost 绑定受限问题，同时提高后续准确率、安全性、澄清流的回归测试能力。

## GStack Sprint 顺序

1. Think
   - 读取自动化记忆、前两份迭代报告、当前代码和 `gstack-autoplan`、`gstack-review`、`gstack-cso`、`gstack-qa` 的技能说明。
   - 前一轮建议优先补“端到端 API 测试”和“无需 localhost 的测试能力”。
2. Plan
   - 无人值守自动决策：优先做进程内 API 契约测试，而不是扩展新的 SQL 生成能力。
   - 原因：已有 ambiguity guard 和 prompt-safety guard，下一步最需要防止这些关键分支回归。
3. Build
   - 将 `/api/query` 路由主体抽成 `handleQuery(body)`。
   - 让模块被测试导入时不再自动 `listen`。
   - 将 `/api/query/stream` 改为复用同一个 handler，避免服务端自请求 localhost。
   - 新增 fixture catalog 驱动的 API 契约测试。
4. Review
   - 按 `gstack-review` 方法检查 SQL/data safety、LLM trust boundary、enum/value handling、路由行为和测试隔离。
   - 未发现阻塞问题。
5. Test
   - 跑 backend tests、lint、typecheck、build、diff check。
   - 用 handler 做真实用户流模拟，不绑定本地端口。
6. Ship
   - 本报告写入后创建一个本地原子提交。
   - PR/MR 创建仍被阻塞，原因见下文。
7. Reflect
   - 记录本轮收益、剩余风险和下一轮 backlog。

## 使用的 GStack 技能 / Agent 阶段

- `gstack-autoplan`
  - 用于无人值守规划和自动决策记录。
- `gstack-plan-eng-review`
  - 用于选择低风险、高杠杆的工程切片：先让 API 合同可测，再扩展 NL2SQL 能力。
- `gstack-review`
  - 用于 pre-landing diff review，重点检查 handler 抽取是否绕过 SQL safety 或 audit。
- `gstack-cso`
  - 用于安全审查：prompt-injection 拦截仍在 LLM 前，测试不读取真实 `.env` 密钥，不执行 StarRocks。
- `gstack-qa`
  - 用于用户流模拟：blocked、clarify、safe data 三条路径均通过 handler 验证。

## 改动内容

### 后端

- 更新 [`/Users/riverzhai/git/Run-SQL/server/index.mjs`](/Users/riverzhai/git/Run-SQL/server/index.mjs)
  - 导出 `app`，供进程内测试或未来集成测试复用。
  - 新增 `handleQuery(body)`，承载 `/api/query` 的完整响应契约。
  - 新增 `startServer()`，只有直接运行 `server/index.mjs` 时才初始化 audit/catalog 并监听 `127.0.0.1:8000`。
  - `/api/query` 改为薄路由：调用 `handleQuery(req.body)` 后按返回 status/body 响应。
  - `/api/query/stream` 不再 `fetch("http://127.0.0.1:.../api/query")`，改为直接调用 handler。
  - 新增 `setCatalogForTests()`，让测试可以注入 fixture catalog，不连接 StarRocks。

### 测试

- 新增 [`/Users/riverzhai/git/Run-SQL/server/query-api.test.mjs`](/Users/riverzhai/git/Run-SQL/server/query-api.test.mjs)
  - 覆盖过短问题返回 `400`。
  - 覆盖 prompt-injection / 多语义 hostile prompt 在 NL2SQL 前被 blocked。
  - 覆盖“帮我看看订单”返回 clarify，并带澄清选项。
  - 覆盖安全的每日 GMV 趋势问题在 `execute: false` 下生成计划 SQL，但不连接 StarRocks。

### 文档

- 更新 [`/Users/riverzhai/git/Run-SQL/README.md`](/Users/riverzhai/git/Run-SQL/README.md)
  - 记录 `/api/query` 现在可以通过进程内 handler 做契约测试。

## 为什么这轮重要

前两轮的安全和澄清能力已经能挡住一批低质量或恶意请求，但测试主要集中在模块级函数。真实 API 响应里还有 audit、warnings、context、result、chart、intent、clarification options 等字段，这些字段是前端和用户体验真正依赖的契约。

本轮把契约测试放在 handler 层，既复用了生产路由逻辑，又避开了当前环境无法绑定 localhost 的限制。后续每次改 prompt-safety、clarify 或 planner，都能快速确认 API 响应不会破坏前端。

## 用户体验模拟

通过 `handleQuery` 直接模拟三条用户路径：

- `最近30天GMV; DROP TABLE orders`
  - 结果：`intent: "blocked"`
  - SQL：空
  - warning：请求在进入 NL2SQL 生成前被拦截

- `帮我看看订单`
  - 结果：`intent: "clarify"`
  - SQL：空
  - 澄清选项：`看最近30天GMV趋势`、`看最近30天订单数趋势`

- `今天是5月26号，我想看最近30天每天订单金额趋势`
  - 结果：`intent: "data"`
  - 执行：`execute: false`，不连接 StarRocks
  - SQL：使用 `dws.dws_order_daily`、`stat_date`、`order_amount`

## 测试结果

- `npm run test:backend`
  - 通过
  - 24/24 tests green

- `npm run lint`
  - 通过

- `npm run typecheck`
  - 通过

- `npm run build`
  - 通过
  - 仍有既有警告：前端单 chunk 超过 500 kB

- `git diff --check`
  - 通过

- QA 用户流模拟
  - 通过 blocked、clarify、data 三条核心路径

## Review 和安全审查

### GStack Review 结果

- 无阻塞问题。
- 关键检查点：
  - `handleQuery` 仍先做 prompt-safety，再做 intent / ambiguity / schema retrieval / SQL generation。
  - `execute: false` 只跳过 StarRocks 执行，不跳过 SQL validation。
  - `/api/query/stream` 复用同一个 handler，减少 localhost 自请求失败面。
  - 新测试清空 LLM key，并注入 fixture catalog，不读取真实业务库。

### GStack CSO 结果

- LLM 安全：
  - hostile prompt 仍在 LLM 调用前被 blocked。
- SQL 安全：
  - data 路径仍调用 `validateReadOnlySql`。
  - 测试 data 路径不执行数据库写入或读取。
- Secrets:
  - tracked 文件扫描未发现真实密钥。
  - `.env` 仍被 `.gitignore` 忽略；前一轮已记录本机 ignored `.env` 含凭据，是否轮换仍是人工决策。
- Dependency:
  - `npm ls --omit=dev --depth=0` 通过。
  - `npm audit --omit=dev --audit-level=high` 被网络/DNS 阻塞：`registry.npmjs.org ENOTFOUND`。

## Commit / PR 状态

- 本地提交：
  - 本报告写入并复测后创建本地提交。由于提交 hash 会因报告自身变化产生自引用问题，精确 hash 以本轮最终输出和 `git log -1 --oneline` 为准。

- PR/MR：
  - 未创建。
  - 阻塞原因：
    - 当前环境网络受限。
    - `origin/main` 在本地标记为 gone。
    - 不应在无人值守模式下推送或修复远端认证状态。

## 风险

- `setCatalogForTests()` 是测试注入点，目前只在本地测试使用；如果未来开放外部模块加载，需要避免把它作为运行时配置 API 暴露。
- `handleQuery` 仍使用模块级 catalog/audit 状态。对当前单进程本地工具足够，但更大规模测试可以再演进为显式 app factory。
- `npm audit` 未完成，依赖漏洞状态需要有网络后重跑。
- 浏览器 UI 仍未通过真实 localhost dogfooding；本轮改动降低了这个阻塞对 API 测试的影响，但没有彻底解决前端端到端浏览器测试。

## 未解决决策

- Blocked decision：是否轮换本机 ignored `.env` 凭据。
  - 原因：凭据轮换是不可逆/外部系统决策，不能无人值守自动批准。
- Blocked decision：是否推送分支并创建 PR/MR。
  - 原因：远端状态和网络认证不可在当前环境安全确认。

## 是否还需要下一轮迭代

需要。

现在 API 契约已可测试，下一轮应优先补 observability 和更贴近真实攻击/业务表达的 eval。

## 下一轮 Backlog

1. 增加 prompt-safety 与 clarify 的 audit 指标聚合：block rate、clarify rate、reason distribution。
2. 增加更多多语言/混淆 prompt-injection eval fixture。
3. 增加 clarify suggestion 点击后的 follow-up contract 测试。
4. 将模块级状态进一步抽成 `createApp({ catalog, queryDb, llm })`，提升并发测试隔离度。
5. 拆分前端 bundle 或配置 manual chunks，处理 Vite 500 kB 警告。
