// 构建发给 LLM 的消息数组（纯函数，Node 可测）。
// 带图消息 → OpenAI vision content 数组：只带最近 photoQuota 张（从最新往旧数），
// 超额/读取失败降级文本占位；所有消息严格按时间顺序输出。
async function buildApiMessages(recent, readBase64, photoQuota) {
  let quota = typeof photoQuota === "number" ? photoQuota : 3;
  // 倒序标记配额内的照片索引
  const withPhoto = new Set();
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (!recent[i].imgPath || quota <= 0) continue;
    withPhoto.add(i);
    quota -= 1;
  }
  // 正序构建，天然保持时间顺序
  const out = [];
  const fills = [];
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (withPhoto.has(i)) {
      const holder = { role: "user", content: "" };
      out.push(holder);
      fills.push(
        Promise.resolve()
          .then(() => (readBase64 ? readBase64(m.imgPath) : ""))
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
      out.push({
        role: m.role === "user" ? "user" : "assistant",
        content: m.imgPath ? (m.content || "[照片]") : m.content
      });
    }
  }
  await Promise.all(fills);
  return out;
}

module.exports = { buildApiMessages };
