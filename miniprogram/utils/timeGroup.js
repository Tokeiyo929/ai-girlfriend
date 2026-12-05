// 聊天时间条（微信同款规则，纯函数 Node 可测）：
// 相邻消息间隔 > 5 分钟插居中时间条；今天只显时分、昨天带「昨天」、今年带月日、往年带年份。
function two(n) {
  return (n < 10 ? "0" : "") + n;
}

function toDate(x) {
  return x instanceof Date ? x : new Date(x);
}

function sameDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function label(ts, now) {
  const d = new Date(ts);
  const nowD = toDate(now);
  const hm = two(d.getHours()) + ":" + two(d.getMinutes());
  if (sameDay(d, nowD)) return hm;
  const yesterday = new Date(nowD.getTime() - 24 * 3600 * 1000);
  if (sameDay(d, yesterday)) return "昨天 " + hm;
  const y = d.getFullYear() === nowD.getFullYear() ? "" : d.getFullYear() + "年";
  return y + (d.getMonth() + 1) + "月" + d.getDate() + "日 " + hm;
}

// 日期分组（v1.200.0，搜索页「日期」分类用）：dayKey 给本地自然日的稳定分组键，
// dayLabel 与聊天页时间条同措辞——今天/昨天/今年 M月D日/跨年带年份。
function dayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}

function dayLabel(ts, now) {
  const d = new Date(ts);
  const nowD = toDate(now);
  if (sameDay(d, nowD)) return "今天";
  const yesterday = new Date(nowD.getTime() - 24 * 3600 * 1000);
  if (sameDay(d, yesterday)) return "昨天";
  const y = d.getFullYear() === nowD.getFullYear() ? "" : d.getFullYear() + "年";
  return y + (d.getMonth() + 1) + "月" + d.getDate() + "日";
}

// 她的时间感知（mem0「时间感知」的落地）：每轮请求注入当前时间，她才能自然地说早安/晚安/深夜关心
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

function nowBlock(date) {
  const d = toDate(date || new Date());
  return (
    "\n\n【当前时间】" +
    d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日 " +
    two(d.getHours()) + ":" + two(d.getMinutes()) +
    " 周" + WEEK[d.getDay()]
  );
}

// 隔时先开口的判定（纯函数 Node 可测）：距最后一条消息超过 gapMs（默认 4 小时）才让她主动开口
function shouldGreet(lastTs, nowTs, gapMs) {
  if (!lastTs) return null;
  const gap = (nowTs || Date.now()) - lastTs;
  if (gap < (gapMs || 4 * 3600 * 1000)) return null;
  return { hours: Math.floor(gap / 3600000) };
}

// 分条回复（v1.405.0）：长 AI 纯文本按句拆 2–3 条连续气泡（微信里她「连着发几条」的观感）。
// 只切渲染层：账本仍是整条（搜索/引用/统计/备份零感知），切片是浅拷贝 content=片段。
var REPLY_WHOLE_KEYS = [
  "imgPath", "videoPath", "song", "red", "pay", "contact", "location",
  "quote", "quoteImg", "think", "variants", "recalled", "imgFail", "voicePath", "imageMime" // quoteImg（v1.652.0）：她侧图对称回应带图引用，分条会把引用图块切碎
];

function splitReplyParts(m) {
  if (!m || m.role !== "ai" || !m.content) return null;
  // 带卡/带态的消息整条渲染（红包/歌卡/图片/思考中/变体库……切开就烂）
  for (let i = 0; i < REPLY_WHOLE_KEYS.length; i += 1) if (m[REPLY_WHOLE_KEYS[i]]) return null;
  if (m.type) return null; // dice/rps 表情面单列
  const text = m.content;
  if (text.length < 48) return null; // 短消息本来就是一条
  // markdown 结构（代码块/表格/标题/列表）切开会碎，整条保留
  if (text.indexOf("```") >= 0) return null;
  if (/(^|\n)#{1,4} /.test(text) || /(^|\n)[-*>] /.test(text)) return null;
  if (text.indexOf("|") >= 0 && text.indexOf("---") >= 0) return null;
  // 按句收集：句末标点（含连标）后紧随的收尾引号/括号归前句
  const sents = (text.match(/[^。！？!?~…\n]+[。！？!?~…]*[」』"）]*/g) || []).filter(function (s) { return s.length > 0; });
  if (sents.length < 2) return null;
  // 贪心打包：攒满 22 字封口；最多 3 条，剩余并入最后一条
  const chunks = [];
  let cur = "";
  for (let i = 0; i < sents.length; i += 1) {
    cur += sents[i];
    if (cur.length >= 22 && chunks.length < 2) { chunks.push(cur); cur = ""; }
  }
  if (cur) chunks.push(cur);
  // 尾条太短（<8 字）并回前一条（「好。」孤条不好看）
  if (chunks.length >= 2 && chunks[chunks.length - 1].length < 8) {
    const tail = chunks.pop();
    chunks[chunks.length - 1] += tail;
  }
  if (chunks.length < 2) return null;
  return chunks;
}

// 裸链接识别（v1.657.0，微信聊天文字里 URL 自动变蓝可点 同构）：文本按 URL 切段，
// 命中段标 link 供页面渲染 .txt-link 蓝字可点（tap 复制，个人小程序不能开外链 web-view，
// 同 v1.416.0 链接卡豁免口径）。零命中返回 null——纯文本不生成 segs，渲染走原插值零开销。
// 尾部标点剥离（微信同构：句号/逗号紧跟链接时留在链接外）；剥离不足 4 字符的「链接」
// （裸 www 之类）不算链接，回归普通文本。
// 半角 ? 是 URL query 起始（?b=1），不能当句末标点切——中文问句用全角 ？ 已在排除列
// 大小写不敏感（v1.658.0，微信/iOS 数据探测器同构）：WWW./HTTP:// 大写也成链，
// 复制粘贴来的大写协议头（HTTPS://…）不再保持黑字；排除列与标点剥离不受 i 位影响
const URL_RE = /(?:https?:\/\/|www\.)[^\s，。！？!~…、；;'"」』）)】\]<>]+/gi;
function linkSegs(text) {
  if (!text || text.length < 4) return null;
  if (!/www\.|https?:\/\//i.test(text)) return null; // 快门卫：无链接特征零开销返回
  const segs = [];
  let last = 0, m, hit = false;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text)) !== null) {
    let raw = m[0].replace(/[.,;:!?…]+$/, "");
    if (raw.length < 4) raw = m[0]; // 剥离后不成形（裸 www）不剥
    hit = true;
    if (m.index > last) segs.push({ t: text.slice(last, m.index), idx: segs.length });
    segs.push({ t: raw, link: true, idx: segs.length });
    last = m.index + raw.length; // 被剥离的标点落回后续普通文本
  }
  if (!hit) return null;
  if (last < text.length) segs.push({ t: text.slice(last), idx: segs.length });
  return segs;
}

// 首个裸链接（v1.662.0，搜索页「链接」tab 文字消息入列用）：linkSegs 的单命中版——
// 直接吃 linkSegs 输出取首个 link 段，尾部标点剥离与 <4 字守卫零复制同口径，
// 避免搜索侧自抄一份正则后两侧对同一句话一个认链一个不认。零命中返回 null
function firstLink(text) {
  const segs = linkSegs(text);
  if (!segs) return null;
  const s = segs.find((x) => x.link);
  return s ? s.t : null;
}

// 返回 {renderList, indexById}：
// renderList 元素 = {kind:"time", label, key} | {kind:"msg", msg, key} | {kind:"pat", msg, key}
// indexById: msg.id → renderList 下标（定位要刷新的气泡）
// opts.typingId：流式中的那条不切（content 未定，finish 落定重装时才切）
function buildChatView(messages, nowTs, gapMs, opts) {
  const now = new Date(nowTs || Date.now());
  const gap = gapMs || 5 * 60 * 1000;
  const renderList = [];
  const indexById = {};
  let lastTs = 0;
  let first = true;
  for (const m of messages || []) {
    const ts = m.ts || 0;
    if (first) {
      // 首条消息前永远有时间条（微信样式）；旧记录无 ts 显「更早」
      renderList.push({ kind: "time", label: ts ? label(ts, now) : "更早", key: "t0" });
      if (ts) lastTs = ts;
      first = false;
    } else if (ts && (!lastTs || ts - lastTs > gap)) {
      renderList.push({ kind: "time", label: label(ts, now), key: "t" + renderList.length });
      lastTs = ts;
    }
    const key = m.id || "k" + renderList.length;
    indexById[m.id] = renderList.length;
    // 系统事件行（v1.8.1 起，撤回/通话记录/未接来电等灰字）：灰色居中小字，content 即显示文本（页面已拼好）
    if (m.role === "pat") {
      renderList.push({ kind: "pat", msg: m, key });
    } else {
      const typing = (opts && opts.typingId) === m.id;
      const parts = typing ? null : splitReplyParts(m);
      if (parts) {
        for (let i = 0; i < parts.length; i += 1) {
          if (i === 0) indexById[m.id] = renderList.length; // 指第一条，刷新流式标记落点
          renderList.push({
            kind: "msg",
            msg: Object.assign({}, m, { content: parts[i], segs: linkSegs(parts[i]) }),
            key: key + "#" + i,
            groupTail: i === parts.length - 1 // 组尾条带头像+完整间距，中间条收紧
          });
        }
      } else if (typing) {
        renderList.push({ kind: "msg", msg: m, key }); // 流式中 content 未定不切 segs，finish 重装时才挂
      } else {
        // 零链接文本原样引用账本对象（不浅拷贝，渲染零回归面）；有链接才包一层挂 segs
        const segs = linkSegs(m.content);
        if (segs) renderList.push({ kind: "msg", msg: Object.assign({}, m, { segs }), key });
        else renderList.push({ kind: "msg", msg: m, key });
      }
    }
  }
  return { renderList, indexById };
}

module.exports = { buildChatView, label, dayKey, dayLabel, nowBlock, shouldGreet, splitReplyParts, linkSegs, firstLink };
