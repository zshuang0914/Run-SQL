import { Annotation, END, interrupt, isGraphInterrupt, START, StateGraph } from "@langchain/langgraph";
import { agentContextEvidence } from "../agent-context.mjs";
import { memoryEvidence } from "../memory.mjs";
import { findSemanticColumns } from "../semantic-layer.mjs";
import { unwrapToolResult } from "../tools/tool-result.mjs";

export const NL2SQL_WORKFLOW_STEPS = [
  {
    name: "context_resolve",
    description: "Load catalog context, retrieve relevant schema, and resolve semantic hints."
  },
  {
    name: "query_plan",
    description: "Bind metrics, dimensions, time window, tables, and join candidates before SQL generation."
  },
  {
    name: "sql_generate",
    description: "Generate a candidate read-only analytical SQL statement."
  },
  {
    name: "sql_validate",
    description: "Validate read-only safety, schema references, and semantic risks."
  },
  {
    name: "sql_repair",
    description: "Repair SQL when validation findings are fixable."
  },
  {
    name: "human_review",
    description: "Pause before SQL execution when policy requires human approval."
  },
  {
    name: "sql_execute",
    description: "Execute the validated SQL when execution is enabled."
  },
  {
    name: "result_analyze",
    description: "Prepare table, chart, and answer diagnostics from execution output."
  },
  {
    name: "audit",
    description: "Persist an audit record for feedback and later evaluation."
  }
];

export const NL2SQL_GRAPH_SPEC = Object.freeze({
  runtime: "langgraph",
  entrypoint: "context_resolve",
  terminal: "audit",
  nodes: Object.freeze([
    ...NL2SQL_WORKFLOW_STEPS.map((step) => Object.freeze({ ...step, internal: false })),
    Object.freeze({
      name: "sql_repair_skipped",
      description: "Internal route that records the sql_repair workflow step as skipped.",
      internal: true
    })
  ]),
  edges: Object.freeze([
    Object.freeze({ from: "__start__", to: "context_resolve" }),
    Object.freeze({ from: "context_resolve", to: "query_plan" }),
    Object.freeze({ from: "query_plan", to: "sql_generate" }),
    Object.freeze({ from: "sql_generate", to: "sql_validate", condition: "generated_sql_available" }),
    Object.freeze({ from: "sql_generate", to: "result_analyze", condition: "generation_error" }),
    Object.freeze({ from: "sql_validate", to: "sql_repair", condition: "critic_has_fixable_findings" }),
    Object.freeze({ from: "sql_validate", to: "sql_repair_skipped", condition: "critic_passed_or_unfixable" }),
    Object.freeze({ from: "sql_validate", to: "result_analyze", condition: "validation_error" }),
    Object.freeze({ from: "sql_repair", to: "human_review" }),
    Object.freeze({ from: "sql_repair_skipped", to: "human_review" }),
    Object.freeze({ from: "human_review", to: "sql_execute", condition: "approved_or_not_required" }),
    Object.freeze({ from: "human_review", to: "result_analyze", condition: "rejected_or_blocked" }),
    Object.freeze({ from: "sql_execute", to: "result_analyze" }),
    Object.freeze({ from: "result_analyze", to: "audit" }),
    Object.freeze({ from: "audit", to: "__end__" })
  ])
});

const Nl2SqlGraphState = Annotation.Root({
  body: overwrite(() => ({})),
  question: overwrite(() => ""),
  originalQuestion: overwrite(() => ""),
  memory: overwrite(() => ({})),
  context: overwrite(() => ({ tables: [], terms: [], memories: [], confidence: 0 })),
  semanticHints: overwrite(() => ({ metrics: [], dimensions: [], filters: [] })),
  queryPlan: overwrite(createEmptyQueryPlan),
  warnings: overwrite(() => []),
  sql: overwrite(() => ""),
  explanation: overwrite(() => ""),
  result: overwrite(() => null),
  status: overwrite(() => "planned"),
  schemaValidation: overwrite(() => ({ ok: true, reason: "", checked: false })),
  sqlCritic: overwrite(() => ({
    ok: true,
    findings: [],
    readOnly: { ok: true, reason: "" },
    schema: { ok: true, reason: "", checked: false }
  })),
  repair: overwrite(() => ({ attempted: false, succeeded: false, source: "" })),
  humanReview: overwrite(defaultHumanReview),
  failure: overwrite(defaultFailure),
  permissionRequest: overwrite(defaultPermissionRequest),
  analysisData: overwrite(defaultAnalysisData),
  audit_id: overwrite(() => null)
});

export function createNl2SqlGraph({
  loadCatalog,
  getCatalog,
  toolRouter,
  recordAudit,
  resultAnalysisSkill,
  runStep,
  checkpointer = null,
  humanReviewPolicy = defaultHumanReviewPolicy(),
  failurePolicy = defaultFailurePolicy()
}) {
  return new StateGraph(Nl2SqlGraphState)
    .addNode("context_resolve", (state) => resolveContextNode(state, { loadCatalog, getCatalog, toolRouter, runStep, failurePolicy }))
    .addNode("query_plan", (state) => buildQueryPlanNode(state, { runStep }))
    .addNode("sql_generate", (state) => generateSqlNode(state, { toolRouter, runStep, failurePolicy }))
    .addNode("sql_validate", (state) => validateSqlNode(state, { toolRouter, runStep }))
    .addNode("sql_repair", (state) => repairSqlNode(state, { toolRouter, runStep }))
    .addNode("sql_repair_skipped", (state) => skipSqlRepairNode(state, { runStep }))
    .addNode("human_review", (state) => humanReviewNode(state, { runStep, humanReviewPolicy }))
    .addNode("sql_execute", (state) => executeSqlNode(state, { toolRouter, runStep, failurePolicy }))
    .addNode("result_analyze", (state) => analyzeResultNode(state, { resultAnalysisSkill, runStep }))
    .addNode("audit", (state) => auditNode(state, { recordAudit, runStep }))
    .addEdge(START, "context_resolve")
    .addEdge("context_resolve", "query_plan")
    .addEdge("query_plan", "sql_generate")
    .addConditionalEdges("sql_generate", routeAfterGenerate, {
      validate: "sql_validate",
      analyze: "result_analyze"
    })
    .addConditionalEdges("sql_validate", routeAfterValidate, {
      repair: "sql_repair",
      skip_repair: "sql_repair_skipped",
      analyze: "result_analyze"
    })
    .addEdge("sql_repair", "human_review")
    .addEdge("sql_repair_skipped", "human_review")
    .addConditionalEdges("human_review", routeAfterHumanReview, {
      execute: "sql_execute",
      analyze: "result_analyze"
    })
    .addEdge("sql_execute", "result_analyze")
    .addEdge("result_analyze", "audit")
    .addEdge("audit", END)
    .compile(checkpointer ? { checkpointer } : {});
}

export async function drawNl2SqlGraphMermaid(dependencies = {}) {
  const graph = createNl2SqlGraph({
    loadCatalog: async () => {},
    getCatalog: () => ({ tables: [] }),
    toolRouter: { call: async () => ({ ok: true, data: {} }) },
    recordAudit: async () => null,
    resultAnalysisSkill: { run: async () => ({ data: defaultAnalysisData(), summary: "", diagnostics: {} }) },
    runStep: async (_stepName, _options, action) => {
      const result = (await action()) ?? {};
      return Object.hasOwn(result, "value") ? result.value : result;
    },
    ...dependencies
  });
  const drawable = await graph.getGraph();
  return drawable.drawMermaid();
}

export function createInitialNl2SqlState({ body, question, originalQuestion, memory }) {
  return {
    body,
    question,
    originalQuestion,
    memory,
    context: { tables: [], terms: [], memories: [], confidence: 0 },
    semanticHints: { metrics: [], dimensions: [], filters: [] },
    queryPlan: createEmptyQueryPlan(),
    warnings: [],
    sql: "",
    explanation: "",
    result: null,
    status: "planned",
    schemaValidation: { ok: true, reason: "", checked: false },
    sqlCritic: { ok: true, findings: [], readOnly: { ok: true, reason: "" }, schema: { ok: true, reason: "", checked: false } },
    repair: { attempted: false, succeeded: false, source: "" },
    humanReview: defaultHumanReview(),
    failure: defaultFailure(),
    permissionRequest: defaultPermissionRequest()
  };
}

async function resolveContextNode(state, { loadCatalog, getCatalog, toolRouter, runStep, failurePolicy }) {
  const { body, question, memory } = state;
  try {
    return await runStep(
      "context_resolve",
      {
        inputSummary: `question=${truncate(question, 120)} topKTables=${Number(body.top_k_tables ?? 6)} topKColumns=${Number(
          body.top_k_columns ?? 24
        )}`
      },
      async () => {
        if (!getCatalog().tables.length) {
          try {
            await loadCatalog(false);
          } catch {
            // The SQL generator can still return setup guidance if the DB is unavailable.
          }
        }

        const context = unwrapToolResult(
          await toolRouter.call("catalog.search_tables", {
            question,
            topKTables: Number(body.top_k_tables ?? 6),
            topKColumns: Number(body.top_k_columns ?? 24)
          })
        );
        context.memories = [...(context.memories ?? []), ...memoryEvidence(memory ?? {}), ...agentContextEvidence(memory?.agent_context ?? {})];
        const semanticHints = unwrapToolResult(await toolRouter.call("semantic.resolve_question", { question }));
        return {
          value: { context, semanticHints },
          outputSummary: `tables=${context.tables?.length ?? 0} metrics=${semanticHints.metrics?.length ?? 0}`,
          diagnostics: {
            tableCount: context.tables?.length ?? 0,
            contextConfidence: context.confidence,
            metricCount: semanticHints.metrics?.length ?? 0,
            dimensionCount: semanticHints.dimensions?.length ?? 0
          }
        };
      }
    );
  } catch (error) {
    return handleNodeError(state, error, "context_resolve", failurePolicy);
  }
}

async function buildQueryPlanNode(state, { runStep }) {
  try {
    return await runStep("query_plan", { inputSummary: `tables=${state.context.tables?.length ?? 0}` }, async () => {
      const queryPlan = buildQueryPlan({
        question: state.question,
        context: state.context,
        semanticHints: state.semanticHints,
        execute: state.body.execute !== false
      });
      return {
        value: { queryPlan },
        outputSummary: [
          `metrics=${queryPlan.metrics.length}`,
          `dimensions=${queryPlan.dimensions.length}`,
          `tables=${queryPlan.tables.length}`,
          `joins=${queryPlan.join_candidates.length}`
        ].join(" "),
        diagnostics: queryPlan
      };
    });
  } catch (error) {
    return errorUpdate(state, error);
  }
}

async function generateSqlNode(state, { toolRouter, runStep, failurePolicy }) {
  try {
    return await runStep(
      "sql_generate",
      { inputSummary: `metrics=${state.queryPlan.metrics.length} dimensions=${state.queryPlan.dimensions.length}` },
      async () => {
        const generated = unwrapToolResult(
          await toolRouter.call("sql.generate", {
            question: state.question,
            context: state.context,
            semanticHints: state.semanticHints,
            queryPlan: state.queryPlan
          })
        );
        return {
          value: {
            sql: generated.sql,
            explanation: generated.explanation,
            warnings: [...state.warnings, ...(generated.warnings ?? [])]
          },
          outputSummary: generated.source ? `source=${generated.source}` : "candidate_sql",
          diagnostics: { source: generated.source, warningCount: generated.warnings?.length ?? 0 }
        };
      }
    );
  } catch (error) {
    return handleNodeError(state, error, "sql_generate", failurePolicy);
  }
}

async function validateSqlNode(state, { toolRouter, runStep }) {
  try {
    return await runStep("sql_validate", { inputSummary: `sql=${truncate(state.sql, 180)}` }, async () => {
      const sqlCritic = unwrapToolResult(
        await toolRouter.call("sql.critic", { sql: state.sql, question: state.question, semanticHints: state.semanticHints })
      );
      const schemaValidation = sqlCritic.schema;
      const blocked = !sqlCritic.readOnly.ok;
      return {
        value: {
          sqlCritic,
          schemaValidation,
          ...(blocked ? { status: "blocked", warnings: [...state.warnings, sqlCritic.readOnly.reason] } : {})
        },
        status: sqlCritic.ok ? "completed" : "blocked",
        outputSummary: sqlCritic.ok ? "critic_ok" : `findings=${sqlCritic.findings?.length ?? 0}`,
        diagnostics: {
          ok: sqlCritic.ok,
          readOnly: sqlCritic.readOnly,
          schema: schemaValidation,
          findings: sqlCritic.findings
        }
      };
    });
  } catch (error) {
    return errorUpdate(state, error);
  }
}

async function repairSqlNode(state, { toolRouter, runStep }) {
  try {
    return await runStep("sql_repair", { inputSummary: `findings=${state.sqlCritic.findings?.length ?? 0}` }, async () => {
      let repair = { attempted: true, succeeded: false, source: "" };
      let sql = state.sql;
      let explanation = state.explanation;
      let warnings = state.warnings;
      let sqlCritic = state.sqlCritic;
      let schemaValidation = state.schemaValidation;
      const repaired = unwrapToolResult(
        await toolRouter.call("sql.repair", {
          question: state.question,
          context: state.context,
          semanticHints: state.semanticHints,
          queryPlan: state.queryPlan,
          sql: state.sql,
          findings: state.sqlCritic.findings
        })
      );
      if (repaired.sql && repaired.sql !== state.sql) {
        sql = repaired.sql;
        explanation = repaired.explanation || explanation;
        warnings = [...warnings, ...(repaired.warnings ?? [])];
        repair = { ...repair, source: repaired.source ?? "" };
        sqlCritic = unwrapToolResult(
          await toolRouter.call("sql.critic", { sql, question: state.question, semanticHints: state.semanticHints })
        );
        schemaValidation = sqlCritic.schema;
        repair = { ...repair, succeeded: sqlCritic.ok };
      }
      return {
        value: {
          sql,
          explanation,
          warnings: sqlCritic.ok ? warnings : [...warnings, ...sqlCritic.findings.map((finding) => finding.message)],
          repair,
          sqlCritic,
          schemaValidation,
          status: sqlCritic.ok ? state.status : "blocked"
        },
        status: repair.succeeded ? "completed" : "blocked",
        outputSummary: repair.succeeded ? "repair_succeeded" : "repair_not_resolved",
        diagnostics: {
          repair,
          ok: sqlCritic.ok,
          findings: sqlCritic.findings
        }
      };
    });
  } catch (error) {
    return errorUpdate(state, error);
  }
}

async function skipSqlRepairNode(state, { runStep }) {
  try {
    await skipWorkflowStep(runStep, "sql_repair", "No repair needed.");
    if (!state.sqlCritic.readOnly.ok || state.status === "blocked") return {};
    if (!state.sqlCritic.ok) {
      return {
        status: "blocked",
        warnings: [...state.warnings, ...state.sqlCritic.findings.map((finding) => finding.message)]
      };
    }
    return {};
  } catch (error) {
    return errorUpdate(state, error);
  }
}

async function humanReviewNode(state, { runStep, humanReviewPolicy }) {
  try {
    const review = buildHumanReviewRequest(state, humanReviewPolicy);
    if (!review.required) {
      await skipWorkflowStep(runStep, "human_review", review.reason);
      return { humanReview: { ...defaultHumanReview(), required: false, status: "not_required", reason: review.reason } };
    }

    return await runStep("human_review", { inputSummary: review.summary }, async () => {
      const rawDecision = interrupt(review.payload);
      const decision = normalizeHumanReviewDecision(rawDecision);
      const reviewedAt = new Date().toISOString();
      if (decision.approved) {
        return {
          value: {
            humanReview: {
              required: true,
              status: "approved",
              reason: review.reason,
              requested_at: review.requested_at,
              reviewed_at: reviewedAt,
              reviewer: decision.reviewer,
              decision: "approve",
              comment: decision.comment
            }
          },
          outputSummary: "approved",
          diagnostics: { decision: "approve", reason: review.reason, reviewer: decision.reviewer }
        };
      }

      const rejectionReason = decision.comment || "SQL execution rejected by human reviewer.";
      return {
        value: {
          status: "blocked",
          humanReview: {
            required: true,
            status: "rejected",
            reason: review.reason,
            requested_at: review.requested_at,
            reviewed_at: reviewedAt,
            reviewer: decision.reviewer,
            decision: "reject",
            comment: rejectionReason
          },
          warnings: [...state.warnings, rejectionReason]
        },
        status: "blocked",
        outputSummary: "rejected",
        diagnostics: { decision: "reject", reason: review.reason, reviewer: decision.reviewer, comment: rejectionReason }
      };
    });
  } catch (error) {
    if (isGraphInterrupt(error)) throw error;
    return errorUpdate(state, error);
  }
}

async function executeSqlNode(state, { toolRouter, runStep, failurePolicy }) {
  try {
    if (state.status !== "blocked" && state.body.execute !== false) {
      return await runStep("sql_execute", { inputSummary: `sql=${truncate(state.sql, 180)}` }, async () => {
        const execution = await toolRouter.call("sql.execute", { sql: state.sql });
        if (execution.ok) {
          return {
            value: {
              result: execution.data,
              status: "success"
            },
            status: "completed",
            outputSummary: `rows=${execution.data?.row_count ?? 0}`,
            diagnostics: execution.data
          };
        }
        if (execution.error?.retryable && isRetryableNode("sql_execute", failurePolicy)) {
          throw retryableNodeError("sql_execute", new Error(execution.error.message), {
            code: execution.error.code,
            retryable: true
          });
        }
        if (isPermissionDeniedExecution(execution.error)) {
          const permissionRequest = buildPermissionRequest(state);
          const message = renderPermissionDeniedMessage(permissionRequest, execution.error.message);
          return {
            value: {
              sql: "",
              explanation: message,
              permissionRequest,
              status: "blocked",
              warnings: mergeUniqueStrings(state.warnings, [message])
            },
            status: "blocked",
            outputSummary: `permission_denied=${execution.error?.code ?? "unknown"}`,
            diagnostics: { error: execution.error }
          };
        }
        return {
          value: {
            status: "error",
            warnings: [...state.warnings, execution.error.message]
          },
          status: "error",
          outputSummary: `error=${execution.error?.code ?? "unknown"}`,
          diagnostics: { error: execution.error }
        };
      });
    }
    await skipWorkflowStep(runStep, "sql_execute", state.status === "blocked" ? "SQL blocked by critic." : "Execution disabled.");
    return state.status !== "blocked" ? { status: "planned" } : {};
  } catch (error) {
    return handleNodeError(state, error, "sql_execute", failurePolicy);
  }
}

function isPermissionDeniedExecution(error = {}) {
  return ["permission_denied", "data_permission_denied"].includes(String(error?.code ?? ""));
}

function buildPermissionRequest(state) {
  const tableRefs = extractSqlTableRefs(state.sql, state.context);
  const tableKeys = tableRefs.tables.length ? tableRefs.tables : (state.queryPlan?.tables ?? []).map((table) => table.table).filter(Boolean);
  const tables = uniqueStrings(tableKeys).slice(0, 12);
  const databases = uniqueStrings(tables.map((table) => table.split(".")[0]).filter(Boolean));
  const columns = uniqueStrings([
    ...extractSqlColumnRefs(state.sql, state.context, tableRefs),
    ...fallbackPlanColumnRefs(state.queryPlan, new Set(tables))
  ]).slice(0, 24);
  return { databases, tables, columns };
}

function renderPermissionDeniedMessage(permissionRequest, fallbackMessage = "") {
  const segments = [];
  if (permissionRequest.databases.length) segments.push(`库：${permissionRequest.databases.join("、")}`);
  if (permissionRequest.tables.length) segments.push(`表：${permissionRequest.tables.join("、")}`);
  if (permissionRequest.columns.length) segments.push(`字段：${permissionRequest.columns.join("、")}`);
  const base = "当前数据账号没有执行这条查询所需的数据权限。";
  if (!segments.length) {
    return fallbackMessage || `${base}请联系管理员开通相应库、表或列权限，或改查你有权限的数据范围。`;
  }
  return `${base}需要申请 ${segments.join("；")} 权限。请联系管理员开通，或改查你有权限的数据范围。`;
}

function extractSqlTableRefs(sql, context = {}) {
  const tablesByName = new Map((context.tables ?? []).map((table) => [String(table.table_name).toLowerCase(), table]));
  const tablesByQualifiedName = new Map(
    (context.tables ?? []).map((table) => [`${String(table.schema_name).toLowerCase()}.${String(table.table_name).toLowerCase()}`, table])
  );
  const aliasesByTable = new Map();
  const tables = [];
  const tablePattern =
    /\b(?:from|join)\s+((?:`?([A-Za-z_][\w$]*)`?\s*\.\s*)?`?([A-Za-z_][\w$]*)`?)(?:\s+(?:as\s+)?`?([A-Za-z_][\w$]*)`?)?/gi;
  const reservedAliases = new Set(["where", "join", "left", "right", "inner", "full", "cross", "on", "group", "order", "limit"]);
  for (const match of String(sql ?? "").matchAll(tablePattern)) {
    const schemaName = String(match[2] ?? "").toLowerCase();
    const tableName = String(match[3] ?? "").toLowerCase();
    const alias = String(match[4] ?? "").toLowerCase();
    const table = schemaName ? tablesByQualifiedName.get(`${schemaName}.${tableName}`) : tablesByName.get(tableName);
    const key = table ? tableKey(table) : schemaName ? `${schemaName}.${tableName}` : tableName;
    if (!key || !key.includes(".")) continue;
    tables.push(key);
    const aliases = aliasesByTable.get(key) ?? new Set();
    aliases.add(key.split(".")[1].toLowerCase());
    if (alias && !reservedAliases.has(alias)) aliases.add(alias);
    aliasesByTable.set(key, aliases);
  }
  return { tables: uniqueStrings(tables), aliasesByTable };
}

function extractSqlColumnRefs(sql, context = {}, tableRefs = { tables: [], aliasesByTable: new Map() }) {
  const normalizedSql = String(sql ?? "");
  const referencedTables = new Set(tableRefs.tables);
  const columns = [];
  const tables = (context.tables ?? []).filter((table) => referencedTables.has(tableKey(table)));
  const aliasesToTable = new Map();
  for (const [table, aliases] of tableRefs.aliasesByTable.entries()) {
    for (const alias of aliases) aliasesToTable.set(alias, table);
  }

  for (const match of normalizedSql.matchAll(/`?([A-Za-z_][\w$]*)`?\s*\.\s*`?([A-Za-z_][\w$]*)`?/g)) {
    const owner = String(match[1] ?? "").toLowerCase();
    const columnName = String(match[2] ?? "");
    const table = aliasesToTable.get(owner);
    if (table && tableHasColumn(context, table, columnName)) columns.push(`${table}.${columnName}`);
  }

  for (const table of tables) {
    const key = tableKey(table);
    for (const column of table.columns ?? []) {
      const name = String(column.name ?? "");
      if (!name) continue;
      if (new RegExp(`(?:\`|\\b)${escapeRegex(name)}(?:\`|\\b)`, "i").test(normalizedSql)) {
        columns.push(`${key}.${name}`);
      }
    }
  }
  return uniqueStrings(columns);
}

function fallbackPlanColumnRefs(queryPlan = {}, allowedTables = new Set()) {
  const refs = [];
  for (const metric of queryPlan.metrics ?? []) refs.push(...(metric.candidate_columns ?? []));
  for (const dimension of queryPlan.dimensions ?? []) refs.push(...(dimension.candidate_columns ?? []));
  refs.push(...(queryPlan.time_window?.candidate_columns ?? []));
  for (const candidate of queryPlan.join_candidates ?? []) refs.push(...(candidate.columns ?? []));
  return refs
    .map((ref) => (ref?.table && ref?.column ? `${ref.table}.${ref.column}` : ""))
    .filter((ref) => ref && (!allowedTables.size || allowedTables.has(ref.split(".").slice(0, 2).join("."))));
}

function tableHasColumn(context, tableKeyValue, columnName) {
  const table = (context.tables ?? []).find((item) => tableKey(item) === tableKeyValue);
  return Boolean((table?.columns ?? []).some((column) => String(column.name).toLowerCase() === String(columnName).toLowerCase()));
}

function uniqueStrings(items) {
  return [...new Set((items ?? []).map((item) => String(item ?? "").trim()).filter(Boolean))];
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mergeUniqueStrings(...groups) {
  const seen = new Set();
  const merged = [];
  for (const group of groups) {
    for (const item of group ?? []) {
      const text = String(item ?? "").trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      merged.push(text);
    }
  }
  return merged;
}

async function analyzeResultNode(state, { resultAnalysisSkill, runStep }) {
  try {
    const analysisData = await runStep("result_analyze", { inputSummary: `hasResult=${Boolean(state.result)}` }, async () => {
      const analysis = await resultAnalysisSkill.run({ question: state.question, result: state.result });
      return {
        value: analysis.data,
        outputSummary: analysis.summary,
        diagnostics: analysis.diagnostics
      };
    });
    return { analysisData };
  } catch (error) {
    return errorUpdate(state, error);
  }
}

async function auditNode(state, { recordAudit, runStep }) {
  try {
    const auditId = await runStep("audit", { inputSummary: `status=${state.status}` }, async () => {
      const id = await recordAudit({
        question: state.question,
        sql: state.sql,
        status: state.status,
        row_count: state.analysisData.row_count,
        elapsed_ms: state.analysisData.elapsed_ms,
        payload: {
          warnings: state.warnings,
          context_confidence: state.context.confidence,
          original_question: state.originalQuestion || state.question,
          semantic_hints: state.semanticHints,
          query_plan: state.queryPlan,
          schema_validation: state.schemaValidation,
          sql_critic: state.sqlCritic,
          repair: state.repair,
          human_review: state.humanReview,
          permission_request: state.permissionRequest,
          runtime: "langgraph",
          skill: "nl2sql"
        }
      });
      return {
        value: id,
        outputSummary: id ? `audit_id=${id}` : "audit_recorded",
        diagnostics: { audit_id: id }
      };
    });
    return { audit_id: auditId };
  } catch (error) {
    return errorUpdate(state, error);
  }
}

function routeAfterGenerate(state) {
  return state.status === "error" ? "analyze" : "validate";
}

function routeAfterValidate(state) {
  if (state.status === "error") return "analyze";
  if (state.sqlCritic.readOnly?.ok && !state.sqlCritic.ok) return "repair";
  return "skip_repair";
}

function routeAfterHumanReview(state) {
  if (state.status === "blocked" || state.status === "error" || state.humanReview?.status === "rejected") return "analyze";
  return "execute";
}

function errorUpdate(state, error) {
  return {
    status: "error",
    warnings: [...(state.warnings ?? []), error instanceof Error ? error.message : String(error)]
  };
}

function handleNodeError(state, error, nodeName, failurePolicy) {
  if (isGraphInterrupt(error)) throw error;
  const classification = classifyNodeFailure(error, nodeName, failurePolicy);
  if (classification.retryable) {
    throw retryableNodeError(nodeName, error, classification);
  }
  return errorUpdate(state, error);
}

function retryableNodeError(nodeName, error, extra = {}) {
  const base = error instanceof Error ? error : new Error(String(error));
  base.name = base.name || "RetryableNodeError";
  base.retryable = true;
  base.retryableNode = nodeName;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) base[key] = value;
  }
  return base;
}

function isRetryableNode(nodeName, policy = defaultFailurePolicy()) {
  if (!policy?.enabled) return false;
  const retryableNodes = new Set(policy.retryableNodes ?? defaultFailurePolicy().retryableNodes);
  return retryableNodes.has(nodeName);
}

function classifyNodeFailure(error, nodeName, policy = defaultFailurePolicy()) {
  if (!isRetryableNode(nodeName, policy)) return { retryable: false, category: "not_retryable" };
  const code = String(error?.code ?? error?.cause?.code ?? "").trim();
  const name = String(error?.name ?? "").trim();
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (error?.retryable === false) {
    return { retryable: false, category: "not_retryable", code };
  }
  if (error?.retryable === true) {
    return { retryable: true, category: failureCategory({ code, name, message }), code };
  }
  const category = failureCategory({ code, name, message });
  return {
    retryable: category !== "not_retryable",
    category,
    code
  };
}

function failureCategory({ code = "", name = "", message = "" }) {
  const text = `${code} ${name} ${message}`.toLowerCase();
  if (/(invalid[_\s-]*api[_\s-]*key|unauthorized|forbidden|\b401\b|\b403\b|arrearage|overdue|overdue-payment|billing|account.*standing|insufficient[_\s-]*quota|quota exceeded|invalid[_\s-]*request|context_length|maximum context|bad request|\b400\b)/i.test(text)) {
    return "not_retryable";
  }
  if (/(timeout|timed out|aborterror|etimedout)/i.test(text)) return "timeout";
  if (/(econnreset|econnrefused|ehostunreach|enotfound|eai_again|socket hang up|network|fetch failed)/i.test(text)) return "network";
  if (/(rate limit|too many requests|\b429\b|quota)/i.test(text)) return "rate_limit";
  if (/(temporarily|temporary|unavailable|overloaded|\b500\b|\b502\b|\b503\b|\b504\b)/i.test(text)) return "service_unavailable";
  if (/(deadlock|lock wait|try restarting transaction)/i.test(text)) return "db_transient";
  return "not_retryable";
}

export function defaultHumanReviewPolicy() {
  return {
    mode: "off",
    minConfidence: 0.75
  };
}

export function defaultFailurePolicy() {
  return {
    enabled: false,
    retryableNodes: ["context_resolve", "sql_generate", "sql_execute"],
    transientOnly: true
  };
}

function buildHumanReviewRequest(state, policy = defaultHumanReviewPolicy()) {
  if (state.status === "blocked") return { required: false, reason: "SQL already blocked by critic." };
  if (state.body.execute === false) return { required: false, reason: "Execution disabled." };
  const forced = Boolean(state.body.require_human_review ?? state.body.human_review ?? state.body.requiresHumanReview);
  const mode = String(policy.mode ?? "off").toLowerCase();
  const riskReasons = humanReviewRiskReasons(state, policy);
  const required =
    forced ||
    mode === "all" ||
    mode === "always" ||
    ((mode === "risk" || mode === "risky" || mode === "warnings") && riskReasons.length > 0);
  const reason = forced ? "Request explicitly requires human SQL approval." : riskReasons[0] || "Human review policy did not require approval.";
  const requestedAt = new Date().toISOString();
  return {
    required,
    reason,
    requested_at: requestedAt,
    summary: required ? `reason=${reason}` : "not_required",
    payload: {
      type: "sql_execution_review",
      question: state.question,
      sql: state.sql,
      reason,
      risk_reasons: riskReasons,
      warnings: state.warnings,
      query_plan: state.queryPlan,
      schema_validation: state.schemaValidation,
      sql_critic: {
        ok: state.sqlCritic?.ok,
        findings: state.sqlCritic?.findings ?? []
      },
      requested_at: requestedAt
    }
  };
}

function humanReviewRiskReasons(state, policy) {
  const reasons = [];
  if (state.warnings?.length) reasons.push("SQL generation returned warnings.");
  if (state.repair?.attempted) reasons.push("SQL was repaired after critic findings.");
  if (state.context?.confidence < Number(policy.minConfidence ?? 0.75)) reasons.push("Schema context confidence is below review threshold.");
  if (state.schemaValidation?.checked === false) reasons.push("Schema validation was not fully checked.");
  if (/\b(join|union)\b/i.test(state.sql)) reasons.push("SQL joins or unions multiple relations.");
  return reasons;
}

function normalizeHumanReviewDecision(value) {
  if (typeof value === "string") {
    const action = value.trim().toLowerCase();
    return { approved: action === "approve" || action === "approved" || action === "yes", reviewer: "", comment: "" };
  }
  const action = String(value?.action ?? value?.decision ?? "").trim().toLowerCase();
  const approved = Boolean(value?.approved) || action === "approve" || action === "approved" || action === "yes";
  return {
    approved,
    reviewer: String(value?.reviewer ?? value?.reviewer_email ?? "").trim(),
    comment: String(value?.comment ?? value?.reason ?? "").trim()
  };
}

function defaultHumanReview() {
  return {
    required: false,
    status: "not_required",
    reason: "",
    requested_at: null,
    reviewed_at: null,
    reviewer: "",
    decision: null,
    comment: ""
  };
}

function defaultFailure() {
  return null;
}

function defaultPermissionRequest() {
  return { databases: [], tables: [], columns: [] };
}

function overwrite(defaultFactory) {
  return Annotation({
    value: (_current, update) => update,
    default: defaultFactory
  });
}

function createEmptyQueryPlan() {
  return {
    intent: "data_query",
    metrics: [],
    dimensions: [],
    time_window: { days: null, wants_trend: false, candidate_columns: [] },
    shape: { wants_ranking: false, wants_breakdown: false, wants_trend: false },
    tables: [],
    join_candidates: [],
    assumptions: [],
    execution: { execute: true },
    confidence: 0
  };
}

function buildQueryPlan({ question, context, semanticHints, execute }) {
  const tables = (context.tables ?? []).map((table, index) => ({
    schema_name: table.schema_name,
    table_name: table.table_name,
    table: tableKey(table),
    comment: table.table_comment ?? "",
    rank: index + 1,
    grain: lineageGrain(context, tableKey(table)),
    produced_by: lineageJobId(context, tableKey(table))
  }));
  const metrics = (semanticHints.metrics ?? []).map((metric) => ({
    id: metric.id,
    label: metric.label,
    guidance: metric.guidance,
    preferred_columns: metric.preferredColumns ?? [],
    candidate_columns: findPreferredColumns(context.tables ?? [], metric.preferredColumns ?? [])
  }));
  const dimensions = (semanticHints.dimensions ?? []).map((dimension) => ({
    id: dimension.id,
    label: dimension.label,
    semantic_role: dimension.semanticRole ?? dimension.id,
    forbidden_fallback_roles: dimension.forbiddenFallbackRoles ?? [],
    candidate_columns: findDimensionColumns(context.tables ?? [], dimension.semanticRole ?? dimension.id)
  }));
  const timeWindow = {
    days: semanticHints.time?.days ?? null,
    wants_trend: Boolean(semanticHints.time?.wantsTrend),
    candidate_columns: findTimeColumns(context.tables ?? [])
  };
  const shape = {
    wants_ranking: Boolean(semanticHints.shape?.wantsRanking),
    wants_breakdown: Boolean(semanticHints.shape?.wantsBreakdown),
    wants_trend: Boolean(semanticHints.time?.wantsTrend)
  };
  const joinCandidates = findJoinCandidates(context.tables ?? []);
  const assumptions = [
    ...(semanticHints.assumptions ?? []),
    ...buildPlanAssumptions({ metrics, dimensions, timeWindow, joinCandidates, question })
  ];
  return {
    intent: "data_query",
    metrics,
    dimensions,
    time_window: timeWindow,
    shape,
    tables,
    join_candidates: joinCandidates,
    assumptions,
    execution: { execute },
    confidence: Number(context.confidence ?? 0)
  };
}

function findPreferredColumns(tables, preferredColumns) {
  const preferred = new Set(preferredColumns.map((column) => String(column).toLowerCase()));
  return tables.flatMap((table) =>
    (table.columns ?? [])
      .filter((column) => preferred.has(String(column.name).toLowerCase()))
      .map((column) => renderColumnRef(table, column, "preferred_metric_column"))
  );
}

function findDimensionColumns(tables, role) {
  return tables.flatMap((table) =>
    findSemanticColumns(table, role).map((column) => renderColumnRef(table, column, "semantic_dimension_column"))
  );
}

function findTimeColumns(tables) {
  return tables.flatMap((table) =>
    (table.columns ?? [])
      .filter((column) => /(^|_)(stat_)?date$|time$|_time$|created_at|updated_at/i.test(column.name) || /日期|时间/.test(column.comment ?? ""))
      .map((column) => renderColumnRef(table, column, "time_column"))
  );
}

function findJoinCandidates(tables) {
  const byColumn = new Map();
  for (const table of tables) {
    for (const column of table.columns ?? []) {
      const name = String(column.name ?? "").toLowerCase();
      if (!isJoinColumn(name)) continue;
      const refs = byColumn.get(name) ?? [];
      refs.push(renderColumnRef(table, column, "join_key"));
      byColumn.set(name, refs);
    }
  }
  return [...byColumn.entries()]
    .filter(([, refs]) => refs.length > 1)
    .map(([column, refs]) => ({
      key: column,
      confidence: joinKeyConfidence(column),
      columns: refs
    }))
    .sort((a, b) => b.confidence - a.confidence || a.key.localeCompare(b.key))
    .slice(0, 8);
}

function buildPlanAssumptions({ metrics, dimensions, timeWindow, joinCandidates, question }) {
  const assumptions = [];
  if (!metrics.length) assumptions.push("未识别到显式指标，需要 SQL 生成阶段从问题和 schema 中选择最合理度量。");
  if (!dimensions.length && /各|每|by\s+/i.test(question)) assumptions.push("问题包含分组意图但未命中标准维度，需要优先使用字段注释和表血缘判断维度。");
  if (!timeWindow.days && /最近|近|过去|趋势|每天|每日/i.test(question)) assumptions.push("问题包含时间表达但未解析出明确天数，生成 SQL 时需谨慎选择时间过滤。");
  if (!timeWindow.candidate_columns.length) assumptions.push("召回上下文中未发现明显时间字段，时间过滤可能需要阻断或澄清。");
  if (metrics.some((metric) => metric.id === "refund_rate") && !joinCandidates.some((candidate) => candidate.key === "order_id")) {
    assumptions.push("退款率通常需要订单粒度关联，但当前上下文未发现跨表 order_id join 候选。");
  }
  return assumptions;
}

function renderColumnRef(table, column, reason) {
  return {
    table: tableKey(table),
    column: column.name,
    data_type: column.data_type,
    comment: column.comment ?? "",
    reason
  };
}

function tableKey(table) {
  return `${table.schema_name}.${table.table_name}`;
}

function isJoinColumn(name) {
  return /(^id$|_id$|order_no$|order_sn$)/i.test(name) && !/(stat_date|date_id|dt_id)$/i.test(name);
}

function joinKeyConfidence(column) {
  if (column === "order_id") return 0.98;
  if (column === "user_id") return 0.9;
  if (column === "product_id" || column === "sku_id" || column === "item_id") return 0.86;
  if (column.endsWith("_id")) return 0.72;
  return 0.5;
}

function lineageGrain(context, table) {
  const item = findLineageTable(context, table);
  return item?.produced_by?.grain ?? [];
}

function lineageJobId(context, table) {
  const item = findLineageTable(context, table);
  return item?.produced_by?.job_id ?? "";
}

function findLineageTable(context, table) {
  return (context.lineage?.tables ?? []).find((item) => item.table === table) ?? null;
}

export function createWorkflowStepRunner({ skillName, workflow, trace }) {
  const indexes = new Map(workflow.map((step, index) => [step.name, index]));
  return async function runStep(stepName, { inputSummary = "" } = {}, action) {
    const stepIndex = indexes.get(stepName) ?? workflow.length;
    const started = performance.now();
    await emitWorkflowTrace(trace, {
      type: "workflow_step_started",
      skill_name: skillName,
      step_name: stepName,
      step_index: stepIndex,
      input_summary: inputSummary
    });

    try {
      const result = (await action()) ?? {};
      const elapsedMs = Math.round(performance.now() - started);
      await emitWorkflowTrace(trace, {
        type: "workflow_step_completed",
        skill_name: skillName,
        step_name: stepName,
        step_index: stepIndex,
        status: result.status ?? "completed",
        elapsed_ms: elapsedMs,
        output_summary: result.outputSummary ?? "",
        diagnostics: result.diagnostics ?? {}
      });
      return Object.hasOwn(result, "value") ? result.value : result;
    } catch (error) {
      if (isGraphInterrupt(error)) throw error;
      await emitWorkflowTrace(trace, {
        type: "workflow_step_failed",
        skill_name: skillName,
        step_name: stepName,
        step_index: stepIndex,
        status: "error",
        elapsed_ms: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  };
}

async function skipWorkflowStep(runStep, stepName, reason) {
  await runStep(stepName, { inputSummary: reason }, async () => ({
    status: "skipped",
    outputSummary: reason,
    diagnostics: { reason }
  }));
}

async function emitWorkflowTrace(trace, event) {
  try {
    await trace?.(event);
  } catch {
    // Tracing should never affect query execution.
  }
}

function defaultAnalysisData() {
  return {
    chart: { type: "none", x: null, y: null, title: "" },
    row_count: 0,
    elapsed_ms: 0,
    has_result: false
  };
}

function truncate(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

export function buildNl2SqlArtifacts(response) {
  const artifacts = [];
  if (response.sql) {
    artifacts.push({ id: "sql", kind: "sql", title: "SQL", data: response.sql });
  }
  if (response.result) {
    artifacts.push({ id: "table", kind: "table", title: "Result Table", data: response.result });
  }
  if (response.chart?.type && response.chart.type !== "none") {
    artifacts.push({ id: "chart", kind: "chart", title: response.chart.title || "Chart", data: response.chart });
  }
  artifacts.push({ id: "schema_evidence", kind: "schema_evidence", title: "Schema Evidence", data: response.context });
  artifacts.push({ id: "critic_report", kind: "critic_report", title: "SQL Critic", data: response.diagnostics.sql_critic });
  return artifacts;
}
