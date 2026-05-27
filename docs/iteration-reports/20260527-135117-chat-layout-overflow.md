# NL2SQL 前端对话布局溢出修复迭代报告

- 运行时间：2026-05-27T05:51:17Z / 2026-05-27 13:51 CST
- 分支：`nl2sql-aov-semantic-planner`
- 目标：修复用户反馈的对话界面变宽、需要横向拖动的问题，并顺带收敛结果区在宽 SQL、宽表格、长上下文字段下的前端体验。

## 迭代目标

本轮目标不是继续扩展 NL2SQL 语义能力，而是处理上一轮迭代后暴露出的前端可用性问题：聊天区域被结果内容撑宽，用户每次查看回答都需要向左翻。这个问题直接影响 NL2SQL 的核心使用路径，因此优先级高于新 planner 能力。

## gstack 阶段与技能

- Think：复盘最近迭代 memory 和报告，确认本轮聚焦前端布局回归。
- Plan：按 `/autoplan` 的 CEO / Design / Eng / DX 视角自动决策，不向用户发起交互问题；推荐路径是先复现横向溢出，再做小范围布局修复。
- Build：修改 `src/main.tsx` 和 `src/styles.css`。
- Review：按 `/review` 思路检查 diff 的结构风险、范围漂移和可维护性。
- Test：使用 gstack browse 方法进行桌面和移动端真实视口验证，并运行项目校验命令。
- Ship：本地通过校验后准备原子提交；PR/MR 仅在远端凭据可用时创建。
- Reflect：更新 automation memory，并记录下轮前端 backlog。

## 问题定位

复现样本包含超长 SQL、宽表格、多列长字段、长 schema/table 名和长 warning。复现结果显示：

- `document.documentElement.scrollWidth` 没有超过视口宽度。
- 真实溢出发生在 `.message-scroll`：Table/SQL tab 会让单条 assistant message 扩到 2600-4200px。
- 根因是 `.message` 作为 grid item 时保留了默认 `min-width: auto` 的最小内容宽度，宽表和长 SQL 的 min-content 宽度继续向外传导，最终让聊天滚动区出现横向滚动。

## 变更内容

- 给消息、assistant body、artifact、artifact panel、SQL block、结果表容器、上下文列表等关键节点补上 `min-width: 0` / `max-width: 100%` / `width: 100%` 约束。
- 将 `.message-scroll` 改成只允许纵向滚动：`overflow-x: hidden; overflow-y: auto;`。
- 让宽表格保留在 `.result-table-wrap` 内部横向滚动，而不是撑宽整条对话。
- 让长 SQL 保留在 `pre` 内部横向滚动，而不是撑宽 artifact。
- artifact 摘要、tab、warning 支持换行，避免移动端和长文案撑宽。
- 上下文字段 grid 使用 `minmax(min(180px, 100%), 1fr)`，避免窄容器下固定最小列宽导致溢出。
- 将部分核心 UI 文案统一为中文：头部说明、只读网关、composer 提示、结果 tab、行数/schema 匹配、复制按钮。

## 为什么这样改

NL2SQL 结果天然会产生宽内容：SQL、宽表、长业务字段名和 schema 上下文都不能简单截断。合理的交互边界应该是：

- 聊天主画布不横向滚动。
- 宽表在表格容器内滚动。
- 长 SQL 在代码块内滚动。
- warning、摘要、tab 和上下文在容器内换行或省略。

这次修复把横向复杂度留在用户预期能滚动的局部组件里，而不是泄漏到全局对话界面。

## 用户体验模拟

使用 gstack browse 在本地 Vite 页面注入一个“恶意宽度”会话样本：

- 超长 SQL。
- 6 个极长列名。
- 8 行宽表结果。
- 超长 warning。
- 超长 schema/table/column 上下文。

验证结果：

- 桌面 1440x900：
  - `documentElement.scrollWidth = 1440`
  - `.message-scroll.clientWidth = 1148`
  - `.message-scroll.scrollWidth = 1148`
  - 表格容器内部仍可横向滚动：`846 -> 2667`
  - SQL 代码块内部仍可横向滚动：`848 -> 4190`
- 手机 390x844：
  - `documentElement.scrollWidth = 390`
  - `.message-scroll.clientWidth = 390`
  - `.message-scroll.scrollWidth = 390`
  - artifact 宽度稳定在可视范围内，tab 和 warning 正常换行。

## 测试结果

- `npm run lint`：通过。
- `npm run typecheck`：通过。
- `npm run build`：通过；仍有既有的 Vite chunk 大于 500 kB 提示。
- `npm run test:backend`：通过，88/88。
- `git diff --check`：通过。
- diff 安全扫描：未发现 secret、危险 DOM 注入、危险 SQL 模式。
- `npm audit --omit=dev --audit-level=high --cache /private/tmp/npm-cache`：0 vulnerabilities。

## Review 与安全结论

- 本轮只改前端展示和文案，没有改变 NL2SQL 生成、执行、schema 校验、审计或只读网关逻辑。
- 未新增依赖。
- 未新增外部网络调用。
- 未引入 `dangerouslySetInnerHTML`、`innerHTML`、`eval` 或脚本 URL。
- 主要残余风险是缺少自动化前端布局回归测试；目前通过 gstack browse 手动注入宽内容样本验证。

## 提交与 PR/MR

- 本地原子提交：本报告所在提交，提交信息为 `Fix chat layout overflow`。
- PR/MR：阻塞。`gh` 未安装，无法在本机凭据下自动创建 PR；远端为 `https://github.com/zshuang0914/Run-SQL.git`。

## 未解决决策

- 是否引入正式的前端视觉回归测试工具。
- 是否进一步重构结果 artifact，使图表、表格、SQL、上下文拥有更清晰的信息密度和操作区。
- 是否拆分 Recharts 等大依赖以处理现有 Vite bundle warning。

## 是否需要下一轮迭代

需要。横向溢出已修复，但用户也指出“还有很多地方不合理”。建议下一轮做完整前端体验整理，而不是只修一个 CSS bug。

## 下一轮 backlog

- 增加前端布局回归测试：宽 SQL、宽表、长 warning、长 schema/table/column、移动端 390px。
- 重新设计 artifact 信息结构：摘要、图表、表格、SQL、上下文、后续动作的层级和密度。
- 优化移动端 composer 与结果区高度分配。
- 增加空态、错误态、clarify 态的视觉一致性检查。
- 处理现有 Vite chunk split warning。
