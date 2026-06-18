export function skillResult({
  status,
  summary,
  response,
  httpStatus = 200,
  artifacts = [],
  diagnostics = {},
  nextActions = ["final_answer"],
  data = null
}) {
  return {
    status,
    summary,
    response,
    http_status: httpStatus,
    artifacts,
    diagnostics,
    next_actions: nextActions,
    data
  };
}
