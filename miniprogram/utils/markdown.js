"use strict";

const highlight = require("./highlight");

// 消息 markdown 渲染（v1.236.0，SillyTavern/ChatGPT-Web 同构）：AI 回复常带 **粗体**、
// `行内码`、``` 代码围栏、标题、列表、引用——微信气泡纯文本插值原样裸露符号，本模块把
// markdown 源解析成 rich-text nodes 富文本块。只吃 AI 高频输出子集（粗体/斜体/行内码/
// 删除线/链接/代码块/1-3 级标题/有序无序列表/引用），表格与图片不认按普通段落原样显示。
//
// 安全铁律：不产出任何 html 字符串——节点文本一律 { type: "text", text }（rich-text 对
// text 节点自动转义），标签只允许 span/a 且 class 全白名单，她的话零注入面。
// 纯函数文件：无状态、无副作用，页面侧用 content 做 src 指纹缓存（content 变了才重算）。

// 内联扫描：行内码最先配对（码内不再解析任何符号），粗体先于斜体（** 与 * 最左优先），
// 删除线、链接、反斜杠转义（\* \~ \` \\ 还原字面量）随后。链接 href 自 v1.661.0 认 www.
// 形态（此前只吃 http(s)://，[文字](www.x.io) 整段回退裸文本露方括号、内层还被 autolink
// 吃成带尾括号的畸形链）；i 位随行（大写 WWW. 同认，重建处 flags 必须继承——v1.658.0 教训）
const INLINE_RE = /(`+)([\s\S]*?)\1|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|\*([^*\n]+?)\*|\[([^\]\n]+)\]\(((?:https?:\/\/|www\.)[^\s)]+)\)|(\\[*~`\\])/gi;

// 裸链接自动链接化（v1.242.0，GFM autolink / 微信聊天同构）：plain 文本段里没被
// [文字](url) 包裹的 http(s) URL 自动转 a 节点——AI 回复里链接最常见的形态就是裸 URL。
// 字符白名单按 RFC3986 保留字符（天然不吃中文标点），尾部 ASCII 句读标点剪除
// （"看 https://x.io. 好" 的尾点属于句子），右括号只在 ( 未配平时剪——"（https://a.io）"）
// www. 同入域（v1.659.0，微信同构补全：收到的消息里 www. 开头同样成链，v1.242 只吃
// http(s):// 的口径收窄；her 纯文本消息 v1.657 起 chat 侧 segs 已同款覆盖）；www. 形态
// href 按 GFM autolink 同款补 https:// 前缀，链接文本保留 www. 原样。大小写不敏感
// （v1.658.0，微信/iOS 数据探测器同构）：HTTPS:// 大写协议头也成链，i 位只放行协议头，
// 白名单字符类本身大小写通吃不受影响
const AUTO_URL_RE = /(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

function trimUrlTail(url) {
  let u = url;
  while (u.length && ".,;:!?'\"".indexOf(u.charAt(u.length - 1)) >= 0) u = u.slice(0, -1);
  while (u.charAt(u.length - 1) === ")" && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
  return u;
}

function linkNodes(text) {
  const re = new RegExp(AUTO_URL_RE.source, AUTO_URL_RE.flags); // 重建吃全部 flags（i 位跟 AUTO_URL_RE 走，v1.658.0）
  const nodes = [];
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const url = trimUrlTail(m[0]);
    let href = url;
    if (/^www\./i.test(url)) {
      if (url.length < 5) continue; // 剥后不成形（裸 www.）不算链接，同 chat 侧 segs <4 回退口径
      href = "https://" + url; // GFM autolink 同款补协议头，链接文本保留 www. 原样
    } else if (!url || url.length <= 8) {
      continue; // 协议头剪没了/过短不成链接
    }
    const start = m.index;
    const end = start + url.length;
    if (start > last) nodes.push({ type: "text", text: text.slice(last, start) });
    nodes.push({ name: "a", attrs: { class: "md-a", href }, children: [{ type: "text", text: url }] });
    re.lastIndex = end;
    last = end;
  }
  if (last < text.length) nodes.push({ type: "text", text: text.slice(last) });
  return nodes;
}

// 把一段内联文本解析成 rich-text nodes 数组（供嵌套：粗体内可再含斜体/行内码）。
// 每次调用 new 局部正则实例——模块级带 g 的正则共享 lastIndex，递归时内层会把
// 外层正在推进的 lastIndex 踩回去，导致同一个粗体对被无限重扫（实测 4GB 堆炸穿）
function inlineNodes(text) {
  const re = new RegExp(INLINE_RE.source, INLINE_RE.flags); // flags 跟 INLINE_RE 走（i 位，v1.658.0 AUTO_URL_RE 同款教训：硬编码 "g" 丢 i）
  const nodes = [];
  let plain = "";
  let last = 0;
  let m;
  const flush = () => {
    if (plain) {
      // 裸链接自动链接化（v1.242.0）：显式 [文字](url) 已被 INLINE_RE 吃走，plain 段再扫裸 URL
      const linked = linkNodes(plain);
      for (const n of linked) nodes.push(n);
      plain = "";
    }
  };
  while ((m = re.exec(text))) {
    plain += text.slice(last, m.index);
    last = re.lastIndex;
    if (m[2] !== undefined) {
      flush();
      nodes.push({ name: "span", attrs: { class: "md-c" }, children: [{ type: "text", text: m[2] }] });
    } else if (m[3] !== undefined) {
      flush();
      nodes.push({ name: "span", attrs: { class: "md-b" }, children: inlineNodes(m[3]) });
    } else if (m[4] !== undefined) {
      flush();
      nodes.push({ name: "span", attrs: { class: "md-s" }, children: [{ type: "text", text: m[4] }] });
    } else if (m[5] !== undefined) {
      flush();
      nodes.push({ name: "span", attrs: { class: "md-i" }, children: [{ type: "text", text: m[5] }] });
    } else if (m[7] !== undefined) {
      flush();
      // www. href 同 v1.659.0 裸链接口径补 https://（CommonMark 会当相对路径渲染成死链，
      // GitHub 对 www. 自动补协议的惯例同款）；链接文本 [文字] 与大小写原样保留
      const href = /^www\./i.test(m[7]) ? "https://" + m[7] : m[7];
      nodes.push({ name: "a", attrs: { class: "md-a", href }, children: [{ type: "text", text: m[6] }] });
    } else if (m[8] !== undefined) {
      plain += m[8][1]; // 转义还原：\* → * 等
    }
  }
  plain += text.slice(last);
  flush();
  return nodes;
}

// 表格（v1.237.0，GFM 管道表格子集）：header 行 + 分隔行成表，冒号定列对齐。
// 分隔行必须含 |——裸 --- 仍按段落（AI 常用 --- 做分隔线，不能吞成单列表格）；
// 单元格内 \| 转义不认按普通切分，与表格图片不认同一子集哲学
const DELIM_CELL_RE = /^\s*:?-{1,}:?\s*$/;

function isDelimRow(s) {
  if (s.indexOf("|") < 0) return false;
  const t = s.trim();
  const inner = t.startsWith("|") ? t.slice(1) : t;
  const body = inner.endsWith("|") ? inner.slice(0, -1) : inner;
  const parts = body.split("|");
  return parts.length > 0 && parts.every((c) => DELIM_CELL_RE.test(c));
}

function alignOf(c) {
  const l = c.trim().charAt(0) === ":";
  const r = c.trim().slice(-1) === ":" && c.trim().length > 1;
  return l && r ? "center" : r ? "right" : l ? "left" : "";
}

function cellsOf(s) {
  s = s.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|");
}

// 块级解析：逐行扫描，空行只分段不产块；``` 围栏（语言标签取首个词）未闭合吃尾即停——
// 流式半截渲染安全，闭合后自然修正。每行一个段落块（聊天气泡风格，段内换行自然成块）
function parse(src) {
  const lines = String(src || "").split("\n");
  const blocks = [];
  let k = 0;
  let i = 0;
  const push = (b) => {
    b.k = k;
    k += 1;
    blocks.push(b);
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```(\S*)\s*$/);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1; // 跳过闭合围栏；无闭合时已到尾
      const codeText = body.join("\n");
      // 语法高亮分段（v1.435.0，ChatGPT-Web 同构）：渲染层逐行嵌套 text 上色，text 原文留复制
      push({ type: "code", lang: fence[1] || "", text: codeText, tokens: highlight.lines(codeText, fence[1]) });
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      // 标题 4-6 级（v1.245.0，GFM 同构补全）：AI 偶用 #### 以下层级，聊天气泡只有三档
      // 视觉，4-6 级钳到 h3 同档渲染（解析层钳位，wxml/样式零改）
      push({ type: "h", level: Math.min(h[1].length, 3), nodes: inlineNodes(h[2]) });
      i += 1;
      continue;
    }
    // 分隔线（v1.240.0，GFM 同构）：独立一行 3+ 个 -/*/_（允许单空格分隔如 - - -）渲染成
    // 细线块——AI 常用它分段，之前按段落显示字面量。整行闭合正则：***bold*** 仍走内联粗体；
    // 必须排在 ul 判断前（- - - 否则被列表吃掉）；表格分隔行带竖线先被 table 分支吃，围栏内更早被吃
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      push({ type: "hr" });
      i += 1;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*[-*+]\s+/, "");
        // 任务列表（v1.240.0，GFM 同构）：- [ ] 待办 / - [x] 已办 剥前缀挂 done，
        // 普通项 done=null（wxml 据此选圆点还是任务框）；流式半截 "- [ " 不命中按普通项
        const tm = raw.match(/^\[( |x|X)\]\s+(.*)$/);
        const it = { done: tm ? tm[1] !== " " : null, nodes: inlineNodes(tm ? tm[2] : raw), k: items.length, children: [] };
        // 嵌套列表（v1.243.0，GFM 同构）：缩进的列表行挂到上一个父项 children——
        // 聊天气泡固定一层子级（更深的行归并进同一 children，视觉平级仍强于层级丢失）；
        // 缩进宽度 2/4 空格都识别，\s* 前缀长度 >0 即子级（\s+ 顶格行 match 为 null 会炸）
        if (lines[i].match(/^\s*/)[0].length > 0 && items.length) {
          const p = items[items.length - 1];
          it.k = p.children.length;
          p.children.push(it);
        } else items.push(it);
        i += 1;
      }
      push({ type: "ul", items });
      continue;
    }
    if (/^\s*\d+[.、)]\s+/.test(line)) {
      // 有序列表起始编号（v1.244.0，GFM start 同构）：首项字面数字就是起点——
      // AI 续写编号列表从断点开始（"3. 4. 5."），按位置重编号成 1. 2. 3. 是错的
      const start = parseInt((line.match(/^\s*(\d+)[.、)]\s+/) || [0, "1"])[1], 10);
      const items = [];
      while (i < lines.length && /^\s*\d+[.、)]\s+/.test(lines[i])) {
        const it = { nodes: inlineNodes(lines[i].replace(/^\s*\d+[.、)]\s+/, "")), k: items.length, children: [] };
        // 嵌套列表（v1.243.0）：有序列表与无序同构，缩进子项挂父项 children（k 取子级序）
        if (lines[i].match(/^\s*/)[0].length > 0 && items.length) {
          const p = items[items.length - 1];
          it.k = p.children.length;
          p.children.push(it);
        } else items.push(it);
        i += 1;
      }
      push({ type: "ol", items, start });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        items.push({ nodes: inlineNodes(lines[i].replace(/^\s*>\s?/, "")), k: items.length });
        i += 1;
      }
      push({ type: "quote", items });
      continue;
    }
    if (line.indexOf("|") >= 0 && i + 1 < lines.length && isDelimRow(lines[i + 1])) {
      const aligns = cellsOf(lines[i + 1]).map(alignOf);
      const header = cellsOf(line).map((c, k) => ({ n: inlineNodes(c.trim()), k }));
      const rows = [];
      i += 2; // 跳过 header 与分隔行
      while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) {
        const cells = cellsOf(lines[i]).map((c, k) => ({ n: inlineNodes(c.trim()), k }));
        while (cells.length < header.length) cells.push({ n: [], k: cells.length }); // 短行补空格对齐表头
        rows.push({ cells, k: rows.length });
        i += 1;
      }
      push({ type: "table", aligns, header, rows });
      continue;
    }
    push({ type: "p", nodes: inlineNodes(line) });
    i += 1;
  }
  return { blocks };
}

module.exports = { parse, inlineNodes };
