"use strict";

// Model protocol text is never an executable tool request or a final answer.
function hasToolMarkup(text) {
  if (typeof text !== "string") return false;
  const normalized = text.replace(/\\u(003c|ff1c|007c|ff5c)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .normalize("NFKC");
  return /<\s*\/?\s*(?:\|+\s*DSML\b|(?:tool_calls?|function_calls?|invoke|parameter)(?:[\s>]|$))/i.test(normalized);
}

const MAX_ROUNDS = 6;
const MAX_CALLS = 12;

async function runModel({ turns, key, endpoint, request, cancel, functions, invoke, prompt }) {
  const failure = (status, error) => ({ status, data: { ok: false, error } });
  const messages = [{ role: "system", content: prompt },
    ...turns.map(({ role, content }) => ({ role, content:
      role === "assistant" && hasToolMarkup(content) ? "上一轮未取得有效回答。" : content }))];
  let used = 0;
  let repaired = false;
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    cancel.throwIfAborted();
    const final = round === MAX_ROUNDS || used >= MAX_CALLS;
    if (final) messages.push({ role: "user", content: "查询预算已用完。仅根据现有结果回答，指出未核实之处。" });
    const response = await request(endpoint, {
      method: "POST", signal: cancel,
      headers: { "content-type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model: "deepseek-flash", thinking: { type: "disabled" },
        stream: false, max_tokens: 4096, messages,
        ...(final ? {} : { tools: functions, tool_choice: "auto" }) })
    });
    if (!response.ok) return failure(502, "model unavailable");
    const message = (await response.json()).choices?.[0]?.message;
    const calls = message?.tool_calls;
    if (!calls?.length) {
      const content = typeof message?.content === "string" ? message.content.trim() : "";
      if (hasToolMarkup(content)) {
        if (repaired || final) return failure(502, "invalid tool response");
        repaired = true;
        messages[0].content += "\n上次响应格式错误。请重新处理原问题。需要查询时通过结构化 tool_calls 发起请求，已有充分证据时仅输出最终答案 JSON。";
        continue;
      }
      if (!content) return failure(502, "empty reply");
      return { status: 200, content };
    }
    if (final || !Array.isArray(calls) || calls.length > MAX_CALLS ||
        calls.some(c => !c?.id || c.type !== "function" || !c.function)) return failure(502, "invalid calls");
    messages.push({ role: "assistant", content: hasToolMarkup(message.content) ? null : message.content || null, tool_calls: calls });
    for (const call of calls) {
      cancel.throwIfAborted();
      const { name, arguments: args } = call.function;
      const result = used++ >= MAX_CALLS ? { error: "已达到调用上限" } : await invoke(name, args);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return failure(502, "missing answer");
}

module.exports = { runModel, hasToolMarkup };
