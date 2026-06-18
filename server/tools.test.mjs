import assert from "node:assert/strict";
import { test } from "node:test";
import { createCatalogTool, tableDocument, tokenize } from "./tools/catalog.mjs";
import { createRunSqlToolRouter } from "./tools/run-sql-tool-router.mjs";
import { createSqlExecutorTool } from "./tools/sql-executor.mjs";
import { createSqlGeneratorTool } from "./tools/sql-generator.mjs";
import { createToolRouter } from "./tools/tool-router.mjs";
import { unwrapToolResult } from "./tools/tool-result.mjs";

test("catalog tool retrieves and trims relevant schema context", async () => {
  const catalog = {
    terms: ["GMV: 使用 actual_amount", "支付渠道: 使用 pay_channel"],
    tables: [
      {
        schema_name: "dws",
        table_name: "dws_order_daily",
        table_comment: "订单每日汇总",
        columns: [
          { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
          { name: "actual_amount", data_type: "decimal", comment: "实付GMV", sample_values: [] },
          { name: "channel_name", data_type: "varchar", comment: "渠道", sample_values: [] }
        ]
      }
    ]
  };
  const planner = {
    classifyIntent: () => ({ kind: "daily_metric" }),
    scoreTableForIntent: () => 10
  };
  const tool = createCatalogTool({ getCatalog: () => catalog, planner, tableDocument });

  const context = unwrapToolResult(await tool.retrieve("最近30天GMV趋势", 1, 2));

  assert.equal(context.tables.length, 1);
  assert.equal(context.tables[0].table_name, "dws_order_daily");
  assert.ok(context.tables[0].columns.some((column) => column.name === "actual_amount"));
  assert.ok(context.terms.some((term) => term.includes("GMV")));
  assert.ok(context.confidence > 0);
});

test("catalog tool boosts payment-channel semantic fields from comments", async () => {
  const catalog = {
    terms: [],
    tables: [
      {
        schema_name: "dws",
        table_name: "dws_order_daily",
        table_comment: "订单每日汇总",
        columns: [
          { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
          { name: "channel_name", data_type: "varchar", comment: "下单渠道", sample_values: [] },
          { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
          { name: "actual_amount", data_type: "decimal", comment: "实付GMV", sample_values: [] }
        ]
      },
      {
        schema_name: "dwd",
        table_name: "dwd_payment_fact",
        table_comment: "支付事实",
        columns: [
          { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
          { name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] },
          { name: "pay_amount", data_type: "decimal", comment: "支付金额", sample_values: [] }
        ]
      },
      {
        schema_name: "dwd",
        table_name: "dwd_order_fact",
        table_comment: "订单事实",
        columns: [
          { name: "order_id", data_type: "varchar", comment: "订单ID", sample_values: [] },
          { name: "stat_date", data_type: "date", comment: "下单日期", sample_values: [] },
          { name: "refund_amount", data_type: "decimal", comment: "退款金额", sample_values: [] },
          { name: "actual_amount", data_type: "decimal", comment: "实付金额", sample_values: [] }
        ]
      }
    ]
  };
  const planner = {
    classifyIntent: () => ({ kind: "refund_rate", dimension: { kind: "payment_channel", label: "支付渠道" } }),
    scoreTableForIntent: () => 0
  };
  const tool = createCatalogTool({ getCatalog: () => catalog, planner, tableDocument });

  const context = unwrapToolResult(await tool.retrieve("最近30天各支付渠道退款率排名", 3, 3));

  assert.ok(context.tables.some((table) => table.table_name === "dwd_payment_fact"));
  assert.ok(context.tables.find((table) => table.table_name === "dwd_payment_fact").columns.some((column) => column.name === "pay_channel"));
  assert.ok(context.tables.some((table) => table.table_name === "dwd_order_fact"));
});

test("catalog tool boosts tables using warehouse lineage context", async () => {
  const catalog = {
    terms: [],
    tables: [
      {
        schema_name: "ads",
        table_name: "ads_dashboard_overview",
        table_comment: "",
        columns: [{ name: "stat_date", data_type: "date", comment: "", sample_values: [] }]
      },
      {
        schema_name: "dwd",
        table_name: "dwd_payment_fact",
        table_comment: "支付事实",
        columns: [{ name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] }]
      }
    ]
  };
  const planner = {
    classifyIntent: () => ({ kind: "unknown" }),
    scoreTableForIntent: () => 0
  };
  const warehouseLineage = {
    snapshot: async () => ({
      available: true,
      tableText: (tableKey) => (tableKey === "ads.ads_dashboard_overview" ? "经营看板 日概览 ROI GMV 活跃用户 营销花费" : ""),
      lookupTables: (tableKeys) => ({
        stats: { available: true },
        tables: tableKeys
          .filter((tableKey) => tableKey === "ads.ads_dashboard_overview")
          .map((tableKey) => ({
            table: tableKey,
            produced_by: {
              job_id: "build_ads_dashboard_overview",
              layer: "ads",
              sql: "models/ads/02_ads_dashboard_overview.sql",
              grain: ["stat_date"],
              etl_pattern: "dashboard_mart",
              description: "经营看板日概览。",
              use_when: ["经营看板。"],
              inputs: ["dws.dws_order_daily"]
            },
            downstream_jobs: [],
            columns: []
          }))
      })
    })
  };
  const tool = createCatalogTool({ getCatalog: () => catalog, planner, tableDocument, warehouseLineage });

  const context = unwrapToolResult(await tool.retrieve("经营看板日概览", 1, 2));

  assert.equal(context.tables[0].table_name, "ads_dashboard_overview");
  assert.equal(context.lineage.tables[0].produced_by.job_id, "build_ads_dashboard_overview");
  assert.match(tool.renderContext(context), /数仓血缘和口径/);
});

test("catalog tool retrieves inventory and sales tables for stock-sales contrast", async () => {
  const catalog = {
    terms: [],
    tables: [
      {
        schema_name: "dws",
        table_name: "dws_order_category_daily",
        table_comment: "订单品类日汇总",
        columns: [
          { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
          { name: "category_l1", data_type: "varchar", comment: "一级品类", sample_values: [] },
          { name: "item_qty", data_type: "bigint", comment: "销售件数", sample_values: [] }
        ]
      },
      {
        schema_name: "dws",
        table_name: "dws_inventory_daily",
        table_comment: "库存品类日汇总",
        columns: [
          { name: "stat_date", data_type: "date", comment: "统计日期", sample_values: [] },
          { name: "category_l1", data_type: "varchar", comment: "一级品类", sample_values: [] },
          { name: "stock_qty", data_type: "bigint", comment: "库存数量", sample_values: [] }
        ]
      },
      {
        schema_name: "ads",
        table_name: "ads_category_analysis",
        table_comment: "品类经营分析",
        columns: [{ name: "category_l1", data_type: "varchar", comment: "一级品类", sample_values: [] }]
      }
    ]
  };
  const planner = {
    classifyIntent: () => ({ kind: "generic" }),
    scoreTableForIntent: () => 0
  };
  const tool = createCatalogTool({ getCatalog: () => catalog, planner, tableDocument });

  const context = unwrapToolResult(await tool.retrieve("最近30天库存最多但销量较低的一级品类", 2, 3));

  assert.deepEqual(
    context.tables.map((table) => table.table_name),
    ["dws_inventory_daily", "dws_order_category_daily"]
  );
});

test("sql generator tool prefers deterministic planner when enabled", async () => {
  const tool = createSqlGeneratorTool({
    llmConfig: () => ({ apiKey: "" }),
    callChatCompletion: async () => null,
    parseJsonObject: JSON.parse,
    planner: {
      planSemanticSql: () => ({ sql: "SELECT 1", explanation: "planned", warnings: [] }),
      chooseMetricColumn: () => null,
      chooseGroupColumn: () => null
    },
    renderContext: () => "",
    renderSemanticHintsForPrompt: () => "",
    analyzeSemanticQuestion: () => ({}),
    deterministicPlannerEnabled: () => true
  });

  const generated = unwrapToolResult(await tool.generateSql("GMV", { tables: [], terms: [] }));

  assert.equal(generated.sql, "SELECT 1");
  assert.equal(generated.source, "deterministic_planner");
});

test("sql generator fails closed when LLM API key is missing", async () => {
  const tool = createSqlGeneratorTool({
    llmConfig: () => ({ apiKey: "" }),
    callChatCompletion: async () => null,
    parseJsonObject: JSON.parse,
    planner: {
      planSemanticSql: () => null,
      chooseMetricColumn: () => null,
      chooseGroupColumn: () => null
    },
    renderContext: () => "",
    renderSemanticHintsForPrompt: () => "",
    analyzeSemanticQuestion: () => ({}),
    deterministicPlannerEnabled: () => false
  });

  const result = await tool.generateSql("最近30天各支付渠道的支付金额、退款金额和净支付金额", {
    tables: [
      {
        schema_name: "dwd",
        table_name: "dwd_payment_fact",
        columns: [
          { name: "order_id" },
          { name: "stat_date" },
          { name: "pay_channel" },
          { name: "pay_amount" }
        ]
      },
      {
        schema_name: "dwd",
        table_name: "dwd_refund_fact",
        columns: [{ name: "order_id" }, { name: "refund_amount" }]
      }
    ],
    terms: []
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "llm_unavailable");
  assert.equal(result.error.retryable, false);
  assert.match(result.error.message, /missing API key/);
});

test("sql generator does not bypass LLM with deterministic specialized templates", async () => {
  const tool = createSqlGeneratorTool({
    llmConfig: () => ({ apiKey: "test-key" }),
    callChatCompletion: async () =>
      JSON.stringify({
        sql: "SELECT warehouse_id, SUM(stock_qty) AS stock_qty FROM dwd.dwd_inventory_fact GROUP BY warehouse_id",
        explanation: "generated by llm",
        warnings: []
      }),
    parseJsonObject: JSON.parse,
    planner: {
      planSemanticSql: () => null,
      chooseMetricColumn: () => null,
      chooseGroupColumn: () => null
    },
    renderContext: () => "",
    renderSemanticHintsForPrompt: () => "",
    analyzeSemanticQuestion: () => ({}),
    deterministicPlannerEnabled: () => false
  });

  const generated = unwrapToolResult(
    await tool.generateSql("最近30天各仓库的库存数量和锁定库存排名", {
      tables: [
        {
          schema_name: "dwd",
          table_name: "dwd_inventory_fact",
          columns: [
            { name: "stat_date" },
            { name: "warehouse_id" },
            { name: "stock_qty" },
            { name: "locked_qty" }
          ]
        }
      ],
      terms: []
    })
  );

  assert.equal(generated.source, "llm");
  assert.match(generated.sql, /warehouse_id/);
});

test("sql generator fails closed when LLM call fails", async () => {
  const tool = createSqlGeneratorTool({
    llmConfig: () => ({ apiKey: "test-key" }),
    callChatCompletion: async () => {
      throw new Error("request timeout");
    },
    parseJsonObject: JSON.parse,
    planner: {
      planSemanticSql: () => null,
      chooseMetricColumn: () => null,
      chooseGroupColumn: () => null
    },
    renderContext: () => "",
    renderSemanticHintsForPrompt: () => "",
    analyzeSemanticQuestion: () => ({}),
    deterministicPlannerEnabled: () => false
  });

  const result = await tool.generateSql("最近30天商品浏览到购买转化率最高的商品 Top20", {
    tables: [
      {
        schema_name: "dws",
        table_name: "dws_product_daily",
        columns: [
          { name: "stat_date" },
          { name: "product_id" },
          { name: "product_name" },
          { name: "buyer_count" },
          { name: "view_count" }
        ]
      }
    ],
    terms: []
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "llm_unavailable");
  assert.equal(result.error.retryable, true);
  assert.match(result.error.message, /request timeout/);
});

test("sql executor tool validates read-only SQL and applies row cap", async () => {
  let executedSql = "";
  let authUserId = "";
  const tool = createSqlExecutorTool({
    maxResultRows: 10,
    validateReadOnlySql: () => ({ ok: true, reason: "" }),
    ensureLimit: (sql, limit) => `${sql} LIMIT ${limit}`,
    queryDb: async (sql, _params, _database, context) => {
      executedSql = sql;
      authUserId = context.auth?.user?.id ?? "";
      return {
        rows: [{ ok: 1 }],
        fields: [{ name: "ok" }],
        diagnostics: { principal: { user: "sr_analyst", source: "role" } }
      };
    }
  });

  const result = unwrapToolResult(await tool.executeSql("SELECT 1 AS ok", { auth: { user: { id: "user-a" } } }));

  assert.equal(executedSql, "SELECT 1 AS ok LIMIT 10");
  assert.equal(authUserId, "user-a");
  assert.deepEqual(result.columns, ["ok"]);
  assert.equal(result.row_count, 1);
});

test("sql executor returns user-safe permission errors from database failures", async () => {
  const tool = createSqlExecutorTool({
    maxResultRows: 10,
    validateReadOnlySql: () => ({ ok: true, reason: "" }),
    ensureLimit: (sql) => sql,
    queryDb: async () => {
      const error = new Error("SELECT command denied to user 'sr_analyst'@'10.0.0.1' for table 'finance'");
      error.code = "ER_TABLEACCESS_DENIED_ERROR";
      error.errno = 1142;
      throw error;
    }
  });

  const result = await tool.executeSql("SELECT amount FROM `ads`.`finance`");

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "data_permission_denied");
  assert.equal(result.error.retryable, false);
  assert.match(result.error.message, /当前数据账号没有执行这条 SQL 所需/);
  assert.equal(result.diagnostics.category, "permission_denied");
});

test("tokenize includes english tokens and chinese bigrams", () => {
  const tokens = tokenize("支付渠道 pay_channel");

  assert.ok(tokens.includes("pay_channel"));
  assert.ok(tokens.includes("支付"));
  assert.ok(tokens.includes("渠道"));
});

test("tool router returns tool_not_found for unknown tools", async () => {
  const router = createToolRouter();

  const result = await router.call("missing.tool", {});

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "tool_not_found");
});

test("run sql tool router exposes local tools behind stable names", async () => {
  const router = createRunSqlToolRouter({
    catalogTool: {
      retrieve: () => ({ ok: true, data: { tables: [], terms: [], memories: [], confidence: 0 } })
    },
    sqlGeneratorTool: {
      generateSql: async () => ({ ok: true, data: { sql: "SELECT 1", explanation: "ok", warnings: [] } }),
      repairSql: async () => ({ ok: true, data: { sql: "SELECT 2", explanation: "repaired", warnings: [] } })
    },
    sqlExecutorTool: {
      executeSql: async () => ({ ok: true, data: { columns: ["ok"], rows: [{ ok: 1 }], row_count: 1, truncated: false, elapsed_ms: 1 } })
    },
    analyzeSemanticQuestion: () => ({ metrics: [], dimensions: [] }),
    critiqueSql: () => ({ ok: true, findings: [], readOnly: { ok: true, reason: "" }, schema: { ok: true, reason: "", checked: true } }),
    getCatalog: () => ({ tables: [] })
  });

  assert.deepEqual(router.list(), [
    "catalog.search_tables",
    "semantic.resolve_question",
    "sql.critic",
	    "sql.execute",
	    "sql.generate",
	    "sql.repair"
	  ]);
  assert.equal(unwrapToolResult(await router.call("sql.generate", { question: "x", context: {}, semanticHints: {} })).sql, "SELECT 1");
});
