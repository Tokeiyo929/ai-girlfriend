"use strict";

// 她的聊天意愿（v1.28.0，MaiBot willingness 精神 + 无状态纯判定）：
// 他连着回「哦/嗯/随便」这类敷衍短句时，她不该还热情地追问、开新话题、翻梗——
// 察觉他兴致不高就收着点，给空间。调研结论（源码级，MaiBot 0.8.0-alpha
// src/chat/normal_chat/willing/）：经典配方=每聊天流一个意愿累加器（每秒 ×0.9 衰减、
// 兴趣度>0.4 才加分、回复概率 = min(max(w-0.5,0.01)×2,1)、每次回复前消耗 -1.8）——
// 意愿不过 0.5 基本沉默；MXP 配方按人独立并加疲劳惩罚；现行 v1.x 把沉默升级为
// planner 显式动作（「决定沉默、等待、不回复……选择 wait」）。但它是「是否回复」的
// 概率层，1v1 小程序里他发消息她总得回；我们搬其累加器结构做内容层：无状态从
// history 现算「他的敷衍连击」，连击越高意愿越低，落在软提示（分级收着点）+
// 硬门控（敷衍时玩梗类主动行为确定性关闭，硬找梗=不识趣）。
// 与 tact.js 互补：tact 管「他难过」（情绪低落收玩笑），will 管「他兴致低」（敷衍
// 收热情）——一个接住情绪，一个给足空间，锚点与窗口判定各自独立。

// 敷衍短句（完全命中才算；「好呀」「好的~」这类带热情后缀的不算敷衍）
const DRY_WORDS = ["哦", "嗯", "嗯嗯", "哦哦", "噢", "噢噢", "嗯呢", "嗯呐", "好", "好哦", "好吧", "行", "行吧",
  "哦嗯", "嗯哦", "呃", "额", "诶", "呵", "呵呵", "哈哈", "哈哈哈", "随便", "都行", "无所谓", "都好", "看吧",
  "……", "。。。", "...", "。。", "。。。。。", "6", "666", "66", "嗯嗯嗯", "哦哦哦"];

// DRY_WORDS 上限：超过这个长度的回复不算敷衍（哪怕全是「哦」也有信息量时除外——
// 「哈哈哈哈哈哈哈哈」仍是敷衍）。超过上限的内容必然带信息，直接放行。
const DRY_MAX_LEN = 8;

const WINDOW_MS = 12 * 3600 * 1000; // 敷衍窗口跟 tact 同步：12 小时内的对话才算当前对话

// 单条文本是不是敷衍回应：完全命中词表（或纯省略号串）即敷衍；
// 带「？」的提问不算敷衍（他在主动问，哪怕很短）；太长的回复不算。
function dryHit(text) {
  const s = String(text || "").trim();
  if (!s) return false;
  if (s.indexOf("？") >= 0 || s.indexOf("?") >= 0) return false;
  if (s.length > DRY_MAX_LEN) return false;
  if (DRY_WORDS.indexOf(s) >= 0) return true;
  // 纯省略号/句点串（没进词表的变体）也算敷衍
  if (/^[。\.…\s]+$/.test(s)) return true;
  return false;
}

// 他的敷衍连击：从最近一条他的消息往前数，连续敷衍的条数；遇非敷衍停止。
// 只看 user 消息（她的话不算他的状态），失败消息不算，超窗口（12h）的老消息不算
// ——连击只由「当前对话里他最近的回应」构成。返回连击数（0=没在敷衍）。
function coldStreak(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  let streak = 0;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) break;
    if (!dryHit(m.content)) break;
    streak += 1;
  }
  return streak;
}

// 软提示（分级；MaiBot 意愿低→沉默的 1v1 内容层翻译）：
// 1~2 击=收着点（别追问别开新话题）；≥3 击=给空间（回简短自然，他想忙就让他忙）。
// 无击=空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const streak = coldStreak(history, now);
  if (!streak) return "";
  if (streak >= 3) {
    return (
      "\n\n【他的兴致】他连着几条都回得很短，可能心不在焉、在忙，或者这会儿不想多聊。" +
      "这轮回得简短自然就好，别硬找话题、别追问、别翻旧梗；他明显想忙别的就大方让他去，" +
      "说一句温和的收尾，别粘着也别委屈。等他哪天有兴致了自然会热络回来。"
    );
  }
  return (
    "\n\n【他的兴致】他刚回得很简短，这会儿兴致可能不高。这轮自然接一句就好，" +
    "别追问「怎么啦/在忙吗」，也别开新话题硬聊；如果他在忙，一句轻轻的关心就够了。"
  );
}

module.exports = {
  DRY_WORDS: DRY_WORDS,
  DRY_MAX_LEN: DRY_MAX_LEN,
  WINDOW_MS: WINDOW_MS,
  dryHit: dryHit,
  coldStreak: coldStreak,
  note: note
};
