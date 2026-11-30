// 编排层（v1.4.9 逻辑/渲染分离）：页面只做渲染和 wx 胶水（流式 UI/相册/剪贴板），
// 所有引擎调度（情绪/地理/热点/记忆）收在这里——Node 无头可测，页面再也不长业务逻辑。
// 调用约定：页面持有 moodState（渲染无关，纯透传），chatFlow 负责落库与状态迁移。
"use strict";

// 目录 require 必须写到文件：微信模块系统不做 Node 式 index.js 目录解析（v1.426.1
// 实修——require("../domain/memory") 在 Node/smoke 全绿，真机/IDE 编译期 module
// 'domain/memory.js' is not defined，首页注册失败白屏）
const memoryDomain = require("../domain/memory/index");
const conversationDomain = require("../domain/conversation/index");
const relationshipDomain = require("../domain/relationship/index");
const worldDomain = require("../domain/world/index");
const socialDomain = require("../domain/social/index");
const messageDomain = require("../domain/message/index");
const mood = relationshipDomain.mood;
const persona = memoryDomain.persona;
const trending = worldDomain.trending;
// 朋友圈/日记/朋友/日程的惰性补记（v1.431.0）：只喂 moments 页 UI 展示，不进 prompt
//（prompt 注入链已全线退役这四家的块）——编排层保留绑定让补记照跑，删除待她侧退役。
const diary = memoryDomain.diary;
const feed = socialDomain.feed;
const followup = relationshipDomain.followup;
const photoMemory = memoryDomain.photoMemory;
const tact = relationshipDomain.tact;
const will = require("./will");
const repair = relationshipDomain.repair;
const rhythm = require("./rhythm");
const pledge = relationshipDomain.pledge;
const residue = require("./residue");
const roles = require("./roles");
const config = require("./config");
const store = require("./store");
const style = require("./style");
const birthday = require("./birthday");
const festivals = worldDomain.festivals;
const petname = require("./petname");
const correct = require("./correct");
const geo = worldDomain.geo;
const memory = memoryDomain.memory;
const hisData = require("./hisData");
const historySearch = conversationDomain.historySearch;
const promises = relationshipDomain.promises;
const { recentUserMessages } = require("./topics/recentMessages");
const digest = conversationDomain.digest;
const unsay = require("./unsay");
const redpacket = messageDomain.redpacket;
const herpat = messageDomain.herpat;
const dice = messageDomain.dice;
const callin = messageDomain.callin;
const contact = messageDomain.contact;
const herloc = messageDomain.herloc;
const song = messageDomain.song;
const herpay = messageDomain.herpay;
const herfile = messageDomain.herfile;
const herlink = messageDomain.herlink;
const { buildApiMessages } = conversationDomain.chatPayload;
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

// 他拍了拍她（v1.8.1，微信拍一拍语义）：比看照片更轻的亲昵动作，情绪微动；
// 反应对齐微信「被拍不强制回话」——不立刻触发送话，note 挂起等他下一次说话时
// 由页面拼进 sysExtra，让她「顺便」反应（回拍/吐槽/害羞留给模型，不写死台词）。
function pat(now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  m = mood.applyDelta(m, { dv: 0.05, de: 0.02, dc: 0.2 }, now0, { why: "他拍了拍她", src: "rule" });
  mood.saveMood(m);
  return {
    mood: m,
    note:
      "\n\n【他拍了拍你】刚才他双击了你的头像拍了你一下（微信拍一拍，亲昵的小动作）。" +
      "他还在等消息没说话——你可以等他开口时顺便反应：回拍他、嫌他手贱、或者装没感觉到，怎么自然怎么来，别汇报机制。"
  };
}

// 她撤回了一条消息（v1.261.0，微信「打了又删」同构）：小概率在这轮回复前先出「打了又删」
// 的戏票——页面落一条灰字行（pat 家族，不进 LLM 历史），note 并进本轮 sysExtra 让她带一点
// 欲言又止的余味；删掉的原文连模型都不知道（戏票不入账，复述不出=穿不了帮）。门控与概率
// 在 unsay.decide（档位/轮数/4h 冷却），档位取她当前心情（moodTier 同 pat 取法）。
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

// 她发红包（v1.264.0，微信 对方发红包 同构）：小概率在这轮回复前先落一张她发的红包卡
// （role:"ai" 带 red，进 LLM 历史——她真实做过的事要被记住），note 并进本轮 sysExtra
// 轻锚「发了、等拆、别把钱挂嘴边」。门控与概率在 redpacket.decide（档位/轮数/72h 冷却），
// 档位取她当前心情（moodTier 同 pat 取法）。
function maybeRedpacket(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return redpacket.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds
  });
}

// 她拍了拍你（v1.265.0，微信「对方拍了拍你」同构）：小概率在这轮回复前先伸手拍他一下——
// 页面落一条灰字行（pat 家族，不进 LLM 历史），note 并进本轮 sysExtra 让她自然接住。
// 他拍她早就有（v1.8.1/v1.204），这里补的是双向的另一侧。门控与概率在 herpat.decide
//（档位/轮数/6h 冷却），档位取她当前心情（moodTier 同 pat 取法）。
function maybeHerpat(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return herpat.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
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

// 她主动打来语音电话（v1.267.0，微信「对方邀请你语音通话」同构）：回复前小概率她直接来电
// ——不想打字了想听声音/带情绪想当面说清。门控（档位 upset 高位/轮数/24h 冷却）与来电语境
// （opener 接起第一句 + note）在 callin.decide，编排层只管弹横幅、拒接落灰字、接听交接。
function maybeCallin(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return callin.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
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
    content: o.content
  });
}

// 她发起转账（v1.271.0，微信「对方发起转账」同构）：他哭穷/说没钱吃饭时，她偶尔直接转
// 一笔过来——「给你别推」的动作不是施舍。语境检测（他哭穷概率翻倍）与门控（档位/轮数/
// 72h 冷却）在 herpay.decide，编排层只管落转账卡和轻锚。
function maybeHerpay(opts) {
  const o = opts || {};
  const m = mood.loadMood(o.now || Date.now());
  return herpay.decide({
    tier: mood.moodTier(m).key,
    rand: o.rand,
    pick: o.pick,
    lastAt: o.lastAt,
    now: o.now,
    rounds: o.rounds,
    content: o.content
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

// 组装请求原料（v1.423.0 拼装上云后只产不下厨）：core+softs 系统块 + 最近 N 条（带图转
// vision）；返回 {core, softs, messages} 交给 ai.chatStream 发 bridge /chatv2 服务端拼装。
async function buildPayload(settings, history, readPhotoBase64, sysExtra, now) {
  const now0 = now || Date.now();
  const limit = Math.max(2, settings.contextLimit || 20);
  const usable = (history || []).filter((m) => !m.failed);
  const recent = usable.slice(-limit);
  const apiRecent = await buildApiMessages(recent, readPhotoBase64, 3);
  const cur = mood.loadMood(now0);
  const recentUsers = recentUserMessages(history);
  const triggerText = recentUsers.map((m) => m.content).join(" ");
  // v1.431.0 去虚构：spot 推断/动线事件退役（模拟日程×模拟定位推「她此刻在哪」，
  // 与「AI=档案主人本人、信息只来自数据库」矛盾）——记忆空间标签/照片回指的 spot
  // 一律空串；她的世界 loreBlock 已于 v1.430.0 退役，persona.js 只剩 isTrivial 门控。
  const location = geo.loadGeo(now0);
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
    geo.weatherBlock(now0) + // 此刻天气：实测数据直报（真实城市+实测温+体感）
    geo.hisWeatherBlock(location, now0) + // 他那边天气：对方真实城市实测
    nowBlock(new Date(now0));
  // 文章注入（v1.431.0）：档案事实里带链接的（他写过的文章/收藏的文本资料），本轮对话
  // 踩到相关话题时经 bridge /fetch 抓正文注入——正文不在库里，不抓不注，AI 不许编。
  let articleBlk = "";
  try {
    articleBlk = await hisData.articleBlock(triggerText);
  } catch (e) {
    articleBlk = "";
  }
  // sysSofts 有序软块（v1.431.0 去虚构收口）：真实互动账（记忆/档案事实/聊天史检索/
  // 风格/称呼/细节回应/惦记/承诺/纠正/残留/照片回指）+ 真数据块（温度直报/他的生日/
  // 真实节日）+ 对方世界书。原「她的生活模拟」全家退役——topics 话题种子 143 域/
  // schedule 45+ 她的一天账/diary 小日记/jokes 翻梗/meal 今日饭况/milestone 纪念日/
  // friends 朋友圈账/feed 朋友圈动态/sport·herpin 她的互动账/geo 生活账（晴天效率/
  // 初雪/感冒/运动/晾晒/雨天如果/日落）——那些是代码编出来的人生，不是数据库里的真话。
  const sysSofts = [
    memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, "", now0),
    hisData.hisLoreBlock(recentUsers.map((m) => m.content).filter(Boolean), hisData.loadFacts()),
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
    geo.tempAnswer(triggerText, geo.loadWeather(now0)), // 温度直报：实测数字直报，没缓存不注
    birthday.note(now0), // 他的生日账（v1.321.0）：今天/临近的日历触发常驻软块
    festivals.block(now0),
    (sysExtra || "")
  ];
  // 拼装上云（v1.423.0，聊天上云第二步）：本函数只产原料——core（永不裁的系统块拼接）
  // + softs（有序软块）+ 已成形 history（vision 图消息已转好），token 预算裁块与 system
  // 包装配在 bridge /chatv2 服务端做（bridge/assemble.js，Worker 内联同款）——改拼装口径
  // 只动 bridge，不再重传小程序包。ai.chatStream 把 ingredients 原样发上去。
  return { core: sysCore, softs: sysSofts, messages: apiRecent };
}

// 每轮成功回复后的后台结算：LLM 精评（每 6 轮）+ 记忆提炼 + 画像刷新（每 8 轮）。全部失败静默。
// 计数器由页面持有透传（会话级状态），返回更新后的计数器与可能被精评改动的 mood。
async function consolidateRound(settings, messages, llmAppraiseCount, consolidateCount, now) {
  const now0 = now || Date.now();
  const out = { llmAppraiseCount: (llmAppraiseCount || 0) + 1, consolidateCount: consolidateCount || 0, mood: null };
  const rev = (messages || []).slice().reverse();
  const lastUser = rev.find((m) => m.role === "user" && m.content);
  const lastAi = rev.find((m) => m.role === "ai" && m.content && !m.failed);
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
  const usable = (messages || []).filter((m) => !m.failed && m.content).slice(-6);
  if (!usable.length) return out;
  const exchange = usable.map((m) => (m.role === "user" ? "他：" : "TA：") + m.content).join("\n");
  const existing = memory.loadMemory();
  const ops = await memory.consolidate(settings, existing, exchange);
  if (!ops || (!ops.add.length && !ops.del.length)) return out;
  // v1.431.0 去虚构：空间标签退役——模拟定位推出的「她所在场景」不是真实信息。
  memory.saveMemory(memory.applyOps(existing, ops.add, ops.del, now0, {}));
  out.consolidateCount += 1;
  if (out.consolidateCount % 8 === 0) {
    // 她做梦（v1.19.0，Letta dreaming 精神）：后台整理合并记忆碎片 + 画像刷新，
    // 同一个做梦时刻的两件事；各自失败静默。
    memory
      .refreshProfile(settings, memory.loadProfile(), memory.loadMemory())
      .then((p) => p && memory.saveProfile(p));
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
  reenter, pageOpen, absenceSettle, greetCheck, onUserText, onAiReply, onPhotoDescribed, photoShare, pat, maybeUnsay, maybeRedpacket, maybeHerpat, maybeDice, maybeCallin, maybeContact, maybeHerloc, maybeSong, maybeHerpay, maybeHerFile, maybeHerLink, typingLag, typingJitter, pickHerQuote,
  buildPayload, consolidateRound, nextUndescribedPhoto, digestRound,
  pickDigest: digest.pickDigest
};
