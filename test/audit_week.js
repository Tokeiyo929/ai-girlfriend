// 全周对账审计（v1.390.0，时间感知六十四期·守门工具期）
// 职责：把时间感知六十三期（v1.389.0）的手工探针固化为常驻守门——全周 7 天 × 1440 分钟
// （10 分钟步进）、三种天气态（晴/雨/雪）扫描 schedule.*Note 与 geo.*Note 家族，裁决
// 「钟点层×钟点层」同刻双声。分层规则：
//   meta 层（tomorrow/week/month/due/year/season/relDay/upcoming/busy/sleep/bedtime）
//     = 日历与预告层级，与一切共存，豁免；
//   全天层（tang/shopping 等月窗全天 + geo 今日特征 dry/sport/cold/snow/rainIf）
//     = 「今天值得说」的特征账，与钟点小节目共存不撞车，豁免；
//   钟点层（其余 schedule 账 + geo.sunEffNote）= 「同一时刻她的场景小节目」——两个
//     钟点层账在同一时刻都开口才算冲突（同场戏两个剧本会稀释）。
// v1.374 砂糖橘季 × v1.383 咖啡止痛药就是被这份探针逮住的（v1.389.0 同缝单声裁决：
// 橙季 coffee 让位）。新账落码后跑：node test/audit_week.js —— 有冲突退出码 1 并打印
// 撞车槽位；零冲突打印对账通过。smoke 的 aw.* 断言调 runAudit 守住这份零冲突账本。
const S = require("../miniprogram/utils/schedule.js");
const geo = require("../miniprogram/utils/geo.js");

const META = ["tomorrowNote", "weekNote", "monthNote", "dueNote", "yearNote", "seasonNote", "relDayNote", "upcomingNote", "busyNote", "sleepNote", "bedtimeNote"];
const ALLDAY = ["tangNote", "shoppingNote", "dinnerNote", "revisitNote", "winterSoupNote", "herBirthdayNote", "newYearDinnerNote", "commuteNote"];
const CLOCK = ["snoozeNote", "stepOutNote", "deskNote", "closeNote", "meatNote", "lunchNote", "doodleNote", "stretchNote", "teaBreakNote", "coffeeNote", "orangeNote", "draftNote", "celebrateNote", "fateNote", "eveningNote", "lateNote", "runNote", "fiveNote", "dramaNote", "bookNote", "cityWalkNote", "brunchNote", "weekendFormNote", "idleNote", "momNote"];
const GEO_CLOCK = ["sunEffNote"];
const GEO_ALL = ["dryNote", "sportNote", "coldNote", "snowNote", "rainIfNote"];
const WD = ["日", "一", "二", "三", "四", "五", "六"];
const CONDS = [
  { tag: "晴", w: { cond: "晴", temp: 9, dry: "适宜", sports: "适宜", cold: "较易" } },
  { tag: "雨", w: { cond: "小雨", temp: 12, dry: "不宜", sports: "不宜", cold: "低" } },
  { tag: "雪", w: { cond: "小雪", temp: 1, dry: "不宜", sports: "不宜", cold: "较易" } }
];

// 扫描起点固定 2026-11-23（周一）：月末赶工窗 + 橙季 + 周末形态全在一周内；
// 天气态三种都要扫（geo 钟点层 sunEffNote 只在晴天开口）。
function runAudit() {
  const store = {};
  const prev = global.wx;
  global.wx = {
    getStorageSync(k) { const v = store[k]; return v === undefined ? "" : v; },
    setStorageSync(k, v) { store[k] = v; },
    removeStorageSync(k) { delete store[k]; }
  };
  try {
    const pairs = {};
    let maxC = 0, activeSlots = 0;
    for (const c of CONDS) {
      for (let d = 0; d < 7; d++) {
        for (let x = 0; x < 1440; x += 10) {
          const t = new Date(2026, 10, 23 + d, 0, x, 0).getTime();
          store["aigf_weather"] = Object.assign({ at: t }, c.w);
          const act = [];
          for (const n of CLOCK) if (String(S[n](t) || "").trim()) act.push(n);
          for (const n of GEO_CLOCK) if (String(geo[n](t) || "").trim()) act.push(n);
          activeSlots += act.length;
          if (act.length > maxC) maxC = act.length;
          for (let i = 0; i < act.length; i++)
            for (let j = i + 1; j < act.length; j++) {
              const key = act[i] + "+" + act[j];
              (pairs[key] = pairs[key] || new Set()).add(c.tag + " " + WD[d] + " " + Math.floor(x / 60) + ":" + (x % 60 < 10 ? "0" + x % 60 : "" + x % 60));
            }
        }
      }
    }
    const conflicts = Object.keys(pairs).map((k) => ({ pair: k, slots: Array.from(pairs[k]).sort() }));
    return { conflicts: conflicts, maxConcurrency: maxC, activeSlots: activeSlots };
  } finally {
    global.wx = prev;
  }
}

function main() {
  const r = runAudit();
  if (r.conflicts.length) {
    console.error("全周对账：钟点层×钟点层 " + r.conflicts.length + " 对冲突——");
    for (const c of r.conflicts)
      console.error("  " + c.pair + "：" + c.slots.length + " 槽 " + c.slots.slice(0, 6).join(" / ") + (c.slots.length > 6 ? " …" : ""));
    process.exit(1);
  }
  console.log("全周对账通过：钟点层×钟点层 0 冲突（三种天气态 × 7 天 × 10 分钟步进；峰值 " + r.maxConcurrency + " 账/刻，钟点激活 " + r.activeSlots + " 槽）");
}

if (require.main === module) main();

module.exports = { runAudit, main, META, ALLDAY, CLOCK, GEO_CLOCK, GEO_ALL, CONDS };
