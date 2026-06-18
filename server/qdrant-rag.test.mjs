import assert from "node:assert/strict";
import { test } from "node:test";
import { createQdrantRag } from "./rag/qdrant-rag.mjs";
import { createEmbeddingProvider } from "./rag/embedding.mjs";
import { tableDocument } from "./tools/catalog.mjs";

test("qdrant rag upserts catalog knowledge and searches with production filters", async () => {
  const calls = {
    created: [],
    indexes: [],
    upserts: [],
    searches: []
  };
  const client = {
    async getCollections() {
      return { collections: [] };
    },
    async createCollection(name, config) {
      calls.created.push({ name, config });
    },
    async createPayloadIndex(name, config) {
      calls.indexes.push({ name, config });
    },
    async upsert(name, payload) {
      calls.upserts.push({ name, payload });
    },
    async search(name, payload) {
      calls.searches.push({ name, payload });
      return [
        {
          score: 0.91,
          payload: {
            doc_id: "table:dwd.dwd_payment_fact",
            kind: "table",
            title: "dwd.dwd_payment_fact",
            text: "支付事实 pay_channel",
            schema_name: "dwd",
            table_name: "dwd_payment_fact"
          }
        }
      ];
    }
  };
  const catalog = {
    terms: ["支付渠道: 使用 pay_channel"],
    tables: [
      {
        schema_name: "dwd",
        table_name: "dwd_payment_fact",
        table_comment: "支付事实",
        columns: [{ name: "pay_channel", data_type: "varchar", comment: "支付渠道", sample_values: [] }]
      }
    ]
  };
  const rag = createQdrantRag({
    getCatalog: () => catalog,
    embeddingProvider: createEmbeddingProvider({ provider: "local", dimensions: 16 }),
    tableDocument,
    client,
    collection: "run_sql_knowledge_test",
    workspaceId: "workspace-a",
    getExtraDocuments: async () => [
      {
        id: "lineage_table:dwd.dwd_payment_fact",
        kind: "lineage_table",
        title: "血缘: dwd.dwd_payment_fact",
        text: "支付事实由 build_dwd_payment_fact 产出",
        metadata: {
          schema_name: "dwd",
          table_name: "dwd_payment_fact",
          job_id: "build_dwd_payment_fact",
          layer: "dwd"
        }
      }
    ]
  });

  const stats = await rag.refresh({ force: true });
  const items = await rag.search("支付渠道退款率", { topK: 3, filter: { kind: "table" } });

  assert.equal(stats.provider, "qdrant");
  assert.equal(stats.collection, "run_sql_knowledge_test");
  assert.ok(stats.documents >= 4);
  assert.equal(calls.created[0].name, "run_sql_knowledge_test");
  assert.equal(calls.created[0].config.vectors.distance, "Cosine");
  assert.ok(calls.indexes.some((call) => call.config.field_name === "workspace_id"));
  assert.ok(calls.indexes.some((call) => call.config.field_name === "catalog_fingerprint"));
  assert.equal(calls.upserts[0].name, "run_sql_knowledge_test");
  assert.equal(calls.upserts[0].payload.points[0].payload.workspace_id, "workspace-a");
  assert.equal(calls.upserts[0].payload.points[0].payload.embedding_model, "local-hash-16");
  assert.ok(calls.upserts.flatMap((call) => call.payload.points).some((point) => point.payload.kind === "lineage_table"));
  assert.equal(calls.searches[0].payload.limit, 3);
  assert.deepEqual(
    calls.searches[0].payload.filter.must.map((condition) => [condition.key, condition.match.value]),
    [
      ["workspace_id", "workspace-a"],
      ["catalog_fingerprint", stats.catalog_fingerprint],
      ["embedding_model", "local-hash-16"],
      ["kind", "table"]
    ]
  );
  assert.equal(items[0].document.metadata.table_name, "dwd_payment_fact");
});
