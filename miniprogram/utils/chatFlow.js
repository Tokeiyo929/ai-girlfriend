// 编排层（v1.4.9 逻辑/渲染分离）：页面只做渲染和 wx 胶水（流式 UI/相册/剪贴板），
// 所有引擎调度（情绪/地理/热点/记忆）收在这里——Node 无头可测，页面再也不长业务逻辑。
// 调用约定：页面持有 moodState（渲染无关，纯透传），chatFlow 负责落库与状态迁移。
"use strict";

const mood = require("./mood");
const persona = require("./persona");
const trending = require("./trending");
const schedule = require("./schedule");
const followup = require("./followup");
const photoMemory = require("./photoMemory");
const jokes = require("./jokes");
const tact = require("./tact");
const will = require("./will");
const repair = require("./repair");
const rhythm = require("./rhythm");
const jealousy = require("./jealousy");
const pledge = require("./pledge");
const busy = require("./busy");
const sick = require("./sick");
const cheer = require("./cheer");
const goodnight = require("./goodnight");
const share = require("./share");
const setback = require("./setback");
const advice = require("./advice");
const care = require("./care");
const road = require("./road");
const vent = require("./vent");
const stress = require("./stress");
const leave = require("./leave");
const praise = require("./praise");
const back = require("./back");
const knock = require("./knock");
const longtalk = require("./longtalk");
const selfmock = require("./selfmock");
const insomnia = require("./insomnia");
const cancel = require("./cancel");
const drunk = require("./drunk");
const eve = require("./eve");
const stoodup = require("./stoodup");
const overtime = require("./overtime");
const lost = require("./lost");
const rain = require("./rain");
const payday = require("./payday");
const tight = require("./tight");
const moving = require("./moving");
const checkup = require("./checkup");
const away = require("./away");
const family = require("./family");
const travel = require("./travel");
const waiting = require("./waiting");
const quit = require("./quit");
const nightmare = require("./nightmare");
const fitness = require("./fitness");
const study = require("./study");
const invest = require("./invest");
const fallout = require("./fallout");
const banquet = require("./banquet");
const dilemma = require("./dilemma");
const commute = require("./commute");
const game = require("./game");
const refund = require("./refund");
const owe = require("./owe");
const wasted = require("./wasted");
const haircut = require("./haircut");
const blunder = require("./blunder");
const utility = require("./utility");
const neighbor = require("./neighbor");
const ticket = require("./ticket");
const waitline = require("./waitline");
const delivery = require("./delivery");
const account = require("./account");
const nap = require("./nap");
const parcel = require("./parcel");
const errand = require("./errand");
const forget = require("./forget");
const team = require("./team");
const delay = require("./delay");
const tooth = require("./tooth");
const blister = require("./blister");
const rhinitis = require("./rhinitis");
const mosquito = require("./mosquito");
const roach = require("./roach");
const phone = require("./phone");
const hairloss = require("./hairloss");
const injury = require("./injury");
const eye = require("./eye");
const burn = require("./burn");
const pimple = require("./pimple");
const motionsick = require("./motionsick");
const mouthsore = require("./mouthsore");
const coldhands = require("./coldhands");
const heater = require("./heater");
const dryskin = require("./dryskin");
const slip = require("./slip");
const zap = require("./zap");
const laundry = require("./laundry");
const coldphone = require("./coldphone");
const shower = require("./shower");
const eyefog = require("./eyefog");
const charging = require("./charging");
const wrist = require("./wrist");
const eyelid = require("./eyelid");
const toilet = require("./toilet");
const pet = require("./pet");
const headset = require("./headset");
const doorlock = require("./doorlock");
const renter = require("./renter");
const glasses = require("./glasses");
const fishbone = require("./fishbone");
const badmeal = require("./badmeal");
const washbad = require("./washbad");
const park = require("./park");
const overshot = require("./overshot");
const elevator = require("./elevator");
const powerbank = require("./powerbank");
const autorenew = require("./autorenew");
const taxi = require("./taxi");
const photo = require("./photo");
const bike = require("./bike");
const net = require("./net");
const fix = require("./fix");
const job = require("./job");
const pc = require("./pc"); // v1.139.0 电脑罢工之苦（他电之苦）
const storage = require("./storage"); // v1.141.0 存储告急之苦（他存之苦）
const printer = require("./printer"); // v1.142.0 打印机罢工之苦（他印之苦）
const roommate = require("./roommate"); // v1.143.0 室友合租之苦（他室友之苦）
const pie = require("./pie"); // v1.144.0 领导画饼之苦（他饼之苦）
const blame = require("./blame"); // v1.145.0 背锅之苦（他锅之苦）
const redo = require("./redo"); // v1.146.0 毙稿重做之苦（他毙稿之苦）
const plant = require("./plant"); // v1.147.0 养绿植之苦（他养绿植之苦）
const ev = require("./ev"); // v1.148.0 电动车之苦（他电动车之苦）
const cook = require("./cook"); // v1.149.0 做饭翻车之苦（他做饭之苦）
const license = require("./license"); // v1.150.0 驾考挂科之苦（他驾考之苦）
const giftmoney = require("./giftmoney"); // v1.151.0 人情份子钱之苦（他人情随礼之苦）
const petstay = require("./petstay"); // v1.152.0 宠物寄养分离之苦（他宠物分离之苦）
const alarm = require("./alarm");
const residue = require("./residue");
const diary = require("./diary");
const friends = require("./friends");
const config = require("./config");
const store = require("./store");
const style = require("./style");
const milestone = require("./milestone");
const festivals = require("./festivals");
const petname = require("./petname");
const correct = require("./correct");
const feed = require("./feed");
const geo = require("./geo");
const memory = require("./memory");
const historySearch = require("./historySearch");
const promises = require("./promises");
const { buildApiMessages } = require("./chatPayload");
const { nowBlock, shouldGreet } = require("./timeGroup");

// 回到聊天页（从设置页等）：也算她过了一段自己的时间
function reenter(now) {
  return { mood: mood.refreshMood(now) };
}

// 首次打开页面：时间账 + 旅行到点落地 + geo×mood + 热点/天气静默刷新
function pageOpen(now) {
  const now0 = now || Date.now();
  let m = mood.refreshMood(now0);
  const arrived = geo.tickTravel(geo.loadGeo(now0), now0);
  if (arrived) geo.saveGeo(arrived.geo);
  const gd = geo.geoMoodDelta(geo.loadGeo(now0), geo.loadWeather(now0), now0);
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
    geo.loadWeather(now0),
    fm && fm.when === "today" ? fm.name : null,
    now0
  ); // 她发朋友圈：当天到点的动态惰性补发（确定性伪随机，v1.17.0）
  friends.refresh(now0); // 她的朋友：当天和朋友的日常惰性补记（确定性伪随机，v1.21.0）
  geo.refreshWeather(geo.loadGeo(now0), now0);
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
  const gtopic = geo.openTopic(geo.loadGeo(now0), geo.loadWeather(now0), now0);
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
  trending.refresh(now0); // 他提"最近很火的xx"之前保证榜单新鲜
  const cfg = config.loadSettings();
  schedule.refresh(cfg, now0); // 日程保鲜（跨天惰性重排）
  followup.fromText(text, now0); // 他随口说的事记进惦记账本（v1.5.3）
  pledge.fromText(text, now0); // 他答应她的事记进承诺账本（v1.32.0，promises 的镜像：她上心等着）
  correct.fromText(text, now0); // 他纠正她记错的原话即时入账（v1.16.0，不等 LLM 整理）
  jokes.mine(cfg, text, now0); // 他说的好笑的话挖成你们的梗（v1.25.0，异步静默失败不入账）
  return { mood: m };
}

// 照片看完（v1.24.0，mem0 两段式）：vision 描述落进气泡后把这张图提炼成一条她的
// 照片记忆（失败静默不入账，宁缺毋滥）；之后由 block/selectPhoto 两路回指。
async function onPhotoDescribed(settings, desc, now) {
  const now0 = now || Date.now();
  return await photoMemory.fromDescription(settings, desc, now0);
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

// 组装请求 payload：系统提示词（人设+情绪+热点+地理+天气+时间+记忆+sysExtra）+ 最近 N 条（带图转 vision）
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
  const triggerText = (history || [])
    .filter((m) => m.role === "user" && m.content && !m.failed)
    .slice(-3)
    .map((m) => m.content)
    .join(" ");
  const sel = persona.selectVolumes(triggerText, now0);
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
    const found = historySearch.searchHistory(history, triggerText, { excludeCount: limit });
    if (found) histBlock = historySearch.historyBlock(found.hits);
  }
  // 她主动开口的槽位一轮只有一个（v1.24.0 → v1.25.0）：惦记他的事、回指他的照片、
  // 翻你们的梗，三方排队不同轮抢麦。他情绪低落（v1.27.0 tact，Mirrai 情绪引擎）、
  // 敷衍连击（v1.28.0 will，MaiBot willingness 精神）或裂痕窗口（v1.29.0 repair，
  // 依恋理论 rupture-repair：软提示管语气、硬门控管行为）时玩梗类主动行为确定性
  // 关闭，惦记/照片回指是关心性质保留。
  const down = tact.downWindow(history, now0);
  const cold = will.coldStreak(history, now0) > 0;
  const rp = repair.ruptureState(history, now0);
  const fuBlock = followup.block(now0);
  const pmBlock = fuBlock ? "" : photoMemory.block(now0);
  const jkBlock = (fuBlock || pmBlock || down || cold || rp) ? "" : jokes.block(now0);
  const sys =
    settings.personaPrompt +
    loreBlock +
    mood.moodBlock(cur, now0) +
    mood.vibeBlock(cur, new Date(now0)) +
    mood.echoBlock(cur, now0) +
    trending.block(now0) +
    geo.placeBlock(geo.loadGeo(now0), now0) +
    geo.cityBlock(geo.loadGeo(now0), lastUserMsg && lastUserMsg.content, now0) +
    geo.weatherBlock(now0) +
    nowBlock(new Date(now0)) +
    schedule.block(now0) +
    memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast()) +
    histBlock +
    style.block(history) +
    petname.block(history, now0, mood.moodTier(cur).key) +
    tact.note(history, now0) +
    will.note(history, now0) +
    repair.note(history, now0) +
    rhythm.note(history, now0) +
    jealousy.note(history, now0) +
    busy.note(history, now0) +
    sick.note(history, now0) +
    cheer.note(history, now0) +
    goodnight.note(history, now0) +
    share.note(history, now0) +
    setback.note(history, now0) +
    advice.note(history, now0) +
    care.note(history, now0) +
    road.note(history, now0) +
    vent.note(history, now0) +
    stress.note(history, now0) +
    leave.note(history, now0) +
    praise.note(history, now0) +
    back.note(history, now0) +
    knock.note(history, now0) +
    longtalk.note(history, now0) +
    selfmock.note(history, now0) +
    insomnia.note(history, now0) +
    cancel.note(history, now0) +
    drunk.note(history, now0) +
    eve.note(history, now0) +
    stoodup.note(history, now0) +
    overtime.note(history, now0) +
    lost.note(history, now0) +
    rain.note(history, now0) +
    payday.note(history, now0) +
    tight.note(history, now0) +
    moving.note(history, now0) +
    checkup.note(history, now0) +
    away.note(history, now0) +
    family.note(history, now0) +
    travel.note(history, now0) +
    waiting.note(history, now0) +
    quit.note(history, now0) +
    nightmare.note(history, now0) +
    fitness.note(history, now0) +
    study.note(history, now0) +
    invest.note(history, now0) +
    fallout.note(history, now0) +
    banquet.note(history, now0) +
    dilemma.note(history, now0) +
    commute.note(history, now0) +
    game.note(history, now0) +
    refund.note(history, now0) +
    owe.note(history, now0) +
    wasted.note(history, now0) +
    haircut.note(history, now0) +
    blunder.note(history, now0) +
    utility.note(history, now0) +
    neighbor.note(history, now0) +
    ticket.note(history, now0) +
    waitline.note(history, now0) +
    delivery.note(history, now0) +
    account.note(history, now0) +
    nap.note(history, now0) +
    parcel.note(history, now0) +
    errand.note(history, now0) +
    forget.note(history, now0) +
    team.note(history, now0) +
    delay.note(history, now0) +
    tooth.note(history, now0) +
    blister.note(history, now0) +
    rhinitis.note(history, now0) +
    mosquito.note(history, now0) +
    roach.note(history, now0) +
    phone.note(history, now0) +
    hairloss.note(history, now0) +
    injury.note(history, now0) +
    eye.note(history, now0) +
    burn.note(history, now0) +
    pimple.note(history, now0) +
    motionsick.note(history, now0) +
    mouthsore.note(history, now0) +
    coldhands.note(history, now0) +
    heater.note(history, now0) +
    dryskin.note(history, now0) +
    slip.note(history, now0) +
    zap.note(history, now0) +
    laundry.note(history, now0) +
    coldphone.note(history, now0) +
    shower.note(history, now0) +
    eyefog.note(history, now0) +
    charging.note(history, now0) +
    wrist.note(history, now0) +
    eyelid.note(history, now0) +
    toilet.note(history, now0) +
    pet.note(history, now0) +
    headset.note(history, now0) +
    doorlock.note(history, now0) +
    renter.note(history, now0) +
    glasses.note(history, now0) +
    fishbone.note(history, now0) +
    badmeal.note(history, now0) +
    washbad.note(history, now0) +
    park.note(history, now0) +
    overshot.note(history, now0) +
    elevator.note(history, now0) +
    powerbank.note(history, now0) +
    autorenew.note(history, now0) +
    taxi.note(history, now0) +
    photo.note(history, now0) +
    bike.note(history, now0) +
    net.note(history, now0) +
    fix.note(history, now0) +
    job.note(history, now0) +
    pc.note(history, now0) +
    storage.note(history, now0) +
    printer.note(history, now0) +
    roommate.note(history, now0) +
    pie.note(history, now0) +
    blame.note(history, now0) +
    redo.note(history, now0) +
    plant.note(history, now0) +
    ev.note(history, now0) +
    cook.note(history, now0) +
    license.note(history, now0) +
    giftmoney.note(history, now0) +
    petstay.note(history, now0) +
    alarm.note(history, now0) +
    fuBlock +
    pmBlock +
    jkBlock +
    promises.block(now0) +
    pledge.block(now0) +
    correct.block(now0) +
    feed.block(now0) +
    residue.block(now0) +
    diary.block(now0) +
    friends.block(now0) +
    friends.selectBlock(triggerText) +
    photoMemory.selectPhoto(triggerText, now0) +
    (down || cold || rp ? "" : jokes.selectJoke(triggerText, now0)) +
    milestone.block(history, now0) +
    festivals.block(now0) +
    (sysExtra || "");
  return [{ role: "system", content: sys }].concat(apiRecent);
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
  memory.saveMemory(memory.applyOps(existing, ops.add, ops.del));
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

// 最近一张还没被 vision 描述过的照片（纯函数；页面负责读文件和把描述写进气泡）
function nextUndescribedPhoto(messages) {
  const msgs = messages || [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m.imgPath) continue;
    if (m.content || m.failed) return null; // 已描述过/失败的不重复
    return m;
  }
  return null;
}

module.exports = {
  reenter, pageOpen, absenceSettle, greetCheck, onUserText, onAiReply, onPhotoDescribed, photoShare, pat,
  buildPayload, consolidateRound, nextUndescribedPhoto
};
