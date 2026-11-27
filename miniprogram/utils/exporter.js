// 聊天记录导出（参照 chatgpt-web 的 Markdown 导出模式）：纯函数，Node 可测。
function two(n) {
  return (n < 10 ? "0" : "") + n;
}

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
}

function buildChatMarkdown(list, nowTs, meName) {
  const lines = ["# 和小雅的聊天记录", "", "导出时间：" + fmtTime(nowTs), ""];
  for (const m of list || []) {
    const who = m.role === "user" ? (meName || "我") : "小雅";
    const t = m.ts ? " (" + fmtTime(m.ts) + ")" : "";
    lines.push("**" + who + "**" + t);
    lines.push(m.imgPath ? (m.content || "[照片]") + "（附照片）" : m.content);
    if (m.quote) lines.push("> 回应 " + m.quote); // 引用块（v1.186.0）随导出保留
    lines.push("");
  }
  return lines.join("\n");
}

module.exports = { buildChatMarkdown, fmtTime };
