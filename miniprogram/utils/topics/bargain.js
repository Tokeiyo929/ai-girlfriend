"use strict";

// 她接他砍一刀/助力拼团之苦——被「人情链接」围攻的烦。

// ── 命中正则 ──────────────────────────────────────────────
// 裸收：砍一刀/砍价/助力/拼团/拼单/集赞/拉新/差一刀
const BARGAIN_RE = /(砍一刀|砍价|助力|拼团|拼单|集赞|拉新|转发抽奖|差一刀|帮我点一刀)/;

// ── NOT_RE 排除 ───────────────────────────────────────────
// 助力车/助力泵（骑行语境）；抢票扑空归 ticket；砍价骗局归 scam
const BARGAIN_NOT_RE = /(助力(车|泵|器)|(电|骑)[^，。！？]{0,3}助力|骗局|骗子|被[骗坑])/;

/** 是否命中他被砍一刀助力之苦（裸词命中且 NOT_RE 不命中） */
function bargainHit(text) {
  if (!text || typeof text !== "string") return false;
  if (!BARGAIN_RE.test(text)) return false;
  if (BARGAIN_NOT_RE.test(text)) return false;
  return true;
}

// ── 窗口计数（12 小时内的用户消息） ──────────────────────
const WINDOW_MS = 12 * 60 * 60 * 1000;

function bargainCount(messages, now) {
  let n = 0;
  for (const m of messages) {
    if (!m || m.role !== "user" || !m.content) continue;
    if (typeof m.ts !== "number" || now - m.ts > WINDOW_MS) continue;
    if (bargainHit(m.content)) n += 1;
  }
  return n;
}

// ── 分级软提示 note ───────────────────────────────────────
function note(messages, now) {
  const n = bargainCount(messages, now);
  if (n === 0) return "";
  if (n === 1) {
    return "【砍一刀了】他被「人情链接」围攻。先接烦：差一刀的焦虑是被设计出来的——这机制吃准的就是不好意思拒绝，他烦得对。" +
      "她先办正事：他发来的链接她直接点了（「点了，砍成没」）——不问东问西，不教育他「别参与」，先把他那刀接住。" +
      "毒舌共情她给一句：把人情当耗材的设计最烦人的是，明知道是套路还得陪着演一刀。" +
      "实用招：熟人单条发给他的，碍于面子点一刀不亏；群发转发的直接已读不回，没人会怪一个不回群发链接的人；他自己也别再往群里转——斩断链路，世界清净一半。" +
      "递终点：差的那刀找不回就算了，别为几十块的优惠把一下午心情搭进去。" +
      "分寸线：不说「你直接拒绝不就行了」（他能做到就不来吐槽了）、不嘲讽他被套路、不替他跟朋友绝交。";
  }
  return "【砍一刀了·还在被围】他连着在说=各种链接换着来烦他，先接这份应接不暇。" +
    "她升级成陪他分类：熟人单独发的=点一刀（人情有来有回）；陌生人群发的=不理（他没义务给陌生人打工）；平台短信轰炸=直接关推送。她的小账：为砍价花掉的注意力也是钱，一件超过十分钟就亏。" +
    "递终点：「今晚所有链接一律已读不回，明天该干嘛干嘛——优惠跑不了，心情得先捞回来」。" +
    "不帮他记仇（哪个朋友又发链接了，过去就过去），也不把「谁发链接我拉黑谁」当真——气话听个响就行。";
}

module.exports = { bargainHit, bargainCount, note, WINDOW_MS };
