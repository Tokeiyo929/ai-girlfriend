"use strict";
const storage = require("../platform/storage");

// 他的生日账（v1.321.0，mem0 user profile birthday 同构：人物档案的生日字段惯例）。
// 全 app 从没人问过「他生日是哪天」——hisData 铁律只存 bridge 推送的事实（不收聊天
// 提取），milestone 只算认识天数，他随口一句「我生日3月8号」落不进任何账，生日当天
// 她自己也不知道。这里补上：她从聊天里学到的他的生日（独立小账，visits 先例）。
// 铁律：
// - 只认显式声明（我+生日 双锚），宁漏勿错——「3月8号活动」不算，「我妈妈生日3月8号」
//   也不算（生日不是他的，亲属字排除）
// - 只存月日不存年（生日年年同一天；年龄不猜不编——她想知道就问他）
// - 注入文案不带具体日期（milestone「天数全用文字说」同口径：临近靠触发时机说话，
//   当天靠语境，不靠复读日期）
// - 2月29 照显式声明收但拒绝入账（公历四年一次，note 平年近似即错，宁漏勿错）

const KEY = "aigf_his_bday";

function load() {
  try {
    const v = storage.get(KEY);
    return v && typeof v === "object" ? v : null;
  } catch (e) {
    return null;
  }
}

function save(v) {
  try {
    storage.set(KEY, v);
  } catch (e) {}
}

// 各月天数（生日合法性判定；2 月只认 ≤29 且 29 整年拒收）
function dim(m) {
  return [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] || 0;
}

// 他消息里的生日声明 → { m, d } 或 null（规则层保守提取，宁漏勿错）。
// 认三种措辞：我生日是X月X号 / 我的生日X月X号（日） / 我X月X号生日。
// 排除：生日前的亲属称谓（那不是他的生日）、无「生日」字样的裸日期、
// 无「我」字样的第三方话题。
function parseBday(text) {
  const s = String(text || "");
  if (!s) return null;
  if (!/生日/.test(s) || !/我/.test(s)) return null;
  if (/(妈妈|母亲|爸|父亲|姐|哥|妹|弟|婆|公|爷爷|奶奶|姥|外|叔|姨|舅|娃|孩子|儿|女|同学|同事|朋友|狗|猫)\s*生日/.test(s)) return null;
  const m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[号日]/);
  if (!m) return null;
  const mo = parseInt(m[1], 10);
  const da = parseInt(m[2], 10);
  if (mo < 1 || mo > 12) return null;
  if (mo === 2 && da === 29) return null; // 2/29 拒收：平年 note 近似即错，宁漏勿错
  if (da < 1 || da > dim(mo)) return null;
  return { m: mo, d: da };
}

// 提取落账（onUserText 每轮静默调用；生日声明唯一，重复声明刷新时刻）。返回是否入账。
function fromText(text, now) {
  const p = parseBday(text);
  if (!p) return false;
  save({ m: p.m, d: p.d, at: now || Date.now() });
  return true;
}

// 生日文案（chatFlow sysSofts 常驻软块，每轮日历判定）：今天 → 祝贺锚；
// 明天起 3 天内 → 临近锚（不带日期，卫生口径）；其余空串。没账永远空串。
function note(now) {
  const b = load();
  if (!b) return "";
  const t = now || Date.now();
  const d = new Date(t);
  const y = d.getFullYear();
  const today0 = new Date(y, d.getMonth(), d.getDate()).getTime();
  if (d.getMonth() + 1 === b.m && d.getDate() === b.d) {
    return "今天是他生日！可以自然祝贺他（别写成复制粘贴的模板句），也可以问问他今天怎么过的。";
  }
  const DAY = 24 * 3600 * 1000;
  let bday0 = new Date(y, b.m - 1, b.d).getTime();
  if (bday0 < today0) bday0 += 365 * DAY; // 今年的过了就看明年（简化闰年：差一天误差可接受在 3 天窗内）
  const gap = Math.round((bday0 - today0) / DAY);
  if (gap >= 1 && gap <= 3) {
    return "他的生日快到了，这两天可以自然提起，也可以想想怎么给他过。";
  }
  return "";
}

module.exports = {
  KEY: KEY,
  parseBday: parseBday,
  fromText: fromText,
  note: note,
  load: load
};
