import fs from "node:fs/promises";
import path from "node:path";

const disabledPattern = /^(0|false|no|off)$/i;

export function defaultWarehouseLineagePath(cwd = process.cwd()) {
  return path.resolve(cwd, "..", "run_sql_warehouse", "artifacts", "lineage.merged.json");
}

export function createWarehouseLineage({
  artifactPath = process.env.WAREHOUSE_LINEAGE_PATH ||
    process.env.RUN_SQL_WAREHOUSE_LINEAGE_PATH ||
    defaultWarehouseLineagePath(),
  enabled = !disabledPattern.test(process.env.WAREHOUSE_LINEAGE_ENABLED ?? "true")
} = {}) {
  let cached = null;
  let cachedMtimeMs = -1;

  async function snapshot() {
    if (!enabled) return emptySnapshot({ artifactPath, reason: "disabled" });
    try {
      const stat = await fs.stat(artifactPath);
      if (cached && cachedMtimeMs === stat.mtimeMs) return cached;
      const payload = JSON.parse(await fs.readFile(artifactPath, "utf8"));
      cached = buildWarehouseLineageSnapshot(payload, { artifactPath, mtimeMs: stat.mtimeMs });
      cachedMtimeMs = stat.mtimeMs;
      return cached;
    } catch (error) {
      cached = emptySnapshot({
        artifactPath,
        reason: error instanceof Error ? error.message : String(error)
      });
      cachedMtimeMs = -1;
      return cached;
    }
  }

  return {
    artifactPath,
    async snapshot() {
      return snapshot();
    },
    async stats() {
      const current = await snapshot();
      return current.stats;
    },
    async lookupTables(tableKeys = []) {
      const current = await snapshot();
      return current.lookupTables(tableKeys);
    },
    async ragDocuments() {
      const current = await snapshot();
      return current.ragDocuments();
    }
  };
}

export function buildWarehouseLineageSnapshot(payload = {}, { artifactPath = "", mtimeMs = 0 } = {}) {
  const jobs = Array.isArray(payload.jobs) ? payload.jobs.map(normalizeJob).filter((job) => job.job_id && job.target) : [];
  const jobsByTarget = new Map();
  const downstreamByInput = new Map();
  const allTables = new Set();

  for (const job of jobs) {
    jobsByTarget.set(job.target, job);
    allTables.add(job.target);
    for (const input of job.inputs) {
      allTables.add(input);
      if (!downstreamByInput.has(input)) downstreamByInput.set(input, []);
      downstreamByInput.get(input).push(job);
    }
  }

  const stats = {
    available: true,
    artifact_path: artifactPath,
    generated_at: payload.generated_at ?? null,
    parser_version: payload.parser_version ?? null,
    jobs: jobs.length,
    datasets: allTables.size,
    columns: jobs.reduce((total, job) => total + job.columns.length, 0),
    manual_columns: jobs.reduce((total, job) => total + job.columns.filter((column) => column.lineage_status === "manual").length, 0),
    mtime_ms: mtimeMs
  };

  function tableText(tableKey) {
    const job = jobsByTarget.get(tableKey);
    const downstream = downstreamByInput.get(tableKey) ?? [];
    const lines = [];
    if (job) {
      lines.push(
        tableKey,
        job.job_id,
        job.layer,
        job.description,
        ...(job.use_when ?? []),
        `grain ${job.grain.join(" ")}`,
        `inputs ${job.inputs.join(" ")}`,
        `etl ${job.etl_pattern}`
      );
      for (const column of importantColumns(job.columns)) {
        lines.push(
          column.name,
          column.transform_type,
          column.expression,
          column.business_meaning,
          ...(column.source_columns ?? [])
        );
      }
    }
    for (const item of downstream.slice(0, 6)) {
      lines.push(`downstream ${item.job_id} ${item.target} ${item.description}`);
    }
    return lines.filter(Boolean).join(" ");
  }

  function lookupTables(tableKeys = []) {
    const tables = dedupe(tableKeys)
      .map((tableKey) => tableLineageContext(tableKey, jobsByTarget, downstreamByInput))
      .filter((item) => item.produced_by || item.downstream_jobs.length);
    return { stats, tables };
  }

  function ragDocuments() {
    const documents = [];
    for (const job of jobs) {
      const { schema_name, table_name } = splitTableKey(job.target);
      documents.push({
        id: `lineage_table:${job.target}`,
        kind: "lineage_table",
        title: `血缘: ${job.target}`,
        text: renderLineageTableText(job),
        metadata: {
          schema_name,
          table_name,
          job_id: job.job_id,
          layer: job.layer
        }
      });

      for (const column of importantColumns(job.columns, 16)) {
        documents.push({
          id: `lineage_column:${job.target}.${column.name}`,
          kind: "lineage_column",
          title: `字段血缘: ${job.target}.${column.name}`,
          text: renderLineageColumnText(job, column),
          metadata: {
            schema_name,
            table_name,
            column_name: column.name,
            job_id: job.job_id,
            layer: job.layer
          }
        });
      }
    }
    return documents;
  }

  return {
    available: true,
    stats,
    tableText,
    lookupTables,
    ragDocuments
  };
}

function emptySnapshot({ artifactPath = "", reason = "" } = {}) {
  const stats = {
    available: false,
    artifact_path: artifactPath,
    generated_at: null,
    parser_version: null,
    jobs: 0,
    datasets: 0,
    columns: 0,
    manual_columns: 0,
    reason
  };
  return {
    available: false,
    stats,
    tableText: () => "",
    lookupTables: () => ({ stats, tables: [] }),
    ragDocuments: () => []
  };
}

function normalizeJob(job = {}) {
  return {
    job_id: String(job.job_id ?? ""),
    target: String(job.target ?? ""),
    layer: String(job.layer ?? ""),
    sql: String(job.sql ?? ""),
    materialization: String(job.materialization ?? ""),
    grain: arrayOfStrings(job.grain),
    etl_pattern: String(job.etl_pattern ?? ""),
    owner: String(job.owner ?? ""),
    schedule: String(job.schedule ?? ""),
    description: String(job.description ?? ""),
    inputs: arrayOfStrings(job.declared_inputs?.length ? job.declared_inputs : job.detected_inputs ?? job.inputs),
    use_when: arrayOfStrings(job.use_when),
    columns: Array.isArray(job.columns) ? job.columns.map(normalizeColumn) : []
  };
}

function normalizeColumn(column = {}) {
  return {
    name: String(column.name ?? ""),
    data_type: String(column.data_type ?? ""),
    lineage_status: String(column.lineage_status ?? ""),
    transform_type: String(column.transform_type ?? ""),
    expression: String(column.expression ?? ""),
    source_columns: arrayOfStrings(column.source_columns ?? column.sources),
    business_meaning: String(column.business_meaning ?? "")
  };
}

function tableLineageContext(tableKey, jobsByTarget, downstreamByInput) {
  const job = jobsByTarget.get(tableKey) ?? null;
  const downstream = downstreamByInput.get(tableKey) ?? [];
  return {
    table: tableKey,
    produced_by: job
      ? {
          job_id: job.job_id,
          layer: job.layer,
          sql: job.sql,
          grain: job.grain,
          etl_pattern: job.etl_pattern,
          description: job.description,
          use_when: job.use_when,
          inputs: job.inputs
        }
      : null,
    downstream_jobs: downstream.slice(0, 8).map((item) => ({
      job_id: item.job_id,
      target: item.target,
      layer: item.layer,
      description: item.description
    })),
    columns: job ? importantColumns(job.columns, 14) : []
  };
}

function importantColumns(columns = [], max = 12) {
  const scored = columns.map((column, index) => {
    let score = 0;
    if (column.business_meaning) score += 8;
    if (column.lineage_status === "manual") score += 6;
    if (["AGGREGATION", "TRANSFORMATION", "WINDOW", "JOIN"].includes(column.transform_type)) score += 5;
    if (/amount|gmv|rate|roi|count|qty|num|金额|率|数/i.test(`${column.name} ${column.business_meaning}`)) score += 3;
    if (column.source_columns.length > 1) score += 2;
    return { column, score, index };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, max)
    .map((item) => item.column);
}

function renderLineageTableText(job) {
  return [
    `${job.target} 由 ${job.job_id} 产出`,
    job.description,
    job.use_when.length ? `适用场景: ${job.use_when.join("；")}` : "",
    job.inputs.length ? `上游表: ${job.inputs.join(", ")}` : "",
    job.grain.length ? `粒度: ${job.grain.join(", ")}` : "",
    job.etl_pattern ? `加工模式: ${job.etl_pattern}` : "",
    `SQL: ${job.sql}`,
    ...importantColumns(job.columns, 20).map(renderColumnSummary)
  ]
    .filter(Boolean)
    .join("\n");
}

function renderLineageColumnText(job, column) {
  return [
    `${job.target}.${column.name}`,
    job.description,
    column.business_meaning,
    column.transform_type ? `转换类型: ${column.transform_type}` : "",
    column.expression ? `表达式: ${column.expression}` : "",
    column.source_columns.length ? `来源字段: ${column.source_columns.join(", ")}` : "",
    job.use_when.length ? `适用场景: ${job.use_when.join("；")}` : ""
  ]
    .filter(Boolean)
    .join("\n");
}

function renderColumnSummary(column) {
  const sources = column.source_columns.length ? ` 来源: ${column.source_columns.join(", ")}` : "";
  const meaning = column.business_meaning ? ` 含义: ${column.business_meaning}` : "";
  const expression = column.expression ? ` 表达式: ${column.expression}` : "";
  return `字段 ${column.name} ${column.transform_type}${meaning}${expression}${sources}`.trim();
}

function splitTableKey(key) {
  const [schema_name = "", table_name = ""] = String(key).split(".");
  return { schema_name, table_name };
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : [];
}

function dedupe(items) {
  return [...new Set(items.map(String).filter(Boolean))];
}
