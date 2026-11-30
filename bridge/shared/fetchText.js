// 文章正文提取（v1.431.0 数据库文本资料口径）：bridge /fetch 的纯函数部分，Node 与
// Worker 两条运行时共用——抓回来的 HTML 拆成可读纯文本，只做确定性的结构剥离，
// 不做任何理解/改写（铁律：零虚构，AI 拿到什么讲什么）。
"use strict";

// 服务端正文上限（字符）：注入端自己还会截 1600，这里 cap 防大页面撑爆传输
const MAX_TEXT = 4000;

// 基本实体解码（正文里最常见的几枚，够读）
function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x?[0-9a-fA-F]+;/g, " ");
}

// HTML → 纯文本：head/script/style/noscript/template/svg 整块剥掉，块级标签换行，
// 其余标签丢弃，实体解码，空白折叠。返回截到 MAX_TEXT 的字符串。
function htmlToText(html) {
  let s = String(html || "");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<(head|script|style|noscript|template|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  // 块级/换行类标签落换行，让段落结构保留
  s = s.replace(/<\/(p|div|section|article|h[1-6]|li|tr|blockquote|pre)>/gi, "\n");
  s = s.replace(/<(br|hr)\s*\/?>/gi, "\n");
  // 剩余标签全部丢弃
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  // 空白折叠 + 去空行
  s = s
    .split("\n")
    .map((l) => l.replace(/[ \t\u3000]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return s.slice(0, MAX_TEXT);
}

// SSRF 门：只放行公网 http(s)——私网/环回/链路本地段一律拒绝（/fetch 是代理口，
// 不能被当成内网探测器）。返回 null=通过，否则是拒绝原因文案。
function guardUrl(raw) {
  let u = null;
  try {
    u = new URL(String(raw || ""));
  } catch (e) {
    return "bad url";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "only http(s)";
  const h = (u.hostname || "").toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return "private host";
  // IPv4 私段/环回/链路本地；IPv6 环回/私段粗筛
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
      return "private host";
    }
  }
  if (h === "::1" || h === "[::1]" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return "private host";
  return null;
}

module.exports = { htmlToText, guardUrl, MAX_TEXT };
