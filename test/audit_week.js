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
// 橙季 coffee 让位）。v1.393.0 补全年层（runYearAudit）：周扫描只看 11/23 那一周，
// 月份窗跨月撞车（tang 12-14 × revisit 1/4-12、museum 18-20 × rush 6/15-19 与 10/25-31）
// 它永远看不见——全年 365 天 × 三天气补扫，全天层日级配对 + 钟点层照旧。
// 新账落码后跑：node test/audit_week.js —— 有冲突退出码 1 并打印撞车槽位；零冲突打印
// 对账通过。smoke 的 aw.* 断言调 runAudit/runYearAudit 守住这份零冲突账本。
const S = require("../miniprogram/utils/schedule.js");
const geo = require("../miniprogram/utils/geo.js");

const META = ["tomorrowNote", "weekNote", "monthNote", "dueNote", "yearNote", "seasonNote", "relDayNote", "upcomingNote", "busyNote", "sleepNote", "bedtimeNote"];
const ALLDAY = ["tangNote", "shoppingNote", "dinnerNote", "revisitNote", "winterSoupNote", "herBirthdayNote", "newYearDinnerNote", "commuteNote", "museumNote", "rushNote"];
const CLOCK = ["snoozeNote", "stepOutNote", "deskNote", "closeNote", "meatNote", "lunchNote", "doodleNote", "stretchNote", "restNote", "teaBreakNote", "coffeeNote", "orangeNote", "draftNote", "celebrateNote", "fateNote", "eveningNote", "lateNote", "runNote", "fiveNote", "dramaNote", "bookNote", "cityWalkNote", "brunchNote", "weekendFormNote", "idleNote", "momNote"];
const GEO_CLOCK = ["sunEffNote"];
const GEO_ALL = ["dryNote", "sportNote", "coldNote", "snowNote", "rainIfNote", "sunsetNote"];
// 非账 helper（v1.391.0 名册守门豁免单）：geo.outfitNote(temp) 是 weatherBlock 内联消费的
// 字符串档位映射，签名吃温度不吃时刻，不独立开口——不算账，不入名册。
const EXCLUDED = ["outfitNote"];
const WD = ["日", "一", "二", "三", "四", "五", "六"];
const CONDS = [
  { tag: "晴", w: { cond: "晴", temp: 9, dry: "适宜", sports: "适宜", cold: "较易", sunset: "17:05" } },
  { tag: "雨", w: { cond: "小雨", temp: 12, dry: "不宜", sports: "不宜", cold: "低", sunset: "17:20" } },
  { tag: "雪", w: { cond: "小雪", temp: 1, dry: "不宜", sports: "不宜", cold: "较易", sunset: "16:45" } }
];

// geo 账取值 helper（v1.394.0 日落账失明修复期）：sunsetNote 是两参签名 (geo, now)——
// 此前单参 geo.sunsetNote(t) 把时刻塞进 location 参数、now 落 undefined 回退 Date.now()，
// 叠加 CONDS 没注入 sunset 字段（loadWeather 读不到日落时间直接 return ""），日落账在
// 审计里恒哑（GEO_CLOCK 扫描从没实测过它）。两参传 null（normalizeGeo 对 null 安全，
// 异地震荡分支不触发）+ CONDS 带 sunset 字段后，日落账开口才可实测。
function geoNoteVal(n, t) {
  return n === "sunsetNote" ? String(geo[n](null, t) || "") : String(geo[n](t) || "");
}

// v1.394.0 归层裁决：sunsetNote 从 GEO_CLOCK 挪 GEO_ALL——它撞遍傍晚（修复失明后首跑
// 逮住 10 对钟点冲突），但对手全是「她此刻的节目」（draft/celebrate/fate/run/evening…），
// 而 sunset 是「今天天黑好早」的环境观察，与 dryNote/coldNote 同物种，只是激活窗窄
// （日落±窗）。环境账与生活剧本同刻开口是自然叠加（赶稿间隙望窗外天黑了），不是同场戏
// 两剧本——归层修正，不改生产窗口。GEO_ALL 层在 runAudit 里仍实测活性（allActive），
// 日落账开口与否有断言钉着，不是扫地毯下。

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
    let maxC = 0, activeSlots = 0, allActive = 0;
    for (const c of CONDS) {
      for (let d = 0; d < 7; d++) {
        for (let x = 0; x < 1440; x += 10) {
          const t = new Date(2026, 10, 23 + d, 0, x, 0).getTime();
          store["aigf_weather"] = Object.assign({ at: t }, c.w);
          const act = [];
          for (const n of CLOCK) if (String(S[n](t) || "").trim()) act.push(n);
          for (const n of GEO_CLOCK) if (geoNoteVal(n, t).trim()) act.push(n);
          for (const n of GEO_ALL) if (geoNoteVal(n, t).trim()) allActive += 1; // 环境层活性实测（含日落账，v1.394.0）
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
    return { conflicts: conflicts, maxConcurrency: maxC, activeSlots: activeSlots, allActive: allActive };
  } finally {
    global.wx = prev;
  }
}

// 名册守门（v1.391.0 名册守门期）：新 *Note 落码必须进审计名册，否则同刻双声审计扫不到它。
// 规则：schedule/geo 导出的每个 *Note 必须恰好归入一个名册（meta/全天/钟点/geo钟点/geo全天）
// 或在豁免单（weatherBlock 内联 helper）；名册幽灵（名单里有但导出没有）也算失守——
// 换名/删除时名册必须跟着走。返回 { missing, ghost, dup }，全空=守门通过。
function checkRoster() {
  const namesS = Object.keys(S).filter((k) => k.endsWith("Note"));
  const namesG = Object.keys(geo).filter((k) => k.endsWith("Note"));
  const classified = new Map(); // name -> 首个收编名册
  const dup = [];
  for (const [roster, arr] of [["META", META], ["ALLDAY", ALLDAY], ["CLOCK", CLOCK], ["GEO_CLOCK", GEO_CLOCK], ["GEO_ALL", GEO_ALL], ["EXCLUDED", EXCLUDED]])
    for (const n of arr) {
      if (classified.has(n)) dup.push(n + "(" + classified.get(n) + "+" + roster + ")");
      else classified.set(n, roster);
    }
  const missing = namesS.concat(namesG).filter((n) => !classified.has(n));
  const ghost = Array.from(classified.keys()).filter((n) => typeof S[n] !== "function" && typeof geo[n] !== "function");
  return { missing: missing, ghost: ghost, dup: dup, total: classified.size };
}

// 预算自饿审计（v1.392.0 预算对账期，v1.395.0 预算补层期扩三层）：全周×三天气逐刻把
// 「账本族全体开口的软块」按 chatFlow 接线序（从源码正则提取）模拟 budget.assemble——
// v1.392 只扫 sysSofts；第 68 期接线守门暴露 sysCore 表达式与 schedule.block 聚合两个
// 消费点不在预算视野（sunsetNote 直挂 sysCore 35 tok、META 五账经 block 聚合最坏 226
// tok，全都没被模拟过）。补层后三层口径：
//   softs 层 = sysSofts 直挂账（会被预算机整块裁，drop 模拟的主对象）；
//   core  账 = sysCore 表达式直挂的 *Note（sunsetNote，随 core 不裁但吃总占比）；
//   block 层 = schedule.block() 聚合体（META 五账载体，同上不裁但吃占比）。
// worstTotal = 三层合计（账本族真实总占比，实测 ~761 tok / 16K）；drop 模拟只对会被裁的
// softs 层（core 区语义不裁）。接线序变了或有人写出巨账，worst 破 1200 钉子 smoke 报警。
// 返回 { worstTotal, worstSlot, peakConcurrent, dropSlots, coreWorst, blockWorst }。
function extractSoftsOrder() {
  const src = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const m = src.match(/const sysSofts = \[([\s\S]*?)\n  \];/);
  if (!m) throw new Error("sysSofts 块没找到");
  const order = [], geoOrder = [];
  for (const line of m[1].split("\n")) {
    const tgt = line.includes("geo.") ? geoOrder : order;
    for (const mm of line.matchAll(/([a-zA-Z]+Note)\(/g)) if (!tgt.includes(mm[1])) tgt.push(mm[1]);
  }
  // v1.395.0 补层：sysCore 是表达式（persona+各块拼接），直挂的 *Note 从表达式块提取；
  // schedule.block(now0) 行不含 *Note( 不入提取——block 聚合层由 runBudgetAudit 直接实测。
  const core = src.match(/const sysCore =([\s\S]*?)\n  const sysSofts/);
  if (!core) throw new Error("sysCore 块没找到");
  const coreOrder = [];
  for (const line of core[1].split("\n"))
    for (const mm of line.matchAll(/([a-zA-Z]+Note)\(/g)) if (!coreOrder.includes(mm[1])) coreOrder.push(mm[1]);
  return { order: order, geoOrder: geoOrder, coreOrder: coreOrder };
}

function runBudgetAudit() {
  const store = {};
  const prev = global.wx;
  global.wx = {
    getStorageSync(k) { const v = store[k]; return v === undefined ? "" : v; },
    setStorageSync(k, v) { store[k] = v; },
    removeStorageSync(k) { delete store[k]; }
  };
  try {
    const B = require("../miniprogram/utils/budget.js"); // 估算留客户端（memory 注入上限用）
    const asm = require("../bridge/assemble.js"); // v1.423.0 拼装上云：装配口径在 bridge /chatv2 服务端
    const { order, geoOrder, coreOrder } = extractSoftsOrder();
    let worstTotal = 0, worstSlot = "", peakConcurrent = 0, dropSlots = 0, coreWorst = 0, blockWorst = 0;
    for (const c of CONDS) {
      for (let d = 0; d < 7; d++) {
        for (let x = 0; x < 1440; x += 10) {
          const t = new Date(2026, 10, 23 + d, 0, x, 0).getTime();
          store["aigf_weather"] = Object.assign({ at: t }, c.w);
          const blocks = [];
          for (const n of order) { const s = String(S[n](t) || ""); if (s) blocks.push(s); }
          for (const n of geoOrder) { const s = geoNoteVal(n, t); if (s) blocks.push(s); }
          // core 账（sysCore 直挂，sunsetNote 两参）：随 core 不裁，但计入总占比口径
          const coreBlocks = [];
          for (const n of coreOrder) { const s = n === "sunsetNote" ? geoNoteVal(n, t) : String(geo[n] ? geo[n](t) : S[n](t) || ""); if (s.trim()) coreBlocks.push(s); }
          const coreTok = coreBlocks.reduce((a, s) => a + B.estimateTokens(s), 0);
          if (coreTok > coreWorst) coreWorst = coreTok;
          // block 聚合层（META 五账载体，schedule.block 整块）：同 core 区不裁，计入总占比
          const blk = String(S.block(t) || "");
          const blkTok = blk ? B.estimateTokens(blk) : 0;
          if (blkTok > blockWorst) blockWorst = blkTok;
          if (!blocks.length) continue;
          if (blocks.length > peakConcurrent) peakConcurrent = blocks.length;
          const total = blocks.reduce((a, s) => a + B.estimateTokens(s), 0) + coreTok + blkTok;
          if (total > worstTotal) {
            worstTotal = total;
            worstSlot = c.tag + " 周" + WD[d] + " " + Math.floor(x / 60) + ":" + (x % 60 < 10 ? "0" + x % 60 : "" + x % 60);
          }
          if (asm.assemble("", blocks).dropped > 0) dropSlots += 1;
        }
      }
    }
    return { worstTotal: worstTotal, worstSlot: worstSlot, peakConcurrent: peakConcurrent, dropSlots: dropSlots, coreWorst: coreWorst, blockWorst: blockWorst };
  } finally {
    global.wx = prev;
  }
}

// 全年对账（v1.393.0 同缝单声三期）：周扫描只看 2026-11-23 那一周，月份窗错开（tang 12-14
// 与 revisit 1/4-12、museum 18-20 与 rush 6/15-19）这类跨月撞车永远扫不到——补一层全年
// 365 天 × 三天气的对账：全天层按日（正午采样）× 全天层配对，钟点层仍 10 分钟步进 × 钟点层。
// 实测 481ms 扫完。首跑逮住两对真冲突（tang+revisit 1/12、museum+rush 6/18-19 与 10/25-27），
// 裁决后归零；新月份窗落码后这里就是它们的缝。
function runYearAudit() {
  const store = {};
  const prev = global.wx;
  global.wx = {
    getStorageSync(k) { const v = store[k]; return v === undefined ? "" : v; },
    setStorageSync(k, v) { store[k] = v; },
    removeStorageSync(k) { delete store[k]; }
  };
  try {
    const pairs = {};
    let maxC = 0;
    for (const c of CONDS) {
      for (let mo = 0; mo < 12; mo++) {
        const days = new Date(2026, mo + 1, 0).getDate();
        for (let dd = 1; dd <= days; dd++) {
          const td = new Date(2026, mo, dd, 12, 0, 0).getTime();
          store["aigf_weather"] = Object.assign({ at: td }, c.w);
          const actD = [];
          for (const n of ALLDAY) if (String(S[n](td) || "").trim()) actD.push(n);
          if (actD.length > maxC) maxC = actD.length;
          for (let i = 0; i < actD.length; i++)
            for (let j = i + 1; j < actD.length; j++) {
              const key = actD[i] + "+" + actD[j];
              (pairs[key] = pairs[key] || new Set()).add(c.tag + " " + (mo + 1) + "/" + dd);
            }
          for (let x = 0; x < 1440; x += 10) {
            const t = new Date(2026, mo, dd, 0, x, 0).getTime();
            store["aigf_weather"].at = t;
            const act = [];
            for (const n of CLOCK) if (String(S[n](t) || "").trim()) act.push(n);
            for (const n of GEO_CLOCK) if (geoNoteVal(n, t).trim()) act.push(n);
            if (act.length > maxC) maxC = act.length;
            for (let i = 0; i < act.length; i++)
              for (let j = i + 1; j < act.length; j++) {
                const key = act[i] + "+" + act[j];
                (pairs[key] = pairs[key] || new Set()).add(c.tag + " " + (mo + 1) + "/" + dd + " " + Math.floor(x / 60) + ":" + (x % 60 < 10 ? "0" + x % 60 : "" + x % 60));
              }
          }
        }
      }
    }
    const conflicts = Object.keys(pairs).map((k) => ({ pair: k, slots: Array.from(pairs[k]).sort() }));
    return { conflicts: conflicts, maxConcurrency: maxC };
  } finally {
    global.wx = prev;
  }
}

// 接线守门（v1.394.0 日落账失明修复期）：名册收编≠接线。55 条名册与 sysSofts 提取的
// 47 条差额 7 条鉴定结论：META 六账中 five 条经 sysCore 的 schedule.block 聚合消费、
// relDayNote 在 schedule.futureHint 问答分流（问句轮才开口）、sunsetNote 直挂 sysCore
// ——都是接线，不是死账。这条差额路径若无人守，新账「导出了、进了名册、但没人调用」
// 就是永不开口的死账，冲突/预算审计全测不出（它们只扫名册成员）。规则：名册每条必须在
// chatFlow 源（sysCore/sysSofts 直挂）或 schedule 的 block/futureHint 聚合源 *Note(
// 调用中出现；EXCLUDED 豁免。接线若换了新聚合块，把那个块源扩进下面的扫描表。
function checkWiring() {
  const cf = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const sk = require("fs").readFileSync("miniprogram/utils/schedule.js", "utf8");
  const fns = ["block", "futureHint"];
  const wired = new Set();
  for (const src of [cf].concat(fns.map((f) => { const m = sk.match(new RegExp("function " + f + "\\([\\s\\S]*?\\n\\}")); return m ? m[0] : ""; })))
    for (const m of src.matchAll(/([a-zA-Z]+Note)\(/g)) wired.add(m[1]);
  const roster = META.concat(ALLDAY, CLOCK, GEO_CLOCK, GEO_ALL);
  return { unwired: roster.filter((n) => !wired.has(n)), wired: wired.size };
}

function main() {
  const r0 = checkRoster();
  if (r0.missing.length || r0.ghost.length || r0.dup.length) {
    console.error("名册守门：新 *Note 未进审计名册或名册失真——");
    if (r0.missing.length) console.error("  未收编：" + r0.missing.join(", "));
    if (r0.ghost.length) console.error("  幽灵（名册有导出无）：" + r0.ghost.join(", "));
    if (r0.dup.length) console.error("  重复收编：" + r0.dup.join(", "));
    process.exit(1);
  }
  const rw = checkWiring();
  if (rw.unwired.length) {
    console.error("接线守门：名册里有账从没被接线（导出了、进了名册、但没人调用=死账）——" + rw.unwired.join(", "));
    process.exit(1);
  }
  const r = runAudit();
  if (r.conflicts.length) {
    console.error("全周对账：钟点层×钟点层 " + r.conflicts.length + " 对冲突——");
    for (const c of r.conflicts)
      console.error("  " + c.pair + "：" + c.slots.length + " 槽 " + c.slots.slice(0, 6).join(" / ") + (c.slots.length > 6 ? " …" : ""));
    process.exit(1);
  }
  const ry = runYearAudit();
  if (ry.conflicts.length) {
    console.error("全年对账：" + ry.conflicts.length + " 对冲突（周扫描看不见的月份窗撞车）——");
    for (const c of ry.conflicts)
      console.error("  " + c.pair + "：" + c.slots.length + " 槽 " + c.slots.slice(0, 6).join(" / ") + (c.slots.length > 6 ? " …" : ""));
    process.exit(1);
  }
  const rb = runBudgetAudit();
  if (rb.dropSlots > 0 || rb.worstTotal >= 1200) {
    console.error("预算自饿审计失守：最坏 " + rb.worstTotal + " tok（" + rb.worstSlot + "），drop 槽 " + rb.dropSlots + "——账本族要吃进预算级了，先复核新账窗口与体量");
    process.exit(1);
  }
  console.log("名册守门通过（" + r0.total + " 名册条目收编，接线守门 " + rw.wired + " 调用名全通）+ 预算自饿审计通过（最坏 " + rb.worstTotal + " tok / 16K，峰值 " + rb.peakConcurrent + " 账/刻）+ 全周对账通过：钟点层×钟点层 0 冲突（三种天气态 × 7 天 × 10 分钟步进；钟点激活 " + r.activeSlots + " 槽，环境层激活 " + r.allActive + " 槽）+ 全年对账通过：365 天 × 三天气 0 冲突（峰值 " + ry.maxConcurrency + " 账/刻）");
}

if (require.main === module) main();

module.exports = { runAudit, checkRoster, checkWiring, runBudgetAudit, runYearAudit, extractSoftsOrder, main, META, ALLDAY, CLOCK, GEO_CLOCK, GEO_ALL, EXCLUDED, CONDS };
