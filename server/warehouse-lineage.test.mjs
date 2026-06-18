import assert from "node:assert/strict";
import { test } from "node:test";
import { buildWarehouseLineageSnapshot } from "./warehouse-lineage.mjs";

test("warehouse lineage snapshot exposes table context and rag documents", () => {
  const snapshot = buildWarehouseLineageSnapshot({
    generated_at: "2026-06-13T00:00:00.000Z",
    parser_version: "test-parser",
    jobs: [
      {
        job_id: "build_ads_refund_rank",
        target: "ads.ads_refund_rank",
        layer: "ads",
        sql: "models/ads/02_ads_refund_rank.sql",
        grain: ["pay_channel"],
        etl_pattern: "ads_metric_mart",
        description: "按支付渠道计算退款率排名。",
        declared_inputs: ["dwd.dwd_payment_fact", "dwd.dwd_refund_fact"],
        use_when: ["最近 N 天各支付渠道退款率排名。"],
        columns: [
          {
            name: "refund_rate",
            data_type: "decimal",
            lineage_status: "manual",
            transform_type: "TRANSFORMATION",
            expression: "SUM(refund_amount) / SUM(pay_amount)",
            source_columns: ["dwd.dwd_refund_fact.refund_amount", "dwd.dwd_payment_fact.pay_amount"],
            business_meaning: "金额退款率。"
          }
        ]
      }
    ]
  });

  assert.equal(snapshot.stats.available, true);
  assert.equal(snapshot.stats.jobs, 1);
  assert.match(snapshot.tableText("ads.ads_refund_rank"), /支付渠道退款率/);

  const context = snapshot.lookupTables(["ads.ads_refund_rank", "dwd.dwd_payment_fact"]);
  assert.equal(context.tables.length, 2);
  assert.equal(context.tables[0].produced_by.job_id, "build_ads_refund_rank");
  assert.equal(context.tables[1].downstream_jobs[0].target, "ads.ads_refund_rank");

  const documents = snapshot.ragDocuments();
  assert.ok(documents.some((document) => document.kind === "lineage_table"));
  assert.ok(documents.some((document) => document.kind === "lineage_column" && /金额退款率/.test(document.text)));
});
