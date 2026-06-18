import { skillResult } from "./skill-result.mjs";
import { assistantNameFromAgentContext, renderAgentContextForAssistant } from "../agent-context.mjs";
import { chatHistoryMessages } from "../memory.mjs";

export function createChatSkill({ recordAudit, callChatCompletion = null, callChatCompletionStream = null }) {
  return {
    name: "chat",
    description: "Handles greetings, capability questions, and other non-data chat.",
    canHandle({ plan }) {
      return plan?.action === "chat";
    },
    async run({ question, plan, memory }, context = {}) {
      const answer = await generateChatAnswer(question, plan, {
        callChatCompletion,
        callChatCompletionStream,
        memory,
        onDelta: context.streamText
      });
      const audit_id = await recordAudit({
        question,
        sql: "",
        status: "chat",
        row_count: 0,
        elapsed_ms: 0,
        payload: {
          intent: "chat",
          suggestions: [],
          reason: plan.reason ?? "",
          safety_reasons: []
        }
      });

      const response = {
          intent: "chat",
          question,
          sql: "",
          explanation: answer,
          clarification_options: [],
          context: { tables: [], terms: [], memories: [], confidence: 0 },
          result: null,
          chart: { type: "none", x: null, y: null, title: "" },
          audit_id,
          warnings: [],
          diagnostics: {
            decision: "chat",
            safety_reasons: [],
            clarification_reasons: [],
            context_confidence: 0,
            skill: "chat"
          },
          created_at: new Date().toISOString()
        };
      return skillResult({
        status: "success",
        summary: response.explanation,
        response,
        diagnostics: response.diagnostics
      });
    }
  };
}

async function generateChatAnswer(question, plan, { callChatCompletion, callChatCompletionStream, memory, onDelta } = {}) {
  const assistantName = assistantNameFromAgentContext(memory?.agent_context ?? {});
  if (assistantName && /(?:你叫什么|你叫啥|你的名字|你是谁|怎么称呼你)/.test(question)) {
    return `我叫${assistantName}。`;
  }
  const agentContextPrompt = renderAgentContextForAssistant(memory?.agent_context ?? {});
  const messages = [
    {
      role: "system",
      content:
        "你是 Run SQL 里的自然聊天助手。像 ChatGPT 一样自然、友好、简洁地和用户聊天。可以闲聊、解释概念、帮用户组织想法；不要每次都强行引导到数据查询。若用户主动聊到数据分析，再温和说明你也能把指标、时间范围和维度转成可审阅 SQL。"
    },
    ...(agentContextPrompt ? [{ role: "system", content: agentContextPrompt }] : []),
    ...chatHistoryMessages(memory),
    { role: "user", content: question }
  ];
  if (typeof callChatCompletionStream === "function" && typeof onDelta === "function") {
    try {
      const answer = String(
        (await callChatCompletionStream(messages, {
          temperature: 0.7,
          feature: "chat_reply",
          onDelta
        })) ?? ""
      ).trim();
      if (answer) return answer;
    } catch {
      // Fall through to non-streaming chat fallback.
    }
  }
  if (typeof callChatCompletion === "function") {
    try {
      const content = await callChatCompletion(messages, {
        json: false,
        temperature: 0.7,
        feature: "chat_reply"
      });
      const answer = String(content ?? "").trim();
      if (answer) return answer;
    } catch {
      // Chat should stay responsive even when the model endpoint is unavailable.
    }
  }
  return String(plan?.answer ?? "").trim() || "我在。你想聊点什么？";
}
