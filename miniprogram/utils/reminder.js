"use strict";
const storage = require("../platform/storage");

// 微信「长按消息→提醒」（v1.415.0，微信 v8.0.24 长按消息→提醒 同构）：会话里可以给某条
// 消息设一个提醒（1小时后/今晚21:00/明早9:00/明天此刻），到点系统弹「服务通知」。
// 我的侧手动菜单操作（chat 页长按→提醒→选时间）；到点聊天页出一条灰字提醒行
// 「⏰ 提醒：短预览」，点击跳回那条消息（onPinJump 同款路径），多条提醒并存、到一条消一条。
//
// 豁免说明写死在源码：①个人小程序拿不到系统级通知（wx 无「服务通知」订阅消息的本地
// 定时触发，服务端推送需企业主体+真机订阅），同构收窄为到点在聊天页前台出灰字行+
// 振动+toast；页面不在前台时靠 onShow 补扫（离开期间到点的，回来一并出）。②提醒是我
// 窗口的私人动作，她看不见我的提醒行——同 herpin 的物理一致口径，她的侧不渲染任何
// UI 也不注入文案（不像置顶她会自然说出来，提醒只是我自己的备忘）。③清空聊天记录
// 后提醒账保留（微信清空记录后服务通知照样弹，通知里还有预览文案）；点行跳转锚不到
// 原消息就静默 no-op。④灰字行是消费态呈现（同 v1.410 转写灰字先例）：只内存不落库，
// 页面重进即消——系统通知弹过一次即消，微信同款。纯函数 Node 可测。

const KEY = "aigf_reminders";
const MAX_REMS = 20; // 提醒账上限（FIFO 淘汰最老，防无限膨胀；同 herpin 墓碑账纪律）

// 到点判定的最小步长：预设里最短「1小时后」的一半——已过点的直接出
const DUE_MS = 0;

// 预设时间（微信长按→提醒 同款四项）：1小时后 / 今晚 21:00（未过才出）/
// 明早 9:00 / 明天此刻。返回 [{label, at}]，at 全部晚于 now。
function presetsOf(now) {
  const d = new Date(now);
  const y = d.getFullYear();
  const mo = d.getMonth();
  const da = d.getDate();
  const out = [{ label: "1小时后", at: now + 3600000 }];
  const tonight = new Date(y, mo, da, 21, 0, 0, 0).getTime();
  if (tonight > now) out.push({ label: "今晚 21:00", at: tonight });
  const tmrw9 = new Date(y, mo, da + 1, 9, 0, 0, 0).getTime();
  if (tmrw9 > now) out.push({ label: "明早 9:00", at: tmrw9 });
  out.push({ label: "明天此刻", at: now + 86400000 });
  return out;
}

// 加一条提醒（纯函数，不改入参）：rec {msgTs, preview, at} 生成 id；守卫三项
// （消息 ts/到点时刻/预览），不合法返回 changed:false 不落账。超上限 FIFO 淘汰最老。
function add(list, rec, now) {
  const arr = Array.isArray(list) ? list.filter((r) => r && typeof r === "object") : [];
  const t = typeof now === "number" && now > 0 ? now : Date.now();
  if (!rec || typeof rec !== "object") return { list: arr, rec: null, changed: false };
  const msgTs = typeof rec.msgTs === "number" && rec.msgTs > 0 ? rec.msgTs : 0;
  const at = typeof rec.at === "number" && rec.at > t ? rec.at : 0;
  const preview = typeof rec.preview === "string" ? rec.preview.trim() : "";
  if (!msgTs || !at || !preview) return { list: arr, rec: null, changed: false };
  const item = { id: "r" + t, msgTs: msgTs, preview: preview, at: at };
  arr.push(item);
  while (arr.length > MAX_REMS) arr.shift(); // FIFO 淘汰最老
  return { list: arr, rec: item, changed: true };
}

// 到点扫描（纯函数，不改入参）：at<=now 的全部出（按 at 升序，先到先出），其余留账。
function due(list, now) {
  const arr = Array.isArray(list) ? list.filter((r) => r && typeof r === "object" && r.at > 0) : [];
  const fired = [];
  const keep = [];
  for (let i = 0; i < arr.length; i += 1) {
    if (arr[i].at - now <= DUE_MS) fired.push(arr[i]);
    else keep.push(arr[i]);
  }
  fired.sort((a, b) => a.at - b.at);
  return { fired: fired, keep: keep };
}

// ---- wx 编排层（chat 页用，Node 测试走纯函数）----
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
    storage.set(KEY, Array.isArray(list) ? list : []);
  } catch (e) {}
}

module.exports = {
  KEY: KEY,
  MAX_REMS: MAX_REMS,
  presetsOf: presetsOf,
  add: add,
  due: due,
  load: load,
  save: save
};
