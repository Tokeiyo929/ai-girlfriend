"use strict";

// 她陪他失眠。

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
  INSOMNIA_RE,
  NOT_RE,
  NIGHT_FROM,
  NIGHT_TO,
  WINDOW_MSGS,
  WINDOW_MS,
  inNightWindow,
  insomniaHit,
  insomniaCount,
  note
};
