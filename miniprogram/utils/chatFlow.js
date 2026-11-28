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
const schedule = worldDomain.schedule;
const followup = relationshipDomain.followup;
const photoMemory = memoryDomain.photoMemory;
const jokes = require("./jokes");
const tact = relationshipDomain.tact;
const will = require("./will");
const repair = relationshipDomain.repair;
const rhythm = require("./rhythm");
const pledge = relationshipDomain.pledge;
const residue = require("./residue");
const diary = memoryDomain.diary;
const friends = socialDomain.friends;
const config = require("./config");
const store = require("./store");
const style = require("./style");
const meal = require("./meal");
const milestone = require("./milestone");
const birthday = require("./birthday");
const festivals = worldDomain.festivals;
const petname = require("./petname");
const correct = require("./correct");
const feed = socialDomain.feed;
const sport = require("./sport");
const herpin = require("./herpin"); // 置顶聊天账（v1.414.0，微信长按消息→置顶聊天 同构）
const geo = worldDomain.geo;
const memory = memoryDomain.memory;
const hisData = require("./hisData");
const historySearch = conversationDomain.historySearch;
const promises = relationshipDomain.promises;
const { buildTopicNotes } = require("./topics/index");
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

// 首次打开页面：时间账 + 旅行到点落地 + geo×mood + 热点/天气静默刷新
function pageOpen(now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  const previousGeo = geo.loadGeo(now0);
  const arrived = geo.tickTravel(previousGeo, now0);
  let location = arrived ? geo.saveGeo(arrived.geo) : previousGeo;
  // 愿望兑现（v1.320.0）：她真到了愿望城市，placeBlock「这是愿望，不是经历」条款
  // 必须改判——愿望从账里移除，同时入一条经历事实（她的记忆链路之后能自然说起）。
  // 他出差去过不算：兑现信号只认她自己的行程落地。
  if (arrived) {
    const cw = geo.consumeWish(location, arrived.dest, now0);
    if (cw.wish) {
      location = geo.saveGeo(cw.geo);
      try {
        const actNow = schedule.currentAct(schedule.linesForNow(now0), now0);
        memory.saveMemory(memory.applyOps(memory.loadMemory(), ["她终于把" + cw.wish + "兑现了"], [], now0, { spot: geo.spotOf(geo.loadGeo(now0), actNow, now0) }));
      } catch (e) {
        // 入账失败静默，愿望已从账里移除不算丢
      }
    }
  }
  const weather = geo.loadWeather(now0);
  const gd = geo.geoMoodDelta(location, weather, now0);
  if (gd) {
    m = mood.applyDelta(m, gd, now0, gd);
    mood.saveMood(m);
  }
  trending.refresh(now0);
  const cfg = config.loadSettings();
  schedule.refresh(cfg, now0); // 她的一天：当天日程没有就惰性排一次（失败回退模板）
  diary.refresh(cfg, store.loadHistory(), now0); // 她的小日记：当天没复盘过就写一句心里话（失败当天不再试）
  const fm = festivals.match(now0);
  feed.refresh(
    mood.moodTier(m).key,
    weather,
    fm && fm.when === "today" ? fm.name : null,
    now0
  ); // 她发朋友圈：当天到点的动态惰性补发（确定性伪随机，v1.17.0）
  friends.refresh(now0); // 她的朋友：当天和朋友的日常惰性补记（确定性伪随机，v1.21.0）
  geo.refreshWeather(location, now0);
  geo.refreshHisWeather(location, now0); // v1.334.0 两地天气账：异地才拉他那边的
  return { mood: m, arrived };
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
  // 她先开口也聊朋友（v1.22.0，GA/ai-town 社交记忆检索精神）：有新鲜的朋友动态就
  // 顶替泛泛的生活小事——同一槽位只说一件事，跟朋友的具体事件比「午睡醒了」值得开口。
  const frTopic = friends.greetTopic(now0);
  const life = frTopic ? "" : mood.latestLifeTopic(cur, now0);
  const topic = frTopic || life;
  // gtopic 当天只出一次（v1.338.0 开场去重账）：降温/雨/雪是连续态，连降三天
  // 她会连说三天「今天冷多了」——openTopic 本体保持纯，查/记标记在这里做。
  const gtopic = geo.greetServed(now0) ? "" : geo.openTopic(geo.loadGeo(now0), geo.loadWeather(now0), now0);
  if (gtopic) geo.markGreetServed(now0);
  // 时点感知（v1.12.0）：刚换段 ≤20 分钟，把"刚做完/正要做"说出口——她先开口
  // 时生活有了时点（刚下班的路上和上班摸鱼的开场不该一个味）。软指令不写死台词。
  const actM = schedule.actMoment(schedule.linesForNow(now0), now0);
  const actLine = !actM ? "" : actM.phase === "just-finished"
    ? "你刚忙完「" + actM.act + "」，跟他打招呼时可以顺口提一句刚做完什么。"
    : "你刚睡醒，正" + actM.act + "，打招呼时可以顺口说一句你的状态。";
  // 她主动分享热点（v1.26.0，whale-speakup 抽签节流 + bili-topics 一次性消费精神）：
  // 抽中且没有朋友故事可讲时，把刚刷到的一条热点当开场顺口分享——朋友的具体事件
  // 比热搜值得开口，同一开场槽位朋友优先；抽签/冷却/每日上限都在模块里管。
  // 他情绪低落不开场分享热搜（v1.27.0 tact：先接住情绪，不递热搜）；
  // 裂痕窗口内也不开（v1.29.0 repair：他冲她发完火她先开口该示好，不是递热搜）。
  const hot = (frTopic || tact.downWindow(messages, now0) || repair.ruptureState(messages, now0)) ? "" : trending.greetShare(now0);
  const sysExtra =
    "（" + (pending ? "你们上次是你在等他回话，他一直没回。" : "") + tone +
    (topic ? "另外，" + topic + "，想分享的话自然带一句。" : "") +
    (gtopic ? "还有，" + gtopic + "，想说就自然提。" : "") +
    (actLine ? actLine : "") + "）" + hot;
  return { sysExtra, mood: cur, settledAt: settled ? settled.settledAt : lastSettledAt };
}

// 他发来一条文字：情绪规则评估（带日程×情绪联动）+ 位置事实快判 + 愿望钩子 + 热点保鲜（全部静默）
function onUserText(text, now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  let delta = mood.appraiseRound(text, m, now0);
  if (delta) {
    // 日程×情绪（v1.5.6）：她此刻在忙什么，决定他的话怎么落
    const lv = schedule.busyLevel(schedule.currentAct(schedule.linesForNow(now0), now0));
    delta = schedule.tuneDelta(delta, lv);
    m = mood.applyDelta(m, delta, now0, delta);
  }
  mood.saveMood(m);
  const g = geo.loadGeo(now0);
  const city = geo.userCityFromText(text, now0);
  const next = geo.applyUserCity(g, city, now0);
  const wish = geo.wishFromText(text, g, now0);
  const withWish = geo.addWish(next || g, wish, now0);
  if (next || wish) geo.saveGeo(withWish);
  // 城市变迁感知（v1.312.0，mem0 fact-update 同构）：他换城不再静默换档——
  // 档案照换，同时入一条她的记忆账（旧城事实留在时间线里当过去，新事实当现状，
  // 「事实只增不改」与 hisData 同款），并产出一枚轻锚让页面并进本轮 sysExtra，
  // 她自然接一句（惊喜/关心/异地开启，不写死台词）；首次报到只是建档不算事件。
  let cityShift = null;
  if (next) {
    const fact = next.first
      ? "他说自己在" + city
      : "他从" + next.prev + "到了" + city;
    try {
      const actNow = schedule.currentAct(schedule.linesForNow(now0), now0);
      const spotNow = geo.spotOf(geo.loadGeo(now0), actNow, now0);
      memory.saveMemory(memory.applyOps(memory.loadMemory(), [fact], [], now0, { spot: spotNow }));
    } catch (e) {
      // 入账失败静默，档案已换不算丢
    }
    if (!next.first) {
      const herCityNow = geo.loadGeo(now0).herCity || "";
      if (city === herCityNow) {
        cityShift = "〔他刚说自己到了你的城市（之前在" + next.prev + "）。他来你在的地方了，这是重逢，可以惊喜可以接风，一两句自然带出，别重复念。〕";
      } else if (next.prev === herCityNow) {
        cityShift = "〔他刚说自己去了" + city + "（之前跟你在一个城市）。你们刚变成异地，这值得认真接一句，关心但不煽情。〕";
      } else {
        cityShift = "〔他刚说自己从" + next.prev + "到了" + city + "。他挪窝了，可以问一句为什么或关心下新城市，别审问。〕";
      }
    }
  }
  trending.refresh(now0); // 他提"最近很火的xx"之前保证榜单新鲜
  const cfg = config.loadSettings();
  schedule.refresh(cfg, now0); // 日程保鲜（跨天惰性重排）
  followup.fromText(text, now0); // 他随口说的事记进惦记账本（v1.5.3）
  pledge.fromText(text, now0); // 他答应她的事记进承诺账本（v1.32.0，promises 的镜像：她上心等着）
  correct.fromText(text, now0); // 他纠正她记错的原话即时入账（v1.16.0，不等 LLM 整理）
  birthday.fromText(text, now0); // 他报的生日落进他的生日账（v1.321.0，静默不入记忆链）
  jokes.mine(cfg, text, now0); // 他说的好笑的话挖成你们的梗（v1.25.0，异步静默失败不入账）
  return { mood: m, cityShift };
}

// 照片看完（v1.24.0，mem0 两段式）：vision 描述落进气泡后把这张图提炼成一条她的
// 照片记忆（失败静默不入账，宁缺毋滥）；之后由 block/selectPhoto 两路回指。
// 空间标签（v1.310.0）：拍照时她所在场景一并入账——情境依赖记忆，之后她回到同样
// 的场景更容易想起那张照片。
async function onPhotoDescribed(settings, desc, now) {
  const now0 = now || Date.now();
  const g = geo.loadGeo(now0);
  const act = schedule.currentAct(schedule.linesForNow(now0), now0);
  return await photoMemory.fromDescription(settings, desc, now0, geo.spotOf(g, act, now0));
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
  // spot 推断（v1.307.0）：日程活动 × geo 状态 → 她此刻具体在哪，位置卡只出兼容当地的卡
  const g = geo.loadGeo(now0);
  const act = schedule.currentAct(schedule.linesForNow(now0), now0);
  return herloc.decide({
    tier: mood.moodTier(m).key,
    spot: geo.spotOf(g, act, now0),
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
  const lastUserMsg = (history || []).slice().reverse().find((m) => m.role === "user" && m.content);
  const cur = mood.loadMood(now0);
  // 她的世界检索（v1.7.0，SillyTavern 模式）：触发文本学 scan depth 取最近 3 条
  // 用户消息；关键词/擦边命中直接注入，落到轮换态且不是废话时用 bge-m3 语义召回
  // 补位（vecstore，无 key/失败静默落回轮换，ST 原文：向量只是关键词的附加路径）
  const recentUsers = recentUserMessages(history);
  const triggerText = recentUsers.map((m) => m.content).join(" ");
  let location = geo.loadGeo(now0);
  // spot 推断（v1.307.0）：日程活动 × geo 状态推出她此刻具体在哪——v1.308.0 起一份
  // 推断两处同账：位置块后缀（上班时段不再挂「·家」）、检索兜底场景卷（在家聊家）。
  // herloc 位置卡的 spot 在 chat.js 调用点单独算（hl.wire 字面量不动）。
  const actNow = schedule.currentAct(schedule.linesForNow(now0), now0);
  const spot = geo.spotOf(location, actNow, now0);
  // 动线事件（v1.314.0，Generative Agents movement event 同构）：她的 spot 迁移
  // 记账 + 刚迁到（新一段日程开头）才轻锚「她刚下班回到家」，久了静默换挡。
  const moved = geo.moveStamp(location, actNow, now0, schedule.actStartMin(schedule.linesForNow(now0), now0));
  if (moved.changed) location = geo.saveGeo(moved.geo);
  const sel = persona.selectVolumes(triggerText, now0, spot);
  let loreBlock;
  if (sel.source === "rotate" && triggerText && !persona.isTrivial(triggerText)) {
    const sem = await persona.semanticPick(triggerText, settings);
    loreBlock = persona.assemble(sem || sel.volumes);
  } else {
    loreBlock = persona.assemble(sel.volumes);
  }
  // 她翻聊天记录（v1.10.0，Hermes session_search 精神）：用最近 3 条用户消息作
  // query 静默检索全量历史（不只上下文窗口），命中原始消息以围栏注入防编造；
  // 已落上下文窗口的近段排除不重复（ST 移除重排同构）。零命中/零废话门控跳过。
  let histBlock = "";
  if (triggerText && !persona.isTrivial(triggerText)) {
    // scan: 查询时间锚（昨天/上周…）零内容命中时段域扫描兜底（v1.309.0，mem0 temporal 同构）
    const found = historySearch.searchHistory(history, triggerText, { excludeCount: limit, scan: true });
    if (found) histBlock = historySearch.historyBlock(found.hits);
  }
  // 她主动开口的槽位一轮只有一个（v1.24.0 → v1.25.0）：惦记他的事、回指他的照片、
  // 翻你们的梗，三方排队不同轮抢麦。他情绪低落（v1.27.0 tact，Mirrai 情绪引擎）、
  // 敷衍连击（v1.28.0 will，MaiBot willingness 精神）或裂痕窗口（v1.29.0 repair，
  // 依恋理论 rupture-repair：软提示管语气、硬门控管行为）时玩梗类主动行为确定性
  // 关闭，惦记/照片回指是关心性质保留。
  const down = tact.downWindow(recentUsers, now0);
  const cold = will.coldStreak(history, now0) > 0;
  const rp = repair.ruptureState(recentUsers, now0);
  const fuBlock = followup.block(now0);
  const pmBlock = fuBlock ? "" : photoMemory.block(now0, spot);
  const jkBlock = (fuBlock || pmBlock || down || cold || rp) ? "" : jokes.block(now0);
  // 系统块分两层（v1.182.0，SillyTavern world info budget 同构；v1.423.0 拼装上云）：
  // core 是她的存在基础（人设/情绪/日程/时刻）绝不裁；其余块按现有拼接顺序（既定
  // 优先级）排进 softs，由 bridge /chatv2 服务端装 token 预算、装不下的整块放弃
  // 绝不截半块（bridge/assemble.js）。默认 16K，settings.sysBudget 透传可调。
  const sysCore =
    settings.personaPrompt +
    mood.moodBlock(cur, now0) +
    mood.vibeBlock(cur, new Date(now0)) +
    mood.echoBlock(cur, now0) +
    trending.block(now0) +
    geo.placeBlock(location, now0, actNow, moved.line) +
    geo.cityBlock(location, lastUserMsg && lastUserMsg.content, now0) +
    geo.weatherBlock(now0) +
    geo.hisWeatherBlock(location, now0) +
    geo.sunsetNote(location, now0) + // 她的日落账（v1.336.0）：冬天天黑好早她有账，反常早才激活
    nowBlock(new Date(now0)) +
    schedule.block(now0);
  const sysSofts = [
    loreBlock,
    memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, spot, now0),
    hisData.hisLoreBlock(recentUsers.map((m) => m.content).filter(Boolean), hisData.loadFacts()),
    histBlock,
    style.block(history),
    petname.block(history, now0, mood.moodTier(cur).key),
    tact.note(recentUsers, now0),
    will.note(history, now0),
    repair.note(recentUsers, now0),
    rhythm.note(history, now0),
    buildTopicNotes(history, recentUsers, now0),
    fuBlock,
    pmBlock,
    jkBlock,
    promises.block(now0),
    pledge.block(now0),
    correct.block(now0),
    feed.block(now0),
    sport.block(now0), // 微信运动点赞账（v1.413.0）：她今天给我步数点过赞未注入才激活，注完 served 不重复
    herpin.block(history, now0), // 置顶聊天账（v1.414.0）：她置顶了我说的要紧事未注入才激活，注完 served 不重复（同 feed/sport 一把尺）
    residue.block(now0),
    diary.block(now0),
    diary.reflectBlock(now0),
    friends.block(now0),
    friends.selectBlock(triggerText),
    photoMemory.selectPhoto(triggerText, now0, spot),
    (down || cold || rp ? "" : jokes.selectJoke(triggerText, now0)),
    milestone.block(history, now0),
    meal.factsBlock(triggerText, now0), // 她的今日饭况账（v1.379.0）：答「吃了什么」的当顿动态素材源——同日一致/隔日轮换/防连续同款，吃饭话题才注入
    geo.tempAnswer(triggerText, geo.loadWeather(now0)), // 温度直报账（v1.380.0）：他问多少度时把实测数字报出来，没拿到缓存就别编——问句轮才注入
    schedule.weekNote(now0), // 她的工作周节奏（v1.327.0）：今天周几她有账，persona 的周仪式感到日子才激活
    schedule.monthNote(now0), // 她的月锚账（v1.328.0）：月初买花/月末收尾，persona 的月仪式感到日子才激活
    schedule.dueNote(now0), // 她的月末赶工账（v1.342.0）：最后两天交付在即（表情包月底交付+deadline 牢骚）
    schedule.yearNote(now0), // 她的年底相册账（v1.343.0）：12 月 24-27 提前翻相册挑十张年度照片
    schedule.seasonNote(now0), // 她的换季账（v1.335.0）：每季首月前 7 天激活 persona 的季节性原锚，其余静默
    schedule.dinnerNote(now0), // 她的周日晚餐账（v1.346.0）：persona 固定节目①，周日 16:00-21:29 激活
    schedule.revisitNote(now0), // 她的年度重访账（v1.347.0）：persona 固定节目③，1 月 4-12 年初规划期激活
    schedule.winterSoupNote(now0), // 她的立冬汤账（v1.348.0）：外婆的家族传统，11 月 6-8 立冬前几天激活
    schedule.herBirthdayNote(now0), // 她生日账（v1.349.0）：persona:27 十月十七，当天小蛋糕许愿锚
    schedule.newYearDinnerNote(now0), // 她的跨年饭账（v1.350.0）：persona:450③ 跨年吃好饭铁规矩，12/31 当天激活
    schedule.commuteNote(now0), // 她的早高峰通勤账（v1.351.0）：persona:173 地铁固定节目，工作日 8:40-9:19 激活
    schedule.shoppingNote(now0), // 她的双十一清单账（v1.352.0）：persona:237 只买清单上的购物纪律，11 月 9-11 激活
    schedule.museumNote(now0), // 她的美术馆月度账（v1.353.0）：persona:381 每月至少看一次展，月中 18-20 激活
    schedule.tangNote(now0), // 她的阿棠视频月度账（v1.354.0）：persona:148 每月至少一次视频互相撑腰，月中 12-14 激活
    schedule.rushNote(now0), // 她的大促备战账（v1.355.0）：persona:293/301/744 旺季连轴转，6/15-19 与 10/25-31 双窗口激活
    schedule.meatNote(now0), // 她的周三红烧肉账（v1.356.0）：persona:293 食堂信仰，周三 12:00-13:29 激活
    schedule.weekendFormNote(now0), // 她的周末形态账（v1.357.0）：persona:931 充电型/出走型按电量定调，周六上午激活
    schedule.brunchNote(now0), // 她的周末早午饭账（v1.372.0）：persona:346 包子豆浆标配+肠粉店试金石，周六午间激活
    schedule.closeNote(now0), // 她的小雅闭关账（v1.358.0）：persona:293 十点到十二点黄金创作戴上耳机谁都不理，工作日上午激活
    schedule.restNote(now0), // 她的工位装死账（v1.359.0）：persona:293 下午两点装死十分钟自嘲，工作日下午激活
    schedule.teaBreakNote(now0), // 她的茶水间账（v1.368.0）：persona:285 下午三点和老周同时抬头叹气去接水的摸鱼默契，工作日下午激活
    schedule.draftNote(now0), // 她的改稿开会账（v1.370.0）：persona:287/293 周年庆KV改到第五版想写辞职信+画饼不行，工作日下午四点激活
    schedule.eveningNote(now0), // 她的晚间加班账（v1.371.0）：persona:293/424 赶就八九点+赶稿是清醒的熬+成本不能烧穿，工作日晚上激活
    schedule.lateNote(now0), // 她的晚归月亮账（v1.373.0）：persona:508/510 月亮很低是城市少数温柔瞬间+通勤独处谁也找不到她，工作日晚上九点激活
    schedule.orangeNote(now0), // 她的砂糖橘季账（v1.374.0）：persona:1089 丑橘子才对+一天一斤手会黄+续命套餐像养老院，工作日冬令下午三点半激活
    schedule.celebrateNote(now0), // 她的小事庆祝账（v1.375.0）：persona:1060 大事一个月没一件小事不庆祝等于一个月不庆祝+穷开心我穷得起，工作日傍晚五点收工结算激活
    geo.sunEffNote(now0), // 她的晴天效率账（v1.376.0）：persona:1018 大晴天效率莫名高+画稿好几张是晴天画的翻过记录验证过，工作日非周三午后晴天才开口
    geo.snowNote(now0), // 她的初雪限量款账（v1.377.0）：persona:1018 每场雪都是限量款+拍天空三百多张雪天更疯，雪天才开口全天可说
    schedule.fateNote(now0), // 她的晚饭看命账（v1.360.0）：persona:293 六点晚饭后看命定走留，工作日傍晚激活
    schedule.idleNote(now0), // 她的浪费配额账（v1.361.0）：persona:810 每周半天不产出时间叫给自己的工资，周日下午激活
    schedule.momNote(now0), // 她的六十秒语音方阵账（v1.362.0）：persona:106 妈妈一周不视频就发语音方阵，周六晚激活
    schedule.snoozeNote(now0), // 她的第二个闹钟账（v1.363.0）：persona:185 闹钟响了就关赖到八点十分，工作日早八激活
    schedule.stepOutNote(now0), // 她的出门仪式账（v1.369.0）：persona:521 拉窗帘用力照镜子说今天也行+起床气，工作日早八后半激活
    schedule.deskNote(now0), // 她的到岗账（v1.364.0）：persona:185 九点二十五泡茶开电脑看新意见，工作日九点半激活
    schedule.lunchNote(now0), // 她的食堂午饭账（v1.365.0）：persona:185 两荤一素十二块，工作日非周三午饭点激活
    schedule.doodleNote(now0), // 她的午休摸两笔账（v1.381.0）：persona:281/373 小数位板随手涂鸦，工作日非周三 13:00-13:29 午休尾缝激活
    schedule.stretchNote(now0), // 她的颈椎工间操账（v1.382.0）：persona:712 自创工间操+年卡伤心事，周三 13:30-13:59 红烧肉午后起身段激活
    schedule.coffeeNote(now0), // 她的咖啡止痛药账（v1.383.0）：persona:1075 冰美式=上班的止痛药，工作日 15:30-15:59 茶水间后改稿前续命缝激活
    schedule.fiveNote(now0), // 她的五分钟法账（v1.366.0）：persona:810 拖的是想想就累的事启动难惯性好，周六下午激活
    schedule.runNote(now0), // 她的河边跑步账（v1.385.0）：persona:346/340 周末傍晚散步式跑步两公里跑不完站河堤看船=有限自律，周六 18:00-19:59 跑步钟点激活
    schedule.dramaNote(now0), // 她的周末追剧账（v1.367.0）：persona:346/336 下午看剧或打游戏口味挑剔，周六午后激活
    schedule.bookNote(now0), // 她的旧书店账（v1.378.0）：persona:560/504 楼下秘密据点退休语文老师铅笔标价+绝版插画集抢劫合法书店+买书不心疼家训，周日上午激活
    schedule.cityWalkNote(now0), // 她的城市抽卡账（v1.386.0）：persona:935 出走型周末路线库老城区随机步行走到哪算哪好看的门脸就拍，周日午间书店出来顺路激活
    geo.coldNote(now0), // 她的感冒账（v1.337.0）：忽冷忽热容易感冒她有账，指数较易发以上才激活
    geo.sportNote(now0), // 她的运动账（v1.340.0）：指数适宜她想跑河边两公里，不宜=有限自律的借口来了
    geo.dryNote(now0), // 她的晾晒账（v1.341.0）：太阳好+指数适宜她想起晒被子（每两周的规矩）
    geo.rainIfNote(now0), // 她的雨天纪念账（v1.344.0）：下雨天起一个「如果」问题（固定节目愿望②）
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
  const exchange = usable.map((m) => (m.role === "user" ? "他：" : "小雅：") + m.content).join("\n");
  const existing = memory.loadMemory();
  const ops = await memory.consolidate(settings, existing, exchange);
  if (!ops || (!ops.add.length && !ops.del.length)) return out;
  // 空间标签（v1.310.0）：提炼发生时她所在场景盖进新条——之后她回到同样场景，
  // 这些记忆更容易被想起（mem0 spatial metadata 同构，情境依赖记忆）
  const spotNow = geo.spotOf(geo.loadGeo(now0), schedule.currentAct(schedule.linesForNow(now0), now0), now0);
  memory.saveMemory(memory.applyOps(existing, ops.add, ops.del, now0, { spot: spotNow }));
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

// 她的世界扩容（v1.272.0）：lorepack1/2 分包词条异步预载挂进 persona 检索池。
// 失败静默（主包 69 卷照常服务，分包加载成功才增量在场）；路径必须字面量，
// require.async 的静态分析认不出变量路径会把整个分包摇掉。幂等：addLore 按 id 去重。
function loadLorePacks() {
  try {
    require.async("../../lorepack1/index.js").then(function (m) {
      persona.addLore(m.entries);
    }).catch(function () {});
  } catch (e) { /* 基础库不支持 require.async：静默降级，主包卷照常 */ }
  try {
    require.async("../../lorepack2/index.js").then(function (m) {
      persona.addLore(m.entries);
    }).catch(function () {});
  } catch (e) { /* 同上 */ }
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
  buildPayload, consolidateRound, nextUndescribedPhoto, digestRound, loadLorePacks,
  pickDigest: digest.pickDigest
};
