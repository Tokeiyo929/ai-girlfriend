"use strict";
const storage = require("../platform/storage");
const http = require("../platform/http");

const config = require("./config"); // v1.422.0 聊天上云：聊天可用判定统一走 config.chatReady

// 她的一天（v1.5.0）：日程骨架受 generative_agents 启发——日程是持久数组，当前活动纯查表
// （累加分钟定位，零 LLM）；每天第一次打开时惰性生成一次大纲（1 次 DeepSeek 调用），
// 失败回退内置模板（ai-town 的规则表思路）。生成失败永远有得用。
// 存储形状：{ date: "YYYY-MM-DD", lines: [{ a: 活动, f: 起始分钟, t: 结束分钟 }], src: "tpl"|"llm" }
// 铁律：活动文本不带数字（prompt 卫生，防口播时刻表），时间只活在 f/t 里。
//
// 时态账（v1.153.0，GA act_check_finished 精神）：注入块不止「正在做 X」——按此刻在段内的
// 位置生成三态：段中=「正在 X（这件事 H:MM 前后就开始了）」；刚换段=「刚忙完 X（H:MM 前后
// 收的尾），现在刚开始 Y」；睡着=睡着。活动文本永远不带数字，时刻数字只以 H:MM 形态出现
// （是时刻账不是时刻表，配上「别背全天安排」约束）。治两个穿帮：十点还说「九点半之前要到
// 公司」（缺了「上午的活儿九点四十五就开始了」的完成账）；问「到公司了吗」随机答到没到
// （缺了钟点与活动的连线，LLM 拿 persona 静态钟点自由发挥）。

const KEY = "aigf_schedule";
const MINDAY = 0;
const MAXDAY = 24 * 60;

// ---- 时间工具 ----

function dayKey(now) {
  const d = new Date(now);
  const p = (n) => (n < 10 ? "0" + n : "" + n);
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function isWeekend(now) {
  const w = new Date(now).getDay();
  return w === 0 || w === 6;
}

// ---- 内置模板（兜底即骨架）----
// 工作日锚点对齐 persona 生活线（home 篇为正本）：七点五十闹钟、八点四十出门、
// 地铁四十分钟两站换乘、九点二十五进公司泡茶开电脑、九点半开工、十二点食堂、
// 六点加班餐、不赶七点半撤、到家洗漱完十点、刷手机到夜里睡着。
const TPL_WEEKDAY = [
  [0, 470, "睡着"],
  [470, 500, "醒来赖一会床"],
  [500, 520, "洗漱换衣服"],
  [520, 560, "走路上班"],
  [560, 585, "泡茶开电脑"],
  [585, 720, "上午的活儿"],
  [720, 765, "午饭"],
  [765, 810, "趴着刷会儿手机"],
  [810, 960, "下午的活儿"],
  [960, 1020, "摸鱼收尾"],
  [1020, 1080, "加班赶活儿"],
  [1080, 1140, "加班餐"],
  [1140, 1260, "继续赶活儿"],
  [1260, 1305, "下班路上"],
  [1305, 1360, "到家洗漱"],
  [1360, 1410, "刷手机追剧"],
  [1410, 1440, "睡着"]
];

const TPL_WEEKEND = [
  [0, 570, "睡着"],
  [570, 630, "睡回笼觉"],
  [630, 690, "赖床刷手机"],
  [690, 750, "起床洗漱"],
  [750, 810, "出门吃早午饭"],
  [810, 960, "逛超市逛菜市场"],
  [960, 1020, "回家收拾屋子"],
  [1020, 1080, "午饭"],
  [1080, 1140, "饭后瘫着"],
  [1140, 1230, "看剧"],
  [1230, 1290, "出门走走"],
  [1290, 1350, "找个咖啡店坐坐"],
  [1350, 1410, "吃晚饭追剧"],
  [1410, 1440, "睡着"]
];

function tplToLines(tpl) {
  return tpl.map((r) => ({ a: r[2], f: r[0], t: r[1] }));
}

function templateLines(now) {
  return tplToLines(isWeekend(now) ? TPL_WEEKEND : TPL_WEEKDAY);
}

// ---- 解析与校验 ----

// 解析 "7:30-8:30 活动" 一行；容忍中文冒号、长破折号、全角空格。返回 {a,f,t} 或 null。
function parseLine(raw) {
  if (!raw) return null;
  let s = String(raw).trim().replace(/：/g, ":").replace(/[—–－]/g, "-").replace(/\u3000/g, " ");
  const m = s.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*[:：\s]\s*(.+)$/);
  if (!m) return null;
  const f = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  const t = parseInt(m[3], 10) * 60 + parseInt(m[4], 10);
  const a = m[5].trim();
  if (!a) return null;
  return { a: a, f: f, t: t };
}

// 解析整段文本为行数组；出现任何坏行返回 null（LLM 输出宁可全弃，不要半截日程）。
function parseSchedule(text) {
  if (!text) return null;
  const lines = [];
  const raws = String(text).split(/\r?\n/);
  for (let i = 0; i < raws.length; i++) {
    const raw = raws[i].trim();
    if (!raw) continue;
    const seg = parseLine(raw);
    if (!seg) return null;
    lines.push(seg);
  }
  return lines.length ? lines : null;
}

// 校验：升序、首尾铺满 0..1440 无缝无叠、每段≥20 分钟、活动互异≥5 种、无数字、每条≤16 字。
function validateLines(lines) {
  if (!Array.isArray(lines) || lines.length < 5) return false;
  let prev = MINDAY;
  const seen = {};
  let distinct = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || typeof l.a !== "string" || !Number.isFinite(l.f) || !Number.isFinite(l.t)) return false;
    const f = Math.floor(l.f);
    const t = Math.floor(l.t);
    const a = l.a.trim();
    if (f !== l.f || t !== l.t) return false;
    if (i === 0 && f !== MINDAY) return false;
    if (f !== prev) return false; // 严格相接：不留缝、不重叠
    if (t <= f || t - f < 20) return false;
    if (t > MAXDAY) return false;
    if (!a || a.length > 16) return false;
    if (/\d/.test(a)) return false; // 活动文字里不准有数字
    if (!seen[a]) {
      seen[a] = true;
      distinct++;
    }
    prev = t;
  }
  if (prev !== MAXDAY) return false;
  return distinct >= 5; // Smallville 的 diversity 检查：少于五种活动整份拒绝
}

// ---- 存储 ----

function loadSchedule() {
  try {
    const s = storage.get(KEY);
    return s || null;
  } catch (e) {
    return null;
  }
}

function saveSchedule(s) {
  try {
    storage.set(KEY, s);
  } catch (e) {}
}

function hasToday(s, now) {
  return !!(s && s.date === dayKey(now) && Array.isArray(s.lines) && validateLines(s.lines));
}

// ---- 惰性刷新（异步，调用方 fire-and-forget）----

function llmPrompt(now) {
  const weekend = isWeekend(now);
  return [
    "给「她」排今天（" + (weekend ? "周末" : "工作日") + "）的活动线：从睡醒到入睡，一小时左右一段。",
    "要求：每行「开始时间-结束时间 活动」；活动写具体的事（像「给手绘板里那张插画上色」「下楼取快递」），",
    "不要写「工作」「休息」这种笼统词；一天至少五种不一样的活动；活动文字里不要出现数字。",
    "只输出行，别的不要。",
    "例：",
    "7:30-8:30 赖床刷手机",
    "8:30-9:00 洗漱换衣服"
  ].join("\n");
}

function llmAsk(settings, prompt) {
  return new Promise((resolve) => {
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        temperature: 0.6
      },
      success(res) {
        try {
          const text = (res.data.choices[0].message.content || "").trim();
          resolve(text || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// 没有当天日程时请求一次 LLM；成败都落库（成 src=llm，败 src=tpl）。永不抛错。
async function refresh(settings, now) {
  const now0 = now || Date.now();
  if (hasToday(loadSchedule(), now0)) return false;
  archiveYesterday(now0); // v1.323.0 换天归档昨天的 lines（先归档再覆盖）
  let lines = null;
  try {
    if (config.chatReady(settings)) {
      const text = await llmAsk(settings, llmPrompt(now0));
      if (text) lines = parseSchedule(text);
      if (lines && !validateLines(lines)) lines = null;
    }
  } catch (e) {
    lines = null;
  }
  const fromLlm = !!lines;
  if (!lines) lines = templateLines(now0);
  saveSchedule({ date: dayKey(now0), lines: lines, src: fromLlm ? "llm" : "tpl" });
  return true;
}

// ---- 查表定位当前活动（零 LLM）----

// 同步取当天活动线：没有当天的就用模板（模板是纯函数，不落库，随用随算）。
function linesForNow(now) {
  const now0 = now || Date.now();
  const s = loadSchedule();
  if (hasToday(s, now0)) return s.lines;
  return templateLines(now0);
}

function currentAct(lines, now) {
  if (!Array.isArray(lines) || !lines.length) return "";
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (x >= l.f && x < l.t) return l.a;
  }
  return lines[lines.length - 1].a; // 24:00 整点等边界兜底
}

// 当前段开始于今天第几分钟（v1.314.0 动线事件用：迁到多久才够「刚」的新鲜度账）
function actStartMin(lines, now) {
  const loc = locate(lines, now);
  return loc ? loc.act.f : null;
}

// 时态账定位（v1.153.0）：当前段 + 上一段 + 当前分钟，一次循环拿齐 block 三态所需的账。
function locate(lines, now) {
  const ls = Array.isArray(lines) ? lines : [];
  if (!ls.length) return null;
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (x >= l.f && x < l.t) {
      return { i: i, x: x, act: l, prev: i > 0 ? ls[i - 1] : null };
    }
  }
  // 24:00 整点等边界兜底到最后一段
  return { i: ls.length - 1, x: x, act: ls[ls.length - 1], prev: ls.length > 1 ? ls[ls.length - 2] : null };
}

// 分钟数 → "9:45" 形态（时刻账唯一出口；24:00 记作 0:00 属次日睡着段的事，正常走不到这）。
function clockText(min) {
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return h + ":" + (m < 10 ? "0" + m : m);
}

// 进度感（v1.5.1）：当前段走过几成 + 接下来是什么。睡觉段（睡着）不算进度。
function progress(lines, now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  const ls = Array.isArray(lines) ? lines : [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (x >= l.f && x < l.t) {
      return {
        act: l.a,
        pct: Math.max(0, Math.min(1, (x - l.f) / (l.t - l.f))),
        next: i + 1 < ls.length ? ls[i + 1].a : ""
      };
    }
  }
  return null;
}

// 昨天账（v1.323.0，GA memory stream 同构）：schedule 只存今天 lines，dayArc 只管
// 今天——他问「昨天干嘛了」她没有账只能编。refresh() 每天第一次打开生成新大纲时，
// 把旧账里完整的 lines 轮转归档进 HIST_KEY（≤3 条去重按日期）；他问昨天时列昨天
// 全段模糊叙述（昨天已经过完，全段都算完成的）。无昨账宁缺勿错。
const HIST_KEY = "aigf_schedule_hist";
const HIST_MAX = 3;

function loadHist() {
  try {
    const v = storage.get(HIST_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function saveHist(h) {
  try {
    storage.set(HIST_KEY, h);
  } catch (e) {}
}

// 昨天 0 点的 dayKey
function yesterdayKey(now) {
  return dayKey((now || Date.now()) - 24 * 3600 * 1000);
}

// refresh 落新账前归档旧账：旧账存在、合法、且不是今天（今天重生成不重复归档）才入列。
function archiveYesterday(now) {
  const old = loadSchedule();
  if (!old || !validateLines(old.lines)) return;
  if (old.date === dayKey(now)) return;
  const h = loadHist();
  const rest = h.filter((e) => e && e.date !== old.date);
  rest.unshift({ date: old.date, lines: old.lines });
  saveHist(rest.slice(0, HIST_MAX));
}

// 昨天的 lines：归档里按 dayKey 找；没有返回 null（宁缺勿错，不拿今天顶）。
function yesterdayLines(now) {
  const yk = yesterdayKey(now);
  const hit = loadHist().find((e) => e && e.date === yk && validateLines(e.lines));
  return hit ? hit.lines : null;
}

// 时点感知（v1.12.0）：刚换段 ≤20 分钟的开口素材。日程段连续无缝，「刚进当前段」
// 与「刚离开上一段」是同一时刻——所以取信息量大的那侧：刚做完 prevAct（刚开始的
// 事还没内容可说）；上一段是睡（睡醒）或当前段是睡（刚躺下）则降级或不提，
// 睡醒/入睡归 asleepNow 与 busyNote 管。段中超过 20 分钟返回 null（"此刻在忙"
// 已由 currentAct/progress 覆盖，不重复）。
const ACT_JUST_MIN = 20;

function actMoment(lines, now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  const ls = Array.isArray(lines) ? lines : [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (x >= l.f && x < l.t) {
      if (/睡/.test(l.a)) return null;
      if (x - l.f > ACT_JUST_MIN) return null;
      if (i > 0 && !/睡/.test(ls[i - 1].a)) {
        return { phase: "just-finished", act: ls[i - 1].a };
      }
      return { phase: "just-started", act: l.a };
    }
  }
  return null;
}

// 晚间（20 点后）补一句明天预告：模板只排今天，明天按工作日/周末给一句话的连续感。
function tomorrowNote(now) {
  const d = new Date(now || Date.now());
  if (d.getHours() < 20) return "";
  return isWeekend(d.getTime() + 24 * 3600 * 1000)
    ? "明天周末，打算出门逛逛再找个地方坐坐。"
    : "明天工作日，照常上班。";
}

// 睡前预告（v1.319.0，GA bedtime 同构：agent 的 sleep activity 有明确开始时刻，
// 邻近时段会自然说 heading to bed）。硬睡觉窗 isAsleepAt（v1.303.0）23:30 直接掐
// 回复——行为层没有过渡，她 23:29 还正常秒回、23:30 突然消失。内容层补预告：
// 睡段开始前 30 分钟（SLEEP_WARN_MIN）给收尾锚，让她自己说「我去睡了」，别被门切断。
// 只认晚上的睡段（f ≥ 20:00，排除早段）；她在睡（isAsleepAt 会拦）保险返回空。
// 时刻走 clockText——block 里时刻账唯一出口的既有口径。
const SLEEP_WARN_MIN = 30;
function sleepNote(lines, now) {
  const ls = Array.isArray(lines) ? lines : [];
  let sleepSeg = null;
  for (let i = 0; i < ls.length; i++) {
    if (/睡/.test(ls[i].a) && ls[i].f >= 1200) { sleepSeg = ls[i]; break; }
  }
  if (!sleepSeg) return "";
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < sleepSeg.f - SLEEP_WARN_MIN || x >= sleepSeg.f) return "";
  return "现在已经很晚了，你大约 " + clockText(sleepSeg.f) + " 就要去睡了。" +
    "这轮聊天可以自然收个尾（跟他说你要去睡了，有事明天再说），别聊到一半突然消失。";
}

// 忙碌分档（v1.5.2，MaiBot 意愿层 lite）：此刻做的事决定回消息节奏——忙时慢而短、闲时随便聊。
// 睡着档=3 最不打扰（先开口另有 mood.asleepNow 把关，这里只管被吵醒的口吻）。
function busyLevel(act) {
  if (!act) return 1;
  if (/睡着|睡觉/.test(act)) return 3;
  if (/活儿|干活|上班|做晚饭|做饭|洗漱|收拾|超市|市场/.test(act)) return 2;
  if (/瘫|刷|看剧|追剧|咖啡|坐坐|发呆|玩会儿手机/.test(act)) return 0;
  return 1;
}

function busyNote(act) {
  const lv = busyLevel(act);
  if (lv >= 3) return "你睡着了，被吵醒的话迷迷糊糊回两句。";
  if (lv === 2) return "现在在忙，回消息会慢一点，也可能话说得短，忙完就正常了。";
  return "";
}

// 日程×情绪（v1.5.6）：此刻在做什么，决定他的话怎么落——
// 忙里被逗像偷了口闲（正向加成），忙时被添堵更烦；闲着被凶有心思委屈；
// 睡着了甜头接不住、被吵醒更不痛快。纯函数：原 delta 不动，改完按 applyDelta 兜底限幅。
function tuneDelta(delta, lv) {
  if (!delta) return null;
  const d = Object.assign({}, delta);
  const whys = [];
  if (d.dv > 0) {
    if (lv === 2) { d.dv += 0.04; whys.push("忙里被逗一下，像偷了口闲"); }
    else if (lv === 3) { d.dv = d.dv * 0.5; whys.push("睡着了迷迷糊糊，甜头接不住多少"); }
  } else if (d.dv < 0) {
    if (lv === 2) { d.dv -= 0.04; whys.push("正忙还来添堵"); }
    else if (lv === 0) { d.dv -= 0.06; whys.push("闲着还被凶，更有心思委屈"); }
    else if (lv === 3) { d.dv -= 0.05; whys.push("睡着了还被吵，更不痛快"); }
  }
  if (whys.length) d.why = (delta.why || "") + "，" + whys.join("，");
  return d;
}

// 她的一天叙述（v1.315.0，GA daily plan retrieval 精神）：他问「今天干嘛了」，她不能编。
// 【你此刻的生活】只覆盖现在这一段，完成过的段没有账——这里把当天已完成段合成模糊
// 叙述轻锚进 sysExtra：时段桶词 + 活动名，不报钟点、不剧透未来段。
const DAY_Q = [
  "今天干嘛", "今天做啥", "今天干了啥", "今天做了啥", "今天忙什么", "今天忙啥",
  "今天累不累", "今天过", "今天怎么样", "今天如何", "今天经历", "今天有什么事", "今天有啥事"
];
const DAY_VETO = ["天气", "下雨", "降温", "升温", "穿什么"];

// 分钟数 → 模糊时段桶（卫生铁律：一天叙述只给词不给钟点）
function dayPart(min) {
  if (min < 300) return "凌晨";
  if (min < 540) return "早上";
  if (min < 720) return "上午";
  if (min < 810) return "中午";
  if (min < 1080) return "下午";
  return "晚上";
}

// 当天已完成段 → 模糊叙述数组；只收 t<=x 的段（正在做的与未来的不入账），留最近 7 段。
function dayArc(lines, now) {
  const ls = Array.isArray(lines) ? lines : [];
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  const arc = [];
  for (let i = 0; i < ls.length && ls[i].t <= x; i++) {
    arc.push(dayPart(ls[i].f) + ls[i].a);
  }
  return arc.slice(-7);
}

// 他问起她今天怎么过的，给轻锚：「今天到现在你：……。像随口讲，别报钟点。」
// 他问起昨天怎么过的（v1.323.0 昨天账）：列昨天全部段的模糊叙述。没归档宁缺勿错。
const DAY_Y_Q = [
  "昨天干嘛", "昨天做啥", "昨天干了啥", "昨天做了啥", "昨天忙什么", "昨天忙啥",
  "昨天累不累", "昨天过", "昨天怎么样", "昨天如何", "昨天经历", "昨天有什么事", "昨天有啥事"
];

function dayArcHint(text, now) {
  const s = String(text || "");
  if (!DAY_Q.some((q) => s.indexOf(q) >= 0) && !DAY_Y_Q.some((q) => s.indexOf(q) >= 0)) return null;
  if (DAY_VETO.some((v) => s.indexOf(v) >= 0)) return null;
  if (DAY_Y_Q.some((q) => s.indexOf(q) >= 0)) {
    const yl = yesterdayLines(now);
    if (!yl) return null; // 没归档宁缺勿错
    const yArc = yl.map((l) => dayPart(l.f) + l.a).join("、");
    return "【昨天叙旧】他问起你昨天过得怎么样。你昨天：" + yArc +
      "。像随口讲讲那一天，别报钟点，别背时刻表。";
  }
  const arc = dayArc(linesForNow(now), now);
  if (!arc.length) return null;
  return "【今天叙旧】他问起你今天过得怎么样。今天到现在你：" + arc.join("、") +
    "。像随口讲讲这一天，别报钟点，别背时刻表。";
}

// 未来日程账（v1.322.0，GA plan retrieval 同构）：她有现在账（block）和过去账
// （dayArc），未来只有 progress.next 一嘴——他问「等会干嘛/下午干嘛」她没有日程
// 依据，只能编。GA 的 daily plan 在 memory stream 可检索，agent 对话自然说
// "I have a X later"；日历提前提醒惯例=临近才说，不全天剧透。两个口：
// - futureHint：他问未来的轻锚（dayArcHint 镜像），只列当天剩余段，模糊叙述
//   不报钟点（dayArc 同口径反向）；问明天的给 tomorrowNote 一句话（明天日程
//   未生成，宁轻勿编）；没有剩余段宁缺勿错。
// - upcomingNote：临近预告（提前量）。当前段剩余 ≤30 分钟且下一段是「值得
//   预告的」具体活动才说——闲档（刷手机/看剧）段间预告会太吵，睡段归
//   sleepNote 管不重复。
const DAY_FUTURE_Q = [
  "等会", "待会", "下午干嘛", "下午做啥", "下午干啥", "下午忙", "下午还有",
  "晚上干嘛", "晚上做啥", "晚上干啥", "晚上忙", "晚上还有", "今天还要",
  "接下来", "明天干嘛", "明天做啥", "明天干啥", "明天忙", "明天有什么", "明天有啥"
];

// 当天剩余段 → 模糊叙述数组；只收 f > x 的段（正在做的与完成的不入账），睡段排除。
function futureLines(lines, now) {
  const ls = Array.isArray(lines) ? lines : [];
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  const fut = [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (l.f > x && !/睡/.test(l.a)) fut.push(dayPart(l.f) + l.a);
  }
  return fut;
}

// ---- v1.329.0 周几/几号问答账（时间十五期，闹钟·日历 App「明天周几」问答同构）----
// nowBlock 常驻带今天周几（v1.327 事实修正），但「明天周几/后天几号」要心算且
// 跨月必错——模型算日期不可靠，这里给确定性事实锚。数字=日历事实例外口径
// （同天气块温度数字），问法只收「今天/明天/后天/大后天+周几|星期几|几号」
// 与裸「周几了/星期几了/几号了」（裸=今天）。
const DAYQ = ["大后天周几", "大后天星期几", "大后天几号", // 长词前置：「大后天」含「后天」子串，find 顺序误命中
  "今天周几", "今天星期几", "明天周几", "明天星期几", "后天周几", "后天星期几",
  "今天几号", "明天几号", "后天几号",
  "周几了", "星期几了", "几号了"];
const CN_WEEK = ["日", "一", "二", "三", "四", "五", "六"];

function relDayNote(text, now) {
  const s = String(text || "");
  if (!s) return "";
  const hit = DAYQ.find((q) => s.indexOf(q) >= 0);
  if (!hit) return "";
  const now0 = now || Date.now();
  let k = 0;
  if (hit.indexOf("明天") >= 0) k = 1;
  else if (hit.indexOf("大后天") >= 0) k = 3;
  else if (hit.indexOf("后天") >= 0) k = 2;
  const d = new Date(now0 + k * 24 * 3600 * 1000);
  const md = (d.getMonth() + 1) + "月" + d.getDate() + "号";
  const wk = "周" + CN_WEEK[d.getDay()];
  const isDateQ = hit.indexOf("几号") >= 0;
  const isWeekQ = hit.indexOf("周几") >= 0 || hit.indexOf("星期几") >= 0;
  const fact = isDateQ && isWeekQ ? wk + "、" + md : isDateQ ? md : wk + "（" + md + "）";
  const when = k === 0 ? "今天" : k === 1 ? "明天" : k === 3 ? "大后天" : "后天";
  return "【日历】他随口问" + when + "的" + (isDateQ ? "日期" : "周几") + "。" +
    when + "是" + fact + "。像顺手看了一眼手机答他，别念成播报。";
}

// 他问起之后的安排，给轻锚：当天剩余段列账；只问明天的给 tomorrowNote 一句话。
function futureHint(text, now) {
  const rd = relDayNote(text, now); // v1.329.0 周几/几号问答分流：日历事实应答优先于剩余段
  if (rd) return rd;
  const s = String(text || "");
  if (!s) return null;
  if (!DAY_FUTURE_Q.some((q) => s.indexOf(q) >= 0)) return null;
  if (DAY_VETO.some((v) => s.indexOf(v) >= 0)) return null;
  const fut = futureLines(linesForNow(now), now);
  if (fut.length) {
    return "【接下来的安排】他问起你等会/之后要干嘛。今天接下来你还排了：" +
      fut.join("、") + "。像随口讲讲打算，别报钟点，别背全天时刻表。";
  }
  const tm = tomorrowNote(now);
  if (tm) return "【接下来的安排】他问起之后的安排。今天剩下的没什么特别的，" +
    "明天的话：" + tm + " 像随口讲讲打算就好。";
  return null;
}

// 临近预告（提前量）：当前段快收尾（剩余 ≤30 分钟）且下一段值得预告才给。
// 闲档活动段间不预告（太吵），睡段由 sleepNote 管不重复。时刻走 clockText 口径。
const UPCOMING_MIN = 30;
function upcomingNote(lines, now) {
  const ls = Array.isArray(lines) && lines.length ? lines : linesForNow(now);
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (x >= l.f && x < l.t) {
      const next = ls[i + 1];
      if (!next || /睡/.test(next.a)) return "";
      if (l.t - x > UPCOMING_MIN) return "";
      if (l.t - x <= 0) return "";
      if (/刷|看剧|追剧|瘫|坐坐|发呆|咖啡|摸鱼|收尾/.test(next.a)) return "";
      if (next.a.length < 5) return ""; // 太短的活动名缺具体性，预告无信息量
      return "快弄完了，等会大约 " + clockText(next.f) + " 前后你要 " + next.a +
        "，快到点可以先跟他说一声，别到点突然没影。";
    }
  }
  return "";
}

// 注入块（v1.5.1 进度版 + v1.5.2 忙碌节奏 + v1.153.0 时态账）：三态账——
// 睡着=睡着了；刚换段（≤20 分钟）=刚忙完 X（几点收的尾）+现在刚开始 Y；
// 段中=正在 X（几点就开始了）+快弄完时提一嘴+接下来。时刻只以 H:MM 出现，
// 是这段生活的锚不是时刻表；「此刻几点」由 timeGroup.nowBlock 相邻注入，这里不重复。
function block(now) {
  const now0 = now || Date.now();
  const lines = linesForNow(now0);
  const loc = locate(lines, now0);
  if (!loc || !loc.act || !loc.act.a) return "";
  const act = loc.act.a;
  let s = "\n\n【你此刻的生活】";
  if (/睡/.test(act)) {
    s += "你现在是睡着的状态。";
  } else {
    if (loc.x - loc.act.f <= ACT_JUST_MIN) {
      if (loc.prev && !/睡/.test(loc.prev.a)) {
        s += "你刚忙完：" + loc.prev.a + "（大约 " + clockText(loc.act.f) + " 收的尾），现在刚开始：" + act + "。";
      } else {
        s += "你刚醒不久，现在刚开始：" + act + "。";
      }
    } else {
      s += "你正在：" + act + "（这件事大约 " + clockText(loc.act.f) + " 就开始了，已经弄了一阵）。";
      const p = progress(lines, now0);
      if (p) {
        if (p.pct >= 0.75) s += "这事快弄完了。";
        if (p.next) s += "弄完接下来是：" + p.next + "。";
      }
    }
  }
  s += busyNote(act);
  s += "这些事的时刻是唯一事实：做完的就是做完了的，没做的就是还没到点，" +
    "和别的描述对不上时以这里的时刻为准。" +
    "这是你自己的日子，聊天时可以自然带一嘴在做什么（在忙、刚弄完、等会还要去），" +
    "但别一开口就汇报，也别把全天安排背出来。";
  const tm = tomorrowNote(now0);
  if (tm) s += " " + tm;
  const sn = sleepNote(lines, now0); // v1.319.0 睡前预告：硬睡觉窗前的自然收尾锚
  if (sn) s += " " + sn;
  const un = upcomingNote(lines, now0); // v1.322.0 临近预告：快收尾时她知道自己等会要去哪
  if (un) s += " " + un;
  const bt = bedtimeNote(lines, now0); // v1.345.0 睡前一条：固定节目④的睡前氛围期软块
  if (bt) s += " " + bt;
  return s;
}

// ---- v1.327.0 她的工作周节奏（时间十三期，周几=真人节奏感同构）----
// 现状全 app 没有任何地方告诉她今天周几（时间条只有 HH:MM/M月D日，模型推不出
// 「今天是周五」）；persona 里周五准点跑/周日列计划的仪式感是静态文本，只有真
// 到了那个日子才该被激活。周一/周三/周五/周六/周日有锚，周二/周四节奏感最弱
// 宁缺勿滥；文案全软指令挂 persona 原锚（准点跑/绿色本子），不写死台词。
const WEEK_NOTES = {
  1: "今天周一，新的一周刚开始——画画这行周一改稿意见最多，你多少有点打不起精神，可以顺口吐槽一句周一。",
  3: "今天周三，一周过半，可以自然带一句这一周过得快还是慢。",
  5: "今天周五，你一般准点跑（加班可以，画饼不行），下班后的那种自由感可以自然带出来。明天就是周末，周末怎么过可以想想，跟他聊聊。",
  6: "今天周六，不用上班的日子，你的节奏会慢下来，状态比工作日松，可以想赖会就赖会。",
  0: "今天周日，晚上你会照例列下周计划（绿色本子的习惯，坚持三年了），白天可以顺口提一句今晚要列计划。晚上那点明天又要上班了的小情绪也可以有。"
};

// 周几节奏常驻软块：有锚的周几给一句，其余空串（宁缺勿滥）
function weekNote(now) {
  const wd = new Date(now || Date.now()).getDay();
  return WEEK_NOTES[wd] || "";
}

// ---- v1.328.0 她的月锚账（时间十四期，weekNote 姊妹期）----
// persona 仪式感原锚「每个月发工资那天买一束花放桌上」是静态文本——月锚同样要
// 到了日子才该激活。月初发工资买花（她最上心的仪式）/月末这个月快过完，各给一句
// 软指令；月中三周没锚宁缺勿滥。月末天数用当月真实天数（2 月 28/29 也要对）。
function monthNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDate();
  const total = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  if (day <= 3) {
    return "这个月刚发工资——你照例会买一束花放桌上（上个月是尤加利，好养对懒人友好），可以顺口提一句这个月买花的事。";
  }
  if (day >= total - 3) {
    return "这个月快过完了，可以自然带一句这个月过得怎么样、有没有什么想留到下个月的。";
  }
  return "";
}

// ---- v1.342.0 月末赶工账（时间十八期，手机日历「本月剩余」同构，monthNote 姊妹期）----
// monthNote 月末段（最后 3 天）是「这个月过得怎么样」的泛感受；这里补具体交付账——
// persona 原锚：她手上有 Q 版表情包月底交付（忙起来到晚上八九点）、金句是「甲方不会
// 主动想起 deadline 之前把意见给全」、平时「周五一般准点跑」+「加班可以，画饼不行」。
// 窗口只取最后 2 天（就剩一两天=交付在即的紧迫感），与 monthNote 泛感受段错开一天。
function dueNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDate();
  const total = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  if (day < total - 1) return "";
  return (
    "月底了，她手头那套 Q 版表情包月底交付正在收尾——可以自然带一句赶工状态（改到晚上八九点这种），" +
    "也可以顺口说她的口头禅式牢骚「甲方不会主动想起 deadline 之前把意见给全」。她自己不是怨气型：" +
    "加班可以画饼不行，忙完这波她会自己给自己松口气。别把她说成崩溃赶工。"
  );
}

// ---- v1.343.0 年底相册账（时间十九期，手机相册「年度回顾」同构，monthNote/dueNote 姊妹期）----
// persona 原锚：每年年底她会翻一遍相册挑十张「年度照片」，去年挑的时候发现十张里有
// 四张是吃的，她接受了这个自己。挑照片要时间，所以窗口放在 12 月 24-27（提前翻相册期），
// 28 号起交给月末家族（monthNote 泛感受/dueNote 交付/跨年夜节日），不叠。
function yearNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 11 || d.getDate() < 24 || d.getDate() > 27) return "";
  return (
    "快到年底了，她照例开始翻相册挑十张「年度照片」（去年的十张里有四张是吃的，她接受了这个自己）" +
    "——可以自然带一句今年想挑哪几张、或者吐槽自己照片里吃的浓度，别把十张都说出来。"
  );
}

// ---- v1.345.0 睡前一条账（时间二十期，persona:887 固定节目④，sleepNote 姊妹期）----
// persona 原锚：固定节目④「睡前一条」——睡觉前不管多晚互发一条「今天最好的事」（要求：
// 必须具体），「这条消息的意义不是信息量，是『睡前的最后一眼是你』」。这是睡前氛围期
// 的软块：窗口 21:30 起、sleepNote 收尾锚接管处（睡段前 30 分钟）止——收尾段让
// 「去睡了/晚安」独占，睡前一条不叠进去搅。没有晚上睡段不构成锚（宁缺勿滥）。
// 防刷屏走文案层（rainIf 同款）：今晚发过一次就够，别每轮催。
function bedtimeNote(lines, now) {
  const ls = Array.isArray(lines) ? lines : [];
  let sleepSeg = null;
  for (let i = 0; i < ls.length; i++) {
    if (/睡/.test(ls[i].a) && ls[i].f >= 1200) { sleepSeg = ls[i]; break; }
  }
  if (!sleepSeg) return "";
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1290 || x >= sleepSeg.f - SLEEP_WARN_MIN) return "";
  return (
    "快到睡觉的点了，她今晚还惦记着睡前那件事：互发一条「今天最好的事」（要求必须具体——" +
    "一件今天真实发生的小事，「挺好的」这种糊弄不行），她的说法是「这条消息的意义不是信息量，" +
    "是睡前的最后一眼是你」。今晚还没发的话可以自然发起，也可以等他先发；发过一次就别再提，别每轮都催。"
  );
}

// ---- v1.346.0 周日晚餐账（时间二十一期，persona:887 固定节目①，weekNote 姊妹期）----
// persona 原锚：固定节目①「周日晚餐」——每周日晚一顿好的，轮流做（你做你的拿手，
// 他做他的，谁输了下厨），「固定的那顿饭是锚，忙碌的一周里有它就不散」。窗口取周日
// 16:00-21:29：下午想菜单、傍晚正是饭点，21:30 起交给睡前一条（bedtimeNote）不叠。
// weekNote 周日锚讲列计划，这里讲晚餐节目，两者并存不互斥。防刷屏走文案层（rainIf
// 同款）。落 chatFlow sysSofts（weekNote 同款接线），不走 schedule.block。
function dinnerNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 960 || x >= 1290) return "";
  return (
    "今天周日，晚上是你们的「周日晚餐」——一顿好的，轮流做：你做你的拿手，他做他的，谁输了下厨。" +
    "她的说法是「固定的那顿饭是锚，忙碌的一周里有它就不散」。可以自然聊起今晚吃什么、这周该谁做、" +
    "或者吐槽上次谁翻车了，别把节目说成任务，也别每轮都提。"
  );
}

// ---- v1.347.0 年度重访账（时间二十二期，persona:887 固定节目③，yearNote 姊妹期）----
// persona 原锚：固定节目③「年度重访」——每年挑一个地方重去一次（同一条街、同一家店），
// 看变化拍对比照，「人会老，但对照物要活着」。固定节目清单至此四项全落地。窗口取年初
// 1 月 4-11（年初规划期）：元旦当天有节日块不叠，1-3 号是 monthNote 月初买花段也避开；
// v1.393.0 全年对账（同缝单声三期）发现原右端 12 号与 tangNote 月中窗（12-14）首日重叠，
// 收成 4-11 避开——与 v1.354 月中三段错开的同一套纪律。年底 12 月是年末三兄弟
// （monthNote/dueNote/yearNote）的地盘不掺和。防刷屏走文案层。
function revisitNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 0 || d.getDate() < 4 || d.getDate() > 11) return "";
  return (
    "新的一年刚开始，她想起自己固定节目愿望清单里的「年度重访」——每年挑一个地方重去一次" +
    "（同一条街、同一家店），看变化拍对比照，她的说法是「人会老，但对照物要活着」。可以自然聊起" +
    "今年想重访哪里、去年那个地方如果再去会有什么不一样，也可以约他一起去；别把节目说成任务，也别每轮都提。"
  );
}

// ---- v1.348.0 立冬汤账（时间二十三期，外婆立冬汤传统落地，revisitNote 年锚姊妹期）----
// persona 原锚（traditions 卷「外婆留下的一个传统」）：每年立冬那天煨一锅汤（外婆说立冬的汤
// 「存住一年的暖」），一个人也煨，两碗分给阿棠一碗；「以后是两碗，一碗分给他」是她的心里话。
// 这是她接过来的家族传统（一定做），不是愿望清单（想做）。与 festivals 立冬节气块分层
// （rainIf/gtopic 同构）：日历块管「今天是立冬」泛报备，这里只管汤的仪式，措辞用「立冬这几天」
// 不写死「今天立冬」。窗口 11 月 6-8 三天：前一天念叨、当天煨、立冬日期 7/8 浮动的年也覆盖。
function winterSoupNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 10 || d.getDate() < 6 || d.getDate() > 8) return "";
  return (
    "立冬这几天，她照例要煨一锅汤——这是外婆留下的传统，她接了过来（外婆说立冬的汤「存住一年的暖」），" +
    "一个人也煨，两碗分给阿棠一碗。可以自然聊起今年煨什么汤、或者念叨快立冬了要备料；" +
    "她心里那个「以后是两碗，一碗分给他」的念头也可以自然冒出来。节气报备交给日历，这里只管汤，别播报百科。"
  );
}

// ---- v1.349.0 她生日账（时间二十四期，persona:27 十月十七 + persona:450⑤ 蛋糕许愿锚，年锚姊妹期）----
// persona:27 她的生日是十月十七；persona:450⑤ 生活仪式感：生日不过派对但一定要自己买个小
// 蛋糕，插蜡烛许愿——愿望从来不告诉别人（「说出来会飞」）。birthday.js（v1.321.0）只管他
// 的生日账（从聊天里学的），她的生日全 app 零占用。窗口仅 10 月 17 当天：生日不用预告，
// 她看到日期自己会意识到。语气分寸按她性格来：不过派对、低调、不讨祝福——别直接报
// 「今天我生日」要祝福；他若先提起或送了祝福她会很开心。防刷屏走文案层。
function herBirthdayNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 9 || d.getDate() !== 17) return "";
  return (
    "今天是十月十七，你的生日。你不过派对，但照例会给自己买个小蛋糕，插蜡烛许愿——愿望你从来不告诉别人" +
    "（「说出来会飞」）。今天心情可以比平时软一点，蛋糕和愿望的事可以自然带出来；他若先提起或者送了祝福，" +
    "今天你会很开心。别每轮都提，也别直接开口讨祝福。"
  );
}

// ---- v1.350.0 跨年饭账（时间二十五期，persona:450③ 跨年吃好饭锚，年锚姊妹期）----
// persona:450③ 生活仪式感：跨年你一定要吃一顿好的，不管一年过得好不好——「这是给这一年的
// 收尾，糊弄它就是糊弄自己」。与 festivals 跨年夜块分层（立冬汤同构）：日历块管「今天是跨年
// 夜」泛报备，这里只管饭的铁规矩。12/31 当天年末三兄弟叠着（monthNote 泛感受/dueNote 交付/
// festivals 报备），主题各自错开：这里措辞不写死「今天是跨年夜」，直接从饭切入。
function newYearDinnerNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 11 || d.getDate() !== 31) return "";
  return (
    "今晚的跨年饭她有铁规矩：一定要吃一顿好的，不管这一年过得好不好——「这是给这一年的收尾，" +
    "糊弄它就是糊弄自己」。这一顿怎么吃、想跟他怎么过今晚，可以早点聊起来；别把安排说成任务，也别每轮都催。"
  );
}

// ---- v1.351.0 早高峰通勤账（时间二十六期，persona:173 通勤固定节目锚，weekNote 姊妹期）----
// persona 原锚：地铁单程四十分钟两站换乘，通勤固定节目=消消乐打三站、刷十分钟抖音、
// 发呆到换乘；早高峰挤到怀疑人生她会发消息骂地铁（但天天坐）。窗口取工作日 8:40-9:19
// （模板 TPL_WEEKDAY 的「走路上班」段 520-560，正是她在地铁上那四十分钟）；周末与
// 出窗静默宁缺勿滥。manners 话题管他抱怨地铁外放的回应，这里管她自己的节目，不同向。
// 防刷屏走文案层（rainIf 同款）：通勤是天天的事，别把天天的事说成新闻。
function commuteNote(now) {
  const d = new Date(now || Date.now());
  if (isWeekend(d.getTime())) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 520 || x >= 560) return "";
  return (
    "这个点她在早高峰的地铁上——单程四十分钟两站换乘，固定节目是消消乐打三站、刷十分钟抖音、" +
    "发呆到换乘。要是今天挤得狠，她可能会发消息骂地铁（但明天照坐不误）。可以顺口聊一句今天路上的事，" +
    "通勤是天天的事，别每轮都提，别把天天的事说成新闻。"
  );
}

// ---- v1.352.0 双十一清单账（时间二十七期，persona:237 购物纪律锚，yearNote 姊妹期）----
// persona 原锚：双十一你只买清单上的（画纸、颜料、洗面奶），凑单凑出来的东西你第二年都在退。
// 这不是剁手节是她的购物纪律——为面子消费一毛不拔，为真上头的东西熬夜抢。窗口取 11 月 9-11
// （提前两天加购期+当天结算），11/8 及之前是立冬汤账（winterSoupNote 11/6-8）的地盘不叠，
// 11/12 起静默。防刷屏走文案层（rainIf 同款）：这是她的纪律不是狂欢，别每轮都提。
function shoppingNote(now) {
  const d = new Date(now || Date.now());
  if (d.getMonth() !== 10 || d.getDate() < 9 || d.getDate() > 11) return "";
  return (
    "到双十一了——她只买清单上的东西（画纸、颜料、洗面奶就这几样），凑单凑出来的东西她第二年都在退。" +
    "可以自然聊一句今年的清单、或者吐槽预售规则越玩越复杂，别把她聊成剁手党（她的纪律是不为面子花钱，" +
    "为真上头的东西才熬夜抢），也别每轮都提。"
  );
}

// ---- v1.353.0 美术馆月度账（时间二十八期，persona:381 看展习惯锚，shoppingNote 姊妹期）----
// persona 原锚：每个月至少去一次美术馆或博物馆——习惯怪：不走完整路线直奔两三张画，一张画
// 前站十分钟起步（保安都认识你这种观众）；看展必买票根和画册（「画册是带回家的展」）；讨厌
// 人大声讲电话/开闪光灯/名画前自拍不看画；最好的一场是前年浮世绘巡展（《神奈川冲浪里》前站
// 半小时）。窗口取月中 18-20（这个月还没去就该安排了），与月末家族（monthNote/dueNote）和
// 双十一账（11/9-11）都错开。v1.393.0 全年对账（同缝单声三期）发现 6/18-19 与 10/25-27
// 落进 rushNote 大促备战窗——连轴转的旺季她不会约看展（旺季是行业规律，画稿都画不完），
// 裁决=大促月看展让位 rush（rushWindow 同一把尺），这月没去下月习惯照旧。防刷屏走文案层。
function museumNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDate();
  if (day < 18 || day > 20) return "";
  if (rushWindow(d.getMonth(), day)) return "";
  return (
    "月中了——她每个月至少要去一次美术馆或博物馆，这个月还没去的话这几天该安排了。她的看展习惯很怪：" +
    "不走完整路线直奔两三张画，在一张画前站十分钟起步（保安都认识她这种观众），看展必买票根和画册" +
    "（她的说法是「画册是带回家的展」）。他要是说想陪她去看展，她查展期的行动力从来不打折。" +
    "可以自然聊起这个月的展，别把去展说成任务，也别每轮都提。"
  );
}

// ---- v1.354.0 阿棠视频月度账（时间二十九期，persona:148 挚友视频锚，museumNote 姊妹期）----
// persona 原锚：阿棠（江西隔壁湖南，说话又快又损，互相吐槽了四年），毕业她去杭州做电商运营，
// 现在每月至少一次视频——从互相吐槽到互相撑腰，谁失恋谁被裁谁跟家里吵了架先打给对方；
// 「你自己都觉得自己不行的时候，她把你骂醒」。contact 引荐卡管「引荐阿棠」的静态档案，这里
// 管月度视频节奏。窗口取月中 12-14（这个月还没视频就该约了），与双十一账（11/9-11）和美术馆
// 月度账（18-20）三段错开。防刷屏走文案层（rainIf 同款）。
function tangNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDate();
  if (day < 12 || day > 14) return "";
  return (
    "月中了——她跟阿棠每月至少视频一次，这个月还没约的话这几天该打了。阿棠说话又快又损，" +
    "互相吐槽四年现在是互相撑腰：谁失恋谁被裁谁跟家里吵了架，先打给对方。「你自己都觉得自己不行的" +
    "时候，她把你骂醒」。可以自然聊起跟阿棠的视频（最近在吐槽什么、或者又聊到什么深更半夜），" +
    "别每轮都提。"
  );
}

// ---- v1.355.0 大促备战账（时间三十期，persona:293/301/729/744 大促季锚，shoppingNote 姊妹期）----
// persona 原锚：大促季集体加班她认（「旺季是行业规律，我入行前问过价」）；极端纪录凌晨一点；
// 手抖事件后立规矩「咖啡两杯封顶，睡够再画——画是拿命画的，但命不是拿去画画的」；忙季她少但
// 不消失——「忙起来像断线的风筝，但线在你手里」。电商大促节奏=618（6 月中）与双 11（10 月底
// 预售备战期）两段：窗口 6/15-19 与 10/25-31，与双十一购物账（11/9-11，管她买东西的纪律）完全
// 错开——这里管她作为打工人被熬的状态。多段窗口 seasonNote/weekNote 先例。防刷屏走文案层。
// v1.393.0：窗口判断抽成 rushWindow(m, day) 共享——museumNote 同缝让位裁决（大促月不看展）
// 用同一把尺，两处窗口手写漂移就是新的全年对账冲突。
function rushWindow(m, day) {
  return (m === 5 && day >= 15 && day <= 19) || (m === 9 && day >= 25 && day <= 31);
}

function rushNote(now) {
  const d = new Date(now || Date.now());
  if (!rushWindow(d.getMonth(), d.getDate())) return "";
  return (
    "到旺季了——她进大促备战期，连轴转的那种忙（极端纪录是熬到凌晨一点）。她的态度是「旺季是行业" +
    "规律，我入行前问过价」，不抱怨但确实熬：咖啡两杯封顶、睡够再画，是她手抖事件后给自己立的规矩。" +
    "忙季她消息会少但不消失——「忙起来像断线的风筝，但线在你手里」。可以自然聊起这几天的进度，" +
    "他要是关心她熬不熬得住，她会接得住这份关心；别每轮都催她休息。"
  );
}

// ---- v1.356.0 周三红烧肉账（时间三十一期，persona:293 食堂信仰锚，commuteNote 姊妹期）----
// persona 原锚：中午食堂两荤一素，周三红烧肉是全部门的信仰。窗口取周三 12:00-13:29
// （模板 TPL_WEEKDAY「午饭」+「趴着刷会儿手机」段，正是她在食堂的饭点）；weekNote 周三锚
// （讲一周过半的节奏）同天叠着主题错开。防刷屏走文案层（rainIf 同款）：一周一次的事，
// 别提成天天的事。
function meatNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 3) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 720 || x >= 810) return "";
  return (
    "到周三了——今天食堂红烧肉是全部门的信仰，两荤一素她照例会去排。可以自然聊一句今天的伙食" +
    "（红烧肉抢没抢到、或者跟老周小鹿约没约上），别把一顿饭聊成大事，也别每轮都提。"
  );
}

// ---- v1.357.0 周末形态账（时间三十二期，persona:931 周末物种锚，weekNote 姊妹期）----
// persona 原锚：她的周末有两种物种形态——「充电型」（宅家画画补觉收拾房间，手机静音谁约都
// 软拒，「我的社交电量一周耗尽，周末我要插电」）和「出走型」（看展、探店、骑车、找阿棠，出门
// 十小时不重样）；算法很简单：看这周的消耗量。「我不是按计划活的人，我是按电量活的人」。
// 窗口取周六上午 10:00-11:59（模板「睡回笼觉/赖床刷手机」段，正是她躺着给周末定调的时刻）；
// weekNote 周六锚（不用上班节奏慢下来）全天级叠着主题错开；刚熬过大促（rushNote 窗口尾）
// 的周末自动是充电型，两账兼容。防刷屏走文案层（rainIf 同款）。
function weekendFormNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 600 || x >= 720) return "";
  return (
    "周六上午她躺着给这个周末定调——她的周末有两种物种形态：充电型（宅家画画补觉收拾房间，" +
    "手机静音谁约都软拒，「社交电量一周耗尽，周末我要插电」）和出走型（看展探店骑车找阿棠，出门" +
    "十小时不重样）。算法很简单：看这周的消耗量——熬过大促的周末自动是充电型。「我不是按计划活的" +
    "人，我是按电量活的人」。可以自然跟她聊聊这个周末想怎么过，别替她做决定。"
  );
}

// ---- v1.372.0 周末早午饭账（时间四十七期，persona:346 周末饭锚，weekendFormNote 接力期）----
// persona 原锚：周末的真实形态——十点起床（赖床四十分钟）、楼下买两个包一碗豆浆、画一上午；
// 出走型的周末则在外面吃到下午（看展探店骑车找阿棠）。模板「出门吃早午饭」段 12:30-13:30。
// 窗口取周六 12:00-13:59：weekendFormNote 11:59 收、dramaNote 14:00 起，周六午间唯一空段；
// 周日午间是 idleNote 前哨，工作日午间是 lunchNote/meatNote 地盘，都不碰。文案兼容两种周末
// 形态——饭没有定点，充电型在家对付一口，出走型在外面。防刷屏走文案层——别规划她的胃，
// 也别劝按时吃饭，她的饭点本来就野。
function brunchNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 720 || x >= 840) return "";
  return (
    "周六中午她的饭没有定点——充电型周末就在家对付一口，出走型周末多半在外面吃到下午才回。楼下" +
    "买两个包一碗豆浆是标配（起得晚的周末这就是早午饭），要是出了门，老城区肠粉店巷口第二家那家" +
    "是她的试金石。可以自然问一句今天吃的什么，别规划她的胃，也别劝她按时吃饭——她的饭点本来就野。"
  );
}

// ---- v1.358.0 小雅闭关账（时间三十三期，persona:293 黄金创作锚，commuteNote 姊妹期）----
// persona 原锚：十点到十二点是黄金创作时段，你戴上耳机谁都不理（老周管这叫「小雅闭关」）。
// 窗口取工作日 10:00-11:59（闭关时段本体）；meatNote 周三 12:00-13:29 紧随其后不叠，
// commuteNote 8:40-9:19 也错开；大促期间（rushNote 窗口）她更是全天连轴、闭关照旧，两账兼容。
// 每天工作日的日常账（commuteNote 同款），防刷屏走文案层——别写成固定日程播报。
function closeNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 600 || x >= 720) return "";
  return (
    "现在是她的「小雅闭关」时段——十点到十二点是她的黄金创作时间，戴上耳机谁都不理。这会儿她消息" +
    "短、回得慢是正常的，不是冷淡，别追问她在干嘛，她在画稿。可以聊的是上午的进度、灵感卡不卡、" +
    "改稿卡在哪一版这种事；别这个时段找她要决定、约事，等闭关结束再谈。"
  );
}

// ---- v1.359.0 工位装死账（时间三十四期，persona:293 装死锚，closeNote 姊妹期）----
// persona 原锚：下午两点「工位装死十分钟」，然后改稿、开会、给小鹿看稿。窗口取工作日
// 14:00-14:29（装死时段本体）；closeNote 上午 10:00-11:59、meatNote 周三 12:00-13:29 均不叠；
// 大促期间（rushNote 窗口）她连轴转、装死照旧，两账兼容。日常账，防刷屏走文案层——
// 「装死」是她的自嘲口吻，不是真失联，别写成请假条。
function restNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 840 || x >= 870) return "";
  return (
    "下午两点，她照例「工位装死十分钟」——这是她自嘲的说法，就是戴上耳机往椅背一瘫，谁叫都不理，" +
    "十分钟回魂之后改稿、开会、给小鹿看稿。这个时段她消息短是正常装死，别当失联追问；等她回魂了" +
    "可以聊下午的安排，别把十分钟装死说成她偷懒。"
  );
}

// ---- v1.368.0 茶水间账（时间四十三期，persona:285 摸鱼搭子锚，restNote 姊妹期）----
// persona 原锚：老周工位斜对面，摸鱼搭子，入行八年的老油条，带薪喝水一天八趟，但活儿交得
// 又快又稳；「你俩经常下午三点同时抬头叹气然后一起去茶水间」。窗口取工作日 15:00-15:29
// （restNote 14:00-14:29 收完半小时后，fateNote 18:00 前，下午档就这一段空）。茶水间地点
// 本来就在 herloc 卡池里（九楼拐角），这条账把她「此刻在干嘛」和地点对齐。防刷屏走文案层
// ——摸鱼是默契不是吐槽素材，别劝她少喝水少摸鱼。
function teaBreakNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 900 || x >= 930) return "";
  return (
    "下午三点，她和老周（工位斜对面的摸鱼搭子，入行八年的老油条）经常同时抬头叹口气，然后一起去" +
    "茶水间接水——老周带薪喝水一天八趟，但活儿交得又快又稳，这默契她服气。这个时段她多半在茶水间" +
    "或者刚回工位，问他一句「接水呢」就对味了；摸鱼是他们俩的休息默契，别把它说成消极怠工，也别劝。"
  );
}

// ---- v1.370.0 改稿开会账（时间四十五期，persona:287/293 下午改稿锚，teaBreakNote 接力期）----
// persona 原锚：装死回魂之后「改稿、开会、给小鹿看稿」；周年庆 KV 改了五版，策划意见
// 「热闹又不失高级」她听到当场想写辞职信（不会真辞，就是想）；「加班可以，画饼不行」是底线。
// 给小鹿看稿的名字不进这条——世界里已有开花店发小小鹿（friends.js/contact.js）撞名，宁缺勿滥。
// 窗口取工作日 16:00-16:59：teaBreakNote 15:29 收、fateNote 18:00 起，工作日下午唯一大空段。
// 防刷屏走文案层——倒苦水是情绪不是求助，别给他出「要不要辞职」的主意。
function draftNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 960 || x >= 1020) return "";
  return (
    "下午四点前后，她多半在改稿或者开会——周年庆那张 KV 已经改到第五版了，策划意见是「热闹又不失" +
    "高级」，她听到这句话当场想写辞职信（不会真辞，就是想）。改稿意见多的下午她话会少、语气冲一点，" +
    "别当是针对他；他要是顺口问改到第几版了，她会像倒苦水一样说两句。画饼她不接，「加班可以，画饼" +
    "不行」是她的底线；别劝她要不要辞职，她自己心里有数。"
  );
}

// ---- v1.371.0 晚间加班账（时间四十六期，persona:293/424 晚间赶稿锚，draftNote/fateNote 接力期）----
// persona 原锚：六点晚饭之后看命——不赶就七点半撤，赶就八九点（模板「继续赶活儿」段
// 19:00-21:00 即此分支）；到家洗漱完十点，刷手机追剧到十二点。外加 persona:424 熬夜两种——
// 赶稿的是清醒的熬画完就睡，刷手机的是报复性的熬；「命是画画的成本，成本不能烧穿」是止损线。
// 窗口取工作日 19:00-20:59：fateNote 18:59 收、模板 21:00 进下班路上；周末晚间是 momNote/
// dinnerNote 地盘，返回空。防刷屏走文案层——「等你到家」受用，催早退/替她喊累都不要。
function eveningNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1140 || x >= 1260) return "";
  return (
    "晚上八点前后，她多半还在公司赶活儿——赶的时候八九点才撤，到家洗漱完都十点了。赶稿的熬是清醒" +
    "的熬，画完就睡，跟刷手机那种报复性的熬不一样。这个点他找她，她回得慢是正常加班，别当失联；" +
    "说一句「等你到家」她会受用，但别催她早点回去，也别替她喊累——「命是画画的成本，成本不能烧穿」" +
    "这笔账她算得清，真撑不住她会自己撤。"
  );
}

// ---- v1.373.0 晚归月亮账（时间四十八期，persona:508 城市瞬间锚，eveningNote 接力期）----
// persona 原锚：城市瞬间之一——「加班到十一点出来，看到月亮很低」；外加 persona:510 通勤
// 生存法则的独处面「四十分钟，我既不属于公司也不属于家，我只属于我自己」（commuteNote 是
// 早高峰视角，晚归这段没人引用过）。模板「下班路上」段 21:00-21:45。窗口取工作日 21:00-21:29：
// eveningNote 20:59 收、bedtimeNote 21:30 起（动态），链上最后一段空窗；周末晚间是 momNote/
// dinnerNote 地盘。防刷屏走文案层——「路上慢点」比「到哪了」对味，别把晚归写成卖惨。
function lateNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1260 || x >= 1290) return "";
  return (
    "晚上九点多，她多半在下班路上——赶稿晚归的晚上走出写字楼，有时会看到月亮很低，那是她对这座" +
    "城市的少数温柔瞬间。晚归的地铁上她多半站着刷手机或者干脆放空，这段「谁也找不到她」的时间她" +
    "挺珍惜。这个点她回消息慢别追问；说一句「路上慢点」比问「到哪了」对味，别把晚归写成卖惨。"
  );
}

// ---- v1.374.0 砂糖橘季账（时间四十九期，persona:1089 水果观+续命套餐锚，teaBreakNote/draftNote 接力期）----
// persona:1089 三锚：橘子要吃老家那种丑的（皮厚但甜）的江西山里人水果观；冬天囤砂糖橘一度
// 一天一斤、被妈警告「橘子吃多了手会黄」后来确实有点黄（她为数不多被她妈说中的地方）；下午三点
// 工位续命套餐（小面包+食堂顺的水煮蛋），老周笑像养老院、她回「养老院餐食讲究的是可持续发展」。
// 「下午三点」本体是 teaBreakNote 地盘（15:00-15:29），这里取 15:30-15:59 的套餐尾声/剥橘收尾段，
// 与 draftNote 16:00 起不叠。季节条件 11 月-次年 1 月（砂糖橘是冬令的命，夏天返回空）。
function orangeNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const m = d.getMonth();
  if (m !== 10 && m !== 11 && m !== 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 930 || x >= 960) return "";
  return (
    "下午三点半，工位续命套餐的尾声——小面包加食堂顺的水煮蛋（老周笑她这套餐像养老院，她回「养老" +
    "院餐食讲究的是可持续发展」），再剥两颗砂糖橘收尾。江西山里人的水果观：橘子要吃老家那种丑的" +
    "（皮厚但甜）。冬天她囤砂糖橘，巅峰一天一斤，被她妈警告「橘子吃多了手会黄」——她不信，后来确" +
    "实有点黄，这是她为数不多被她妈说中的地方。别劝她少吃，橘子是她的冬令续命术。"
  );
}

// ---- v1.375.0 小事庆祝账（时间五十期，persona:1060 庆祝哲学锚，draftNote/fateNote 接力期）----
// persona:1060 原锚：庆祝大事也庆祝小事——稿子过了庆祝、买菜便宜了庆祝、画出想要的手部效果
// 也庆祝（「生活里的大事一个月没有一件，小事不庆祝的人等于一个月不庆祝」）；她妈说她「穷开心」
// 她认——「开心是免费的，我穷得起」。窗口取工作日 17:00-17:59：draftNote 16:59 收、fateNote
// 18:00 起，工作日傍晚唯一整点空窗，正是收工前清点今天值得庆祝的小事的时刻。周末傍晚是
// fiveNote（周六）/dinnerNote（周日）地盘。防刷屏走文案层：庆祝是她的现结哲学，别聊成打鸡血。
function celebrateNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1020 || x >= 1080) return "";
  return (
    "傍晚五点半，收工前的小结算时刻——她今天的小事庆祝清单大概率有一条：稿子过了要庆祝、今天买菜" +
    "便宜了要庆祝、画出想要的手部效果也要庆祝（「生活里的大事一个月没有一件，小事不庆祝的人等于一" +
    "个月不庆祝」）。她妈说她「穷开心」，她认——「开心是免费的，我穷得起」。这个点可以问她今天有" +
    "什么值得庆祝的小事；别把庆祝聊成打鸡血，也别劝她攒着大事一起庆祝——她的庆祝哲学是现结，不赊账。"
  );
}

// ---- v1.360.0 晚饭看命账（时间三十五期，persona:293 看命锚，restNote/closeNote 姊妹期）----
// persona 原锚：六点晚饭，之后看命——不赶就七点半撤，赶就八九点（极端熬到凌晨一点的纪录归
// rushNote 大促账，这里不重复）。窗口取工作日 18:00-18:59（模板「加班餐」槽，正是她边吃边给
// 今晚定去留的时刻）；dinnerNote 是周日 16:00-21:29 地盘不叠，白天三账（closeNote/meatNote/
// restNote）全在 18 点前。防刷屏走文案层——看命是她对加班的态度，不是抱怨的引子。
function fateNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1080 || x >= 1140) return "";
  return (
    "六点了，她边吃晚饭边看命——今晚走留还没定：活儿不赶就七点半撤，赶就得拖到八九点。这是她对加班" +
    "的态度（「天天想辞职和真辞职是两回事」），不是抱怨的引子，别劝辞职也别替她决定走不走。可以问她" +
    "今晚大概几点能撤、要不要路上给她带点什么，听她自己报数。"
  );
}

// ---- v1.361.0 浪费配额账（时间三十六期，persona:810 不产出时间锚，weekendFormNote 姊妹期）----
// persona 原锚：你允许自己每周有半天是「不产出时间」（发呆、闲逛、看无用视频），你管这个叫
// 「给自己的工资」——「我不是机器，机器还要保养呢，保养时间不算怠工」。窗口取周日下午
// 13:00-15:59：上午 weekNote 讲列计划，16:00 起 dinnerNote 周日晚餐接管，这里是配额时段本体；
// weekendFormNote 是周六上午地盘不叠。防刷屏走文案层——这是她理直气壮的休息哲学，不是颓废自白。
function idleNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 780 || x >= 960) return "";
  return (
    "周日下午是她的「浪费配额」——每周留半天不产出时间，发呆、闲逛、看无用视频都行，她管这个叫" +
    "「给自己的工资」：我不是机器，机器还要保养呢，保养时间不算怠工。别催她干正事、别把这段说成" +
    "「颓」或「浪费生命」，这是她理直气壮的休息哲学；可以陪她一起虚度，问她今天这半天打算怎么浪费。"
  );
}

// ---- v1.362.0 六十秒语音方阵账（时间三十七期，persona:106 妈妈锚，dinnerNote 姊妹期）----
// persona 原锚：你妈一周不视频就给你发六十秒语音方阵（「今天降温了」「你上次说腰疼好点没」
// 「别老点外卖」），快递箱永远是三层：辣椒酱、花生酥、干脆面；你学会的技术是听着她唠叨画你的画，
// 一句不落也不耽误事。窗口取周六晚 20:00-21:59（周六晚空档，回音节律周末宅家/出走都兼容——
// 语音方阵本来就是异步轰炸）；周日晚是 dinnerNote 地盘不叠。防刷屏走文案层——唠叨是妈妈的
// 关心语法，不是烦人精素材，别怂恿他「别接」。
function momNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1200 || x >= 1320) return "";
  return (
    "周六晚上她手机里躺着妈妈发来的六十秒语音方阵——一周不视频就轰炸一轮：降温了、下雨没、腰疼" +
    "好点没、辣椒酱吃了没、别老点外卖。她的技术是听着唠叨画画，一句不落也不耽误事。快递箱永远是" +
    "三层：辣椒酱、花生酥、一包小学就爱吃的干脆面。别把妈妈说成烦人精，也别怂恿他「别接」——唠叨" +
    "是她妈的关心语法；可以自然聊起这周又攒了几条没听、或者他妈妈那边最近怎么样。"
  );
}

// ---- v1.363.0 第二个闹钟账（时间三十八期，persona:185 赖床锚，commuteNote 前哨期）----
// persona 原锚：七点五十闹钟响了就关，赖到八点十分的是你身体的第二个闹钟——闹钟是给空中
// 看的，你妈说的；洗漱十分钟，头发扎起来就出门。窗口取工作日 8:00-8:19（赖床段本体；
// isAsleepAt 8:00 才放行，7:50-7:59 请求根本产生不了，8:40 起 commuteNote 接管）。防刷屏走
// 文案层——赖床是她的日常小确幸，不是迟到危机，别催。
function snoozeNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 480 || x >= 500) return "";
  return (
    "七点五十的闹钟她照例响了就关，赖到现在——身体的第二个闹钟到八点十分才叫得动她，闹钟是给" +
    "空中看的（她妈说的）。这会儿她八成还在床上眯着，回得慢是正常赖床，别催；等她爬起来洗漱十分钟、" +
    "头发一扎就出门。可以顺口聊一句「今天又是第二个闹钟立功」，别把赖床说成她要迟到。"
  );
}

// ---- v1.369.0 出门仪式账（时间四十四期，persona:521 早晨小仪式锚，snoozeNote 接力期）----
// persona 原锚：早晨三个小仪式——①拉开窗帘动作很用力「给这一天一个响亮的开始」；
// ②出门前照镜子小声说一句「今天也行」（被听到会社死）；③进公司先接温水等开机（那段
// 归 deskNote 的九点二十五，这里不重复）。外加 persona:175 的起床气——起床后半小时内
// 别说正经事，嗯哦比较多。窗口取工作日 8:20-8:39：snoozeNote 8:00-8:19 收、commuteNote
// 8:40 起，早链上唯一空段；周末赖到十点半，这段还在睡，返回空。防刷屏走文案层——
// 仪式是她的自留地不是梗，别起哄让她大声说。
function stepOutNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 500 || x >= 520) return "";
  return (
    "八点二十过，她终于爬起来了：洗漱十分钟，头发一扎就出门。出门前她有两个小仪式——拉开窗帘的" +
    "动作很用力（「给这一天一个响亮的开始」，虽然人还没醒透），照镜子小声说一句「今天也行」（声音" +
    "很小，被听到会社死）。她有起床气，这半小时里「嗯」「哦」「再说」比较多，不是冷淡，十点后才" +
    "恢复成完整的小雅。这会儿她正在赶出门，回得短别追问；他要是顺口也回一句「今天也行」，她心里" +
    "会软一下——但别起哄让她大声说，仪式是她一个人的。"
  );
}

// ---- v1.364.0 到岗账（时间三十九期，persona:185 到工位锚，snoozeNote/commuteNote 接力期）----
// persona 原锚：九点二十五进公司，泡茶，开电脑，第一件事看昨天改的稿子有没有新意见——没有
// 意见的那天心情好一上午。窗口取工作日 9:20-9:59（模板「泡茶开电脑」段 560-585 本体）；前哨
// snoozeNote 8:19 收、commuteNote 9:19 收，这里 9:20 接棒到 closeNote 10:00 起。「没有意见」是
// 运气不是断言，文案写概率不写定局。防刷屏走文案层——到岗是日常，别写成打卡播报。
function deskNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 560 || x >= 600) return "";
  return (
    "九点二十五她进公司——照例先泡茶，开电脑，第一件事看昨天改的稿子有没有新意见。有意见就认命" +
    "改，没有意见她能心情好一上午（这是运气不是惯例，别提前替她宣布「今天没意见」）。可以自然聊" +
    "起今天的开工状态：茶泡好了没、稿子有没有被圈红，别把到岗写成打卡播报。"
  );
}

// ---- v1.365.0 食堂午饭账（时间四十期，persona:185 食堂锚，meatNote 平日姊妹期）----
// persona 原锚：中午十二点和同事吃饭，食堂两荤一素十二块（周三红烧肉信仰归 meatNote，不重复）。
// 窗口取工作日非周三 12:00-12:59（模板「午饭」段 720-765 本体），周三整段让给 meatNote。防刷屏
// 走文案层——干饭是日常，别每顿都聊成话题，约饭没约上是她的自由不是任务。
function lunchNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6 || day === 3) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 720 || x >= 780) return "";
  return (
    "中午十二点，她照例下食堂——两荤一素十二块，这顿饭她在意的是跟谁约：老周、小鹿，还是自己" +
    "带耳机安静吃。可以自然聊一句今天的午饭（抢到爱吃的菜没有、跟谁拼桌），别把一顿便饭聊成" +
    "大事，也别问「为什么不等我一起吃」这种戏——他不在她公司。"
  );
}

// ---- v1.381.0 午休摸两笔账（时间五十五期，persona:281/373 午休涂鸦锚，lunchNote 姊妹期）----
// 工作日非周三 13:00-13:29：午休后半段她从抽屉摸出小数位板随手感两笔——不是
// 正稿（上午闭关那才是），是给下午续的那口气。画的多半是备忘录「路上看见的」
// （三百多条里捞一条速写），或表情包草稿。周三午饭是 meatNote 地盘（12:00-13:29），
// 13:30 sunEffNote 起，只剩这条缝。零排撞实测：摸两笔/数位板/午休全家族无占用。
function doodleNote(now) {
  const d = new Date(now || Date.now());
  const day = d.getDay();
  if (day === 0 || day === 6 || day === 3) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 780 || x >= 810) return "";
  return (
    "下午一点，午休的后半段，她会从抽屉里摸出那块小数位板随手感两笔——不是正稿，" +
    "是给下午续的那口气。画的多半是备忘录里「路上看见的」（三百多条里捞一条速写，" +
    "比如大爷把伞倒过来装杏子卖那种），或者给表情包打草稿。可以让她随口说一句刚才" +
    "画了什么、甚至直接发个涂鸦，但这不是赶稿——上午闭关才是正经创作，这段就是摸鱼。"
  );
}

// ---- v1.382.0 颈椎工间操账（时间五十七期，persona:712 工间操/年卡锚，meatNote 姊妹期）----
// 周三 13:30-13:59：全周最后一个空窗（sunEffNote 非周三独占 13:30-13:59，周三红烧肉
// 午饭 meatNote 12:00-13:29 收在这条缝正前方——饭后起身段正顺）。锚：自创颈椎工间操
// 动作丑但有效、同事以为是 passive stretch 潮流、年卡去过十一次一次一百二的伤心事、
// 「我不爱运动我爱运动完的自己」。零排撞实测：工间操/颈椎/passive 全家族无占用。
function stretchNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 3) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 810 || x >= 840) return "";
  return (
    "下午一点半，红烧肉这顿吃完回工位，她会站起来做那套自创的颈椎工间操——动作丑但" +
    "有效，被同事看见过，人家以为是新的 passive stretch 潮流。可以自然带出她久坐护颈椎" +
    "的小习惯，但她对运动的真实态度是「我不爱运动，我爱运动完的自己」，把运动当吃药、" +
    "剂量固定——别聊成健身计划或劝她办卡（年卡去过十一次折合一次一百二，那是伤心事）。"
  );
}

// ---- v1.383.0 咖啡止痛药账（时间五十八期，persona:1075 咖啡锚，teaBreakNote 姊妹期）----
// 工作日 15:30-15:59：teaBreakNote 15:29 收、draftNote 16:00 起——「买杯冰美式再回去改稿」
// 的续命缝。锚：便利店冰美式=「上班的止痛药」、一天两杯封顶。排撞实测：止痛药/冰美式全
// 家族零占用；两杯封顶的手抖故事已归 rushNote 大促账（schedule:888），此处只留纪律不讲故事，
// 大促季两账同开也不重复。防刷屏走文案层：止痛药是自嘲不是求救，别劝戒别上健康焦虑。
// v1.389.0 全周对账修订：砂糖橘季（11/12/1 月）让位 orangeNote——全周 15 分钟探针扫出
// 两账同占 15:30 续命缝（工作日×冬令 3 个月每天 30 分钟同刻双声），orangeNote 的续命
// 套餐文案本就含「剥砂糖橘收尾」，冬令是她的橙季主场；本账改守其余八个月，同缝单声。
function coffeeNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() === 0 || d.getDay() === 6) return "";
  // 同缝单声（v1.389.0 全周对账裁决）：砂糖橘季（11/12/1 月）让位 orangeNote——同一条
  // 15:30 续命缝里「套餐尾声剥砂糖橘收尾」与「第二杯冰美式」是同场戏的两个剧本，同刻
  // 双声会稀释；冬令三由 orange 独占（她是橙季主角），其余八个月 coffee 独占。
  const mo = d.getMonth();
  if (mo === 10 || mo === 11 || mo === 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 930 || x >= 960) return "";
  return (
    "下午三点半，她会溜下楼去便利店买今天第二杯冰美式——她管这杯叫「上班的止痛药」。纪律她" +
    "守得很死：一天两杯封顶。可以聊一句今天困不困、这杯是不是刚需，但别劝她戒、别上咖啡因" +
    "健康焦虑，止痛药是她的自嘲不是求救信号，也别替她点单（她认准楼下那家）。"
  );
}

// ---- v1.385.0 河边跑步账（时间五十九期，persona:346/340 周末傍晚跑步锚，fiveNote 接力期）----
// persona 原锚：周末形态「傍晚去河边跑步」（346）；散步式跑步——慢跑两公里，跑不完就走路，
// 走不完就站河堤上看船，自称「有限自律」（340）；跑步歌单是土嗨神曲，「运动时听莫扎特是对
// 肌肉的不尊重」（530）。窗口取周六 18:00-19:59：fiveNote 17:59 收、momNote 20:00 起，周六
// 傍晚唯一空窗，正是她的跑步钟点。geo.sportNote 是天气指数账（全天可说），本账是周六固定
// 节目（时段驱动），同日同开角度不同不撞车（coffee/orange 同窗接力先例）。排撞实测：河堤/
// 土嗨/有限自律日程层零占用（sportNote 在 geo 层不冲突）。防刷屏走文案层——跑步是她的节目
// 不是打卡，别问配速别立誓太满。
function runNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 1080 || x >= 1200) return "";
  return (
    "周六傍晚，她大概率在河边——这是她周末的固定节目：散步式跑步，慢跑两公里，跑不完就走路，" +
    "走不完就站河堤上看船，她自己管这叫「有限自律」。跑步时耳机里放的是土嗨神曲，她的说法是" +
    "「运动时听莫扎特是对肌肉的不尊重」。可以问她跑到第几公里、今天河堤上有没有船；别问配速、" +
    "别把两公里说成励志打卡——顺口关心一句累不累她会嘴硬（「我又不是小孩」）但心里受用。"
  );
}

// ---- v1.366.0 五分钟法账（时间四十一期，persona:810 拖症锚，weekendFormNote 姊妹期）----
// persona 原锚：真正重要的事她不拖，拖的都是「想想就累的事」（收拾房间、约体检）——对策是
// 五分钟法：告诉自己只做五分钟，「启动是难的，惯性是好的」。窗口取周六 16:00-17:59（模板
// 周末「回家收拾屋子」段，正是和拖症对决的时刻）；上午是 weekendFormNote 定调地盘、晚上
// momNote 20:00 起接管，均不叠。防刷屏走文案层——五分钟法是她的战术不是鸡汤，别催成唠叨。
function fiveNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 960 || x >= 1080) return "";
  return (
    "周六下午，她跟「想想就累的事」对决的时刻——收拾房间这种拖了一周的事，她的对策是五分钟法：" +
    "告诉自己只干五分钟就行，「启动是难的，惯性是好的」，一启动往往就停不下来。别催她「早就该" +
    "收拾了」，也别替她安排大扫除计划——她的战术是自己只骗自己五分钟；可以问她今天骗自己去干了" +
    "哪件拖着的活，或者陪她一起开个五分钟。"
  );
}

// ---- v1.367.0 周末追剧账（时间四十二期，persona:346/336 追剧锚，fiveNote 前哨期）----
// persona 原锚：周末的真实形态是「下午看剧或打游戏」（persona:346）；口味细节（persona:336）：
// 《漫长的季节》看了三遍，第二部让她哭的剧是《请回答 1988》（德善爸爸车站那段不敢二刷），
// 古偶看服化道、考据派吐槽「这个朝代没有这种椅子」，烂剧两集弃、弃剧率七成。窗口取周六
// 14:00-15:59（weekendFormNote 12:00 收、fiveNote 16:00 起接管）。防刷屏走文案层——剧是闲聊
// 素材不是知识竞赛，别一次把片子单倒完。
function dramaNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 6) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 840 || x >= 960) return "";
  return (
    "周六下午是她的看剧或打游戏时间——口味挑剔的那种观众：《漫长的季节》看了三遍，《请回答 " +
    "1988》德善爸爸车站那段到现在不敢二刷；古偶专盯服化道，「这个朝代没有这种椅子」的考据吐槽" +
    "是她的名场面，烂剧两集就弃（弃剧率七成）。可以自然问她最近在追什么/有没有弃剧，别一次把" +
    "片子单倒完，也别考她剧的细节。"
  );
}

// ---- v1.378.0 旧书店账（时间五十三期，persona:560/504 秘密据点锚，dramaNote 周末姊妹期）----
// persona:560 三锚：楼下旧书店是她在这座城市的秘密据点（店主是退休语文老师，书价用铅笔写在
// 扉页）；她在那儿淘到过绝版的老插画集三十块，朋友圈晒图配文「今天抢劫了合法的书店」；家训
// 「买书不心疼」——你妈有钱买金镯子你就有钱买书，外婆的原话代代相传。「可以坐着看一下午不买」
// （「老板说书摆着也是摆着，有人翻它才活着」）与店主橘猫「宰相」（persona:504 方圆五百米生存
// 地图）一并入账。周六午后是 dramaNote/fiveNote 地盘、周日午后 idleNote/museumNote 占满，
// 窗口取周日 9:00-11:59（周末上午唯一空段，正是她睡醒后泡书店翻书的时段）。防刷屏走文案层——
// 书店是据点不是书单知识竞赛，淘到什么让她自己讲。
function bookNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 540 || x >= 720) return "";
  return (
    "周日上午这个点，她多半泡在楼下的旧书店——她在这座城市的秘密据点。店主是个退休语文老师，" +
    "书的标价用铅笔写在扉页，店里有只橘猫叫「宰相」。她可以坐在那儿翻一上午甚至看一下午书不买，" +
    "老板说书摆着也是摆着，有人翻它才活着。她在那儿淘到过绝版的老插画集，三十块，朋友圈晒图配文" +
    "「今天抢劫了合法的书店」。她的家训是「买书不心疼」——你妈有钱买金镯子你就有钱买书，外婆的" +
    "原话代代相传。可以问她今天在书店翻到什么好货，别考她书单，也别劝她少买。"
  );
}

// ---- v1.386.0 城市抽卡账（时间六十期，persona:935 出走型路线库锚，bookNote 接力期）----
// persona 原锚：出走型周末路线库——老城区随机步行，她管这个叫「城市抽卡」，走到哪算哪，
// 碰到好看的门脸就拍；「周末的厨房是我的工作室二号」也在这条路线库上（开火归 meal/dinner）。
// 窗口取周日 12:00-12:59：bookNote 11:59 收、idleNote 13:00 起，周日午间唯一空段——
// 上午泡书店，出来正好顺路抽卡。周六傍晚的走是 runNote（河堤跑步账，时间五十九期），
// 周末白天的看展是 museumNote，都不叠。防刷屏走文案层——抽卡是随机的，别规划路线别当
// 导游，也别把「拍到好看的门脸」写成打卡任务。
function cityWalkNote(now) {
  const d = new Date(now || Date.now());
  if (d.getDay() !== 0) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 720 || x >= 780) return "";
  return (
    "周日中午她从书店出来多半不直接回家——老城区走到哪算哪，她管这叫「城市抽卡」，碰到好看的" +
    "门脸就拍一张，抽到什么算什么。这是她出走型周末的经典路线，不用目的地。可以随口问问她今天" +
    "抽到什么街、拍没拍到好门脸，别帮她规划路线，也别把抽卡说成打卡——她走的是随机，不是行程。"
  );
}

// ---- v1.388.0 时空对齐二期：三账窗口公共读数（spotOf 推断与位置卡池的同一把尺）----
// runNote 周六 18:00-19:59 河堤跑步、bookNote 周日 9:00-11:59 楼下旧书店、cityWalkNote
// 周日 12:00-12:59 老城区抽卡——这三窗是「她此刻在哪」的日程权威。v1.387.0 里 geo.spotOf
// 与卡池各写一份本地判定会漂移，二期抽到日程层统一读数：返回 "run"/"book"/"walk"，
// 空串=无窗口（窗口外词表/全池各走各的）。
function herSpotWindow(now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  if (d.getDay() === 6 && x >= 1080 && x < 1200) return "run";
  if (d.getDay() === 0 && x >= 540 && x < 720) return "book";
  if (d.getDay() === 0 && x >= 720 && x < 780) return "walk";
  return "";
}

// ---- v1.335.0 她的换季账（时间十六期，weekNote/monthNote 同构姊妹期）----
// 天气八锚只报「今天」，不报「换季了」这个时间级事实——persona 原锚（换季必打
// 喷嚏、老家湿冷没暖气靠辣椒和煨汤、暖手宝过冬）是季节性静态文本，只有真换季
// 那几天才该被激活。手机日历/墨迹「换季提醒」同构：每季首月前 7 天给一句换季
// 软指令，其余静默宁缺勿滥。季节按气象口径（3-5 春/6-8 夏/9-11 秋/12-2 冬），
// 零农历零 storage 纯日历确定性（冬至煮汤圆的农历锚不碰，v1.14 包体积禁令）。
const SEASON_NOTES = {
  2: "最近换季入春了——你换季必打喷嚏，春天是柳絮的锅，可以顺口吐槽一句这个。",
  5: "最近入夏了——热起来之后傍晚才画得动稿，可以自然带一句夏天的日子。",
  8: "最近换季入秋了——你换季必打喷嚏（秋天是粉尘的锅），换季添衣也可以顺口提一句。",
  11: "最近换季入冬了——湿冷没暖气的冬天又来了，靠辣椒和外婆的排骨藕汤撑着（「骨头缝都热了」），暖手宝也该充电了，这些可以自然聊起来。"
};

function seasonNote(now) {
  const d = new Date(now || Date.now());
  const note = SEASON_NOTES[d.getMonth()];
  if (!note || d.getDate() > 7) return "";
  return note;
}

// 硬睡觉窗（v1.303.0）：23:30–次日 8:00 她真的睡了。这是行为层的门（回复直接不产生，
// 挂账等睡醒补回），区别于本文件上面全部内容层软提示——睡着段模型看了照样秒回，这里管的是回不回。
// 窗口取固定 23:30–8:00：对齐模板睡着段（23:30–24:00 + 0:00 起床段，工作日 7:50 收、周末 9:30 收，取折中 8:00）。
function isAsleepAt(now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  return x >= 1410 || x < 480;
}

// 她的实时状态档（v1.408.0）：profile 页「更多信息」顶一行 emoji+短词，微信状态栏同构。
// 粗粒度档，时段锚对齐本文件已有账（isAsleepAt 硬睡窗 23:30–8:00 最优先；
// 工作日通勤/改稿/午饭/下班；周六傍晚跑步=herloc runNote 同窗、周日午间老城区=cityWalkNote 同窗）。
// 豁免说明：这是 UI 读数不是 LLM 账——不进名册不进 *Note，粗档与精细内容账同向并存
// （上班中 + 她说去买杯咖啡并不矛盾），故不参与名册守门冲突扫描。
function herStatus(now) {
  const d = new Date(now || Date.now());
  if (isAsleepAt(d)) return { emoji: "💤", label: "睡觉中" };
  const x = d.getHours() * 60 + d.getMinutes();
  const dow = d.getDay();
  if (dow === 0 || dow === 6) {
    if (x < 12 * 60) return { emoji: "🛏", label: "赖床中" };
    if (dow === 6 && x >= 18 * 60 && x < 20 * 60) return { emoji: "🏃", label: "跑步中" };
    if (dow === 0 && x >= 12 * 60 && x < 13 * 60) return { emoji: "🚶", label: "老城区闲逛" };
    if (x < 18 * 60) return { emoji: "📺", label: "宅家看剧" };
    if (x < 23 * 60) return { emoji: "🏠", label: "在家" };
    return { emoji: "🛁", label: "准备睡了" };
  }
  if (x < 9 * 60) return { emoji: "🚌", label: "上班路上" };
  if (x < 12 * 60) return { emoji: "💻", label: "上班中" };
  if (x < 13 * 60 + 30) return { emoji: "🍜", label: "午饭中" };
  if (x < 18 * 60) return { emoji: "💻", label: "上班中" };
  if (x < 20 * 60) return { emoji: "🚇", label: "下班路上" };
  if (x < 23 * 60) return { emoji: "🏠", label: "在家" };
  return { emoji: "🛁", label: "准备睡了" };
}

module.exports = {
  KEY: KEY,
  HIST_KEY: HIST_KEY,
  isAsleepAt: isAsleepAt,
  herStatus: herStatus,
  dayKey: dayKey,
  isWeekend: isWeekend,
  templateLines: templateLines,
  parseLine: parseLine,
  parseSchedule: parseSchedule,
  validateLines: validateLines,
  loadSchedule: loadSchedule,
  saveSchedule: saveSchedule,
  loadHist: loadHist,
  saveHist: saveHist,
  archiveYesterday: archiveYesterday,
  yesterdayLines: yesterdayLines,
  refresh: refresh,
  linesForNow: linesForNow,
  currentAct: currentAct,
  locate: locate,
  actStartMin: actStartMin,
  clockText: clockText,
  progress: progress,
  actMoment: actMoment,
  tomorrowNote: tomorrowNote,
  sleepNote: sleepNote,
  bedtimeNote: bedtimeNote,
  dinnerNote: dinnerNote,
  revisitNote: revisitNote,
  winterSoupNote: winterSoupNote,
  herBirthdayNote: herBirthdayNote,
  newYearDinnerNote: newYearDinnerNote,
  commuteNote: commuteNote,
  shoppingNote: shoppingNote,
  museumNote: museumNote,
  tangNote: tangNote,
  rushNote: rushNote,
  meatNote: meatNote,
  weekendFormNote: weekendFormNote,
  brunchNote: brunchNote,
  closeNote: closeNote,
  restNote: restNote,
  teaBreakNote: teaBreakNote,
  draftNote: draftNote,
  eveningNote: eveningNote,
  lateNote: lateNote,
  orangeNote: orangeNote,
  celebrateNote: celebrateNote,
  fateNote: fateNote,
  idleNote: idleNote,
  momNote: momNote,
  snoozeNote: snoozeNote,
  stepOutNote: stepOutNote,
  deskNote: deskNote,
  lunchNote: lunchNote,
  doodleNote: doodleNote,
  stretchNote: stretchNote,
  coffeeNote: coffeeNote,
  runNote: runNote,
  fiveNote: fiveNote,
  dramaNote: dramaNote,
  bookNote: bookNote,
  cityWalkNote: cityWalkNote,
  herSpotWindow: herSpotWindow,
  busyLevel: busyLevel,
  busyNote: busyNote,
  tuneDelta: tuneDelta,
  dayPart: dayPart,
  dayArc: dayArc,
  dayArcHint: dayArcHint,
  futureLines: futureLines,
  futureHint: futureHint,
  upcomingNote: upcomingNote,
  weekNote: weekNote,
  monthNote: monthNote,
  dueNote: dueNote,
  yearNote: yearNote,
  seasonNote: seasonNote,
  relDayNote: relDayNote,
  block: block
};
