export function toolOk(data, diagnostics = {}) {
  return {
    ok: true,
    data,
    diagnostics
  };
}

export function toolError(code, message, { retryable = false, diagnostics = {} } = {}) {
  return {
    ok: false,
    error: {
      code,
      message,
      retryable
    },
    diagnostics
  };
}

export function unwrapToolResult(result) {
  if (result?.ok) return result.data;
  const message = result?.error?.message ?? "Tool call failed.";
  const error = new Error(message);
  error.code = result?.error?.code;
  error.retryable = result?.error?.retryable;
  error.diagnostics = result?.diagnostics;
  throw error;
}
