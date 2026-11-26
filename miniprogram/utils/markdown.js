"use strict";

// 消息 markdown 渲染（v1.236.0，SillyTavern/ChatGPT-Web 同构）：AI 回复常带 **粗体**、
// `行内码`、``` 代码围栏、标题、列表、引用——微信气泡纯文本插值原样裸露符号，本模块把
// markdown 源解析成 rich-text nodes 富文本块。只吃 AI 高频输出子集（粗体/斜体/行内码/
// 删除线/链接/代码块/1-3 级标题/有序无序列表/引用），表格与图片不认按普通段落原样显示。
//
// 安全铁律：不产出任何 html 字符串——节点文本一律 { type: "text", text }（rich-text 对
// text 节点自动转义），标签只允许 span/a 且 class 全白名单，她的话零注入面。
// 纯函数文件：无状态、无副作用，页面侧用 content 做 src 指纹缓存（content 变了才重算）。

// 内联扫描：行内码最先配对（码内不再解析任何符号），粗体先于斜体（** 与 * 最左优先），
// 删除线、链接、反斜杠转义（\* \~ \` \\ 还原字面量）随后
const INLINE_RE = /(`+)([\s\S]*?)\1|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|\*([^*\n]+?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(\\[*~`\\])/g;

// 把一段内联文本解析成 rich-text nodes 数组（供嵌套：粗体内可再含斜体/行内码）。
// 每次调用 new 局部正则实例——模块级带 g 的正则共享 lastIndex，递归时内层会把
// 外层正在推进的 lastIndex 踩回去，导致同一个粗体对被无限重扫（实测 4GB 堆炸穿）
function inlineNodes(text) {
  const re = new RegExp(INLINE_RE.source, "g");
  const nodes = [];
  let plain = "";
  let last = 0;
  let m;
  const flush = () => {
    if (plain) {
      nodes.push({ type: "text", text: plain });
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
      nodes.push({ name: "a", attrs: { class: "md-a", href: m[7] }, children: [{ type: "text", text: m[6] }] });
    } else if (m[8] !== undefined) {
      plain += m[8][1]; // 转义还原：\* → * 等
    }
  }
  plain += text.slice(last);
  flush();
  return nodes;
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
      push({ type: "code", lang: fence[1] || "", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      push({ type: "h", level: h[1].length, nodes: inlineNodes(h[2]) });
      i += 1;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push({ nodes: inlineNodes(lines[i].replace(/^\s*[-*+]\s+/, "")), k: items.length });
        i += 1;
      }
      push({ type: "ul", items });
      continue;
    }
    if (/^\s*\d+[.、)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.、)]\s+/.test(lines[i])) {
        items.push({ nodes: inlineNodes(lines[i].replace(/^\s*\d+[.、)]\s+/, "")), k: items.length });
        i += 1;
      }
      push({ type: "ol", items });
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
    push({ type: "p", nodes: inlineNodes(line) });
    i += 1;
  }
  return { blocks };
}

module.exports = { parse, inlineNodes };
