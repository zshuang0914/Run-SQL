export function classifyUserIntentFallback(question) {
  const text = question.trim().toLowerCase();
  if (!text) return { kind: "empty" };

  if (/^(你好|您好|hello|hi|hey|哈喽|在吗|嗨)[!！。.\s]*$/i.test(text)) {
    return { action: "chat", answer: "你好，我是 Run SQL，可以帮你把业务问题转换成可审阅、可执行的 SQL，并展示结果表格和图表。" };
  }

  if (/^(你是谁|你能做什么|怎么用|帮助|help|使用说明)[?？!！。.\s]*$/i.test(text)) {
    return {
      action: "chat",
      answer: "你可以直接问数据问题，例如“最近30天每天订单金额趋势”或“各渠道新增用户数分布”。我会先判断是否需要查数，只有数据分析问题才会检索 schema 并生成 SQL。"
    };
  }

  if (/谢谢|多谢|感谢|辛苦/.test(text) && text.length <= 20) {
    return { action: "chat", answer: "不客气。你可以继续问一个数据问题，或者让我解释上一条 SQL 的业务口径。" };
  }

  if (/订单|用户|金额|gmv|趋势|排名|排行|分布|转化|退款|活跃|新增|销售|收入|roi|品类|渠道|多少|统计|查询|分析/.test(text)) {
    return { action: "data_query" };
  }

  return { action: "chat", answer: "我可以陪你聊，也可以帮你查数据。你要是想分析数据，直接说清楚指标、时间范围和维度就行。" };
}
