"use strict";

// 代码语法高亮（v1.435.0，ChatGPT-Web/SillyTavern highlight.js 同构，轻量自绘）：AI 代码块
// 此前整块纯文本裸显，只认语法不认结构。单遍字符扫描成逐行分段 [[{t,c}...]]，微信侧嵌套
// <text> 行内上色（rich-text 白名单面更大，text 嵌套零注入面）。类名五类：kw 关键字 /
// str 字符串 / num 数字 / com 注释 / prop JSON键。语言认不全走通用档（字符串/数字/注释），
// 覆盖 bash/java/c 等一切。纯函数文件：无状态、无副作用，Node 可测。

function normalizeLang(lang) {
  const l = String(lang || "").toLowerCase();
  if (["js", "javascript", "ts", "typescript", "jsx", "tsx", "node"].indexOf(l) >= 0) return "js";
  if (["py", "python"].indexOf(l) >= 0) return "py";
  if (l === "json") return "json";
  if (["sh", "bash", "shell", "zsh"].indexOf(l) >= 0) return "sh";
  return "generic";
}

const KW = {
  js: [
    "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "switch", "case",
    "break", "continue", "default", "class", "new", "this", "import", "export", "from", "as", "async",
    "await", "try", "catch", "finally", "throw", "typeof", "instanceof", "extends", "super", "static",
    "of", "in", "yield", "void", "delete", "true", "false", "null", "undefined", "NaN"
  ],
  py: [
    "def", "return", "if", "elif", "else", "for", "while", "class", "import", "from", "as", "with",
    "try", "except", "finally", "raise", "lambda", "None", "True", "False", "and", "or", "not", "in",
    "is", "pass", "break", "continue", "yield", "global", "nonlocal", "assert", "del", "async", "await", "self"
  ],
  sh: [
    "if", "then", "else", "elif", "fi", "for", "while", "do", "done", "case", "esac", "function",
    "return", "exit", "echo", "export", "local", "set", "cd", "rm", "npm", "git", "sudo", "true", "false"
  ],
  generic: ["true", "false", "null", "void", "public", "private", "static", "class", "return", "if", "else", "for", "while"]
};

// 关键词集合转 O(1) 查表（js/py/sh/generic 各一份，json 复用 generic 的 true/false/null）
const KW_SET = {};
Object.keys(KW).forEach((k) => {
  const s = {};
  KW[k].forEach((w) => { s[w] = true; });
  KW_SET[k] = s;
});

// 是否标识符字符（字母/数字/_/$）
function isWordChar(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

// 注释/字符串起始规则按语言分派：json/sh 不认 //，py/sh 不认 /* */
function lineCommentStart(mode) {
  if (mode === "py" || mode === "sh") return "#";
  if (mode === "json") return null;
  return "//";
}
function allowsBlockComment(mode) {
  return mode !== "py" && mode !== "sh" && mode !== "json";
}
// sh 的字符串不认 \ 转义（shell 语义），其余转义不跨段
function allowsEscape(mode) {
  return mode !== "sh";
}

// 主扫描：整段文本 → 逐行分段数组。状态跨行（块注释/模板串/未闭合串），流式半行输入安全。
function lines(text, lang) {
  const mode = normalizeLang(lang);
  const src = String(text || "");
  const out = [];
  let cur = []; // 当前行分段
  let buf = ""; // 普通段缓冲
  let state = "n"; // n 正常 | s 字符串 | b 块注释 | l 行注释
  let quote = "";
  let i = 0;
  const flush = (cls) => {
    if (buf) { cur.push({ t: buf, c: cls || "" }); buf = ""; }
  };
  const newline = () => {
    // 行尾按当前态上色：块注释/行注释都灰，字符串态跨行绿
    flush(state === "n" ? "" : state === "l" || state === "b" ? "com" : "str");
    out.push(cur);
    cur = [];
  };
  const kwSet = mode === "json" ? KW_SET.generic : KW_SET[mode];

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === "n") {
      // 注释/字符串起点最左优先
      if (mode === "json" && ch === '"') {
        flush("");
        state = "s"; quote = ch; buf += ch; i += 1; continue;
      }
      if (ch === "\n") { newline(); i += 1; continue; }
      const lc = lineCommentStart(mode);
      if (lc && ch === lc[0] && (lc.length === 1 || next === lc[1])) {
        flush(""); state = "l"; buf += lc; i += lc.length; continue;
      }
      if (allowsBlockComment(mode) && ch === "/" && next === "*") {
        flush(""); state = "b"; buf += "/*"; i += 2; continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        flush(""); state = "s"; quote = ch; buf += ch; i += 1; continue;
      }
      if (/[0-9]/.test(ch) && !isWordChar(src[i - 1] || " ")) {
        // 数字段（含小数/十六进制/科学计数），前一位不是标识符字符（避免吃掉 x2 变量尾）
        let j = i;
        while (j < src.length && /[0-9a-fA-FxXoObB._]/.test(src[j]) && !(src[j] === "." && !/[0-9]/.test(src[j + 1] || ""))) j += 1;
        flush("");
        cur.push({ t: src.slice(i, j), c: "num" });
        i = j; continue;
      }
      if (isWordChar(ch)) {
        let j = i;
        while (j < src.length && isWordChar(src[j])) j += 1;
        const word = src.slice(i, j);
        flush("");
        cur.push({ t: word, c: kwSet[word] ? "kw" : "" });
        i = j; continue;
      }
      buf += ch; i += 1; continue;
    }
    if (state === "s") {
      if (ch === "\\") {
        // 转义字符原样吞两个（不解析语义），sh 不认转义
        buf += ch + (next || "");
        i += next ? 2 : 1;
        continue;
      }
      if (ch === quote) {
        // json 键检测：字符串闭引号后跳过空白，下一位是 : 则是键
        let k = i + 1;
        while (k < src.length && (src[k] === " " || src[k] === "\t")) k += 1;
        const isKey = mode === "json" && src[k] === ":";
        buf += ch;
        flush(isKey ? "prop" : "str");
        state = "n"; i += 1; continue;
      }
      if (ch === "\n") { buf += ch; newline(); i += 1; continue; }
      buf += ch; i += 1; continue;
    }
    if (state === "b") {
      if (ch === "*" && next === "/") { buf += "*/"; flush("com"); state = "n"; i += 2; continue; }
      if (ch === "\n") { newline(); i += 1; continue; }
      buf += ch; i += 1; continue;
    }
    // state === "l"
    if (ch === "\n") { flush("com"); state = "n"; newline(); i += 1; continue; }
    buf += ch; i += 1;
  }
  // 收尾：尾部未闭合串/注释也按当前态上色（流式半行不闪错色）
  flush(state === "n" ? "" : state === "l" ? "com" : state === "b" ? "com" : "str");
  out.push(cur);
  return out;
}

module.exports = { normalizeLang, lines };
