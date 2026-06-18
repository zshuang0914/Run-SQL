import { toolError, toolOk } from "./tool-result.mjs";

export function createSqlExecutorTool({ queryDb, validateReadOnlySql, ensureLimit, maxResultRows }) {
  async function executeSql(sql, executionContext = {}) {
    const validation = validateReadOnlySql(sql);
    if (!validation.ok) return toolError("not_read_only", validation.reason);
    const started = performance.now();
    const cappedSql = ensureLimit(sql, maxResultRows);
    try {
      const { rows, fields, diagnostics = {} } = await queryDb(cappedSql, [], "", executionContext);
      return toolOk({
        columns: fields?.map((field) => field.name) ?? [],
        rows,
        row_count: rows.length,
        truncated: rows.length >= maxResultRows,
        elapsed_ms: Math.round(performance.now() - started)
      }, { principal: diagnostics.principal ?? null });
    } catch (error) {
      const classified = classifySqlExecutionError(error);
      return toolError(classified.code, classified.message, {
        retryable: classified.retryable,
        diagnostics: classified.diagnostics
      });
    }
  }

  return {
    executeSql
  };
}

export function classifySqlExecutionError(error) {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const code = String(error?.code ?? "");
  const errno = Number(error?.errno ?? 0) || null;
  const sqlState = String(error?.sqlState ?? error?.sqlstate ?? "");
  const text = `${code} ${errno ?? ""} ${sqlState} ${rawMessage}`.toLowerCase();
  const diagnostics = {
    db_error_code: code,
    db_errno: errno,
    db_sql_state: sqlState,
    category: "db_error"
  };

  if (isPermissionError(text)) {
    return {
      code: "data_permission_denied",
      message: "当前数据账号没有执行这条 SQL 所需的库、表或列权限。请联系管理员开通相应数据权限，或改查你有权限的数据范围。",
      retryable: false,
      diagnostics: { ...diagnostics, category: "permission_denied" }
    };
  }
  if (isTransientError(text)) {
    return {
      code: "sql_execution_transient",
      message: "数据库执行暂时失败，请稍后重试。",
      retryable: true,
      diagnostics: { ...diagnostics, category: "db_transient" }
    };
  }
  return {
    code: "sql_execution_failed",
    message: rawMessage,
    retryable: true,
    diagnostics
  };
}

function isPermissionError(text) {
  return (
    /(access denied|permission denied|not authorized|not permitted|denied to user|command denied|privilege|unauthorized|forbidden)/i.test(text) ||
    /(权限|无权|拒绝访问|没有.*授权|没有.*权限)/i.test(text) ||
    /\b(1044|1045|1142|1143|1227)\b/.test(text)
  );
}

function isTransientError(text) {
  return /(timeout|timed out|deadlock|lock wait|try restarting transaction|econnreset|econnrefused|ehostunreach|enotfound|eai_again|socket hang up|temporarily|unavailable)/i.test(text);
}
