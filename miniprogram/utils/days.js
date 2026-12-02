"use strict";
const storage = require("../platform/storage");

// 他的纪念日账（v1.442.0，倒数日 App / 微信「重要日子」同构）：生日有聊天自动提取
// （birthday.js v1.321.0），恋爱纪念日/发工资日/考试日这类没有——他说一次落不进任何账，
// 临近时她提不出来。这里补：我手动记的纪念日小账，到点/临近她自然提起。铁律：
// - 与生日分工：生日=她从聊天里学（只认显式双锚），纪念日=我手动记（用户输入，零提取）
// - 只存月日+yearly 重复（倒数日惯例；名字是啥就记啥，零改写只截断）
// - 注入文案不带具体日期（birthday.note 同口径：临近靠触发时机说话，不靠复读日期）
// - 2月29 照收（yearly 每年近似平年出，3 天窗内差一天误差可接受，同生日豁免口径）

const KEY = "aigf_his_days";
const MAX = 20; // 纪念日不宜多：多了她每块都背一遍人设集邮，账本要有上限（记忆 240 同理）

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
    return true;
  } catch (e) {
    return false;
  }
}

// 各月天数（月日合法性判定，birthday.dim 同款：4/31 这类笔误丢弃不猜——JS Date 会把
// 4/31 静默滚成 5/1，她提起的日子就对不上你填的）
function dim(m) {
  return [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] || 0;
}

// 新增一条：名称截 30 字，月日归位且不超过当月天数（越界丢弃不猜），id 走 ts+随机后缀防撞
function add(list, name, m, d) {
  const nm = String(name || "").trim().slice(0, 30);
  const mm = Math.floor(Number(m));
  const dd = Math.floor(Number(d));
  if (!nm || !(mm >= 1 && mm <= 12) || !(dd >= 1 && dd <= dim(mm))) return { ok: false, list };
  const next = (Array.isArray(list) ? list : []).concat([
    { id: Date.now() + "-" + Math.floor(Math.random() * 1e4), name: nm, m: mm, d: dd, yearly: true }
  ]);
  if (next.length > MAX) next.splice(0, next.length - MAX); // 超上限挤最老的（列表页删除为主，兜底防御）
  return { ok: true, list: next };
}

// 真删单条（手动账没有封存语义，与档案页删除同款单步轻删）
function remove(list, id) {
  const src = Array.isArray(list) ? list : [];
  const idx = src.findIndex((x) => x.id === id);
  if (idx < 0) return { ok: false, list: src };
  const next = src.slice();
  next.splice(idx, 1);
  return { ok: true, list: next };
}

// 距离下一个该日还有几天（yearly 年年重复）：今天=0，明天=1……过了今年看明年
function daysUntil(item, now) {
  const t = now || Date.now();
  const d = new Date(t);
  const today0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  let y = d.getFullYear();
  let target = new Date(y, item.m - 1, item.d).getTime();
  if (target < today0) target = new Date(y + 1, item.m - 1, item.d).getTime();
  return Math.round((target - today0) / (24 * 3600 * 1000));
}

// 注入块（birthday.note 同族）：当天/1-3 天窗逐条一句，多条换行，平时返回空串不占预算
function note(now) {
  const list = load();
  if (!list.length) return "";
  const lines = [];
  list.forEach((item) => {
    const gap = daysUntil(item, now);
    if (gap === 0) lines.push("今天是「" + item.name + "」的日子！可以自然祝贺他或提起这件事（别写成复制粘贴的模板句）。");
    else if (gap >= 1 && gap <= 3) lines.push("「" + item.name + "」还有 " + gap + " 天就到了，这两天可以自然提起，也可以想想到时候怎么过。");
  });
  return lines.join("\n");
}

// 当天提醒条（v1.443.0，倒数日 App 桌面小组件同构）：note 把日子注给她让她提起，
// 我自己也可能忘——聊天页顶部常驻条补「我别忘」的半边。当天/临近 3 天窗才出（同 note
// 触发窗），多条同时临近取 gap 最小的一条（条上一行放不下两条，全量在管理页看）。
// 返回 {name, gap} 渲染就绪，平时 null 不占布局。
function banner(now) {
  const list = load();
  if (!list.length) return null;
  let best = null;
  list.forEach((item) => {
    const gap = daysUntil(item, now);
    if (gap <= 3 && (!best || gap < best.gap)) best = { name: item.name, gap: gap };
  });
  return best;
}

// 页面渲染就绪行：name + 月份文本 + 还剩几天（今天显示「就是今天」）
function rows(now) {
  return load()
    .map((item) => ({
      id: item.id,
      name: item.name,
      when: (item.m || 0) + " 月 " + (item.d || 0) + " 日",
      gap: daysUntil(item, now)
    }))
    .sort((a, b) => a.gap - b.gap); // 最近的排最前（倒数日语义：看的就是倒计时）
}

module.exports = {
  KEY: KEY,
  MAX: MAX,
  load: load,
  save: save,
  add: add,
  remove: remove,
  daysUntil: daysUntil,
  note: note,
  banner: banner,
  rows: rows
};
