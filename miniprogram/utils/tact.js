"use strict";

// 她的分寸感（v1.27.0，Mirrai 情绪引擎精神 + 规则式硬门控）：
// 他刚说完难过的事，她不该还按部就班地玩梗、分享热搜——安慰的时刻收起玩笑，
// 先接住情绪。调研结论（源码级）：MaiBot/ST/GA/mem0/Letta/ai-town 对「用户负面
// 情绪→抑制玩笑/主动分享」零实现（grep 难过/sad/comfort 全无）；唯一完整实现是
// Mirrai——shared/emotion-triggers.ts 的 melancholy 触发词（难过|伤心|哭|委屈|
// 不开心）、shared/act-profile.ts 按情绪分桶的 speech-act 分布（低落桶里 tease/
// share 天然少）、server/chat/proactive.ts 读用户近期 mood 注入「让这一点影响
// 你的语气……别主动给建议，除非对方开口问」——但它是数据驱动 + prompt 软注入，
// 没有确定性硬门控（真人日志里难过时也开玩笑，bot 照样开）。我们取其三层结构
// （触发词→窗口判定→软提示），再加一层硬规则：低落窗口内玩笑类主动行为确定性
// 关闭，软提示管语气、硬门控管行为。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算（情绪窗口跟着对话走）。

// 低落触发词（Mirrai melancholy 本地化 + 高频负面口语；「烦/累」单独出现太宽，
// 只收「烦死/累死」这类加强式）
const DOWN_WORDS = ["难过", "伤心", "哭", "委屈", "不开心", "难受", "低落", "崩溃", "emo", "烦死", "累死", "压力大", "压力好大", "撑不住", "失眠", "想哭", "裂开"];

// 「哭」的假阳性排除：笑哭/哭笑是笑不是哭（Mirrai 词表没管，我们补上）
const CRY_FALSE_POS = ["笑哭", "哭笑", "笑死我了哭"];

const WINDOW_MSGS = 3;           // 看最近 3 条他的消息
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内（难过影响几个小时的语气，不是几天）

// 单条文本里命中低落词 → 返回命中的词；没有 → ""
function downHit(text) {
  const s = String(text || "");
  if (!s) return "";
  const cryBlocked = CRY_FALSE_POS.some((w) => s.indexOf(w) >= 0);
  for (let i = 0; i < DOWN_WORDS.length; i++) {
    const w = DOWN_WORDS[i];
    if (s.indexOf(w) < 0) continue;
    if (w === "哭" && cryBlocked) continue;
    return w;
  }
  return "";
}

// 低落窗口：最近 3 条他的消息（12h 内）任一命中 → 返回命中的词；否则 ""。
// 只看 user 消息（她自己的语气不算他的状态），没有时间戳的老消息按不过窗处理。
function downWindow(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let hit = "";
  for (let i = 0; i < recent.length; i++) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    const w = downHit(m.content);
    if (w) hit = w; // 取窗口里最晚命中的词
  }
  return hit;
}

// 软提示（Mirrai proactive 注入文案精神）：告诉模型他状态不好、这轮怎么说话；
// 引用他真说过的词做锚（不是编造），「别主动给建议，除非他开口问」逐句对齐 Mirrai。
function note(history, now) {
  const w = downWindow(history, now);
  if (!w) return "";
  return (
    "\n\n【他的状态】他最近情绪不高（刚说了「" + w + "」这样的话）。这轮把语气放轻，" +
    "先接住他的情绪——陪着、附和、心疼都可以，别开玩笑、别讲道理；他主动聊起别的再跟着换。" +
    "别主动给建议，除非他开口问。"
  );
}

module.exports = {
  DOWN_WORDS: DOWN_WORDS,
  CRY_FALSE_POS: CRY_FALSE_POS,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  downHit: downHit,
  downWindow: downWindow,
  note: note
};
