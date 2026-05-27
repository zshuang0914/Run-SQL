# Run SQL NL2SQL Platform

Enterprise-style local NL2SQL workbench for StarRocks. It combines schema retrieval, a single governed SQL execution tool, SQL safety checks, audit logging, and a React analytics UI.

The query planner includes two pre-generation guards:

- Ambiguity guard: if a request is missing a concrete metric, time range, or comparison dimension, the app asks a clarification question before generating SQL.
- Prompt-safety guard: instruction override, hidden-prompt/secret exfiltration, multi-statement, and mutating-SQL attempts are blocked before any LLM call or SQL generation. The guard normalizes Unicode, invisible characters, spaced-out hostile keywords, and SQL-comment separators before classification.

生成 SQL 在到达 StarRocks 前还会经过两道确定性执行闸门：read-only SQL guard 拦截写入、变更和多语句提交；schema-aware catalog guard 拦截 loaded catalog 中不存在的表或字段引用。如果 catalog 为空，schema guard 会跳过阻断，确保初始化和 `SHOW DATABASES` smoke check 仍可执行。

内置 semantic planner 会优先接管高频关键口径，避免 LLM 在明确的业务问题上漂移到空宽表或错误字段。例如最近 N 天每日 GMV 趋势会固定使用订单日汇总表、显式日期窗口，并优先使用实付口径 `actual_amount AS gmv`；如果用户明确询问“订单金额”，则保留原始下单口径 `order_amount`。GMV/订单金额按渠道、品类、品牌、城市、地区、门店或用户分层拆分时，会选择 catalog 中真实匹配该维度的字段，保留最近 N 天窗口并按指标降序返回；不会因为表里只有 `channel_name` 这类泛化名称字段，就把品牌、城市或用户分层问题误按渠道聚合。品类 GMV 排名会优先使用有数据的品类订单汇总表，并在用户给出最近 N 天时保留同样的日期窗口。营销 ROI 会优先使用 `ads.ads_marketing_roi`，按渠道或按天聚合时使用 `SUM(GMV) / SUM(投放花费)` 重新计算加权 ROI，而不是直接 `SUM(roi)`；当问题要求“各营销活动”的曝光、点击、下单用户、订单金额和 ROI 时，会优先使用活动级营销汇总表，且不会因为问题里同时出现“客单价”就误路由到品类客单价 planner。退款率会区分金额退款率和订单退款率：默认按 `SUM(refund_amount) / SUM(actual_amount 或 GMV)` 计算金额退款率；用户明确询问“订单退款率”时，使用退款订单数除以总订单数；按品类、渠道或日期聚合时都重新计算分子/分母，避免直接 `SUM(refund_rate)` 或把退款金额口径误当成订单口径。客单价会按 `SUM(actual_amount 或 GMV) / 订单数` 重新计算；明细表使用 `COUNT(DISTINCT order_id)`，汇总表优先使用 `paid_order_count` 或 `order_count`，不会把购买用户数、人均价值或预计算均值当作分母。

后端通过进程内 handler 暴露 `/api/query` 契约，测试可以在不绑定 localhost、不连接 StarRocks 的情况下验证 blocked、clarify 和 planned-data 响应。

审计日志现在还能通过 `/api/observability` 聚合为轻量可观测性摘要，包含最近请求的 blocked/clarify/error/success 比率、prompt-safety reason 分布、clarification reason 分布和最近被拦截/澄清的问题样本。每个 `/api/query` 响应也会返回 `diagnostics`，便于测试和前端区分安全拦截、澄清原因与 schema 召回置信度。

## Architecture

- Backend: Node.js + Express + mysql2, OpenAI-compatible LLM client, local schema index, JSONL audit store.
- Frontend: Vite + React + Recharts + Lucide icons.
- Database target: StarRocks/MySQL protocol on `localhost:9030`.
- Design principle: context-first retrieval plus one read-only `run_sql` tool, inspired by Vanna's streaming table/chart workflow and Vercel d0's simpler tool surface.

## Quick Start

```bash
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:5173. The Vite dev server proxies API requests to the NL2SQL API on http://localhost:8001.

## LLM Configuration

The backend supports Qwen/DashScope or any OpenAI-compatible chat completion endpoint.

```bash
DASHSCOPE_API_KEY=your-dashscope-key
OPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
OPENAI_MODEL=qwen3.6-plus
```

You can also use `QWEN_API_KEY`, `QWEN_MODEL`, and `QWEN_BASE_URL`; or keep the `OPENAI_*` names for any compatible provider. If no API key is configured, the app still runs and returns a guarded fallback SQL proposal for smoke testing.

## StarRocks Configuration

```bash
STARROCKS_HOST=localhost
STARROCKS_PORT=9030
STARROCKS_USER=root
STARROCKS_PASSWORD=change-me
STARROCKS_DATABASE=
```

Use `POST /api/catalog/refresh` or the UI refresh button after schema changes.

## Demo Warehouse Rebuild

如果 StarRocks 里的演示数据需要重建，可以运行：

```bash
npm run db:rebuild-demo
```

该命令会清理并重建 `ods`、`dim`、`dwd`、`dwb`、`dws`、`ads` 六层演示库。只有 ODS 层由脚本随机生成原始用户、商品、订单、支付、退款、行为、投放和库存数据；后续 `dim/dwd/dwb/dws/ads` 全部通过 StarRocks SQL 从上游层加工得到，保证指标能沿着 ODS -> DWD -> DWS -> ADS 追溯。

安全约束：脚本只重建上述演示库，不会读取或输出本地 `.env`；在 `NODE_ENV=production` 下会拒绝执行，除非显式追加 `--allow-production`；当 `STARROCKS_HOST` 不是 `localhost`、`127.0.0.1` 或 `::1` 时也会拒绝执行，除非显式追加 `--allow-remote`。
