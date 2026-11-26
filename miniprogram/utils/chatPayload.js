// 构建发给 LLM 的消息数组（纯函数，Node 可测）。
// 带图消息 → OpenAI vision content 数组：只带最近 photoQuota 张（从最新往旧数），
// 超额/读取失败降级文本占位；所有消息严格按时间顺序输出。
// 系统事件行（role:"pat" 拍一拍等）不进 LLM 消息数组——空 assistant 消息会被
// API 拒，其反应走 sysExtra 注入（v1.8.1）。
async function buildApiMessages(recent, readBase64, photoQuota) {
  let quota = typeof photoQuota === "number" ? photoQuota : 3;
  // 倒序标记配额内的照片索引（最新的图优先带图）
  const withPhoto = new Set();
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i].imgPath && recent[i].role === "user" && quota > 0) {
      withPhoto.add(i);
      quota -= 1;
    }
  }
  // 正序构建，天然保持时间顺序
  const out = [];
  const fills = [];
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (m.role !== "user" && m.role !== "ai") continue;
    if (withPhoto.has(i)) {
      const holder = { role: "user", content: "" };
      out.push(holder);
      fills.push(
        Promise.resolve()
          .then(() => (readBase64 ? readBase64(m.imgPath) : ""))
          .catch(() => "")
          .then((b64) => {
            holder.content = b64
              ? [
                  { type: "text", text: m.content || "（发了一张照片给你看）" },
                  { type: "image_url", image_url: { url: "data:image/jpeg;base64," + b64 } }
                ]
              : (m.content || "（发了一张照片，但没加载出来）");
          })
      );
    } else {
      // 贴表情（v1.225.0，微信贴表情同构）：气泡角回执表情拼进上下文让她「看得见」——
      // 他贴在自己的消息上=附带情绪，贴在她的回复上=对她那句话的回应，两侧文案区分
      let text = m.imgPath ? (m.content || "[照片]") : m.content;
      // 心意红包（v1.232.0）：她领取后把领取态拼进上下文——下一轮她「知道」红包收了；
      // 发出当轮 state 还是 sent 不注入（[红包] 文字本身已触发回应）
      if (m.red && m.red.state === "got") {
        text = text + "〔她已领取了这个红包〕";
      }
      if (m.reaction) {
        text = m.role === "user"
          ? text + "〔他在这条消息上贴了个表情 " + m.reaction + "〕"
          : text + "〔他在你这条回复上贴了个表情 " + m.reaction + "〕";
      }
      out.push({
        role: m.role === "user" ? "user" : "assistant",
        content: text
      });
    }
  }
  await Promise.all(fills);
  return out;
}

module.exports = { buildApiMessages };
