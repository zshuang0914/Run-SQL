import { toolOk } from "./tool-result.mjs";
import { createToolRouter } from "./tool-router.mjs";

export function createRunSqlToolRouter({
  catalogTool,
  sqlGeneratorTool,
  sqlExecutorTool,
  analyzeSemanticQuestion,
  critiqueSql,
  getCatalog,
  vectorRag = null,
  warehouseLineage = null
}) {
  const tools = {
    "catalog.search_tables": ({ question, topKTables = 6, topKColumns = 24 }) =>
      catalogTool.retrieve(question, topKTables, topKColumns),
    "semantic.resolve_question": ({ question }) => toolOk(analyzeSemanticQuestion(question)),
    "sql.generate": ({ question, context, semanticHints, queryPlan }) =>
      sqlGeneratorTool.generateSql(question, context, semanticHints, queryPlan),
    "sql.repair": ({ question, context, semanticHints, queryPlan, sql, findings }) =>
      sqlGeneratorTool.repairSql({ question, context, semanticHints, queryPlan, sql, findings }),
    "sql.critic": ({ sql, question, semanticHints }) =>
      toolOk(critiqueSql({ sql, question, catalog: getCatalog(), semanticHints })),
    "sql.execute": ({ sql, __auth }) => sqlExecutorTool.executeSql(sql, { auth: __auth })
  };

  if (vectorRag) {
    tools["rag.search"] = async ({ question, topK = 12 }) => toolOk(await vectorRag.search(question, { topK }));
    tools["rag.refresh"] = async ({ force = false } = {}) => toolOk(await vectorRag.refresh({ force }));
    tools["rag.stats"] = async () => toolOk(await vectorRag.stats());
  }

  if (warehouseLineage) {
    tools["lineage.lookup_tables"] = async ({ tables = [] } = {}) => toolOk(await warehouseLineage.lookupTables(tables));
    tools["lineage.stats"] = async () => toolOk(await warehouseLineage.stats());
  }

  return createToolRouter(tools);
}
