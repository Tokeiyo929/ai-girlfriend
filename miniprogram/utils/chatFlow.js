// 聊天编排：协调情绪、记忆、档案和天气，生成 bridge 请求所需的上下文。
"use strict";

const mood = require("./mood");
const persona = require("./persona");
const trending = require("./trending");
// 朋友圈/日记/朋友/日程的惰性补记（v1.431.0）：只喂 moments 页 UI 展示，不进 prompt
//（prompt 注入链已全线退役这四家的块）——编排层保留绑定让补记照跑，删除待她侧退役。
const diary = require("./diary");
const feed = require("./feed");
const followup = require("./followup");
const photoMemory = require("./photoMemory");
const tact = require("./tact");
const will = require("./will");
const repair = require("./repair");
const rhythm = require("./rhythm");
const pledge = require("./pledge");
const residue = require("./residue");
const roles = require("./roles");
const config = require("./config");
const store = require("./store");
const style = require("./style");
const birthday = require("./birthday");
const days = require("./days");
const festivals = require("./festivals");
const petname = require("./petname");
const correct = require("./correct");
const geo = require("./geo");
const memory = require("./memory");
const hisData = require("./hisData");
const historySearch = require("./historySearch");
const promises = require("./promises");
const { recentUserMessages } = require("./recentMessages");
const digest = require("./digest");
const unsay = require("./unsay");
const dice = require("./dice");
const callin = require("./callin");
const contact = require("./contact");
const herloc = require("./herloc");
const song = require("./song");
const herfile = require("./herfile");
const herlink = require("./herlink");
const sticker = require("./sticker");
const { buildApiMessages } = require("./chatPayload");
const { nowBlock, shouldGreet } = require("./timeGroup");
const http = require("../platform/http");

// 回到聊天页（从设置页等）：也算她过了一段自己的时间
function reenter(now) {
  return { mood: mood.refreshMood(now) };
}

// 首次打开页面：时间账 + geo×mood + 热点/天气静默刷新
// （v1.431.0 去虚构：旅行到点落地/愿望兑现模拟退役——AI=档案主人本人，不编「她的行程」；
// 朋友圈/日记/朋友/日程的惰性补记照跑，只喂 moments 页 UI，不再进 prompt）
function pageOpen(now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  const location = geo.loadGeo(now0);
  const weather = geo.loadWeather(now0);
  const gd = geo.geoMoodDelta(location, weather, now0);
  if (gd) {
    m = mood.applyDelta(m, gd, now0, gd);
    mood.saveMood(m);
  }
  trending.refresh(now0);
  const cfg = config.loadSettings();
  diary.refresh(cfg, store.loadHistory(), now0); // 她的小日记：当天没复盘过就写一句心里话（失败当天不再试）
  const fm = festivals.match(now0);
  feed.refresh(
    mood.moodTier(m).key,
    weather,
    fm && fm.when === "today" ? fm.name : null,
    now0
  ); // 她发朋友圈：当天到点的动态惰性补发（确定性伪随机，v1.17.0）
  geo.refreshWeather(location, now0);
  geo.refreshHisWeather(location, now0); // v1.334.0 两地天气账：异地才拉他那边的
  return { mood: m }; // arrived（旅行到站旗）随「她的世界」退役，页面只消费 mood
}

// 缺席结算：他重新出现时按消失多久+她的问题是否被晾着扣情绪（一段缺席只结一次）。
// 返回 null = 没到结算条件（间隔短/已结算过/空账）；有账但无增量也返回 settledAt（标记已结）。
function absenceSettle(moodState, messages, lastSettledAt, now) {
  const now0 = now || Date.now();
  if (!messages || !messages.length) return null;
  const last = messages[messages.length - 1].ts || 0;
  const gap = now0 - last;
  if (gap < 4 * 3600 * 1000) return null;
  if (lastSettledAt === last) return null;
  const delta = mood.absenceDelta(gap, mood.pendingQuestion(messages));
  if (!delta) return { settledAt: last, mood: moodState };
  let m = mood.refreshMood(now0);
  m = mood.applyDelta(m, delta, now0, delta);
  mood.saveMood(m);
  return { settledAt: last, mood: m };
}

// 她先开口判定（v1.1.6 机制 + v1.4.7 地理素材）：组装 sysExtra；深夜睡了不开口。
// 返回 null = 这次不打招呼；否则 { sysExtra, mood, settledAt }（缺席已在内部结算）。
function greetCheck(moodState, messages, lastSettledAt, now) {
  const now0 = now || Date.now();
  if (!messages || !messages.length) return null;
  const gap = shouldGreet(messages[messages.length - 1].ts, now0);
  if (!gap) return null;
  if (mood.asleepNow(moodState || mood.loadMood(now0), new Date(now0))) return null;
  const settled = absenceSettle(moodState, messages, lastSettledAt, now0);
  const cur = settled && settled.mood ? settled.mood : (moodState || mood.loadMood(now0));
  const pending = mood.pendingQuestion(messages);
  const tone = mood.greetTone(cur, gap.hours);
  // 开场槽位收口（v1.431.0 去虚构）：朋友动态/生活小事/日程时点/天气开场全是编出来的
  // 「她的生活」，与「信息只来自数据库」矛盾，全部退役——开场只带真数据（刚刷到的热搜
  // 是真实榜单）。他情绪低落不开场分享热搜（v1.27.0 tact：先接住情绪，不递热搜）；
  // 裂痕窗口内也不开（v1.29.0 repair：他冲她发完火她先开口该示好，不是递热搜）。
  const hot = (tact.downWindow(messages, now0) || repair.ruptureState(messages, now0)) ? "" : trending.greetShare(now0);
  const sysExtra =
    "（" + (pending ? "你们上次是你在等他回话，他一直没回。" : "") + tone + "）" + hot;
  return { sysExtra, mood: cur, settledAt: settled ? settled.settledAt : lastSettledAt };
}

// 他发来一条文字：情绪规则评估 + 位置事实快判 + 热点保鲜（全部静默）
// v1.431.0 去虚构：日程×情绪联动/愿望钩子退役（AI=档案主人本人，不编「她在忙什么」
// 「她想去的城市」）；他换城的事实入记忆账保留（真实对话内容），spot 空串（模拟定位退役）。
function onUserText(text, now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  let delta = mood.appraiseRound(text, m, now0);
  if (delta) m = mood.applyDelta(m, delta, now0, delta);
  mood.saveMood(m);
  const g = geo.loadGeo(now0);
  const city = geo.userCityFromText(text, now0);
  const next = geo.applyUserCity(g, city, now0);
  if (next) geo.saveGeo(next);
  // 城市变迁感知（v1.312.0，mem0 fact-update 同构）：他换城不再静默换档——
  // 档案照换，同时入一条她的记忆账（旧城事实留在时间线里当过去，新事实当现状，
  // 「事实只增不改」与 hisData 同款），并产出一枚轻锚让页面并进本轮 sysExtra，
  // 自然接一句（不写死台词）；首次报到只是建档不算事件。
  let cityShift = null;
  if (next) {
    const fact = next.first
      ? "他说自己在" + city
      : "他从" + next.prev + "到了" + city;
    try {
      memory.saveMemory(memory.applyOps(memory.loadMemory(), [fact], [], now0, { spot: "" }));
    } catch (e) {
      // 入账失败静默，档案已换不算丢
    }
    if (!next.first) {
      cityShift = "〔他刚说自己从" + next.prev + "到了" + city + "。他挪窝了，可以问一句为什么或关心下新城市，别审问。〕";
    }
  }
  trending.refresh(now0); // 他提"最近很火的xx"之前保证榜单新鲜
  followup.fromText(text, now0); // 他随口说的事记进惦记账本（v1.5.3）
  pledge.fromText(text, now0); // 他答应她的事记进承诺账本（v1.32.0，promises 的镜像：她上心等着）
  correct.fromText(text, now0); // 他纠正她记错的原话即时入账（v1.16.0，不等 LLM 整理）
  birthday.fromText(text, now0); // 他报的生日落进他的生日账（v1.321.0，静默不入记忆链）
  return { mood: m, cityShift };
}

// 照片看完（v1.24.0，mem0 两段式）：vision 描述落进气泡后把这张图提炼成一条她的
// 照片记忆（失败静默不入账，宁缺毋滥）；之后由 block/selectPhoto 两路回指。
// v1.431.0 去虚构：空间标签退役——模拟定位推出的「她所在场景」不是真实信息，spot 空串。
async function onPhotoDescribed(settings, desc, now) {
  const now0 = now || Date.now();
  return await photoMemory.fromDescription(settings, desc, now0, "");
}

// 她回复完成（v1.11.0）：页面 onFinish 成功分支调用——她答应他的事规则提取入承诺
// 账本（Mirrai openLoops 反向），每轮都跑不进 consolidateRound 的节流结算。
function onAiReply(text, now) {
  const now0 = now || Date.now();
  promises.fromAiText(text, now0);
}

// 他给她看照片：正向互动（内容情绪等 vision 描述后再说）
function photoShare(now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  m = mood.applyDelta(m, { dv: 0.08, de: 0.05, dc: 0.3 }, now0, { why: "他给她看了照片", src: "rule" });
  mood.saveMood(m);
  return { mood: m };
}

// 她撤回了一条消息（v1.261.0，微信「打了又删」同构）：小概率在这轮回复前先出「打了又删」
// 的戏票——页面落一条灰字行（pat 家族，不进 LLM 历史），note 并进本轮 sysExtra 让她带一点
// 欲言又止的余味；删掉的原文连模型都不知道（戏票不入账，复述不出=穿不了帮）。门控与概率
// 在 unsay.decide（档位/轮数/4h 冷却），档位取她当前心情（moodTier 同 unsay 家族取法）。
function maybeUnsay(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return unsay.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds
  });
}

// 她陪你玩骰子/猜拳（v1.266.0，微信表情面板骰子/猜拳彩蛋同构）：他刚甩了一个，回复前她
// 也甩一个回来（role:"ai" 带 type 进 LLM 历史，她真实玩了要被记住），note 带胜负并进
// 本轮 sysExtra 轻锚。门控与概率在 dice.decide（档位/轮数，无冷却——玩就玩），档位取
// 她当前心情（moodTier 同 pat 取法）。
function maybeDice(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return dice.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    vrand: o.vrand,
    kind: o.kind,
    his: o.his,
    rounds: o.rounds
  });
}

// 她主动打来语音/视频电话（v1.267.0 语音，v1.463.0 扩视频——微信「对方邀请你通话」同构）：
// 回复前小概率她直接来电——不想打字了想听声音/带情绪想当面说清/高兴的事想被看见。
// 门控（档位 upset 高位/轮数/24h 冷却）与来电语境（opener 接起第一句 + note + mode）在
// callin.decide，编排层只管弹横幅、拒接落灰字、接听交接。
function maybeCallin(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return callin.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    vrand: o.vrand,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds
  });
}

// 她分享朋友的名片（v1.268.0，微信「推荐名片」同构）：他聊到她的朋友时，她偶尔顺手把
// 那个朋友的名片发过来。门控（档位/轮数/48h 冷却）与语境检测（他提到谁就发谁的名片，没提
// 则随机）在 contact.decide，编排层只管落名片卡（role:"ai" 进 LLM 历史，同红包先例）和轻锚。
function maybeContact(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return contact.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content
  });
}

// 她发位置（v1.269.0，微信「对方发来位置」同构）：他问她在哪/说等你/要来接时，她偶尔把
// 此刻真实待的地方发过来。接招式语境门（TRIGGERS 不命中恒 null——没人问发定位很怪）与
// 门控（档位/轮数/24h 冷却）在 herloc.decide，编排层只管落位置卡（role:"ai" 进 LLM
// 历史，同红包先例）和轻锚。
function maybeHerloc(opts) {
  const o = opts || {};
  const now0 = o.now || Date.now();
  const m = mood.loadMood(now0);
  // spot（v1.431.0 去虚构）：模拟定位退役不再推断，空串走 herloc 全池向后兼容
  return herloc.decide({
    tier: mood.moodTier(m).key,
    spot: "",
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content
  });
}

// 她分享歌曲（v1.270.0，微信音乐分享卡同构）：她偶尔把正在单曲循环的那首发过来。
// 双轨触发（他聊到歌语境命中概率翻倍，没聊则低频自发分享手头循环的歌——听歌是自发的
// 状态外露）与门控（档位/轮数/36h 冷却）在 song.decide，编排层只管落歌卡和轻锚。
// v1.612.0 歌池接真实数据：他的 music_tracks 收藏歌单（Neon→bridge facts→hisData）经
// poolFromFacts 解析成池传入——她分享的是翻他歌单循环上的歌；没同步过 facts 回落人物志池。
// v1.615.0 池子过 currentFacts：同 key 多版本并存（myfood/music 不走 --prune，升级靠
// 同 key 新旧文案共存）下平铺 loadFacts 会把旧版收藏也解析进池——她分享他早就不在
// 听的旧版歌。与下方档案注入喂 currentFacts 同家族口径（每 key 取 ts 最新=现状）。
function maybeSong(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return song.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content,
    pool: song.poolFromFacts(hisData.currentFacts(hisData.loadFacts()))
  });
}

// 她发文件卡（v1.409.0，微信「对方发送文件」同构）：工作/画稿语境小概率甩个文件过来
//（分镜/设定稿/合同，画师人设的「活」），或者日常琐事清单。门控与概率（情绪档位/轮数/
// 24h 冷却/语境双轨）在 herfile.decide，编排层只管落文件卡和轻锚。
function maybeHerFile(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return herfile.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content
  });
}

// 她转发链接卡（v1.416.0，微信「对方分享文章/链接卡」同构）：刷到好文章顺手转给他
//（插画/配色/展览，画师人设的分享欲），或者日常健康/手帐。门控与概率（情绪档位/轮数/
// 48h 冷却/语境双轨）在 herlink.decide，编排层只管落链接卡和轻锚。
function maybeHerLink(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return herlink.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content
  });
}

// 她跟甩表情包（v1.527.0，微信 聊天互发表情包 同构）：他从面板甩了表情包（编排层守卫
// 尾条 sticker），回复前她偶尔也随手跟一个回来——斗图接住了比打字更近。门控（档位/轮数/
// 30min 冷却/清单非空）与选图在 sticker.decide，图全从他的收藏清单来（她没有自己的收藏
// 夹，同一个人常用同一套图本就是一回事），编排层只管落图卡和轻锚。
function maybeSticker(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return sticker.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    vrand: o.vrand,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    list: o.list
  });
}

// 组装请求原料（v1.423.0 拼装上云后只产不下厨）：core+softs 系统块 + 最近 N 条（带图转
// vision）；返回 {core, softs, messages} 交给 ai.chatStream 发 bridge /chatv2 服务端拼装。
// lastIngredients（v1.439.0，SillyTavern Prompt Inspector 同构）：内存留最近一轮 core/softs
// 快照（进程内、不落盘），设置页「本轮注入」面板翻给人看；messages 不留（聊天本来可见）。
let lastIngredients = null;
async function buildPayload(settings, history, readPhotoBase64, sysExtra, now) {
  const now0 = now || Date.now();
  const limit = Math.max(2, settings.contextLimit || 20);
  const messages = history || [];
  const windowSize = Math.trunc(limit) || messages.length;
  const recent = [];
  for (let i = messages.length - 1; i >= 0 && recent.length < windowSize; i -= 1) {
    const message = messages[i];
    if (message && !message.failed) recent.push(message);
  }
  recent.reverse();
  const apiRecent = await buildApiMessages(recent, readPhotoBase64, 3);
  const cur = mood.loadMood(now0);
  const recentUsers = recentUserMessages(history);
  const recentTexts = recentUsers.map((m) => m.content);
  const triggerText = recentTexts.join(" ");
  // 档案快照无条件装载（v1.613.0）：纯图轮（他发图一个字没说）没有 triggerText 可检索，
  // 但他的档案不该整块缺席——facts 常载（loadFacts 是 storage 读，便宜），hisLoreBlock
  // 空 text 走 misc 兜底卷（零命中口径）；有字轮的卷级/事实级检索照旧不受影响
  const facts = hisData.currentFacts(hisData.loadFacts());
  // v1.431.0 去虚构：spot 推断/动线事件退役（模拟日程×模拟定位推「她此刻在哪」，
  // 与「AI=档案主人本人、信息只来自数据库」矛盾）——记忆空间标签/照片回指的 spot
  // 一律空串；她的世界 loreBlock 已于 v1.430.0 退役，persona.js 只剩 isTrivial 门控。
  const location = geo.loadGeo(now0);
  const weather = geo.loadWeather(now0);
  // 她翻聊天记录（v1.10.0，Hermes session_search 精神）：用最近 3 条用户消息作
  // query 静默检索全量历史（不只上下文窗口），命中原始消息以围栏注入防编造；
  // 已落上下文窗口的近段排除不重复（ST 移除重排同构）。零命中/零废话门控跳过。
  let histBlock = "";
  if (triggerText && !persona.isTrivial(triggerText)) {
    // scan: 查询时间锚（昨天/上周…）零内容命中时段域扫描兜底（v1.309.0，mem0 temporal 同构）
    const found = historySearch.searchHistory(history, triggerText, { excludeCount: limit, scan: true });
    if (found) histBlock = historySearch.historyBlock(found.hits);
  }
  // 主动开口槽位只留惦记/照片回指两家（v1.431.0 去虚构：翻梗 jokes 退役——段子是
  // 编出来的「她刚看到」，不是真实互动）。
  const fuBlock = followup.block(now0);
  const pmBlock = fuBlock ? "" : photoMemory.block(now0, "");
  // 系统块分两层（v1.182.0，SillyTavern world info budget 同构；v1.423.0 拼装上云）：
  // core 是她的存在基础（人设/情绪/日程/时刻）绝不裁；其余块按现有拼接顺序（既定
  // 优先级）排进 softs，由 bridge /chatv2 服务端装 token 预算、装不下的整块放弃
  // 绝不截半块（bridge/assemble.js）。默认 16K，settings.sysBudget 透传可调。
  // sysCore 身份层（v1.431.0 去虚构）：prompt+关系预设+真数据块（热点/实测天气/时刻）。
  // mood 叙事三块（moodBlock/vibeBlock/echoBlock 编「她今天什么心情」）、placeBlock/
  // cityBlock（模拟定位×城市限定物）、schedule.block（模拟日程）全部退役——情绪引擎
  // 本体保留（petname 档位/精评闭环还吃 moodTier），但不再向模型虚构她的状态叙事。
  const sysCore =
    settings.personaPrompt +
    roles.roleBlock() + // 你们的关系（v1.430.0 身份预设，sysCore 身份层绝不裁）
    trending.block(now0) +
    geo.weatherBlock(now0, weather) + // 此刻天气：实测数据直报（真实城市+实测温+体感）
    geo.hisWeatherBlock(location, now0, weather) + // 他那边天气：对方真实城市实测
    nowBlock(new Date(now0));
  // 文章注入（v1.431.0）：档案事实里带链接的（他写过的文章/收藏的文本资料），本轮对话
  // 踩到相关话题时经 bridge /fetch 抓正文注入——正文不在库里，不抓不注，AI 不许编。
  let articleBlk = "";
  try {
    articleBlk = await hisData.articleBlock(triggerText, facts);
  } catch (e) {
    articleBlk = "";
  }
  // 软块按优先级排列，由 bridge 按 token 预算裁剪。
  const sysSofts = [
    memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, "", now0),
    hisData.hisLoreBlock(recentTexts, facts),
    articleBlk,
    histBlock,
    style.block(history),
    petname.block(history, now0, mood.moodTier(cur).key),
    tact.note(recentUsers, now0),
    will.note(history, now0),
    repair.note(recentUsers, now0),
    rhythm.note(history, now0),
    fuBlock,
    pmBlock,
    promises.block(now0),
    pledge.block(now0),
    correct.block(now0),
    residue.block(now0),
    photoMemory.selectPhoto(triggerText, now0, ""),
    geo.tempAnswer(triggerText, weather), // 温度直报：实测数字直报，没缓存不注
    // 生日+纪念日日历块（v1.321.0 生日账 / v1.442.0 纪念日账）：今天/临近的日历触发
    // 常驻软块，两段拼同一块（都不为空时换行隔开），双空整块空不占预算
    (birthday.note(now0) + (birthday.note(now0) && days.note(now0) ? "\n" : "") + days.note(now0)),
    festivals.block(now0),
    (sysExtra || "")
  ];
  // 拼装上云（v1.423.0，聊天上云第二步）：本函数只产原料——core（永不裁的系统块拼接）
  // + softs（有序软块）+ 已成形 history（vision 图消息已转好），token 预算裁块与 system
  // 包装配在 bridge /chatv2 服务端做（bridge/assemble.js，Worker 内联同款）——改拼装口径
  // 只动 bridge，不再重传小程序包。ai.chatStream 把 ingredients 原样发上去。
  lastIngredients = { core: sysCore, softs: sysSofts, at: now0 };
  return { core: sysCore, softs: sysSofts, messages: apiRecent };
}

// 裸占位判定（v1.574.0，占位不冒充可结算文本家族收口）：账本里「[语音]/[表情]/[视频]」
// 标签独占的 content 无可结算语义——五卡复合「[标签] 信息」带真信息不算（v1.570 口径同构），
// 有转写的语音/带配文的图是真文字也不算。
function isBarePlaceholder(text) {
  return /^\[(语音|表情|视频)\]$/.test(String(text || "").trim());
}

// 每轮成功回复后的后台结算：LLM 精评（每 6 轮）+ 记忆提炼 + 画像刷新（每 8 轮）。全部失败静默。
// 计数器由页面持有透传（会话级状态），返回更新后的计数器与可能被精评改动的 mood。
async function consolidateRound(settings, messages, llmAppraiseCount, consolidateCount, now) {
  const now0 = now || Date.now();
  const out = { llmAppraiseCount: (llmAppraiseCount || 0) + 1, consolidateCount: consolidateCount || 0, mood: null };
  const rev = (messages || []).slice().reverse();
  // 精评/体检/提炼只对真文字说话（v1.574.0）：旧版 content 真值命中裸占位——每 6 轮的精评
  // 拿「他说：[语音]」分析（LLM 对占位字面不保证输出 none，空转甚至误账）、出站体检对
  // 「[表情]」跑 AI 味四项、记忆提炼交换文本混占位噪声；且最近几条全占位时真文字被错跳
  // 永不参评。跳过裸占位往前找真文字，找不到就整体跳过不硬评。
  const lastUser = rev.find((m) => m.role === "user" && m.content && !isBarePlaceholder(m.content));
  const lastAi = rev.find((m) => m.role === "ai" && m.content && !m.failed && !isBarePlaceholder(m.content));
  if (lastAi) {
    // 回复卫生（v1.5.5）：出站体检四项 AI 味，脏记/净销——她上一条 AI 回复之后的都是她的旧样本
    const idx = (messages || []).indexOf(lastAi);
    residue.record(lastAi.content, (messages || []).slice(0, idx).filter((m) => m.role === "ai" && !m.failed).map((m) => m.content), now0);
  }
  if (out.llmAppraiseCount % 6 === 0 && lastUser) {
    const delta = await mood.appraiseWithLlm(settings, lastUser.content, lastAi && lastAi.content, mood.loadMood(now0));
    if (delta) {
      const cur = mood.refreshMood(now0);
      out.mood = mood.applyDelta(cur, delta, now0, delta);
      mood.saveMood(out.mood);
    }
  }
  const usable = (messages || []).filter((m) => !m.failed && m.content && !isBarePlaceholder(m.content)).slice(-6); // 裸占位不进提炼交换文本（v1.574.0）
  if (!usable.length) return out;
  const exchange = usable.map((m) => (m.role === "user" ? "他：" : "TA：") + m.content).join("\n");
  const existing = memory.loadMemory();
  const ops = await memory.consolidate(settings, existing, exchange);
  if (!ops || (!ops.add.length && !ops.del.length)) return out;
  // v1.431.0 去虚构：空间标签退役——模拟定位推出的「她所在场景」不是真实信息。
  // v1.638.0 账本回同步（记忆域）：existing 读于提炼 await 前，网络窗里记忆管理页
  // （v1.437.0，设置页入口）手动增删照常落账——结算重读当下账本再套 ops：del 按文本
  // 匹配找不到=窗外已删不复活，add 去重连窗外新条一起算；拿旧镜像整本覆写=窗外
  // 手动增删蒸发/重启才跳对（v1.633 聊天账本同形，跨域第一员）。做梦口 497 行
  // 本就 then 回调内重读，无需换装。
  memory.saveMemory(memory.applyOps(memory.loadMemory(), ops.add, ops.del, now0, {}));
  out.consolidateCount += 1;
  if (out.consolidateCount % 8 === 0) {
    // 她做梦（v1.19.0，Letta dreaming 精神）：后台整理合并记忆碎片 + 画像刷新，
    // 同一个做梦时刻的两件事；各自失败静默。
    const profile0 = memory.loadProfile(); // v1.643.0 快照对位：窗前画像串
    memory
      .refreshProfile(settings, profile0, memory.loadMemory())
      .then((p) => {
        if (!p) return;
        // v1.643.0 落账对位：精炼网络窗里画像被备份恢复/另一实例同口并发改过则放弃本次落账
        //（精炼基于窗前旧数据已过时，静默放弃 v1.635 同款）；画像未被碰过才落
        if (memory.loadProfile() !== profile0) return;
        memory.saveProfile(p);
      });
    memory
      .tidy(settings, memory.loadMemory())
      .then((tidied) => {
        const next = tidied && memory.applyTidy(memory.loadMemory(), tidied, now0);
        if (next) memory.saveMemory(next);
      });
  }
  return out;
}

// 滚动摘要轮（v1.257.0，SillyTavern Summarize 同构）：回复落定后后台跑——上下文窗口裁掉的
// 旧段攒够 DIGEST_BATCH 条就让模型增量重摘（旧摘要+新消息一起送入，ST Raw 模式），成功落
// 账本 aigf_chat_digest；失败静默（下次攒批再摘，最坏晚一轮）。非阻塞：页面不等它。
function digestAsk(settings, messages) {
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
        messages: messages,
        stream: false,
        temperature: 0.2,
        max_tokens: 400
      },
      success(res) {
        try {
          resolve(String(res.data.choices[0].message.content).trim());
        } catch (e) {
          resolve("");
        }
      },
      fail() {
        resolve("");
      }
    });
  });
}

async function digestRound(settings, history) {
  const state = store.loadDigestState();
  const usable = (history || []).filter((m) => !m.failed);
  const limit = Math.max(2, (settings && settings.contextLimit) || 20);
  if (!digest.shouldDigest(usable, state, limit)) return false;
  const texts = digest.pendingSlice(usable, Number(state.upTo) || 0, limit).map(digest.toDigestText);
  const text = await digestAsk(settings, digest.buildDigestMessages(state, texts));
  if (!text) return false;
  // v1.643.0 落账重读（快照对位同族）：摘要网络窗里清空聊天（v1.259 口径）/备份恢复/另一实例
  // 并发结算照常落账——账未被碰过原样落；被碰过：清成空账=放弃本口落账（摘要不能复活已删对话），
  // 并发轮推进过=从当下游标续算不冲回。旧码拿窗前 state 整本覆写=清空后摘要复活+游标回退重复摘
  const fresh = store.loadDigestState();
  if (JSON.stringify(fresh) !== JSON.stringify(state)) {
    if (!fresh.upTo && !fresh.digest) return false;
    store.saveDigestState(digest.settleDigest(fresh, usable, limit, text));
    return true;
  }
  store.saveDigestState(digest.settleDigest(state, usable, limit, text));
  return true;
}

// 最近一张还没被 vision 描述过的照片（纯函数；页面负责读文件和把描述写进气泡）
function nextUndescribedPhoto(messages) {
  const msgs = messages || [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m.imgPath) continue;
    if (m.sticker) continue; // 表情包有 [表情] 占位文案，不是给她看的照片，不进 vision 描述
    if (m.content || m.failed) return null; // 已描述过/失败的不重复
    return m;
  }
  return null;
}

// 输入前迟滞（v1.404.0，微信「对方正在输入…」时序同构）：他发出去的消息，她不是秒回的
// 机器——先静默一拍（400–1200ms，她还没看到/刚看到），迟滞结束流式才开始，顶部标题此
// 刻才翻「对方正在输入…」。纯函数收 rand，smoke 钉边界；编排层在 requestAi 开局轮 await。
function typingLag(rand) {
  return 400 + Math.round(Math.min(1, Math.max(0, rand || 0)) * 800);
}

// 输入中抖动（v1.406.0，微信「打了又删」时序同构）：迟滞期的小概率变奏——标题先亮一拍
// （她开始打字）、熄一拍（打了又删）、再亮（重打中），结尾停在亮等流式接管收掉。五分之
// 一轮才演（rand<0.2）；三拍全部从迟滞时长里按比例切（亮 30%/熄 25%/头段安静 45%），
// 亮/熄各带 200/150ms 下限保拍，迟滞太短演不下三拍就整轮退化为纯等待——迟滞总时长一毫
// 秒不变，只动标题亮熄，不动「流式何时开始」。纯函数 Node 可测；页面态 ghostTyping 由
// 编排层驱动，与 streaming 共用标题三元。
function typingJitter(rand, lagMs) {
  const r = Math.min(1, Math.max(0, rand || 0));
  if (r >= 0.2) return { blink: false, quietMs: 0, onMs: 0, offMs: 0 };
  const lag = Math.max(0, lagMs || 0);
  const onMs = Math.max(200, Math.round(lag * 0.3));
  const offMs = Math.max(150, Math.round(lag * 0.25));
  if (onMs + offMs >= lag) return { blink: false, quietMs: 0, onMs: 0, offMs: 0 };
  return { blink: true, quietMs: lag - onMs - offMs, onMs, offMs };
}

// 她引用回复（v1.407.0，微信引用回复同构）：他引用她的话来回应——对话惯性，一半概率她
// 也引用他的原句回（对称回应）；或他甩来一段 ≥60 字的长文，偶发引用对准重点回
//（rand<0.12）。摘录口径与他侧长按引用同款 40 字截断（超出带省略号），quoteId 指向他
// 的消息本体，点引用块跳原文（onQuoteJump 通用）。没有可引用的纯文本就返回 null，纯
// 函数只做决定，页面态与落账由编排层驱动。
function pickHerQuote(rand, lastUser) {
  if (!lastUser || !lastUser.id || !lastUser.content) return null;
  const cut = lastUser.content.length > 40 ? lastUser.content.slice(0, 40) + "…" : lastUser.content;
  if (lastUser.quote && rand < 0.5) return { quote: cut, quoteId: lastUser.id }; // 对称回应：他刚引用了她的某句话
  if (!lastUser.quote && lastUser.content.length >= 60 && rand < 0.12) return { quote: cut, quoteId: lastUser.id }; // 长文偶发引用
  return null;
}

module.exports = {
  reenter, pageOpen, absenceSettle, greetCheck, onUserText, onAiReply, onPhotoDescribed, photoShare, maybeUnsay, maybeDice, maybeCallin, maybeContact, maybeHerloc, maybeSong, maybeHerFile, maybeHerLink, maybeSticker, typingLag, typingJitter, pickHerQuote,
  buildPayload, consolidateRound, nextUndescribedPhoto, digestRound, lastIngredients: () => lastIngredients,
  pickDigest: digest.pickDigest
};
