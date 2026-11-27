// 地理概念（v1.4.0 起）。调研落地的三个成熟做法：
// ① Generative Agents：位置是显式状态字段（world:sector:arena），动作合法性由所在地过滤——
//    翻译成纯文本聊天就是「体验谓词合法性」：地域限定的事物只有人在那个城市才可以说"正在体验"。
// ② SillyTavern 世界书：人设级常驻位置事实每轮必注（constant），
//    城市细节/特产按地名关键词触发注入（selective，v1.4.1 做）。
// ③ mem0 教训：默认 fact 提取不抽城市，位置必须自己建模且带时间锚（since），
//    否则「上周在北京」会被当成现居地。
// 她的位置永远来自状态机（设置/旅行事件），模型只能消费不能发明——这是防穿帮的根本。
"use strict";

const GEO_KEY = "aigf_geo";

const secret = (() => { try { return require("./secret"); } catch (e) { return {}; } })();

const MODES = ["settled", "traveling", "visiting"];
const PLACES = ["家", "公司", "外面", "路上"];

// 个人专用写死文化：userCity/herCity/sameCity 可在 secret.js 配默认，设置页可改（v1.4.8）
function defaultGeo() {
  return {
    herCity: secret.herCity || "",
    userCity: secret.userCity || "",
    sameCity: secret.sameCity !== false, // 默认同城（异地恋显式配 false）
    place: "家",
    mode: "settled",
    herSpot: "", // v1.314.0 动线事件：她上次记账所在 spot（家/公司/外面/路上）
    herSpotTs: 0,
    since: 0,
    userSince: 0, // v1.318.0 他的城市久账：最近一次城市变化的时刻（异地久度叙事）
    trip: null,
    wishes: []
  };
}

// 钳制：mode/place 只认白名单，城市去空白，trip 结构完整
function normalizeGeo(raw, now) {
  const d = defaultGeo();
  const g = raw && typeof raw === "object" ? raw : {};
  const city = (v) => String(v || "").trim().slice(0, 12);
  const out = {
    herCity: city(g.herCity),
    homeCity: city(g.homeCity),
    userCity: city(g.userCity),
    sameCity: g.sameCity !== false,
    place: PLACES.indexOf(g.place) >= 0 ? g.place : "家",
    mode: MODES.indexOf(g.mode) >= 0 ? g.mode : "settled",
    herSpot: PLACES.indexOf(g.herSpot) >= 0 ? g.herSpot : "",
    herSpotTs: Number(g.herSpotTs) || 0,
    since: Number(g.since) || 0,
    userSince: Number(g.userSince) || 0,
    trip: g.trip && g.trip.dest ? { dest: city(g.trip.dest), arriveAt: Number(g.trip.arriveAt) || 0 } : null,
    wishes: Array.isArray(g.wishes)
      ? g.wishes.map((w) => String(w).trim()).filter((w) => w.length >= 2 && /[\u4e00-\u9fa5a-zA-Z]/.test(w)).slice(0, 8)
      : []
  };
  // 结构性兜底：在路上必须有行程；visiting 的时间锚丢失就视作已长住；homeCity 缺省跟随 herCity（旧档兼容）
  if (out.mode === "traveling" && !out.trip) out.mode = "settled";
  if (!out.homeCity) out.homeCity = out.herCity;
  if (!out.since || out.since > (now || Date.now())) out.since = out.since && out.since <= (now || Date.now()) ? out.since : (now || Date.now());
  return Object.assign(d, out);
}

function loadGeo(now) {
  return normalizeGeo(wx.getStorageSync(GEO_KEY), now);
}

function saveGeo(geo) {
  wx.setStorageSync(GEO_KEY, normalizeGeo(geo));
  return geo;
}

function resetGeo() {
  wx.removeStorageSync(GEO_KEY);
  return defaultGeo();
}

// 同城/异地按「此刻事实」判（Generative Agents：状态即真相）：
// 在路上 = apart（哪城都够不着）；任一城市没设置 = unknown（铁律禁止编造）；
// sameCity 开关只是设置偏好，不参与关系判定——他出差北京，今晚就是异地。
function sameRelation(geo) {
  if (geo.mode === "traveling") return "apart";
  if (!geo.userCity || !geo.herCity) return "unknown";
  return geo.herCity === geo.userCity ? "same" : "different";
}

// ---- v1.4.2 他的位置从聊天里来（规则层快判 + LLM 提炼兜底）----
// mem0 教训：默认 fact 提取不抽城市，位置事实要自己抓且带时间锚。
// 规则层只认注册城市（保守：宁漏勿错，抓错城市比漏掉更穿帮）；
// 表外的城市靠 consolidate 提炼成记忆文本注入（v1.4.2 同步加了位置类规则）。
function userCityFromText(text, now) {
  const s = String(text || "");
  if (!s) return null;
  const cities = Object.keys(CITY_TABLE).concat(secret.knownCities || []);
  for (const c of cities) {
    const re = new RegExp("(我在|我搬到|我搬去|我回|我调去|我调到|我在去|我刚到|我到|刚到)" + c + "|我来" + c + "(了|啦)");
    if (re.test(s)) return c;
  }
  return null;
}

// 应用他的城市变化：换城才算位置事件（v1.318.0 修正 v1.312 的「时间锚重置无意义」：
// 他的城没有建档时刻，异地久度就没账——他去了三天还是三个月，模型只能编。每次城市
// 变化都是新事件：他去了/他回来了，userSince 都刷新）。变迁感知（v1.312.0）：
// next 盖 prev 让调用方知道方向，首次报到盖 first（只是建档不算事件）。
function applyUserCity(geo, city, now) {
  if (!city || geo.userCity === city) return null;
  const prev = geo.userCity || "";
  const next = normalizeGeo(geo, now);
  next.userCity = city;
  next.userSince = now || Date.now();
  if (prev) next.prev = prev;
  else next.first = true;
  return next;
}

// 到某地多久了（模糊词，prompt 卫生禁数字）：一周内刚到 / 一季内待了一阵 / 更久住了很久
function sinceFuzzy(since, now) {
  if (!since) return "";
  const d = (now || Date.now()) - since;
  if (d < 7 * 24 * 3600 * 1000) return "刚到没多久";
  if (d < 90 * 24 * 3600 * 1000) return "待了一阵子";
  return "住了很久";
}

// 他的城市久度 → 模糊档词（v1.318.0，GA 状态变更带 timestamp 同构）。三档只给词
// 不给数字（卫生铁律同 sinceFuzzy），文案与她的区分（她「刚到」，他「过去/在那边」）。
function userSinceFuzzy(since, now) {
  if (!since) return "";
  const d = (now || Date.now()) - since;
  if (d < 7 * 24 * 3600 * 1000) return "刚过去不久";
  if (d < 90 * 24 * 3600 * 1000) return "过去有一阵了";
  return "在那边住了很久了";
}

const REL_TEXT = {
  same: "你们在同一个城市",
  different: "你们是异地",
  apart: "你正在路上，谁的城市都算不上",
  unknown: "你们没聊过彼此在哪个城市"
};

// ---- v1.307.0 spot 推断（Generative Agents sector/arena 层的本地化：她此刻具体在哪）----
// geo.place 是静态四选一（设置页存档），schedule 活动带时段，herloc.SPOTS 是位置卡词表
// ——三套账互不认识，才会出现「·家」跟「你正在：上班的活儿」同轮矛盾、人在公司还发
// 「家」的位置卡。spotOf 用日程活动把三账缝成一层：她此刻具体在哪是「推断」不是新状态
// 字段——place 语义不动（用户显式状态仍是存档真相），推断结果只给展示层消费。纯函数。
// 词表桶按 schedule 内置模板 + LLM 生成活动的常见措辞建（busyLevel 词表同源）；认不出的
// 活动落回静态 place，宁模糊勿错。
function spotOf(geo, act, now) {
  const g = normalizeGeo(geo, now);
  const s = String(act || "");
  if (g.mode === "traveling") return "路上"; // 在途最高优先：路上没有可给的坐标
  // 时段账窗口覆盖（v1.387.0 时空对齐）：runNote 周六 18:00-19:59 在河堤跑步、
  // bookNote 周日 9:00-11:59 泡楼下旧书店、cityWalkNote 周日 12:00-12:59 老城区抽卡
  // ——这三段模板活动（睡回笼觉/赖床刷手机/起床洗漱/饭后瘫着/看剧）全是居家词，
  // 会把 spotOf 推成「家」，跟时段账注的地点打架。schedule 三账是地点权威，窗口内
  // 硬推「外面」；窗口外仍走词表。
  {
    const d = new Date(now || Date.now());
    const x = d.getHours() * 60 + d.getMinutes();
    if (d.getDay() === 6 && x >= 1080 && x < 1200) return "外面";
    if (d.getDay() === 0 && x >= 540 && x < 780) return "外面";
  }
  if (/睡/.test(s)) return "家";
  if (/路上|地铁|通勤/.test(s)) return "路上";
  if (/出门|超市|菜市场|咖啡|逛街|散步|遛弯|景点|去哪玩/.test(s)) return "外面";
  if (/上班|开电脑|的活儿|赶活|加班|工位|开会|食堂|画图|加班餐/.test(s)) return "公司";
  if (/^(早|午|晚)饭$/.test(s)) {
    // 裸「午饭」：工作日在食堂、周末在家——按星期几分账（模板的账）
    const wk = [0, 6].indexOf(new Date(now || Date.now()).getDay()) >= 0;
    return wk ? "家" : "公司";
  }
  if (/到家|回家|洗漱|赖床|赖一会床|换衣服|追剧|刷手机|瘫|看剧|收拾屋子|做饭|画画/.test(s)) return "家";
  return g.place; // 认不出的活动交给静态 place 兜底
}

// ---- 她的动线事件（v1.314.0，Generative Agents movement event 同构）----
// 一期 spot 让她「此刻在哪」，但「上一轮在公司、这一轮到家了」是静默换挡——她永远
// 不会说「刚到家」。Generative Agents 里 agent 移动会产生事件被旁人感知：这里 spot
// 迁移记账（herSpot 持久化）+ 刚迁到才轻锚（新一段日程开头 ≤45 分钟才说「刚」，
// 久了静默记账不播报——早就在那了，说了反而假）。路上本身就是动态，不播报。
const MOVE_FRESH = 45; // 分钟：进当前日程段多久内算「刚迁到」

const MOVE_WORDS = {
  "公司>家": "她刚下班回到家",
  "家>公司": "她刚到公司",
  "家>外面": "她刚出门",
  "公司>外面": "她刚出门",
  "外面>家": "她刚回到家",
  "外面>公司": "她刚到公司"
};

// spot 迁移记账：返回 {line, changed, geo}（geo 已盖好 herSpot/herSpotTs，调用方
// changed 时自行 saveGeo）。line 是第三人称轻锚（与位置块同口吻），空串=不播报。
// actFromMin：当前日程段开始于今天第几分钟（schedule.actStartMin），null=不知道就不播报。
function moveStamp(geo, act, now, actFromMin) {
  const g = normalizeGeo(geo, now);
  const curr = spotOf(g, act, now);
  const prev = g.herSpot;
  g.herSpot = curr;
  g.herSpotTs = now || Date.now();
  if (!prev || prev === curr) return { line: "", changed: false, geo: g };
  if (curr === "路上") return { line: "", changed: true, geo: g };
  if (typeof actFromMin !== "number") return { line: "", changed: true, geo: g };
  const d = new Date(now || Date.now());
  const elapsed = d.getHours() * 60 + d.getMinutes() - actFromMin;
  if (elapsed < 0 || elapsed > MOVE_FRESH) return { line: "", changed: true, geo: g };
  return { line: MOVE_WORDS[prev + ">" + curr] || ("她刚到了" + curr), changed: true, geo: g };
}

// 常驻注入块（SillyTavern constant 位）：她的位置 + 他的位置 + 关系 + 体验谓词合法性铁律。
// 核心反穿帮：没设置的城市绝不许她自创——这正是「她凭空说在 B 城吃 A 城特产」的病根。
// act（v1.307.0）：可选日程活动文本——带了就把「·地方」后缀换成 spot 推断（上班时段不再
// 挂「·家」）；不带（旧调用/测试）行为原样，向后兼容。
function placeBlock(geo, now, act, moveNote) {
  const g = normalizeGeo(geo, now);
  const spot = act ? spotOf(g, act, now) : g.place;
  const lines = [];
  if (g.herCity) {
    lines.push("她现在在" + g.herCity + (g.mode === "settled" ? "（长居）" : g.mode === "traveling" ? "（正在去" + g.trip.dest + "的路上）" : "（在外地玩）") + "·" + spot + (sinceFuzzy(g.since, now) ? "，" + sinceFuzzy(g.since, now) : ""));
  }
  if (moveNote) lines.push(moveNote); // v1.314.0 动线事件轻锚（moveStamp 产出）
  const relKey = sameRelation(g);
  if (g.userCity) {
    // v1.318.0 异地久账：只有异地才叙事他的久度（同城乡亲「他回来三天了」无意义）；
    // 旧档无 userSince 宁缺勿错不注
    const uFuzzy = relKey === "different" ? userSinceFuzzy(g.userSince, now) : "";
    lines.push("他现在在" + g.userCity + (uFuzzy ? "，" + uFuzzy : ""));
  }
  const rel = REL_TEXT[relKey];
  lines.push(rel + "。");
  if (g.wishes.length) {
    lines.push("你一直念着想去的是：" + g.wishes.slice(-2).join("、") + "（这是愿望，不是经历，别讲成去过/吃过）。");
  }
  const iron =
    "【地理一致性铁律】\n" +
    "- 某样东西只在一个城市才有（特产/门店/景观/演出），你人在别处时绝不能说「我正在吃/逛/看」，" +
    "只能说「听说过」「一直想去」「下次带我去」，回忆要讲明「上次在XX的时候」。\n" +
    "- " + (g.herCity ? "你说话里的「这边/我们这儿」指的就是" + g.herCity + "，别提到别的城市当自己在的地方。" : "你还没定下自己在哪个城市，说话用「这边」模糊带过，绝不可以自己编一个城市名。") + "\n" +
    "- " + (relKey === "different" ? "你们是异地，不能说「刚看到你」「顺路给你带」，见面只能是计划。「给你寄点本地吃的」可以说。" : relKey === "same" ? "你们同城，想见面随时可以约，别说见不着。" : relKey === "apart" ? "你正在路上，见不了面也到不了家，行程里的城市都只能说期待。" : "不确定同城还是异地，就别把见面说死。");
  return "\n\n【位置状态】" + lines.join(" ") + "\n" + iron;
}

// ---- v1.4.1 城市限定物注册表（SillyTavern selective 条目的本地化）----
// 表不求全（LLM 自己认识烤鸭和故宫），作用有二：
// ① 触发词——消息里出现城市名/该城限定物才注入对应条目（省 token、防播报）；
// ② 把「此地才有」明确挂到城市上，配合常驻铁律做体验谓词合法性裁判。
const CITY_TABLE = {
  "北京": ["烤鸭", "豆汁儿", "故宫", "长城"],
  "成都": ["火锅", "熊猫基地", "宽窄巷子", "串串"],
  "上海": ["生煎", "外滩", "迪士尼"],
  "广州": ["早茶", "肠粉", "小蛮腰"],
  "长沙": ["茶颜悦色", "臭豆腐", "文和友"],
  "重庆": ["洪崖洞", "轻轨穿楼", "九宫格火锅"],
  "西安": ["肉夹馍", "兵马俑", "回民街"],
  "哈尔滨": ["中央大街", "冰雪大世界", "红肠"]
};

// 消息里命中了哪些注册城市（城市名或限定物名都算），按出现顺序去重
function pickCityHits(text) {
  const s = String(text || "");
  if (!s) return [];
  const hits = [];
  for (const city of Object.keys(CITY_TABLE)) {
    if (s.indexOf(city) >= 0 || CITY_TABLE[city].some((w) => s.indexOf(w) >= 0)) {
      hits.push(city);
    }
  }
  return hits.slice(0, 2);
}

// selective 注入块：只在聊到注册城市时出现，标注她此刻对那座城能"正在体验"还是只能"想想"
function cityBlock(geo, text, now) {
  const g = normalizeGeo(geo, now);
  const hits = pickCityHits(text);
  if (!hits.length) return "";
  const lines = [];
  for (const c of hits) {
    const items = CITY_TABLE[c].join("、");
    if (c === g.herCity && g.mode === "traveling") {
      lines.push(c + "（你出发的城市，已经不在那里了，只能回忆）：" + items);
    } else if (c === g.herCity) {
      lines.push(c + "（你所在的城市，这些随时可以体验）：" + items);
    } else if (g.trip && g.trip.dest === c) {
      lines.push(c + "（你正在去的城市，现在只能期待，到了才能体验）：" + items);
    } else {
      lines.push(c + "（你不在的城市，这些体验不到，只能听说、想去，或回忆上次在" + c + "的时候）：" + items);
    }
  }
  return "\n【城市限定提示】\n" + lines.join("\n") + "\n";
}

// ---- v1.4.3 旅行叙事（Generative Agents：先选址后生效，路上有路，不瞬移）----
// homeCity 是常住城（出门不丢）；traveling 时 herCity 保持出发城，到点 tick 才落地。
const TRAVEL_HOURS = 5; // 默认在途时长（高铁/飞机量级，叙事上"路上要花时间"）

// 启程：目的地必须异城且非空；行程写入 trip，到点自动落地（tickTravel）
function startTrip(geo, dest, now, hours) {
  const d = String(dest || "").trim();
  const g = normalizeGeo(geo, now);
  if (!d || d === g.homeCity) return null;
  g.mode = "traveling";
  g.place = "路上";
  g.trip = { dest: d, arriveAt: (now || Date.now()) + (hours || TRAVEL_HOURS) * 3600 * 1000 };
  return g;
}

// 到达判定：到点后目的地才变成她所在的城市（visiting），路上只能期待
function tickTravel(geo, now) {
  const g = normalizeGeo(geo, now);
  if (g.mode !== "traveling" || !g.trip) return null;
  if ((now || Date.now()) < g.trip.arriveAt) return null;
  const dest = g.trip.dest;
  g.mode = "visiting";
  g.herCity = dest;
  g.place = "外面";
  g.since = now || Date.now();
  g.trip = null;
  return { arrived: true, dest, geo: g };
}

// 玩完回家/长住回常住城
function settleHome(geo, now) {
  const g = normalizeGeo(geo, now);
  if (g.homeCity) g.herCity = g.homeCity;
  g.mode = "settled";
  g.place = "家";
  g.since = now || Date.now();
  g.trip = null;
  return g;
}

// ---- v1.4.4 愿望钩子（Gotchi 需求短语机制的移植）----
// 他聊到别城的限定物 + 带想去的意图 → 她记下一个愿望，成为后续旅行/主动开话题的剧情钩子；
// 愿望永远是愿望——铁律防她把「想去」讲成「去过」。规则层只认注册表（宁漏勿错）。
const WISH_INTENT = ["想吃", "想喝", "想去", "想看", "想逛", "想去玩", "好想吃", "好想喝", "什么时候去", "带我去"];

function wishFromText(text, geo, now) {
  const s = String(text || "");
  if (!s) return null;
  const g = normalizeGeo(geo, now);
  const hits = pickCityHits(s);
  for (const c of hits) {
    if (c === g.herCity && g.mode !== "traveling") continue; // 自己城里的东西不构成愿望
    const intent = WISH_INTENT.find((w) => s.indexOf(w) >= 0);
    if (!intent) continue;
    const item = CITY_TABLE[c].find((w) => s.indexOf(w) >= 0);
    return item ? c + "的" + item : "去" + c + "玩";
  }
  return null;
}

// 记愿望：normalize 去重、上限 8 条 FIFO（老愿望自然淘汰）
function addWish(geo, wish, now) {
  const w = String(wish || "").trim();
  const g = normalizeGeo(geo, now);
  if (!w) return g;
  const dup = g.wishes.some((x) => x.indexOf(w) >= 0 || w.indexOf(x) >= 0);
  if (dup) return g;
  g.wishes = g.wishes.concat(w).slice(-8);
  return g;
}

// 愿望兑现（v1.320.0，mem0 fact-update 同构：愿望成真就该从「这是愿望，不是经历」
// 改判——她真去了北京吃完烤鸭之后，常驻块还钉着「别讲成去过」就是穿帮级矛盾）。
// 兑现信号是她自己的行程落地（tickTravel 置 visiting 之后调用），不是他去了：他出差
// 去过她想去的城不等于带她去过。命中城市名的愿望从 wishes 移除（placeBlock 的
// 「愿望不是经历」条款对它自动失效），返回兑现的文本给调用方入经历账；没命中原样返回。
function consumeWish(geo, city, now) {
  const g = normalizeGeo(geo, now);
  const c = String(city || "").trim();
  let done = null;
  if (c) {
    for (let i = 0; i < g.wishes.length; i++) {
      if (g.wishes[i].indexOf(c) >= 0) { done = g.wishes[i]; break; }
    }
    if (done) g.wishes = g.wishes.filter((x) => x !== done);
  }
  return { geo: g, wish: done };
}

// ---- v1.4.5 天气感官锚点（60s API /v2/weather，同一实例，免钥）----
// 「正在体验」要有真实感：她所在城市的实时天气进 prompt（温度数字这里允许——
// mood 块禁数字是防她念情绪值，天气数字她念出来才像真人）。30min 缓存，失败静默。
const WEATHER_KEY = "aigf_weather";
const WEATHER_TTL = 30 * 60 * 1000;

// 60s 响应 → {cond, temp}；结构不符返回 null
function weatherFromRes(body) {
  const d = body && body.data;
  const w = d && d.weather;
  const cond = w && String(w.condition || "").trim();
  const temp = w && Number(w.temperature);
  if (!cond || !Number.isFinite(temp)) return null;
  const out = { cond: cond.slice(0, 6), temp: Math.round(temp) };
  // v1.330.0 风感账（空间十六期，系统天气「风力播报」同构）：API 本就带风，
  // 之前全丢——风大是口语高频（今天风好大），她只会说冷不会说风大。
  // direction+power 都有才收；power 形如 "6-7"，取首段数字当级。
  if (w && w.wind_direction && w.wind_power) {
    const lv = parseInt(String(w.wind_power), 10);
    if (Number.isFinite(lv) && lv > 0) out.wind = { dir: String(w.wind_direction).slice(0, 3), lv: lv };
  }
  // v1.331.0 空气与干燥账（空间十七期，墨迹「空气提示」同构）：humidity<30 干/
  // >85 潮（区间内正常天不提）；air_quality 只收污染及以上的 quality 文字
  // （「优/良」不值得说，aqi 数字不用——quality 更口语）。
  const hum = w && Number(w.humidity);
  if (Number.isFinite(hum) && (hum <= 30 || hum >= 85)) out.hum = Math.round(hum);
  const aq = d && d.air_quality;
  if (aq && aq.quality && aq.quality !== "优" && aq.quality !== "良") out.air = String(aq.quality).slice(0, 4);
  // v1.337.0 感冒账（空间廿二期）：API 的 life_indices 里有现成感冒指数，
  // 「较易发」以上才收（一般不值得说）；description 太长不收，level 三个字够了。
  const li = (d && d.life_indices) || [];
  const coldLi = li.filter(function (x) { return x && x.key === "cold" && x.level; })[0];
  if (coldLi && coldLi.level !== "一般") out.cold = String(coldLi.level).slice(0, 3);
  // v1.340.0 运动账（空间廿三期）：sports 指数只在「适宜/不宜」收——「较适宜」是大路货
  // （一年大半年都这样，说了等于没说），适宜=她蠢蠢欲动，不宜=她的借口来了。中间态不收。
  const sportLi = li.filter(function (x) { return x && x.key === "sports" && x.level; })[0];
  if (sportLi && (sportLi.level === "适宜" || sportLi.level === "不宜")) out.sports = String(sportLi.level).slice(0, 3);
  // v1.341.0 晾晒账（空间廿四期）：drying 指数只收「适宜/很适宜」——「基本适宜」是大路货，
  // 「不宜」不值得说。真正的门槛在 dryNote：晴天+指数适宜才谈晒被子。
  const dryLi = li.filter(function (x) { return x && x.key === "drying" && x.level; })[0];
  if (dryLi && (dryLi.level === "适宜" || dryLi.level === "很适宜")) out.dry = String(dryLi.level).slice(0, 3);
  // v1.336.0 日落账（空间廿一期）：API 本就带 sunrise/sunset，之前全丢——
  // 冬天 16:53 天黑是口语高频（今天天黑好早）。只收日落（她不会说日出），
  // sunset_desc 形如 "16:53"，中国城市同用北京时间，本地分钟直接比。
  const sun = d && d.sunrise && d.sunrise.sunset_desc;
  if (sun) {
    const sm = /^(\d{1,2}):(\d{2})$/.exec(String(d.sunrise.sunset_desc).trim());
    if (sm) out.sunset = sm[1].padStart(2, "0") + ":" + sm[2];
  }
  return out;
}

function loadWeather(now) {
  const c = wx.getStorageSync(WEATHER_KEY);
  return c && c.at && (now || Date.now()) - c.at < WEATHER_TTL && c.cond ? c : null;
}

// ---- v1.324.0 天气对比账（空间九期，天气 App「较昨日」同构）----
// 此刻块只有现在温度——今天 5 度昨天 18 度，她说不出「今天冷多了」，只能干说
// 「挺冷的」。跨天时把旧缓存温度归档进 WTEMP_KEY（≤3 条按日期去重轮转，归档
// 日期=旧缓存拉取那天的 dayKey），此刻块里给「比昨天冷/暖了不少」对比锚。
// 温度数字天气例外既有口径；3 度内的波动不值得说，没昨天账宁缺勿错。
const WTEMP_KEY = "aigf_weather_hist";
const WTEMP_MAX = 3;
const WTEMP_DIFF = 4;

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

function geoDayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function loadWTemp() {
  try {
    const v = wx.getStorageSync(WTEMP_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function saveWTemp(h) {
  try {
    wx.setStorageSync(WTEMP_KEY, h);
  } catch (e) {}
}

// 跨天归档：旧缓存温度入列（归档日期=它拉取那天的 dayKey；同天刷新不归档）
function archiveWeatherTemp(oldCache, now) {
  if (!oldCache || !Number.isFinite(oldCache.at) || !Number.isFinite(oldCache.temp)) return;
  const d = geoDayKey(oldCache.at);
  if (d === geoDayKey(now || Date.now())) return;
  const rest = loadWTemp().filter((e) => e && e.date !== d);
  rest.unshift({ date: d, temp: Math.round(oldCache.temp) });
  saveWTemp(rest.slice(0, WTEMP_MAX));
}

// 昨天的温度：归档里按昨天的 dayKey 找，没有返回 null（宁缺勿错）
function yesterdayTemp(now) {
  const yk = geoDayKey((now || Date.now()) - 24 * 3600 * 1000);
  const hit = loadWTemp().find((e) => e && e.date === yk && Number.isFinite(e.temp));
  return hit ? hit.temp : null;
}

// v1.326.0 抽共用：此刻温度 vs 昨天账的对比判定，weatherBlock 与 openTopic 共用。
// 3 度内不值得说；没昨天账 null（宁缺勿错）。
function tempDiff(c, now) {
  const yt = yesterdayTemp(now || Date.now());
  if (yt === null || !c || !Number.isFinite(c.temp)) return null;
  if (c.temp - yt <= -WTEMP_DIFF) return { dir: "colder", yt: yt };
  if (c.temp - yt >= WTEMP_DIFF) return { dir: "warmer", yt: yt };
  return null;
}

// 天气块：有缓存才有；自然带过别念稿；跨天有账时带对比锚
// ---- v1.332.0 穿衣档位账（空间十八期，天气 App「穿衣指数」同构）----
// 温度→档位是确定性映射不是编造；档位措辞融 persona 原锚（秋天「外套不薄不厚」
// 是她的原话、冷天丝巾/袜子亮色点缀是她的穿搭哲学、暖手宝是她的过冬三件套）。
function outfitNote(temp) {
  if (!Number.isFinite(temp)) return "";
  if (temp >= 28) return "短袖就行，防晒别偷懒";
  if (temp >= 20) return "薄外套正好";
  if (temp >= 10) return "外套不薄不厚这种体感最舒服";
  if (temp >= 0) return "厚外套，丝巾或袜子可以亮色点缀一下";
  return "羽绒服裹紧，暖手宝记得充电";
}

// ---- v1.333.0 体感温度账（空间十九期，iOS 天气「体感 X°」同构）----
// 5 度+6 级风她只报 5 度，iOS 会说「体感 -1°」——风寒指数（加拿大 AT 公式）
// 与闷热加成都是确定性换算。蒲福级→风速中点 km/h；差 >=3 度才值得提。
const BEAUFORT_KMH = [1, 5, 15, 24, 34, 45, 55, 67, 80, 92];
function feelsLike(temp, windLv, hum) {
  if (!Number.isFinite(temp)) return null;
  if (temp <= 10 && Number.isFinite(windLv) && windLv >= 3) {
    const v = BEAUFORT_KMH[Math.min(windLv, 9)] || 5;
    const f = 13.12 + 0.6215 * temp - 11.37 * Math.pow(v, 0.16) + 0.3965 * temp * Math.pow(v, 0.16);
    return Math.round(f);
  }
  if (temp >= 30 && Number.isFinite(hum) && hum >= 70) {
    return Math.round(temp + (hum - 60) / 5); // /10 时 80% 只 +2 够不着 ≥3 阈，闷热分支永静默
  }
  return null;
}

function weatherBlock(now) {
  const now0 = now || Date.now();
  const c = loadWeather(now0);
  if (!c || !c.city) return "";
  let s = "\n【此刻天气】你在" + c.city + "，现在" + c.cond + "、" + c.temp + " 度左右";
  const fl = feelsLike(c.temp, c.wind && c.wind.lv, c.hum);
  if (fl !== null && Math.abs(fl - c.temp) >= 3) s += "（体感 " + fl + " 度左右）";
  const on = outfitNote(c.temp);
  if (on) s += "，穿" + on;// v1.330.0 风大锚：5 级以上才值得说（4 级以下正常天），旧缓存无 wind 宁缺；
  // 尾句「出门/穿什么…跟这个对上」自然覆盖扎头发/戴帽子这类风感软指令。
  if (c.wind && c.wind.lv >= 5) s += "，今天风大（" + c.wind.dir + " " + c.wind.lv + " 级左右）";
  // v1.331.0 空气/干燥锚：干燥提醒喝水是她的日常唠叨语域；污染天少在外面
  // 待着。旧缓存无这些字段宁缺。
  if (c.hum !== undefined && c.hum <= 30) s += "，今天有点干，多喝点水";
  else if (c.hum !== undefined && c.hum >= 85) s += "，今天好潮，东西都潮乎乎的";
  if (c.air) s += "，今天空气不太好（" + c.air + "），在外面待久了不太舒服";
  const d = tempDiff(c, now0);
  if (d && d.dir === "colder") s += "，比昨天冷了不少（昨天 " + d.yt + " 度左右）";
  else if (d && d.dir === "warmer") s += "，比昨天暖和了不少（昨天 " + d.yt + " 度左右）";
  s += "——出门/穿什么/想吃什么都可以跟这个对上，自然带过，别念稿（他直接问多少度/几度时才把数字报出来）。\n";
  return s;
}

// ---- v1.380.0 温度直报账（答「多少度」的触发式直报，空间廿七期）----
// 温度数字一直在 sysCore 此刻块里，但尾句「别念稿」在压着它——他正经问
// 「你们那多少度」她反而含糊答冷热不给数。触发式软提示：问句轮才给「直接报
// 实测数字」的硬指令并把数写进块里（报的就是缓存实测值，不是让她现编）。
// 缓存没拿到时反向守卫：别编数字，说没看——真实感=不编数据。
const TEMP_Q_RE = /多少度|几度|零下|温度|冷不冷|热不热|多冷|多热/;

function tempAnswer(text, c) {
  const t = String(text || "");
  if (!t || !TEMP_Q_RE.test(t)) return "";
  if (!c || !Number.isFinite(c.temp)) {
    return "\n〔他这轮在问你那边现在多少度，但你刚没拿到实时温度——别编数字，说没看/回头看看这类，别报具体度数〕";
  }
  let s = "\n〔他这轮在问你那边现在多少度——直接报实测数字：现在 " + c.temp + " 度左右";
  const fl = feelsLike(c.temp, c.wind && c.wind.lv, c.hum);
  if (fl !== null && Math.abs(fl - c.temp) >= 3) s += "（体感 " + fl + " 度左右）";
  s += "，一句带过；就是这个数，别自己改别取整段〕";
  return s;
}

// 刷天气（fire-and-fail-silent）：只在她有确定所在城且不在路上时拉
function refreshWeather(geo, now) {
  const g = normalizeGeo(geo, now);
  const now0 = now || Date.now();
  if (!g.herCity || g.mode === "traveling") return Promise.resolve(false);
  const cached = wx.getStorageSync(WEATHER_KEY);
  if (cached && cached.city === g.herCity && now0 - cached.at < WEATHER_TTL) return Promise.resolve(false);
  return new Promise((resolve) => {
    wx.request({
      url: "https://60s.viki.moe/v2/weather?city=" + encodeURIComponent(g.herCity),
      method: "GET",
      timeout: 6000,
      success: (res) => {
        const w = weatherFromRes(res.data);
        if (w) {
          archiveWeatherTemp(cached, now0); // v1.324.0 跨天归档刷新前的温度
          wx.setStorageSync(WEATHER_KEY, Object.assign({ at: now0, city: g.herCity }, w));
        }
        resolve(!!w);
      },
      fail: () => resolve(false)
    });
  });
}

// ---- v1.334.0 两地天气账（空间二十期，天气 App 多城市对比同构）----
// v1.4 起天气只在她侧，他的城市零覆盖——异地时她说不出「你那边下雨了
// 记得带伞」（情侣高频关怀语域）。异地才拉（sameRelation 判 different），
// 同城/在路上/unknown 都不拉（同城一个块就够，铁律禁止编造）。
const HWEATHER_KEY = "aigf_his_weather";

function refreshHisWeather(geo, now) {
  const g = normalizeGeo(geo, now);
  const now0 = now || Date.now();
  const relKey = sameRelation(g);
  if (relKey !== "different" || !g.userCity) return Promise.resolve(false);
  const cached = wx.getStorageSync(HWEATHER_KEY);
  if (cached && cached.city === g.userCity && now0 - cached.at < WEATHER_TTL) return Promise.resolve(false);
  return new Promise((resolve) => {
    wx.request({
      url: "https://60s.viki.moe/v2/weather?city=" + encodeURIComponent(g.userCity),
      method: "GET",
      timeout: 6000,
      success: (res) => {
        const w = weatherFromRes(res.data);
        if (w) wx.setStorageSync(HWEATHER_KEY, Object.assign({ at: now0, city: g.userCity }, w));
        resolve(!!w);
      },
      fail: () => resolve(false)
    });
  });
}

function hisWeatherBlock(geo, now) {
  const now0 = now || Date.now();
  // 异地守卫：同城/在路上/unknown 时缓存残留也不出块（关系判定以此刻事实为准）
  if (sameRelation(normalizeGeo(geo, now0)) !== "different") return "";
  const h = (function () { const c = wx.getStorageSync(HWEATHER_KEY); return c && c.at && (now0) - c.at < WEATHER_TTL && c.cond ? c : null; })();
  if (!h || !h.city) return "";
  let s = "\n【他那边天气】他在" + h.city + "，现在" + h.cond + "、" + h.temp + " 度左右";
  const mine = loadWeather(now0);
  if (mine && Number.isFinite(mine.temp)) {
    if (h.temp - mine.temp <= -5) s += "，他那边比这边冷不少，可以提醒他多穿点";
    else if (h.temp - mine.temp >= 5) s += "，他那边比这边暖和不少，可以顺口问问那边穿什么";
  }
  if (h.cond.indexOf("雨") >= 0) s += "，他在下雨，出门记得带伞的话可以说一句";
  else if (h.cond.indexOf("雪") >= 0) s += "，他在下雪，可以问问他冷不冷";
  s += "——聊到那边或者他要出门时自然接上，别念稿。\n";
  return s;
}

// ---- v1.336.0 日落账（空间廿一期，系统天气/时钟「日落时间」同构）----
// 冬天 16:53 就天黑是口语高频，但只有「反常早」才值得说：日落 ≤17:30 才开口
// （北京冬 16:53 ✓、上海冬 16:55 ✓；华南冬 17:50 全年稳定不反常，宁缺勿滥）。
// 窗口 [日落-90min, 日落+120min]：日落后两小时内说「才过没多久全黑透了」
// 也自然，再晚就不是因为天黑而是到晚上了——睡前交给作息引擎。同一天只有一个
// 傍晚窗口，天然无重复。两地对比：异地处日落差 ≥40 分钟才构成对比（半小时内
// 两边差不多一起黑），她先黑说「他那会儿还亮着」，他先黑反过来问她那边。
// persona 原锚：日落收藏（江边骑行拍的日落）——天黑得早的日子可以接这个。
function sunsetNote(geo, now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.sunset) return "";
  const sm = /^(\d{1,2}):(\d{2})$/.exec(w.sunset);
  if (!sm) return "";
  const sMin = parseInt(sm[1], 10) * 60 + parseInt(sm[2], 10);
  if (sMin > 17 * 60 + 30) return "";
  const d = new Date(now0);
  const delta = d.getHours() * 60 + d.getMinutes() - sMin;
  if (delta < -90 || delta > 120) return "";
  let s = "\n【日落】我这边今天 " + w.sunset + " 天就黑了";
  if (delta <= 0) s += "，天黑得也太早了";
  else s += "，才过没多久就全黑透了，白天短得离谱";
  if (sameRelation(normalizeGeo(geo, now0)) === "different") {
    const h = wx.getStorageSync(HWEATHER_KEY);
    if (h && h.at && now0 - h.at < WEATHER_TTL && h.sunset) {
      const hm = /^(\d{1,2}):(\d{2})$/.exec(h.sunset);
      if (hm) {
        const hsMin = parseInt(hm[1], 10) * 60 + parseInt(hm[2], 10);
        if (hsMin - sMin >= 40) s += "，他那会儿天应该还亮着，可以顺口提一句";
        else if (sMin - hsMin >= 40) s += "，他那边比我这儿还早黑，可以问问他是不是也觉得这天黑得快";
      }
    }
  }
  s += "——冷不冷、想拍日落都可以接上，别念稿。\n";
  return s;
}

// ---- v1.337.0 感冒账（空间廿二期，系统天气「感冒指数」同构）----
// 「忽冷忽热容易感冒」是口语高频，与 tempDiff（今天 vs 昨天）不同维度——
// 这是今天内部的早晚温差，API 的感冒指数直接给了分级。全天可说（这是
// 「今日特征」不是「此刻」，与风感/空气同模式，预算机裁减兜底）。
// persona 原锚：她「辣椒消毒」几乎不感冒的嘴硬派 + 降温前会犯困（她的困
// 是天气预报）——所以她不担心自己，是嘴上不饶人地关心他别感冒。
function coldNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.cold) return "";
  return "\n【感冒提醒】今天昼夜温差大容易感冒（感冒指数" + w.cold + "）——她自己是「辣椒消毒」几乎不感冒的嘴硬派，降温前会犯困（「我的困是天气预报」），但会嘴硬地关心他别感冒、早晚多穿，也可以顺口提一句自己今天有点困。自然带过，别念稿。\n";
}

// ---- v1.340.0 运动账（空间廿三期，系统天气「运动指数」同构，coldNote 姊妹期）----
// persona 原锚：她的运动方式是「散步式跑步」——晚上九点后沿河边跑道慢跑两公里，
// 跑不完就走路，走不完就站河堤上看船，自称「有限自律」。所以运动指数「适宜」时
// 她是真会想去跑（蠢蠢欲动型），「不宜」时她名正言顺地偷懒（借口来了）。全天可说
// （今日特征），与 coldNote 同模式。
function sportNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.sports) return "";
  if (w.sports === "适宜") {
    return "\n【运动指数】今天运动指数写着适宜——她是「有限自律」的散步式跑步选手（晚上九点后沿河边跑道慢跑两公里，跑不完就走路，走不完就站河堤上看船），这种天她可能真会想去跑，可以自然说一句今晚打算去河边动一动，别立誓太满。\n";
  }
  return "\n【运动指数】今天运动指数写着不宜——她的「有限自律」名正言顺地休息一天（她平时就是晚上九点河边散步式跑步，跑不完就走路），可以拿天气当借口自嘲一句，别装作很遗憾。\n";
}

// ---- v1.341.0 晾晒账（空间廿四期，系统天气「晾晒指数」同构，sportNote 姊妹期）----
// persona 原锚：她对住处的态度是「租的房子不是家，但住得舒服是自己挣的」——被子每两周
// 晒一次，乱可以但脏不行。所以大晴天她会想起晒被子。双门槛：指数适宜只算原料，cond 是
// 晴天才开口（多云/雨天指数再适宜也不是「太阳好」——太阳好才是触发核心）。
function dryNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.dry) return "";
  if (String(w.cond || "").indexOf("晴") < 0) return "";
  return "\n【晾晒】今天是太阳好的天（晾晒指数" + w.dry + "）——她被子每两周晒一次（「乱可以但脏不行」是她的住处底线），这种天她很可能顺口说一句今天太阳好、该晒被子了或者刚晒出去。自然带过，别每次都展开讲收纳。\n";
}

// ---- v1.376.0 晴天效率账（空间廿六期，persona:1018 晴天效率锚，dryNote 姊妹期）----
// persona:1018 原锚：大晴天她的效率莫名高——画稿好几张是晴天画的，她翻过记录验证过（这不是
// 玄学，她拿记录验的）。窗口取工作日非周三 13:30-13:59：meatNote 周三 13:29 收、restNote 14:00
// 起，午间尾声这段是「晴天下午要开工」的自然时刻；周三午间整段归 meatNote 不碰，周末是
// weekendFormNote/brunchNote 地盘。cond 双门槛与 dryNote 同构：只有晴才开口，多云不算。
function sunEffNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.cond || w.cond.indexOf("晴") < 0) return "";
  const d = new Date(now0);
  const day = d.getDay();
  if (day === 0 || day === 6 || day === 3) return "";
  const x = d.getHours() * 60 + d.getMinutes();
  if (x < 810 || x >= 840) return "";
  return "\n【晴天效率】今天大晴天——她翻过自己的记录验证过：画得又快又好的稿子好几张是晴天画的（「大晴天效率莫名高」不是玄学，她拿记录验的），这种下午她多半能推进不少，可以顺口问一句下午进度。别把效率聊成打鸡血，也别替她总结「果然晴天效率高」——她自己心里有本账。\n";
}

// ---- v1.377.0 初雪限量款账（空间廿七期，persona:1018 初雪锚，dryNote/sunEffNote 天气家族）----
// persona:1018 原锚：初雪她会兴奋——没见过几次雪，江西的雪浅尝辄止，「每场雪对我来说都是
// 限量款」。全天可说（今日特征，同 sportNote/dryNote 模式）：cond 含雪才开口，南昌本来雪少，
// 出一次就是当天大事。她相册拍天空三百多张，雪天更会拍个不停。防刷屏走文案层：别泼冷水说
// 「这雪都不积」，她的限量款论不需要验证。
function snowNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.cond || w.cond.indexOf("雪") < 0) return "";
  return "\n【初雪限量款】外面在下雪——她没见过几次雪（江西的雪浅尝辄止），每场雪对她来说都是限量款，这种天她多半兴奋，已经拍了好几张天（她相册里拍天空三百多张，雪天更疯）。可以陪她聊两句雪，别泼冷水说「这雪都不积」——她的限量款论不需要验证。\n";
}

// ---- v1.344.0 雨天纪念账（空间廿五期，persona:887 固定节目②，dryNote 姊妹期）----
// persona 原锚：她的固定节目愿望清单②「雨天纪念」——每次下雨聊一个「如果」问题
// （收集这种问题的本子已经记了半页），「下雨天适合瞎想，这是天气给的」。这是她
// 想建立的小传统，不是已有约定。与 gtopic 雨开场分层：gtopic 是「外面在下雨」的
// 事实报备（一天一次 served 去重），这里是起「如果」问题的仪式性话题，同天下雨
// 两者并存不絮叨。
function rainIfNote(now) {
  const now0 = now || Date.now();
  const w = loadWeather(now0);
  if (!w || !w.cond || w.cond.indexOf("雨") < 0) return "";
  return (
    "\n【雨天纪念】外面在下雨——她有个小愿望：每次下雨聊一个「如果」问题（她收集这种问题的本子" +
    "已经记了半页），她的说法是「下雨天适合瞎想，这是天气给的」。若聊天自然相关可以起一个「如果」" +
    "式的问题（比如「如果中五百万你第一件事干嘛」这种），别每轮都问，当天起过一个就够了。\n"
  );
}

// ---- v1.338.0 开场去重账（互动，朋友动态 served 闭环同构）----
// openTopic 是开场链路唯一无消费标记的素材——朋友动态有 served、热搜有抽签节流，
// gtopic 连说重复（连降三天她说三天「今天冷多了」）。openTopic 本体保持纯
// （ot.* 断言与无副作用铁律），去重放 greetCheck 侧：出题前 greetServed 查、
// 出题后 markGreetServed 记，同一天只出一次，跨天自动失效。
const GREET_SERVED_KEY = "aigf_greet_served";

// 当天已用 gtopic 开过场 → 返回记录；没说过/跨天 → null
function greetServed(now) {
  const c = wx.getStorageSync(GREET_SERVED_KEY);
  if (!c || !c.dayKey) return null;
  return c.dayKey === geoDayKey(now || Date.now()) ? c : null;
}

function markGreetServed(now) {
  wx.setStorageSync(GREET_SERVED_KEY, { dayKey: geoDayKey(now || Date.now()) });
}

// ---- v1.4.6 geo×mood：位置与天气是「有原因的无缘由」情绪来源 ----
// 幅度全部 ≤0.08：走 mood.applyDelta 既有惯性体系（CAP/衰减），小幅度也不入伤痕账（life 同规则）。
// why 全文字无数字（moodmotion prompt 卫生铁律）。一次只取一个主导影响：行程 > 到达新鲜劲 > 天气。
function geoMoodDelta(geo, weather, now) {
  const g = normalizeGeo(geo, now);
  const now0 = now || Date.now();
  if (g.mode === "traveling") {
    return { dv: 0.06, de: 0.08, dc: 0, why: "在路上的兴奋", src: "geo" };
  }
  if (g.mode === "visiting" && g.since && now0 - g.since < 48 * 3600 * 1000) {
    return { dv: 0.05, de: 0.05, dc: 0, why: "到了新地方的新鲜劲", src: "geo" };
  }
  if (weather && weather.cond) {
    const cond = weather.cond;
    if (cond.indexOf("雪") >= 0) {
      return { dv: -0.04, de: -0.05, dc: 0, why: "下雪天又冷又懒", src: "geo" };
    }
    if (cond.indexOf("雨") >= 0) {
      return { dv: -0.06, de: -0.03, dc: 0, why: "下雨天有点闷", src: "geo" };
    }
    if (weather.temp >= 35) {
      return { dv: -0.04, de: -0.06, dc: 0, why: "热得蔫蔫的", src: "geo" };
    }
    if (weather.temp <= 0) {
      return { dv: -0.04, de: -0.05, dc: 0, why: "冻得懒得动", src: "geo" };
    }
  }
  return null;
}

// ---- v1.4.7 主动开话题素材（接 v1.1.6 先开口机制；优先级同 geoMoodDelta）----
// 返回一句话素材或 ""：她的位置/愿望/天气都可以是她主动分享的理由——
// 她的生活得有与他无关、但她想讲给他听的部分。
function openTopic(geo, weather, now) {
  const g = normalizeGeo(geo, now);
  const now0 = now || Date.now();
  if (g.mode === "traveling" && g.trip) {
    return "你正在去" + g.trip.dest + "的路上";
  }
  if (g.mode === "visiting" && g.since && now0 - g.since < 48 * 3600 * 1000) {
    return "你刚到" + g.herCity + "玩，正是新鲜劲";
  }
  if (g.wishes.length) {
    return "你一直念着想去" + g.wishes[g.wishes.length - 1];
  }
  if (weather && weather.cond) {
    if (weather.cond.indexOf("雪") >= 0) return "外面下雪了";
    if (weather.cond.indexOf("雨") >= 0) return "外面在下雨";
    // v1.326.0 晨间降温开场（空间十期，天气 App 晨间推送同构）：她主动打招呼时
    // 今天比昨天冷/暖得多，顺口提一句穿衣——对比账之前只有他先聊天气才用上。
    const d = tempDiff(weather, now0);
    if (d) {
      return d.dir === "colder"
        ? "今天比昨天冷多了，打招呼时可以顺口提醒他出门穿厚点"
        : "今天比昨天暖和了不少，顺口说一句可以少穿点";
    }
  }
  return "";
}

module.exports = {
  GEO_KEY, MODES, PLACES, CITY_TABLE, TRAVEL_HOURS, WISH_INTENT, WEATHER_KEY, WEATHER_TTL, WTEMP_KEY,
  MOVE_FRESH, MOVE_WORDS, GREET_SERVED_KEY,
  defaultGeo, normalizeGeo, loadGeo, saveGeo, resetGeo,
  sameRelation, sinceFuzzy, userSinceFuzzy, spotOf, placeBlock, moveStamp, pickCityHits, cityBlock,
  userCityFromText, applyUserCity, startTrip, tickTravel, settleHome,
  wishFromText, addWish, consumeWish, weatherFromRes, loadWeather, archiveWeatherTemp, yesterdayTemp, tempDiff, weatherBlock, outfitNote, feelsLike, refreshWeather, hisWeatherBlock, refreshHisWeather, sunsetNote, coldNote, sportNote, dryNote, sunEffNote, snowNote, rainIfNote, tempAnswer, TEMP_Q_RE,
  geoMoodDelta, openTopic, greetServed, markGreetServed
};
