import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRetrievalQueries,
  lexicalSearchDocuments,
  reciprocalRankFusion,
  rerankTablesForSqlContext,
  tableScoresFromMatches
} from "./rag/retrieval.mjs";

test("retrieval query expansion adds metric and dimension semantics", () => {
  const queries = buildRetrievalQueries("最近30天各支付渠道退款率排名", {
    metrics: [{ id: "refund_rate", label: "退款率", preferredColumns: ["refund_amount", "pay_amount"] }],
    dimensions: [{ id: "payment_channel", label: "支付渠道", semanticRole: "payment_channel", columnHintLabels: ["pay_channel"] }],
    requiredSemanticRoles: ["payment_channel"],
    assumptions: ["金额退款率使用退款金额 / 支付金额"]
  });

  assert.ok(queries.length >= 3);
  assert.ok(queries.some((query) => query.includes("refund_amount")));
  assert.ok(queries.some((query) => query.includes("pay_channel")));
});

test("lexical retrieval keeps exact schema terms visible without vector search", () => {
  const documents = [
    {
      id: "column:dws.dws_order_daily.channel_name",
      kind: "column",
      title: "dws.dws_order_daily.channel_name",
      text: "下单渠道 订单渠道 channel_name",
      metadata: { schema_name: "dws", table_name: "dws_order_daily", column_name: "channel_name" }
    },
    {
      id: "column:dwd.dwd_payment_fact.pay_channel",
      kind: "column",
      title: "dwd.dwd_payment_fact.pay_channel",
      text: "支付渠道 支付方式 pay_channel payment channel",
      metadata: { schema_name: "dwd", table_name: "dwd_payment_fact", column_name: "pay_channel" }
    }
  ];

  const matches = lexicalSearchDocuments(documents, "各支付渠道 refund rate pay_channel", { topK: 2 });

  assert.equal(matches[0].document.id, "column:dwd.dwd_payment_fact.pay_channel");
  assert.equal(matches[0].source, "sparse");
});

test("RRF fusion promotes evidence that appears in dense and sparse recall", () => {
  const denseOnly = {
    score: 0.99,
    source: "dense",
    document: { id: "table:dws.dws_order_daily", kind: "table", metadata: { schema_name: "dws", table_name: "dws_order_daily" } }
  };
  const sharedDense = {
    score: 0.7,
    source: "dense",
    document: { id: "table:dwd.dwd_payment_fact", kind: "table", metadata: { schema_name: "dwd", table_name: "dwd_payment_fact" } }
  };
  const sharedSparse = {
    score: 12,
    source: "sparse",
    document: { id: "table:dwd.dwd_payment_fact", kind: "table", metadata: { schema_name: "dwd", table_name: "dwd_payment_fact" } }
  };

  const fused = reciprocalRankFusion([[denseOnly, sharedDense], [sharedSparse]], { topK: 2 });

  assert.equal(fused[0].document.id, "table:dwd.dwd_payment_fact");
  assert.deepEqual(fused[0].sources.sort(), ["dense", "sparse"]);
});

test("SQL reranker prefers tables that cover requested metric and dimension", () => {
  const tables = [
    {
      schema_name: "dws",
      table_name: "dws_order_daily",
      table_comment: "订单每日汇总",
      columns: [{ name: "channel_name", comment: "下单渠道" }, { name: "actual_amount", comment: "实付金额" }]
    },
    {
      schema_name: "dwd",
      table_name: "dwd_payment_fact",
      table_comment: "支付事实",
      columns: [{ name: "pay_channel", comment: "支付渠道" }, { name: "pay_amount", comment: "支付金额" }]
    }
  ];
  const matches = [
    {
      score: 1,
      source: "sparse",
      document: {
        id: "column:dwd.dwd_payment_fact.pay_channel",
        kind: "column",
        metadata: { schema_name: "dwd", table_name: "dwd_payment_fact", column_name: "pay_channel" }
      }
    }
  ];

  const reranked = rerankTablesForSqlContext(tables, {
    question: "最近30天各支付渠道退款率排名",
    semanticHints: {
      metrics: [{ id: "refund_rate", label: "退款率", preferredColumns: ["refund_amount", "pay_amount"] }],
      dimensions: [{ id: "payment_channel", label: "支付渠道", semanticRole: "payment_channel", columnHintLabels: ["pay_channel"] }],
      requiredSemanticRoles: ["payment_channel"]
    },
    retrievalScores: tableScoresFromMatches(matches)
  });

  assert.equal(reranked[0].table.table_name, "dwd_payment_fact");
});
