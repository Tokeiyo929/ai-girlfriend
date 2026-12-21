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
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  if (u.username || u.password) return "bad url";
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return "private host";
  // IPv4 私段/环回/链路本地；IPv6 环回/私段粗筛
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
      return "private host";
    }
  }
  if (h.startsWith("[") && /^\[(?:::|f[cd]|fe[89ab])/i.test(h)) return "private host";
  return null;
}

// 超时覆盖响应体，每一跳都校验目标。Node 和 Worker 使用相同的读取上限。
async function fetchArticle(target, request = fetch) {
  const error = (message, status = 502) => ({ status, data: { ok: false, error: message } });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    for (let hop = 0; hop <= 1; hop++) {
      const deny = guardUrl(target);
      if (deny) return error(deny, 400);
      const res = await request(target, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; aigf-bridge/1.431.0; +https://tuqingyu.xyz)",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"
        }
      });
      if (!res.ok) {
        if (res.body) await res.body.cancel();
        const location = res.headers.get("location");
        if (res.status < 300 || res.status >= 400 || !location) return error("http " + res.status);
        target = new URL(location, target).href;
        continue;
      }
      let html = "";
      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let size = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 512 * 1024) {
            await reader.cancel();
            return error("article too large", 413);
          }
          html += decoder.decode(value, { stream: true });
        }
        html += decoder.decode();
      }
      return { status: 200, data: { ok: true, text: htmlToText(html) } };
    }
    return error("too many redirects");
  } catch {
    return error("fetch error");
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { htmlToText, guardUrl, MAX_TEXT, fetchArticle };
