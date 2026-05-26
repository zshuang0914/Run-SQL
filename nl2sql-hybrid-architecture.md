# NL2SQL 混合架构：预加载 Schema + LLM 自主探索

## 核心理念

**给 LLM 足够的信息先试一次，失败了再让它自己探索。**

没有 Schema → LLM 盲目探索，每次 10s+  
全量 Schema → Prompt 太长，LLM 困惑  
只有 Top-K → 截断可能漏关键列  

混合方案：**RAG 预加载相关 Schema 做主力，RunSqlTool 做兜底。**

---

## 两种模式对比

### 模式 A：纯 RAG 预加载（当前方案）

```
用户: "各品类 GMV 排名"
        │
   ┌────▼────────────────────────┐
   │ ① ChromaDB 向量检索         │
   │   从 930 列中找 Top-10       │
   │   问题：可能截断关键列        │
   └────┬────────────────────────┘
        │
   ┌────▼────────────────────────┐
   │ ② 组装 Prompt (5000 tokens)  │
   │   Schema + 术语 + 关系 + 规则 │
   │   问题：太多信息 LLM 困惑     │
   └────┬────────────────────────┘
        │
   ┌────▼────────────────────────┐
   │ ③ LLM 一次生成 SQL           │
   │   问题：列不对 → 盲重试 3 次  │
   └────┬────────────────────────┘
        │
   ┌────▼────────────────────────┐
   │ ④ 后台静默执行 SQL           │
   └─────────────────────────────┘

  耗时：~5s
  优点：90% 简单查询一次命中
  缺点：Top-K 截断 → JOIN 失败；枚举值猜错
```

### 模式 B：纯 Vanna 工具探索

```
用户: "各品类 GMV 排名"
        │
   ┌────▼────────────────────────┐
   │ ① LLM 调用 run_sql          │
   │   "SHOW TABLES"              │
   │   耗时：~3s                   │
   └────┬────────────────────────┘
        │ 返回 93 张表名
   ┌────▼────────────────────────┐
   │ ② LLM 调用 run_sql          │
   │   "DESCRIBE ods_order_info"  │
   │   耗时：~3s                   │
   └────┬────────────────────────┘
        │ 返回列名和类型
   ┌────▼────────────────────────┐
   │ ③ LLM 调用 run_sql          │
   │   "SELECT DISTINCT category  │
   │    FROM ods_product_info"    │
   │   耗时：~3s                   │
   └────┬────────────────────────┘
        │ 返回枚举值
   ┌────▼────────────────────────┐
   │ ④ LLM 生成并执行最终 SQL     │
   └─────────────────────────────┘

  耗时：~15s（4 次 LLM 往返）
  优点：永远有正确 Schema，不猜
  缺点：慢，简单查询也要探索
```

### 模式 C：混合方案（推荐）

```
用户: "各品类 GMV 排名"
        │
   ┌────▼────────────────────────┐
   │ ① ChromaDB 检索相关表+列     │
   │   93 表中找 Top-5 相关表      │
   │   带注释 + 枚举值 + 关系      │
   │   耗时：~50ms                 │
   └────┬────────────────────────┘
        │
   ┌────▼────────────────────────┐
   │ ② 紧凑 Prompt (~1500 tokens) │
   │   Schema + 枚举值 + 提示：    │
   │   "信息不够时调用 run_sql"    │
   │   耗时：~2s (LLM + Qwen)      │
   └────┬────────────────────────┘
        │
   ┌────▼──── 判断 ────┐
   │                   │
   │ Schema 足够        │ Schema 不够
   │ (90% 的查询)       │ (10% 的查询)
   ▼                   ▼
  直接生成 SQL         调用 run_sql 补充
  1 次 LLM 调用         2-3 次 LLM 调用
  ~3s                  ~10s
```

---

## 实现方案

### 一、数据准备：Schema 索引（ChromaDB 持久化）

```python
# ~/.nl2sql/chroma/ 目录，API 重启不丢失

# collection 1: table_descriptions (93 docs)
doc = "ods_order_info | 订单信息 | 订单域 | 列: order_id, user_id, order_status, ..."

# collection 2: column_descriptions (930 docs) 
doc = "表: ods.ods_order_info | 列: order_status | 类型: varchar | 注释: 订单状态 | 可选值: [已完成, 配送中, 已取消, 已退款]"

# collection 3: terminology (5+ docs)
doc = "GMV = 商品交易总额。SUM(order_amount)"

# collection 4: query_memory (成功查询自动积累)
doc = "问题: 日活最多哪天 → SQL: SELECT stat_date FROM dws_user_daily ORDER BY active_user_count DESC LIMIT 1"

# collection 5: training_examples (未来：人工标注 Q&A 对)
```

### 二、查询流程

```
POST /api/query/stream  (SSE 流式)
  │
  ├─ Phase 1: RAG 检索 (内存，~50ms)
  │   ├─ table_selector.select(question, top_k=5)
  │   ├─ column_collection.query(question, top_k=10)
  │   └─ terminology_retriever.retrieve(question, top_k=5)
  │
  ├─ Phase 2: 组装 System Prompt
  │   ├─ 数据库方言规则
  │   ├─ 相关表 Schema（列名 + 类型 + 注释 + 枚举值 + JOIN 关系）
  │   ├─ 匹配到的业务术语
  │   ├─ 历史成功查询（如有）
  │   └─ 兜底提示："如果提供的 Schema 不够，调用 run_sql 工具自行探索"
  │
  ├─ Phase 3: LLM 调用 + Tool Loop
  │   ├─ 发送 Prompt + run_sql 工具定义
  │   ├─ 如果 LLM 直接生成 SQL → 执行 → 返回
  │   └─ 如果 LLM 调用 run_sql → 执行 SQL → 结果追加到对话 → 循环
  │        (最多 5 次工具调用，防止死循环)
  │
  └─ Phase 4: 结果返回 + 记忆存储
      ├─ SSE 事件流: rag → schema → llm → execute → result
      ├─ 成功查询 → 存入 query_memory（自动学习）
      └─ 审计日志 → PostgreSQL
```

### 三、RunSqlTool 设计

```python
class RunSqlTool:
    name = "run_sql"
    description = "在 StarRocks 上执行 SQL 查询。返回 CSV 格式结果。"
    parameters = {
        "sql": {
            "type": "string",
            "description": "要执行的 SQL 语句。可以用 INFORMATION_SCHEMA 探索表结构"
        }
    }

    async def execute(self, sql):
        # 安全检查：禁止 DROP/ALTER/INSERT/UPDATE/DELETE
        if is_dangerous(sql):
            return {"error": "不允许非 SELECT 操作"}

        # 执行
        result = starrocks_connector.execute(sql)

        # 返回 CSV（LLM 易于理解）
        return {
            "columns": [...],
            "rows": [...][:100],  # 最多 100 行
            "row_count": N,
            "truncated": N > 100
        }
```

### 四、Schema 展示格式

给 LLM 的 Schema 文本示例：

```
## 相关表 Schema

表 ods.ods_order_info (15 列):
  order_id bigint  -- 订单ID
  user_id bigint  -- 用户ID
  order_status varchar  -- 订单状态  可选值: [已完成, 配送中, 已取消, 已退款]
  order_amount decimal(14,2)  -- 订单金额
  discount_amount decimal(14,2)  -- 优惠金额
  actual_amount decimal(14,2)  -- 实付金额
  freight decimal(10,2)  -- 运费
  pay_type varchar  -- 支付方式  可选值: [微信, 支付宝, 银行卡]
  order_source varchar  -- 订单来源  可选值: [APP, H5, 小程序]
  create_time datetime  -- 创建时间
  pay_time datetime  -- 支付时间
  delivery_time datetime  -- 发货时间
  finish_time datetime  -- 完成时间
  cancel_time datetime  -- 取消时间
  cancel_reason varchar  -- 取消原因

表 ods.ods_user_info (12 列):
  user_id bigint  -- 用户ID
  name varchar(64)  -- 姓名  样本: 张伟 | 王芳 | 李强
  gender varchar(8)  -- 性别  可选值: [男, 女]
  birthday date  -- 生日
  phone varchar(20)  -- 手机号
  email varchar(64)  -- 邮箱
  register_date date  -- 注册日期
  channel varchar(32)  -- 注册渠道  可选值: [APP, H5, 小程序, PC, 地推, 邀请有礼]
  status varchar(16)  -- 状态  可选值: [ACTIVE]

## 表关系
- ods_user_info.user_id = ods_order_info.user_id  -- 用户表与订单表关联
- ods_order_info.order_id = ods_order_detail.order_id  -- 订单与明细关联

## 业务术语
- GMV: 商品交易总额。SUM(order_amount)
- 日活: 每日活跃用户数。COUNT(DISTINCT user_id) WHERE DATE(login_time)=日期
- 客单价: 平均每单消费金额。AVG(actual_amount)
- 退款率: 退款订单占比。退款订单数/总订单数

## 工具
如果上面信息不足以生成准确 SQL，你可以调用 run_sql 工具：
- SHOW TABLES 查看所有表
- DESCRIBE <table> 查看表结构
- SELECT DISTINCT <col> FROM <table> 查看枚举值
```

### 五、关键数据存储

| 数据 | 存储位置 | 格式 | 持久化 |
|------|---------|------|--------|
| Schema 向量索引 | ChromaDB `~/.nl2sql/chroma/` | 1024维 BGE-large-zh | ✅ 磁盘 |
| 枚举值 | ChromaDB column metadata | JSON string | ✅ 磁盘 |
| 业务术语 | ChromaDB + PostgreSQL glossary 表 | 向量 + 结构化 | ✅ 磁盘 |
| 查询记忆 | ChromaDB query_memory | 向量 | ✅ 磁盘 |
| 对话历史 | 内存 (Zustand) + localStorage | JSON | ❌ 浏览器关闭即失 |
| 审计日志 | StarRocks audit_log 表 + PostgreSQL query_logs | 结构化 | ✅ 磁盘 |
| MDL 关系 | PostgreSQL mdl_relationships 表 | 结构化 | ✅ 磁盘 |

---

## 优势总结

| 对比维度 | 纯 RAG | 纯 Vanna | 混合方案 |
|---------|--------|---------|---------|
| 简单查询速度 | ~3s | ~10s (多轮探索) | ~3s |
| 复杂查询（JOIN） | 经常失败（Schema 不够） | ~15s | ~3-10s |
| 枚举值准确率 | 低（LLM 猜） | 高（自己查） | 高（预采集） |
| Prompt 大小 | ~5000 tokens | ~200 tokens | ~1500 tokens |
| 失败恢复 | 盲重试 3 次 | LLM 看到错误自己调整 | LLM 看到错误自己调整 |
| 系统复杂度 | 中（RAG + Pipeline） | 低（1 个 Tool） | 中（RAG + Tool） |
| 越用越准 | ❌ | ✅（对话记忆） | ✅（query_memory） |

---

## 实施优先级

| Phase | 内容 | 状态 |
|-------|------|------|
| 1 | ChromaDB 持久化 + BGE-large-zh 中文模型 | ✅ 已完成 |
| 2 | 表级 + 列级 RAG 检索 | ✅ 已完成 |
| 3 | 枚举值自动采集 | ✅ 已完成 |
| 4 | 业务术语 RAG 检索 | ✅ 已完成 |
| 5 | SSE 流式响应 | ✅ 已完成 |
| 6 | Prompt 模板 YAML 化 | ✅ 已完成 |
| 7 | RunSqlTool 暴露给 LLM | 🔲 待实现 |
| 8 | Tool Loop（LLM 自主探索） | 🔲 待实现 |
| 9 | Query Memory 自动学习 | 🔲 待实现 |
| 10 | 关系 MDL 自动注入 | 🔲 待实现 |
