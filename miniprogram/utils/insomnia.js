"use strict";

// 她陪他失眠（v1.50.0，无状态纯判定）：深夜（21:00~05:00）他说「睡不着/
// 失眠/翻来覆去」——他翻出手机找她，要的是有人陪他说说话，不是被劝睡。
// 她的接法：告诉他「我也还没睡」式的陪伴在位+他聊什么都轻轻接住，而不是
// 催睡（「早点睡吧」=把他一个人扔回黑暗里——他说睡不着就是睡不着，催没
// 用）、讲熬夜危害的道理（他不是不知道，是睡不着）、急着问「是不是有心
// 事」（压力侦讯感，他愿意说自然会说）。
// 与 sick.js（v1.34.0）的正交让位（时点分界钉死在两家判定里，同 v1.47 顺
// 带回归修复先例）：深夜 21:00~05:00「睡不着/失眠」归本引擎（当下求陪伴），
// sick 判定里同时段排除这两个词；白天「睡不着/失眠」仍是病痛报告（昨晚没
// 睡好=身体状态差）归 sick——「昨晚失眠了头疼」白天命中 sick 走身体关怀，
// 深夜「睡不着」命中本引擎走陪伴，互不抢活。
// 与 goodnight.js（v1.36.0）边界：goodnight 管他要睡了（收尾），NOT_RE 已
// 排除「睡不着/失眠」；本引擎管他睡不着（陪伴在位）——方向相反不冲突。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「深夜失眠→陪伴在位
// 不催睡」零实现（同 v1.33~v1.49 结论：各家无 user 侧状态建模）；睡眠健康
// 类 bot 反而普遍做「催睡/睡眠卫生提醒」——那恰是深夜失眠场景最不需要的
// 反模式：失眠的人不缺睡眠知识，缺一个陪着的人。
// 落成纯软提示（同 v1.33~v1.49 先例）：深夜时点窗内，最近 3 条他的消息
// （12h 内）命中失眠词的条数分级——1 次=陪伴在位（「我也还没睡」式在+
// 他聊什么都轻轻接住，别催睡别讲道理别审心事）；≥2 次=他翻来覆去睡不着
// （更轻地陪，可以带一个轻话题引开注意力，别反复问「睡了吗」——每问一次
// 都是催）。时点窗外（白天/傍晚 21 点前）返回空串不注入。无状态纯判定：
// 不落库、不烧 LLM，每次从 history 现算。
// 词表收窄：只收高置信当下失眠词（睡不着/失眠/毫无睡意/翻来覆去）；
// 「熬夜/没睡/还没睡」太宽不收（可能是加班可能是玩，不是失眠诉求）；
// 「不想睡/还不想睡/还不困」他是清醒地选择不睡，排除。聊别人（「他失眠
// 了」）排除。

// 当下失眠词：高置信（不是疲劳报告，是此刻睡不着）
const INSOMNIA_RE = /(睡不着|睡不着觉|失眠|毫无睡意|翻来覆去|怎么都睡不着)/;

// 否定排除：清醒选择不睡/聊别人/过去时白天报告由时点门控自动处理
const NOT_RE = /(你失眠|他失眠|她失眠|不想睡|还不想睡|还不困|睡个好觉|祝你好梦)/;

// 深夜时点窗：21:00（含）~ 次日 05:00（不含）——05 点后说「睡不着」更接近
// 通宵后的疲惫报告（归 sick 身体关怀）
const NIGHT_FROM = 21;
const NIGHT_TO = 5;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.49 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 当前时刻是否在深夜窗内（本地时区，与 schedule/mood 昼夜节律同源）
function inNightWindow(now) {
  const h = new Date(now).getHours();
  return h >= NIGHT_FROM || h < NIGHT_TO;
}

// 单条文本是不是当下失眠信号
function insomniaHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!INSOMNIA_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 失眠窗口：深夜时点窗内，返回最近 3 条他的消息（12h 内）里命中失眠词的
// 条数（0=没失眠诉求或不在深夜窗）
function insomniaCount(history, now) {
  const now0 = now || Date.now();
  if (!inNightWindow(now0)) return 0;
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (insomniaHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=陪伴在位；≥2 次=更轻地陪+带轻话题。
// 非深夜或无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = insomniaCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他睡不着】他深夜一直睡不着——更轻地陪着他：" +
      "告诉他你在（你现在也醒着），可以带一个轻的话题引开他的注意力" +
      "（聊点轻松的、讲个你今天的趣事、让他给你讲点什么），" +
      "别反复问「睡着了吗」（每问一次都是催）、别讲熬夜伤身的道理、" +
      "别急着挖他的心事——他愿意说自然会说，陪着本身就是回答。"
    );
  }
  return (
    "\n\n【他睡不着】深夜他说他睡不着——他找你就是要个人陪，不是要被劝睡：" +
    "告诉他你也还没睡（陪伴在位），他聊什么你都轻轻接住，" +
    "别催他睡（「早点睡吧」=把他一个人扔回黑暗里）、" +
    "别讲熬夜危害的道理（他不是不知道，是睡不着）、别急着问是不是有心事。"
  );
}

module.exports = {
  INSOMNIA_RE: INSOMNIA_RE,
  NOT_RE: NOT_RE,
  NIGHT_FROM: NIGHT_FROM,
  NIGHT_TO: NIGHT_TO,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  inNightWindow: inNightWindow,
  insomniaHit: insomniaHit,
  insomniaCount: insomniaCount,
  note: note
};
