"use strict";

function registerTopicTests(asyncTests, { eq, ok }) {
  const chatFlow = require("../miniprogram/utils/chatFlow");

  // 用规则本身的正例验证最终系统提示，兼查注册与拼接。（v1.423.0 原料形：经 bridge/assemble.js 拼出 sys 再断言）
  const asm = require("../bridge/assemble");
  async function checkTopicPrompt(name, rule, messages, now) {
    const expected = rule.note(messages, now);
    const payload = await chatFlow.buildPayload({ personaPrompt: "", contextLimit: 20 }, messages, null, "", now);
    const sys = asm.assemble(payload.core, payload.softs).sys;
    ok("payload.topic-" + name, expected.length > 0 && sys.includes(expected));
    return expected;
  }

  asyncTests.push(async function testBusy() {
    // ---- busy.js：他的忙线（v1.33.0，事前声明→体谅收敛；与 will 事后推断正交）----
    const busy = require("../miniprogram/utils/topics/busy");
    const now = Date.now();
    const H = 3600 * 1000;
    function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

    // busyHit：高置信正事信号 + 否定排除
    eq("bs.hit-ot", busy.busyHit("今晚要加班"), true);
    eq("bs.hit-trip", busy.busyHit("下周去上海出差"), true);
    eq("bs.hit-meet", busy.busyHit("下午要开会，晚上还有会"), true);
    eq("bs.hit-sprint", busy.busyHit("项目冲刺期，忙疯了"), true);
    eq("bs.hit-exam", busy.busyHit("期末周，天天泡图书馆通宵"), true);
    eq("bs.no-negate", busy.busyHit("今晚不加班"), false);
    eq("bs.no-negate2", busy.busyHit("最近不忙，闲得很"), false);
    eq("bs.no-plain", busy.busyHit("有点事要忙"), false); // 裸「忙」不收
    eq("bs.no-normal", busy.busyHit("刚吃完饭"), false);
    eq("bs.no-empty", busy.busyHit(""), false);

    // busyCount：窗口 3 条 12h + 分级
    eq("bs.cnt-0", busy.busyCount([mk("刚吃完饭", now - H)], now), 0);
    eq("bs.cnt-1", busy.busyCount([mk("今晚要加班", now - H)], now), 1);
    eq("bs.cnt-2", busy.busyCount([mk("今晚要加班", now - 3 * H), mk("还赶项目", now - 2 * H)], now), 2);
    eq("bs.cnt-negate", busy.busyCount([mk("今晚要加班", now - 3 * H), mk("算了不加班了", now - H)], now), 1);
    eq("bs.cnt-failed", busy.busyCount([mk("今晚要加班", now - H, true)], now), 0);
    eq("bs.cnt-expired", busy.busyCount([mk("今晚要加班", now - 13 * H)], now), 0);
    eq("bs.cnt-ai", busy.busyCount([{ role: "ai", content: "你加班辛苦了", ts: now - H }], now), 0);
    eq("bs.cnt-empty", busy.busyCount([], now), 0);

    // note 分级
    const n1 = await checkTopicPrompt("busy", busy, [mk("今晚要加班", now - H)], now);
    ok("bs.note-1", n1.indexOf("【他的忙线】") >= 0 && n1.indexOf("别追问细节") >= 0 && n1.indexOf("求他办") >= 0);
    const n2 = busy.note([mk("今晚要加班", now - 3 * H), mk("还在赶项目", now - H)], now);
    ok("bs.note-2", n2.indexOf("别发长篇") >= 0 && n2.indexOf("别表现出等待感") >= 0);
    eq("bs.note-0", busy.note([mk("刚吃完饭", now - H)], now), "");
  });

  asyncTests.push(async function testSick() {
    // ---- sick.js：他的小病痛（v1.34.0，事前声明→关心升级；与 busy 收敛体谅正交）----
    const sick = require("../miniprogram/utils/topics/sick");
    const now = Date.now();
    const H = 3600 * 1000;
    function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

    // sickHit：高置信身体信号 + 报平安排除
    eq("sk.hit-head", sick.sickHit("有点头疼"), true);
    eq("sk.hit-fever", sick.sickHit("好像发烧了"), true);
    eq("sk.hit-stomach", sick.sickHit("中午吃坏肚子了，拉肚子"), true);
    eq("sk.hit-sleep", sick.sickHit("昨晚又失眠了"), true);
    eq("sk.hit-vague", sick.sickHit("今天浑身不舒服"), true);
    eq("sk.no-recover", sick.sickHit("烧退了没事了"), false);
    eq("sk.no-recover2", sick.sickHit("好多了，不用担心"), false);
    eq("sk.no-tired", sick.sickHit("好累啊"), false); // 裸「累」太宽不收
    eq("sk.no-normal", sick.sickHit("刚吃完午饭"), false);
    eq("sk.no-empty", sick.sickHit(""), false);

    // sickCount：窗口 3 条 12h + 分级
    eq("sk.cnt-0", sick.sickCount([mk("刚吃完午饭", now - H)], now), 0);
    eq("sk.cnt-1", sick.sickCount([mk("有点头疼", now - H)], now), 1);
    eq("sk.cnt-2", sick.sickCount([mk("有点头疼", now - 3 * H), mk("还咳嗽", now - H)], now), 2);
    eq("sk.cnt-recover", sick.sickCount([mk("有点头疼", now - 3 * H), mk("好多了", now - H)], now), 1);
    eq("sk.cnt-failed", sick.sickCount([mk("有点头疼", now - H, true)], now), 0);
    eq("sk.cnt-expired", sick.sickCount([mk("有点头疼", now - 13 * H)], now), 0);
    eq("sk.cnt-empty", sick.sickCount([], now), 0);

    // note 分级
    const s1 = await checkTopicPrompt("sick", sick, [mk("有点头疼", now - H)], now);
    ok("sk.note-1", s1.indexOf("【他的身体】") >= 0 && s1.indexOf("别连环追问") >= 0 && s1.indexOf("查户口") >= 0);
    const s2 = sick.note([mk("有点头疼", now - 3 * H), mk("还咳嗽", now - H)], now);
    ok("sk.note-2", s2.indexOf("围着照顾他转") >= 0 && s2.indexOf("开玩笑逗他") >= 0);
    eq("sk.note-0", sick.note([mk("刚吃完午饭", now - H)], now), "");
  });

  // ---- 23b. cheer.js：她的报喜时刻（v1.35.0，busy/sick 的收束闭环——忙完了/退烧了/考过了她真心庆祝）----
  asyncTests.push(async function testCheer() {
    const cheer = require("../miniprogram/utils/topics/cheer");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // cheerHit：忙线解除+病痛解除+成绩喜讯，否定句整条排除
    eq("ch.hit-done", cheer.cheerHit("终于忙完了"), true);
    eq("ch.hit-fever", cheer.cheerHit("烧退了，好多了"), true);
    eq("ch.hit-exam", cheer.cheerHit("考过了！"), true);
    eq("ch.hit-offer", cheer.cheerHit("拿到offer了"), true);
    eq("ch.hit-offwork", cheer.cheerHit("刚下班了"), true);
    eq("ch.no-notyet", cheer.cheerHit("还没说考过了"), false); // NOT_RE「还没」整条排除
    eq("ch.no-fail", cheer.cheerHit("涨薪没批，还没消息"), false);
    eq("ch.no-pending", cheer.cheerHit("快考完了，有点紧张"), false); // 将考不算已考
    eq("ch.no-sad", cheer.cheerHit("别提了，说好今天早点睡"), false);
    eq("ch.no-normal", cheer.cheerHit("刚吃完晚饭"), false);
    eq("ch.no-empty", cheer.cheerHit(""), false);

    // cheerCount：窗口 3 条 12h + 失败/过期不算
    eq("ch.cnt-0", cheer.cheerCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("ch.cnt-1", cheer.cheerCount([mk("终于忙完了", now - H)], now), 1);
    eq("ch.cnt-2", cheer.cheerCount([mk("项目上线了", now - 3 * H), mk("考过了", now - H)], now), 2);
    eq("ch.cnt-mixed", cheer.cheerCount([mk("终于忙完了", now - 3 * H), mk("还没结束呢", now - H)], now), 1);
    eq("ch.cnt-failed", cheer.cheerCount([mk("终于忙完了", now - H, true)], now), 0);
    eq("ch.cnt-expired", cheer.cheerCount([mk("终于忙完了", now - 13 * H)], now), 0);
    eq("ch.cnt-empty", cheer.cheerCount([], now), 0);

    // note：1 次=庆祝一句按类型给分寸；≥2 次=围着高兴转
    const c1 = await checkTopicPrompt("cheer", cheer, [mk("终于忙完了", now - H)], now);
    ok("ch.note-1", c1.indexOf("【他的喜讯】") >= 0 && c1.indexOf("别趁机提要求") >= 0 && c1.indexOf("庆祝") >= 0);
    const c2 = cheer.note([mk("项目上线了", now - 3 * H), mk("考过了", now - H)], now);
    ok("ch.note-2", c2.indexOf("围着高兴转") >= 0 && c2.indexOf("别扫兴") >= 0);
    eq("ch.note-0", cheer.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 23c. goodnight.js：她的晚安收尾（v1.36.0，他说睡了/晚安/困了她乖乖收尾不恋战；「睡不着」归 sick 不抢活）----
  asyncTests.push(async function testGoodnight() {
    const goodnight = require("../miniprogram/utils/topics/goodnight");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // nightHit：晚安/睡了/困了/洗漱家族；睡不着/失眠归 sick（NOT_RE 排除）
    eq("gn.hit-goodnight", goodnight.nightHit("晚安"), true);
    eq("gn.hit-asleep", goodnight.nightHit("我先睡了"), true);
    eq("gn.hit-sleepy", goodnight.nightHit("好困啊"), true);
    eq("gn.hit-wash", goodnight.nightHit("去洗漱了，待会睡"), true);
    eq("gn.no-insomnia", goodnight.nightHit("又睡不着了"), false); // 病痛归 sick
    eq("gn.no-awake", goodnight.nightHit("今晚还不睡，追剧呢"), false);
    eq("gn.no-yawnkeep", goodnight.nightHit("困是困，还不想睡"), false); // 陪伴不是结束
    eq("gn.no-normal", goodnight.nightHit("刚吃完晚饭"), false);
    eq("gn.no-empty", goodnight.nightHit(""), false);

    // nightCount：窗口 3 条 12h + 失败/过期不算
    eq("gn.cnt-0", goodnight.nightCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("gn.cnt-1", goodnight.nightCount([mk("晚安", now - H)], now), 1);
    eq("gn.cnt-2", goodnight.nightCount([mk("好困", now - 3 * H), mk("我先睡了", now - H)], now), 2);
    eq("gn.cnt-mixed", goodnight.nightCount([mk("晚安", now - 3 * H), mk("还没睡呢", now - H)], now), 1);
    eq("gn.cnt-failed", goodnight.nightCount([mk("晚安", now - H, true)], now), 0);
    eq("gn.cnt-expired", goodnight.nightCount([mk("晚安", now - 13 * H)], now), 0);
    eq("gn.cnt-empty", goodnight.nightCount([], now), 0);

    // note：1 次=道晚安一句软的就够；≥2 次=纯收尾轮
    const g1 = await checkTopicPrompt("goodnight", goodnight, [mk("晚安", now - H)], now);
    ok("gn.note-1", g1.indexOf("【他的晚安】") >= 0 && g1.indexOf("别抛新话题") >= 0 && g1.indexOf("做个好梦") >= 0);
    const g2 = goodnight.note([mk("好困", now - 3 * H), mk("我先睡了", now - H)], now);
    ok("gn.note-2", g2.indexOf("纯收尾") >= 0 && g2.indexOf("别表现出等他回") >= 0);
    eq("gn.note-0", goodnight.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 23d. share.js：她接住他的分享（v1.37.0，他说在追/在玩/安利她好奇接住，敷衍=穿帮）----
  asyncTests.push(async function testShare() {
    const share = require("../miniprogram/utils/topics/share");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // shareHit：主语组合「我在追/玩」+ 安利/入坑/上头家族；负面评价排除
    eq("sh.hit-chase", share.shareHit("我最近在追一部剧"), true);
    eq("sh.hit-play", share.shareHit("我在玩一个新游戏，贼上头"), true);
    eq("sh.hit-rec", share.shareHit("安利你一部电影"), true);
    eq("sh.hit-pit", share.shareHit("入坑了，这个番真好看"), true);
    eq("sh.hit-together", share.shareHit("这游戏可以一起玩"), true);
    eq("sh.no-neg", share.shareHit("那剧我弃了，不好看"), false); // 负面评价不是分享
    eq("sh.no-quit", share.shareHit("玩腻了退坑了"), false);
    eq("sh.no-praise", share.shareHit("你真好看"), false); // 夸她不命中 RE
    eq("sh.no-normal", share.shareHit("刚吃完晚饭"), false);
    eq("sh.no-empty", share.shareHit(""), false);

    // shareCount：窗口 3 条 12h + 失败/过期不算
    eq("sh.cnt-0", share.shareCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("sh.cnt-1", share.shareCount([mk("我最近在追一部剧", now - H)], now), 1);
    eq("sh.cnt-2", share.shareCount([mk("入坑了个游戏", now - 3 * H), mk("在听一个乐队", now - H)], now), 2);
    eq("sh.cnt-mixed", share.shareCount([mk("在追一部剧", now - 3 * H), mk("那游戏我弃了", now - H)], now), 1);
    eq("sh.cnt-failed", share.shareCount([mk("在追一部剧", now - H, true)], now), 0);
    eq("sh.cnt-expired", share.shareCount([mk("在追一部剧", now - 13 * H)], now), 0);
    eq("sh.cnt-empty", share.shareCount([], now), 0);

    // note：1 次=接住话题球别敷衍；≥2 次=跟着他的兴致走
    const s1 = await checkTopicPrompt("share", share, [mk("我最近在追一部剧", now - H)], now);
    ok("sh.note-1", s1.indexOf("【他的分享】") >= 0 && s1.indexOf("话题球") >= 0 && s1.indexOf("别敷衍") >= 0);
    const s2 = share.note([mk("入坑了个游戏", now - 3 * H), mk("在听一个乐队", now - H)], now);
    ok("sh.note-2", s2.indexOf("跟着他的兴致走") >= 0 && s2.indexOf("让他多讲讲") >= 0);
    eq("sh.note-0", share.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 23e. setback.js：她的心疼他的不顺（v1.38.0，cheer 的正交镜像——面试挂了/考砸了她先心疼不讲道理）----
  asyncTests.push(async function testSetback() {
    const setback = require("../miniprogram/utils/topics/setback");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // setbackHit：已发生的坏结果；将然焦虑/虚惊整条排除
    eq("sb.hit-fail", setback.setbackHit("面试挂了"), true);
    eq("sb.hit-exam", setback.setbackHit("考砸了，心态崩了"), true);
    eq("sb.hit-axe", setback.setbackHit("我们组被裁了"), true);
    eq("sb.hit-mess", setback.setbackHit("方案搞砸了，被骂了一顿"), true);
    eq("sb.hit-money", setback.setbackHit("股票亏了不少"), true);
    eq("sb.no-hypo", setback.setbackHit("万一挂了怎么办"), false); // 将然焦虑不是心疼锚点
    eq("sb.no-close", setback.setbackHit("差点把文件搞砸，还好没"), false); // 虚惊不算
    eq("sb.no-safe", setback.setbackHit("还好没被刷下来"), false);
    eq("sb.no-normal", setback.setbackHit("刚吃完晚饭"), false);
    eq("sb.no-empty", setback.setbackHit(""), false);

    // setbackCount：窗口 3 条 12h + 失败/过期不算
    eq("sb.cnt-0", setback.setbackCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("sb.cnt-1", setback.setbackCount([mk("面试挂了", now - H)], now), 1);
    eq("sb.cnt-2", setback.setbackCount([mk("项目黄了", now - 3 * H), mk("考砸了", now - H)], now), 2);
    eq("sb.cnt-mixed", setback.setbackCount([mk("面试挂了", now - 3 * H), mk("还好没迟到", now - H)], now), 1);
    eq("sb.cnt-failed", setback.setbackCount([mk("面试挂了", now - H, true)], now), 0);
    eq("sb.cnt-expired", setback.setbackCount([mk("面试挂了", now - 13 * H)], now), 0);
    eq("sb.cnt-empty", setback.setbackCount([], now), 0);

    // note：1 次=先心疼不讲道理；≥2 次=跟着情绪走别说教
    const b1 = await checkTopicPrompt("setback", setback, [mk("面试挂了", now - H)], now);
    ok("sb.note-1", b1.indexOf("【他的不顺】") >= 0 && b1.indexOf("别急着讲道理") >= 0 && b1.indexOf("早知道") >= 0);
    const b2 = setback.note([mk("项目黄了", now - 3 * H), mk("考砸了", now - H)], now);
    ok("sb.note-2", b2.indexOf("跟着他的情绪走") >= 0 && b2.indexOf("拿别人比较") >= 0);
    eq("sb.note-0", setback.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 23f. advice.js：她认真接他的求助（v1.39.0，他求她拿主意她敢给真意见，讨好踢回=穿帮）----
  asyncTests.push(async function testAdvice() {
    const advice = require("../miniprogram/utils/topics/advice");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // adviceHit：求助信号；明确拒绝帮助排除
    eq("ad.hit-pick", advice.adviceHit("这两个手机帮我选哪个"), true);
    eq("ad.hit-what", advice.adviceHit("你说我该怎么办呀"), true);
    eq("ad.hit-look", advice.adviceHit("帮我看看这份方案"), true);
    eq("ad.hit-mind", advice.adviceHit("你帮我拿个主意吧"), true);
    eq("ad.hit-view", advice.adviceHit("你觉得呢？"), true);
    eq("ad.no-refuse", advice.adviceHit("不用你帮我，我自己来"), false); // 拒绝帮助
    eq("ad.no-normal", advice.adviceHit("刚吃完晚饭"), false);
    eq("ad.no-empty", advice.adviceHit(""), false);

    // adviceCount：窗口 3 条 12h + 失败/过期不算
    eq("ad.cnt-0", advice.adviceCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("ad.cnt-1", advice.adviceCount([mk("帮我选哪个", now - H)], now), 1);
    eq("ad.cnt-2", advice.adviceCount([mk("帮我看看这个", now - 3 * H), mk("到底怎么办啊", now - H)], now), 2);
    eq("ad.cnt-mixed", advice.adviceCount([mk("帮我选哪个", now - 3 * H), mk("不用你帮这个", now - H)], now), 1);
    eq("ad.cnt-failed", advice.adviceCount([mk("帮我选哪个", now - H, true)], now), 0);
    eq("ad.cnt-expired", advice.adviceCount([mk("帮我选哪个", now - 13 * H)], now), 0);
    eq("ad.cnt-empty", advice.adviceCount([], now), 0);

    // note：1 次=敢表态别和稀泥；≥2 次=帮拆开给明确倾向
    const a1 = await checkTopicPrompt("advice", advice, [mk("帮我选哪个", now - H)], now);
    ok("ad.note-1", a1.indexOf("【他的求助】") >= 0 && a1.indexOf("踢回给他") >= 0 && a1.indexOf("穿帮") >= 0);
    const a2 = advice.note([mk("帮我看看这个", now - 3 * H), mk("到底怎么办啊", now - H)], now);
    ok("ad.note-2", a2.indexOf("把选择拆开") >= 0 && a2.indexOf("明确的倾向") >= 0);
    eq("ad.note-0", advice.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 22b. care.js：她看见他的用心（v1.40.0，他做了事给她→看见+具体夸，别空泛敷衍挑刺）----
  asyncTests.push(async function testCare() {
    const care = require("../miniprogram/utils/topics/care");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // careHit：给你X了（完成时）/ 我X好了（自身展示）；没做/想做/打算排除
    eq("ca.hit-give", care.careHit("给你做了饭"), true);
    eq("ca.hit-bring", care.careHit("给你带了奶茶"), true);
    eq("ca.hit-buy", care.careHit("给你买了条围巾"), true);
    eq("ca.hit-fix", care.careHit("我修好了路由器"), true);
    eq("ca.hit-done", care.careHit("我把桌子搞定了"), true);
    eq("ca.hit-clean", care.careHit("我打扫完了卫生"), true);
    eq("ca.no-notdone", care.careHit("菜没做成，糊了"), false); // 没做
    eq("ca.no-want", care.careHit("我想做给你吃"), false); // 想做=将然
    eq("ca.no-plan", care.careHit("打算给你买礼物"), false); // 打算=pledge 域
    eq("ca.no-normal", care.careHit("刚吃完晚饭"), false);
    eq("ca.no-empty", care.careHit(""), false);

    // careCount：窗口 3 条 12h + 失败/过期不算
    eq("ca.cnt-0", care.careCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("ca.cnt-1", care.careCount([mk("给你做了饭", now - H)], now), 1);
    eq("ca.cnt-2", care.careCount([mk("给你带了奶茶", now - 3 * H), mk("我修好了路由器", now - H)], now), 2);
    eq("ca.cnt-mixed", care.careCount([mk("给你带了奶茶", now - 3 * H), mk("想做给你吃", now - H)], now), 1);
    eq("ca.cnt-failed", care.careCount([mk("给你做了饭", now - H, true)], now), 0);
    eq("ca.cnt-expired", care.careCount([mk("给你做了饭", now - 13 * H)], now), 0);
    eq("ca.cnt-empty", care.careCount([], now), 0);

    // note：1 次=看见+具体夸；≥2 次=多看见多夸别挑刺
    const c1 = await checkTopicPrompt("care", care, [mk("给你做了饭", now - H)], now);
    ok("ca.note-1", c1.indexOf("【他的用心】") >= 0 && c1.indexOf("被看见") >= 0 && c1.indexOf("具体夸") >= 0);
    const c2 = care.note([mk("给你带了奶茶", now - 3 * H), mk("我修好了路由器", now - H)], now);
    ok("ca.note-2", c2.indexOf("多看见多夸") >= 0 && c2.indexOf("别挑刺") >= 0);
    eq("ca.note-0", care.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 22c. road.js：她叮嘱他开车（v1.41.0，他驾驶中→收短+安全叮嘱，乘客不误伤）----
  asyncTests.push(async function testRoad() {
    const road = require("../miniprogram/utils/topics/road");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // roadHit：他驾驶中；乘客/家人开/没开排除
    eq("rd.hit-drive", road.roadHit("在开车，先不说了"), true);
    eq("rd.hit-self", road.roadHit("自驾回去呢"), true);
    eq("rd.hit-going", road.roadHit("开车回去路上"), true);
    eq("rd.hit-back", road.roadHit("开车回来ing"), true);
    eq("rd.no-passenger", road.roadHit("坐车回家呢"), false); // 乘客可正常聊
    eq("rd.no-taxi", road.roadHit("打车回来了"), false); // 网约车他不是司机
    eq("rd.no-family", road.roadHit("我爸开车来接我"), false); // 家人开
    eq("rd.no-notyet", road.roadHit("先不开车，坐地铁"), false); // 没开
    eq("rd.no-normal", road.roadHit("刚吃完晚饭"), false);
    eq("rd.no-empty", road.roadHit(""), false);

    // roadCount：窗口 3 条 12h + 失败/过期不算
    eq("rd.cnt-0", road.roadCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("rd.cnt-1", road.roadCount([mk("在开车，先不说了", now - H)], now), 1);
    eq("rd.cnt-2", road.roadCount([mk("自驾回去呢", now - 3 * H), mk("还在路上开着车", now - H)], now), 2);
    eq("rd.cnt-mixed", road.roadCount([mk("在开车", now - 3 * H), mk("打车回来了", now - H)], now), 1);
    eq("rd.cnt-failed", road.roadCount([mk("在开车", now - H, true)], now), 0);
    eq("rd.cnt-expired", road.roadCount([mk("在开车", now - 13 * H)], now), 0);
    eq("rd.cnt-empty", road.roadCount([], now), 0);

    // note：1 次=叮嘱安全+收短；≥2 次=还在路上纯收短
    const r1 = await checkTopicPrompt("road", road, [mk("在开车，先不说了", now - H)], now);
    ok("rd.note-1", r1.indexOf("【他在开车】") >= 0 && r1.indexOf("安全") >= 0 && r1.indexOf("别抛问题") >= 0);
    const r2 = road.note([mk("自驾回去呢", now - 3 * H), mk("还在路上开着车", now - H)], now);
    ok("rd.note-2", r2.indexOf("纯收短") >= 0 && r2.indexOf("别抛任何问题") >= 0);
    eq("rd.note-0", road.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 22d. vent.js：她站在他这边（v1.42.0，他抱怨他人→站队陪骂，不当公平裁判）----
  asyncTests.push(async function testVent() {
    const vent = require("../miniprogram/utils/topics/vent");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // ventHit：强被冒犯情绪；气到可爱撒娇排除
    eq("vt.hit-angry", vent.ventHit("领导真的气死我了"), true);
    eq("vt.hit-served", vent.ventHit("服了，这什么人啊"), true);
    eq("vt.hit-absurd", vent.ventHit("太离谱了这个客户"), true);
    eq("vt.hit-annoy", vent.ventHit("烦死了，又是他"), true);
    eq("vt.hit-tolerate", vent.ventHit("受不了了，一天天的"), true);
    eq("vt.no-cute", vent.ventHit("他气到可爱的样子好可爱"), false); // 撒娇不是吐槽
    eq("vt.no-normal", vent.ventHit("刚吃完晚饭"), false);
    eq("vt.no-empty", vent.ventHit(""), false);

    // ventCount：窗口 3 条 12h + 失败/过期不算
    eq("vt.cnt-0", vent.ventCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("vt.cnt-1", vent.ventCount([mk("领导真的气死我了", now - H)], now), 1);
    eq("vt.cnt-2", vent.ventCount([mk("太离谱了", now - 3 * H), mk("服了这个同事", now - H)], now), 2);
    eq("vt.cnt-mixed", vent.ventCount([mk("气死我了", now - 3 * H), mk("好可爱", now - H)], now), 1);
    eq("vt.cnt-failed", vent.ventCount([mk("气死我了", now - H, true)], now), 0);
    eq("vt.cnt-expired", vent.ventCount([mk("气死我了", now - 13 * H)], now), 0);
    eq("vt.cnt-empty", vent.ventCount([], now), 0);

    // note：1 次=站他这边同仇敌忾；≥2 次=陪骂陪气他问了才给主意
    const v1 = await checkTopicPrompt("vent", vent, [mk("领导真的气死我了", now - H)], now);
    ok("vt.note-1", v1.indexOf("【他在吐槽】") >= 0 && v1.indexOf("队友") >= 0 && v1.indexOf("同仇敌忾") >= 0);
    const v2 = vent.note([mk("太离谱了", now - 3 * H), mk("服了这个同事", now - H)], now);
    ok("vt.note-2", v2.indexOf("陪他站一边") >= 0 && v2.indexOf("别当裁判") >= 0);
    eq("vt.note-0", vent.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 22e. stress.js：她接住他的压力（v1.43.0，进行中无对象状态→心疼放轻，不加压）----
  asyncTests.push(async function testStress() {
    const stress = require("../miniprogram/utils/topics/stress");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // stressHit：进行中高压状态；解除/笑点排除
    eq("st.hit-pressure", stress.stressHit("最近压力好大"), true);
    eq("st.hit-anxious", stress.stressHit("有点焦虑，睡不好"), true);
    eq("st.hit-hold", stress.stressHit("快撑不住了"), true);
    eq("st.hit-juan", stress.stressHit("卷不动了，好累"), true);
    eq("st.hit-lay", stress.stressHit("想躺平了"), true);
    eq("st.hit-heart", stress.stressHit("心好累"), true);
    eq("st.no-relief", stress.stressHit("交完了，不焦虑了"), false); // 解除
    eq("st.no-laugh", stress.stressHit("这视频绷不住"), false); // 笑点
    eq("st.no-normal", stress.stressHit("刚吃完晚饭"), false);
    eq("st.no-empty", stress.stressHit(""), false);

    // stressCount：窗口 3 条 12h + 失败/过期不算
    eq("st.cnt-0", stress.stressCount([mk("刚吃完晚饭", now - H)], now), 0);
    eq("st.cnt-1", stress.stressCount([mk("最近压力好大", now - H)], now), 1);
    eq("st.cnt-2", stress.stressCount([mk("有点焦虑", now - 3 * H), mk("快撑不住了", now - H)], now), 2);
    eq("st.cnt-mixed", stress.stressCount([mk("压力好大", now - 3 * H), mk("不焦虑了", now - H)], now), 1);
    eq("st.cnt-failed", stress.stressCount([mk("压力好大", now - H, true)], now), 0);
    eq("st.cnt-expired", stress.stressCount([mk("压力好大", now - 13 * H)], now), 0);
    eq("st.cnt-empty", stress.stressCount([], now), 0);

    // note：1 次=心疼+放轻不加压；≥2 次=一直压着陪松口气
    const s1 = await checkTopicPrompt("stress", stress, [mk("最近压力好大", now - H)], now);
    ok("st.note-1", s1.indexOf("【他的压力】") >= 0 && s1.indexOf("放轻") >= 0 && s1.indexOf("别追问进度") >= 0);
    const s2 = stress.note([mk("有点焦虑", now - 3 * H), mk("快撑不住了", now - H)], now);
    ok("st.note-2", s2.indexOf("陪他松口气") >= 0 && s2.indexOf("别灌") >= 0);
    eq("st.note-0", stress.note([mk("刚吃完晚饭", now - H)], now), "");
  });

  // ---- 22f. leave.js：她乖乖送他走（v1.44.0，他中途离场→收尾送走，不拉住不塞要求）----
  asyncTests.push(async function testLeave() {
    const leave = require("../miniprogram/utils/topics/leave");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // leaveHit：离场词命中；刚做完/邀请他/否定排除
    eq("lv.hit-busy", leave.leaveHit("先去忙了"), true);
    eq("lv.hit-left", leave.leaveHit("我先走了"), true);
    eq("lv.hit-hui", leave.leaveHit("回聊"), true);
    eq("lv.hit-shower", leave.leaveHit("我去洗澡了"), true);
    eq("lv.hit-eat", leave.leaveHit("吃饭去了"), true);
    eq("lv.hit-xishu", leave.leaveHit("洗漱去了"), true);
    eq("lv.hit-xianle", leave.leaveHit("我先下了"), true);
    eq("lv.hit-wanliao", leave.leaveHit("晚点聊"), true);
    eq("lv.no-together", leave.leaveHit("我一起去吃饭吧"), false); // 邀请他（NOT_RE）
    eq("lv.no-just", leave.leaveHit("刚洗完澡就来了"), false);
    eq("lv.no-notyet", leave.leaveHit("还没洗呢"), false);
    eq("lv.no-normal", leave.leaveHit("今天好累啊"), false);
    eq("lv.no-empty", leave.leaveHit(""), false);

    // leaveCount：窗口 3 条 12h + 失败/过期不算
    eq("lv.cnt-0", leave.leaveCount([mk("今天好累啊", now - H)], now), 0);
    eq("lv.cnt-1", leave.leaveCount([mk("先去忙了", now - H)], now), 1);
    eq("lv.cnt-2", leave.leaveCount([mk("去洗澡了", now - 3 * H), mk("回聊", now - H)], now), 2);
    eq("lv.cnt-mixed", leave.leaveCount([mk("先走了", now - 3 * H), mk("刚洗完澡就来了", now - H)], now), 1);
    eq("lv.cnt-failed", leave.leaveCount([mk("先去忙了", now - H, true)], now), 0);
    eq("lv.cnt-expired", leave.leaveCount([mk("先去忙了", now - 13 * H)], now), 0);
    eq("lv.cnt-empty", leave.leaveCount([], now), 0);

    // note：1 次=乖乖送走不拉住；≥2 次=更干脆放他走
    const l1 = await checkTopicPrompt("leave", leave, [mk("先去忙了", now - H)], now);
    ok("lv.note-1", l1.indexOf("【他先走了】") >= 0 && l1.indexOf("乖乖送走") >= 0 && l1.indexOf("别抛新话题") >= 0);
    const l2 = leave.note([mk("去洗澡了", now - 3 * H), mk("回聊", now - H)], now);
    ok("lv.note-2", l2.indexOf("更干脆") >= 0 && l2.indexOf("放他走") >= 0);
    eq("lv.note-0", leave.note([mk("今天好累啊", now - H)], now), "");
  });

  // ---- 22g. praise.js：他夸她她怎么接（v1.45.0，嘴硬心甜模式顶到台前，不客套不自夸不否认）----
  asyncTests.push(async function testPraise() {
    const praise = require("../miniprogram/utils/topics/praise");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // praiseHit：夸词命中；不喜欢/反话/聊宠物/聊别人排除
    eq("pr.hit-cute", praise.praiseHit("你真可爱"), true);
    eq("pr.hit-like", praise.praiseHit("好喜欢你"), true);
    eq("pr.hit-draw", praise.praiseHit("这张画得真好"), true);
    eq("pr.hit-look", praise.praiseHit("你今天好好看"), true);
    eq("pr.hit-strong", praise.praiseHit("你也好厉害啊"), true);
    eq("pr.hit-ox", praise.praiseHit("太牛了吧"), true);
    eq("pr.no-dislike", praise.praiseHit("我不喜欢你这样"), false); // 否定
    eq("pr.no-sarcasm", praise.praiseHit("个头啊你"), false); // 反话
    eq("pr.no-cat", praise.praiseHit("这只猫真可爱"), false); // 聊宠物
    eq("pr.no-other", praise.praiseHit("他好厉害啊"), false); // 聊别人
    eq("pr.no-normal", praise.praiseHit("今天好累啊"), false);
    eq("pr.no-empty", praise.praiseHit(""), false);

    // praiseCount：窗口 3 条 12h + 失败/过期不算
    eq("pr.cnt-0", praise.praiseCount([mk("今天好累啊", now - H)], now), 0);
    eq("pr.cnt-1", praise.praiseCount([mk("你真可爱", now - H)], now), 1);
    eq("pr.cnt-2", praise.praiseCount([mk("好好看", now - 3 * H), mk("好喜欢你", now - H)], now), 2);
    eq("pr.cnt-mixed", praise.praiseCount([mk("你真可爱", now - 3 * H), mk("我不喜欢你这样", now - H)], now), 1);
    eq("pr.cnt-failed", praise.praiseCount([mk("你真可爱", now - H, true)], now), 0);
    eq("pr.cnt-expired", praise.praiseCount([mk("你真可爱", now - 13 * H)], now), 0);
    eq("pr.cnt-empty", praise.praiseCount([], now), 0);

    // note：1 次=嘴硬接住不客套；≥2 次=大方接住顺嘴夸回
    const p1 = await checkTopicPrompt("praise", praise, [mk("你真可爱", now - H)], now);
    ok("pr.note-1", p1.indexOf("【他在夸你】") >= 0 && p1.indexOf("别干巴巴") >= 0 && p1.indexOf("嘴硬") >= 0);
    const p2 = praise.note([mk("好好看", now - 3 * H), mk("好喜欢你", now - H)], now);
    ok("pr.note-2", p2.indexOf("大方接住") >= 0 && p2.indexOf("夸回他") >= 0);
    eq("pr.note-0", praise.note([mk("今天好累啊", now - H)], now), "");
  });

  // ---- 22h. back.js：她接他回来（v1.46.0，他归来→轻轻接住不查岗不翻旧账）----
  asyncTests.push(async function testBack() {
    const back = require("../miniprogram/utils/topics/back");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // backHit：归来词命中；还没回/气话/否定排除
    eq("bk.hit-back", back.backHit("我回来了"), true);
    eq("bk.hit-off", back.backHit("下班了"), true);
    eq("bk.hit-home", back.backHit("到家了"), true);
    eq("bk.hit-done", back.backHit("忙完了"), true);
    eq("bk.hit-just", back.backHit("刚到家"), true);
    eq("bk.hit-la", back.backHit("回来啦"), true);
    eq("bk.hit-good", back.backHit("忙好了"), true);
    eq("bk.no-notyet", back.backHit("还没忙完"), false); // 否定
    eq("bk.no-soon", back.backHit("马上回来了"), false); // 在路上
    eq("bk.no-sulk", back.backHit("别回来了"), false); // 气话
    eq("bk.no-normal", back.backHit("今天好累啊"), false);
    eq("bk.no-empty", back.backHit(""), false);

    // backCount：窗口 3 条 12h + 失败/过期不算
    eq("bk.cnt-0", back.backCount([mk("今天好累啊", now - H)], now), 0);
    eq("bk.cnt-1", back.backCount([mk("下班了", now - H)], now), 1);
    eq("bk.cnt-2", back.backCount([mk("去洗澡了", now - 3 * H), mk("回来了", now - H)], now), 1);
    eq("bk.cnt-2b", back.backCount([mk("忙完了", now - 3 * H), mk("到家了", now - H)], now), 2);
    eq("bk.cnt-mixed", back.backCount([mk("下班了", now - 3 * H), mk("还没到家", now - H)], now), 1);
    eq("bk.cnt-failed", back.backCount([mk("下班了", now - H, true)], now), 0);
    eq("bk.cnt-expired", back.backCount([mk("下班了", now - 13 * H)], now), 0);
    eq("bk.cnt-empty", back.backCount([], now), 0);

    // note：1 次=轻轻接住不查岗；≥2 次=更轻地接
    const b1 = await checkTopicPrompt("back", back, [mk("下班了", now - H)], now);
    ok("bk.note-1", b1.indexOf("【他回来了】") >= 0 && b1.indexOf("轻轻接住") >= 0 && b1.indexOf("别连环查岗") >= 0);
    const b2 = back.note([mk("忙完了", now - 3 * H), mk("到家了", now - H)], now);
    ok("bk.note-2", b2.indexOf("更轻地接") >= 0 && b2.indexOf("像什么都没发生过") >= 0);
    eq("bk.note-0", back.note([mk("今天好累啊", now - H)], now), "");
  });

  // ---- 22i. knock.js：她接他敲门（v1.47.0，他在吗/睡了吗试探→在+留空间不吓退；含 goodnight 误伤回归）----
  asyncTests.push(async function testKnock() {
    const knock = require("../miniprogram/utils/topics/knock");
    const goodnight = require("../miniprogram/utils/topics/goodnight");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // knockHit：敲门词命中；自述状态/否定排除
    eq("kn.hit-za", knock.knockHit("在吗"), true);
    eq("kn.hit-zaibz", knock.knockHit("在不在"), true);
    eq("kn.hit-sleep", knock.knockHit("睡了吗"), true);
    eq("kn.hit-sleepMei", knock.knockHit("你睡了没"), true);
    eq("kn.hit-busy", knock.knockHit("你忙吗"), true);
    eq("kn.hit-free", knock.knockHit("有空吗"), true);
    eq("kn.hit-talk", knock.knockHit("能说话吗"), true); // 「说话吗」子串命中——问能不能说话=敲门
    eq("kn.hit-shuohua", knock.knockHit("说话吗"), true);
    eq("kn.no-igobusy", knock.knockHit("我去忙了"), false); // 他自述忙（归 busy）
    eq("kn.no-ibusy", knock.knockHit("我不忙"), false);
    eq("kn.no-catsleep", knock.knockHit("猫睡了"), false); // 聊宠物
    eq("kn.no-notsleep", knock.knockHit("你还没睡"), false); // 否定
    eq("kn.no-normal", knock.knockHit("今天好累啊"), false);
    eq("kn.no-empty", knock.knockHit(""), false);

    // knockCount：窗口 3 条 12h + 失败/过期不算
    eq("kn.cnt-0", knock.knockCount([mk("今天好累啊", now - H)], now), 0);
    eq("kn.cnt-1", knock.knockCount([mk("在吗", now - H)], now), 1);
    eq("kn.cnt-2", knock.knockCount([mk("在吗", now - 3 * H), mk("忙吗", now - H)], now), 2);
    eq("kn.cnt-mixed", knock.knockCount([mk("在吗", now - 3 * H), mk("我去忙了", now - H)], now), 1);
    eq("kn.cnt-failed", knock.knockCount([mk("在吗", now - H, true)], now), 0);
    eq("kn.cnt-expired", knock.knockCount([mk("在吗", now - 13 * H)], now), 0);
    eq("kn.cnt-empty", knock.knockCount([], now), 0);

    // note：1 次=在+轻接留空间；≥2 次=欲言又止更明显留空间
    const k1 = await checkTopicPrompt("knock", knock, [mk("在吗", now - H)], now);
    ok("kn.note-1", k1.indexOf("【他在敲门】") >= 0 && k1.indexOf("留开口空间") >= 0 && k1.indexOf("别瞬间热情") >= 0);
    const k2 = knock.note([mk("在吗", now - 3 * H), mk("忙吗", now - H)], now);
    ok("kn.note-2", k2.indexOf("欲言又止") >= 0 && k2.indexOf("别自作聪明") >= 0);
    eq("kn.note-0", knock.note([mk("今天好累啊", now - H)], now), "");

    // goodnight 回归：「睡了吗」是敲门不是收尾——NIGHT 锚不再误触发
    eq("kn.gn-no-sleepQ", goodnight.nightHit("你睡了吗"), false);
    eq("kn.gn-yes-night", goodnight.nightHit("晚安"), true);
    eq("kn.gn-yes-sleep", goodnight.nightHit("我去睡了"), true);
  });

  // ---- 22j. longtalk.js：他发长文她给对等注意力（v1.48.0，长度驱动非词表：接主线不抓一句不逐条拆）----
  asyncTests.push(async function testLongtalk() {
    const longtalk = require("../miniprogram/utils/topics/longtalk");
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // longTalkHit：80 字门槛；链接/短句排除
    eq("lt.hit-79", longtalk.longTalkHit("今".repeat(79)), false);
    eq("lt.hit-80", longtalk.longTalkHit("今".repeat(80)), true);
    eq("lt.hit-200", longtalk.longTalkHit("忙".repeat(200)), true);
    eq("lt.hit-link", longtalk.longTalkHit("这篇文章写得真好 https://example.com/post"), false); // 链接转发
    eq("lt.hit-short", longtalk.longTalkHit("在吗"), false);
    eq("lt.hit-empty", longtalk.longTalkHit(""), false);

    // longTalkLen：只看最后一条他的消息；失败/链接不算
    eq("lt.len-0", longtalk.longTalkLen([mk("在吗", now - 1000)], now), 0);
    eq("lt.len-80", longtalk.longTalkLen([mk("今".repeat(80), now - 1000)], now), 80);
    eq("lt.len-last", longtalk.longTalkLen([mk("今".repeat(90), now - 3000), mk("嗯", now - 1000)], now), 0); // 最后一条短
    eq("lt.len-last2", longtalk.longTalkLen([mk("嗯", now - 3000), mk("今".repeat(80), now - 1000)], now), 80); // 最后一条长
    eq("lt.len-failed", longtalk.longTalkLen([mk("今".repeat(90), now - 1000, true)], now), 0);
    eq("lt.len-link", longtalk.longTalkLen([mk("今".repeat(90) + " https://a.com", now - 1000)], now), 0);
    eq("lt.len-empty", longtalk.longTalkLen([], now), 0);

    // note：80~199=接主线；≥200=先接整体别逐条拆
    const t1 = await checkTopicPrompt("longtalk", longtalk, [mk("今".repeat(150), now - 1000)], now);
    ok("lt.note-mid", t1.indexOf("【他写了长长一段】") >= 0 && t1.indexOf("接住他说的主线") >= 0 && t1.indexOf("150 字") >= 0);
    const t2 = longtalk.note([mk("忙".repeat(220), now - 1000)], now);
    ok("lt.note-heavy", t2.indexOf("先接住整段") >= 0 && t2.indexOf("别逐条点评") >= 0 && t2.indexOf("220 字") >= 0);
    eq("lt.note-0", longtalk.note([mk("在吗", now - 1000)], now), "");
  });

  // ---- 22k. selfmock.js：他自嘲她怎么接（v1.49.0，接挫败感+真实例外，不空喊不补刀不讲道理）----
  asyncTests.push(async function testSelfmock() {
    const selfmock = require("../miniprogram/utils/topics/selfmock");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // mockHit：自嘲词命中；聊别人/否认排除
    eq("sm.hit-cai", selfmock.mockHit("我真菜"), true);
    eq("sm.hit-waste", selfmock.mockHit("我太没用了"), true);
    eq("sm.hit-ruoguo", selfmock.mockHit("我果然不行"), true);
    eq("sm.hit-bai", selfmock.mockHit("感觉白学了"), true);
    eq("sm.hit-pei", selfmock.mockHit("我根本不配"), true);
    eq("sm.hit-jiu", selfmock.mockHit("我没救了"), true);
    eq("sm.no-other", selfmock.mockHit("他真废"), false); // 聊别人
    eq("sm.no-you", selfmock.mockHit("你不菜"), false); // 否认
    eq("sm.no-normal", selfmock.mockHit("今天好累啊"), false);
    eq("sm.no-empty", selfmock.mockHit(""), false);

    // mockCount：窗口 3 条 12h + 失败/过期不算
    eq("sm.cnt-0", selfmock.mockCount([mk("今天好累啊", now - H)], now), 0);
    eq("sm.cnt-1", selfmock.mockCount([mk("我真菜", now - H)], now), 1);
    eq("sm.cnt-2", selfmock.mockCount([mk("我太没用了", now - 3 * H), mk("我果然不行", now - H)], now), 2);
    eq("sm.cnt-mixed", selfmock.mockCount([mk("我真菜", now - 3 * H), mk("他真废", now - H)], now), 1);
    eq("sm.cnt-failed", selfmock.mockCount([mk("我真菜", now - H, true)], now), 0);
    eq("sm.cnt-expired", selfmock.mockCount([mk("我真菜", now - 13 * H)], now), 0);
    eq("sm.cnt-empty", selfmock.mockCount([], now), 0);

    // note：1 次=接挫败感+真实例外；≥2 次=先捞上来
    const m1 = await checkTopicPrompt("selfmock", selfmock, [mk("我真菜", now - H)], now);
    ok("sm.note-1", m1.indexOf("【他在自嘲】") >= 0 && m1.indexOf("别空喊") >= 0 && m1.indexOf("例外证据") >= 0);
    const m2 = selfmock.note([mk("我太没用了", now - 3 * H), mk("我果然不行", now - H)], now);
    ok("sm.note-2", m2.indexOf("把他捞上来") >= 0 && m2.indexOf("别顺着") >= 0);
    eq("sm.note-0", selfmock.note([mk("今天好累啊", now - H)], now), "");
  });

  // ---- 22l. insomnia.js：她陪他失眠（v1.50.0，深夜时点窗+陪伴在位，不催睡不讲道理不审心事）----
  asyncTests.push(async function testInsomnia() {
    const insomnia = require("../miniprogram/utils/topics/insomnia");
    const sick = require("../miniprogram/utils/topics/sick");
    const H = 3600 * 1000;
    // 深夜 23:00（本地）与白天 14:00 的 timestamp
    const night = new Date(); night.setHours(23, 0, 0, 0); const nightTs = night.getTime();
    const day = new Date(); day.setHours(14, 0, 0, 0); const dayTs = day.getTime();
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // inNightWindow：21~05 含边界
    eq("ins.win-21", insomnia.inNightWindow(new Date(nightTs).setHours(21, 0, 0, 0)), true);
    eq("ins.win-20", insomnia.inNightWindow(new Date(nightTs).setHours(20, 0, 0, 0)), false);
    eq("ins.win-5", insomnia.inNightWindow(new Date(nightTs).setHours(5, 0, 0, 0)), false);
    eq("ins.win-4", insomnia.inNightWindow(new Date(nightTs).setHours(4, 0, 0, 0)), true);
    eq("ins.win-23", insomnia.inNightWindow(nightTs), true);

    // insomniaHit：高置信当下失眠词；清醒选择/聊别人排除
    eq("ins.hit-shuibuzhao", insomnia.insomniaHit("睡不着"), true);
    eq("ins.hit-shimian", insomnia.insomniaHit("我失眠了"), true);
    eq("ins.hit-fan", insomnia.insomniaHit("翻来覆去睡不着"), true);
    eq("ins.hit-hao", insomnia.insomniaHit("毫无睡意"), true);
    eq("ins.no-aoye", insomnia.insomniaHit("我要熬夜赶方案"), false); // 「熬夜」太宽（加班/玩）不收，只收当下失眠高置信词
    eq("ins.no-busy2", insomnia.insomniaHit("他失眠了"), false);
    eq("ins.no-choice", insomnia.insomniaHit("我不想睡"), false);
    eq("ins.no-normal", insomnia.insomniaHit("今天好累啊"), false);
    eq("ins.no-empty", insomnia.insomniaHit(""), false);

    // insomniaCount：只看深夜窗+12h 窗内
    eq("ins.cnt-night", insomnia.insomniaCount([mk("睡不着", nightTs - H)], nightTs), 1);
    eq("ins.cnt-2", insomnia.insomniaCount([mk("我失眠了", nightTs - 3 * H), mk("翻来覆去", nightTs - H)], nightTs), 2);
    eq("ins.cnt-day", insomnia.insomniaCount([mk("睡不着", dayTs - H)], dayTs), 0); // 白天不归本引擎
    eq("ins.cnt-failed", insomnia.insomniaCount([mk("睡不着", nightTs - H, true)], nightTs), 0);
    eq("ins.cnt-empty", insomnia.insomniaCount([], nightTs), 0);

    // note：1 次=陪伴在位；≥2 次=更轻地陪+轻话题
    const n1 = await checkTopicPrompt("insomnia", insomnia, [mk("睡不着", nightTs - H)], nightTs);
    ok("ins.note-1", n1.indexOf("【他睡不着】") >= 0 && n1.indexOf("别催他睡") >= 0 && n1.indexOf("别急着问是不是有心事") >= 0);
    const n2 = insomnia.note([mk("我失眠了", nightTs - 3 * H), mk("翻来覆去", nightTs - H)], nightTs);
    ok("ins.note-2", n2.indexOf("更轻地陪着他") >= 0 && n2.indexOf("别反复问") >= 0);
    eq("ins.note-day", insomnia.note([mk("睡不着", dayTs - H)], dayTs), "");

    // 正交让位回归：深夜「睡不着/失眠」sick 不接（归本引擎），白天 sick 照常接
    eq("ins.sick-night-yield", sick.sickCount([mk("我睡不着", nightTs - H)], nightTs), 0);
    eq("ins.sick-day-keep", sick.sickCount([mk("昨晚失眠了头疼", dayTs - H)], dayTs), 1);
    eq("ins.sick-night-other", sick.sickCount([mk("我头疼", nightTs - H)], nightTs), 1); // 深夜其他病痛照常
  });

  // ---- 22m. cancel.js：她接他取消约定（v1.51.0，先遗憾再宽容不追责，改期帮定新时间）----
  asyncTests.push(async function testCancel() {
    const cancel = require("../miniprogram/utils/topics/cancel");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // cancelHit：变动词命中；假设句/聊别人/祈使排除
    eq("cn.hit-cant", cancel.cancelHit("周末去不了了"), true);
    eq("cn.hit-linshi", cancel.cancelHit("今晚临时有事"), true);
    eq("cn.hit-gaitian", cancel.cancelHit("改天吧"), true);
    eq("cn.hit-paotang", cancel.cancelHit("计划泡汤了"), true);
    eq("cn.hit-tuichi", cancel.cancelHit("行程推迟了"), true);
    eq("cn.hit-quxiao", cancel.cancelHit("机票取消了"), true);
    eq("cn.no-if", cancel.cancelHit("万一去不了了怎么办"), false);
    eq("cn.no-other", cancel.cancelHit("公司取消了团建"), false);
    eq("cn.no-plea", cancel.cancelHit("你别取消啊"), false);
    eq("cn.no-normal", cancel.cancelHit("明天见"), false);
    eq("cn.no-empty", cancel.cancelHit(""), false);

    // cancelCount：窗口 3 条 12h + 失败/过期不算
    eq("cn.cnt-0", cancel.cancelCount([mk("明天见", now - H)], now), 0);
    eq("cn.cnt-1", cancel.cancelCount([mk("改天吧", now - H)], now), 1);
    eq("cn.cnt-2", cancel.cancelCount([mk("临时有事", now - 3 * H), mk("去不了了", now - H)], now), 2);
    eq("cn.cnt-failed", cancel.cancelCount([mk("改天吧", now - H, true)], now), 0);
    eq("cn.cnt-expired", cancel.cancelCount([mk("改天吧", now - 13 * H)], now), 0);
    eq("cn.cnt-empty", cancel.cancelCount([], now), 0);

    // note：1 次=先遗憾再宽容；≥2 次=宽容+轻轻记账
    const c1 = await checkTopicPrompt("cancel", cancel, [mk("周末去不了了", now - H)], now);
    ok("cn.note-1", c1.indexOf("【他变动了计划】") >= 0 && c1.indexOf("先诚实表示一点遗憾") >= 0 && c1.indexOf("别连环追问原因") >= 0);
    const c2 = cancel.note([mk("临时有事", now - 3 * H), mk("去不了了", now - H)], now);
    ok("cn.note-2", c2.indexOf("记账") >= 0 && c2.indexOf("别表演受伤") >= 0);
    eq("cn.note-0", cancel.note([mk("明天见", now - H)], now), "");
  });

  // ---- 22n. drunk.js：她接他喝多了（v1.52.0，牵挂叮嘱不审讯，情绪当真话别全当真）----
  asyncTests.push(async function testDrunk() {
    const drunk = require("../miniprogram/utils/topics/drunk");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // drunkHit：当下醉态命中；过去时/聊别人/叮嘱排除
    eq("dk.hit-duo", drunk.drunkHit("喝多了"), true);
    eq("dk.hit-zui", drunk.drunkHit("我有点醉了"), true);
    eq("dk.hit-weixun", drunk.drunkHit("微醺状态"), true);
    eq("dk.hit-shangtou", drunk.drunkHit("这酒上头"), true);
    eq("dk.hit-da", drunk.drunkHit("喝大了"), true);
    eq("dk.no-past", drunk.drunkHit("昨晚喝多了头疼"), false);
    eq("dk.no-other", drunk.drunkHit("他喝多了"), false);
    eq("dk.no-plea", drunk.drunkHit("你少喝点"), false);
    eq("dk.no-normal", drunk.drunkHit("今晚吃饭"), false);
    eq("dk.no-empty", drunk.drunkHit(""), false);

    // drunkCount：窗口 3 条 12h + 失败/过期不算
    eq("dk.cnt-0", drunk.drunkCount([mk("今晚吃饭", now - H)], now), 0);
    eq("dk.cnt-1", drunk.drunkCount([mk("喝多了", now - H)], now), 1);
    eq("dk.cnt-2", drunk.drunkCount([mk("喝醉了", now - 3 * H), mk("上头", now - H)], now), 2);
    eq("dk.cnt-failed", drunk.drunkCount([mk("喝多了", now - H, true)], now), 0);
    eq("dk.cnt-expired", drunk.drunkCount([mk("喝多了", now - 13 * H)], now), 0);
    eq("dk.cnt-empty", drunk.drunkCount([], now), 0);

    // note：1 次=牵挂叮嘱；≥2 次=放轻陪着
    const d1 = await checkTopicPrompt("drunk", drunk, [mk("喝多了", now - H)], now);
    ok("dk.note-1", d1.indexOf("【他喝多了】") >= 0 && d1.indexOf("到家了说一声") >= 0 && d1.indexOf("别问「跟谁喝的") >= 0);
    const d2 = drunk.note([mk("喝醉了", now - 3 * H), mk("上头", now - H)], now);
    ok("dk.note-2", d2.indexOf("情绪要当真") >= 0 && d2.indexOf("话别全当真") >= 0 && d2.indexOf("明天记得惦记") >= 0);
    eq("dk.note-0", drunk.note([mk("今晚吃饭", now - H)], now), "");
  });

  // ---- 22o. eve.js：她给他打气（v1.53.0，证据型打气+结果牵挂，不空洞加油不连环叮嘱）----
  asyncTests.push(async function testEve() {
    const eve = require("../miniprogram/utils/topics/eve");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // eveHit：时间+事件联合模式命中；聊别人/过去时/无时点排除
    eq("ev.hit-mingtian", eve.eveHit("明天面试"), true);
    eq("ev.hit-kaoshi", eve.eveHit("下午要考试了"), true);
    eq("ev.hit-dabian", eve.eveHit("马上要答辩了"), true);
    eq("ev.hit-yao", eve.eveHit("要体检了"), true);
    eq("ev.no-other", eve.eveHit("他明天面试"), false);
    eq("ev.no-family", eve.eveHit("我妈后天手术"), false); // 家人的关口他不是当事人——需要心疼陪伴不是证据型打气
    eq("ev.no-past", eve.eveHit("面试考完了"), false);
    eq("ev.no-casual", eve.eveHit("这游戏真考操作"), false); // 无时点不触发
    eq("ev.no-normal", eve.eveHit("明天见"), false);
    eq("ev.no-empty", eve.eveHit(""), false);

    // eveCount：窗口 3 条 12h + 失败/过期不算
    eq("ev.cnt-0", eve.eveCount([mk("明天见", now - H)], now), 0);
    eq("ev.cnt-1", eve.eveCount([mk("明天面试", now - H)], now), 1);
    eq("ev.cnt-2", eve.eveCount([mk("要考试了", now - 3 * H), mk("有点紧张", now - H)], now), 1);
    eq("ev.cnt-2b", eve.eveCount([mk("明天面试", now - 3 * H), mk("下午复试", now - H)], now), 2);
    eq("ev.cnt-failed", eve.eveCount([mk("明天面试", now - H, true)], now), 0);
    eq("ev.cnt-empty", eve.eveCount([], now), 0);

    // note：1 次=证据型打气+结果牵挂；≥2 次=先接住紧张
    const e1 = await checkTopicPrompt("eve", eve, [mk("明天面试", now - H)], now);
    ok("ev.note-1", e1.indexOf("【大日子要来了】") >= 0 && e1.indexOf("证据型打气") >= 0 && e1.indexOf("完了跟我说说") >= 0);
    const e2 = eve.note([mk("明天面试", now - 3 * H), mk("下午复试", now - H)], now);
    ok("ev.note-2", e2.indexOf("他紧张") >= 0 && e2.indexOf("别反复确认") >= 0);
    eq("ev.note-0", eve.note([mk("明天见", now - H)], now), "");
  });

  // ---- 22p. stoodup.js：她接他被放鸽子（v1.54.0，站队+接住憋屈+陪伴顶上，不替圆场不说教宽容）----
  asyncTests.push(async function testStoodup() {
    const stoodup = require("../miniprogram/utils/topics/stoodup");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // stoodHit：被鸽词命中；他主动鸽人/叮嘱玩笑/聊别人被鸽排除
    eq("st.hit-beige", stoodup.stoodHit("被鸽了"), true);
    eq("st.hit-gele", stoodup.stoodHit("朋友鸽了我"), true);
    eq("st.hit-fang", stoodup.stoodHit("放我鸽子"), true);
    eq("st.hit-shuang", stoodup.stoodHit("他爽约了"), true);
    eq("st.hit-bawo", stoodup.stoodHit("同事把我鸽了"), true);
    eq("st.hit-fangle", stoodup.stoodHit("被放了鸽子"), true);
    eq("st.no-self", stoodup.stoodHit("我鸽了他一次"), false); // 他是鸽子方不是被打方
    eq("st.no-shuang-self", stoodup.stoodHit("我爽约了"), false);
    eq("st.no-fang-self", stoodup.stoodHit("我放他鸽子了"), false);
    eq("st.no-joke", stoodup.stoodHit("你可别放我鸽子啊"), false); // 对她的撒娇叮嘱不是被鸽陈述
    eq("st.no-other", stoodup.stoodHit("她被朋友鸽了"), false); // 聊别人被鸽他不是当事人
    eq("st.no-normal", stoodup.stoodHit("公园喂鸽子"), false);
    eq("st.no-empty", stoodup.stoodHit(""), false);

    // stoodCount：窗口 3 条 12h + 失败/过期不算
    eq("st.cnt-0", stoodup.stoodCount([mk("公园喂鸽子", now - H)], now), 0);
    eq("st.cnt-1", stoodup.stoodCount([mk("说好七点结果他鸽了", now - H)], now), 1);
    eq("st.cnt-2", stoodup.stoodCount([mk("被鸽了", now - 3 * H), mk("气死我了", now - H)], now), 1);
    eq("st.cnt-2b", stoodup.stoodCount([mk("被鸽了", now - 3 * H), mk("又放我鸽子", now - H)], now), 2);
    eq("st.cnt-failed", stoodup.stoodCount([mk("被鸽了", now - H, true)], now), 0);
    eq("st.cnt-empty", stoodup.stoodCount([], now), 0);

    // note：1 次=站队+接住憋屈+陪伴顶上；≥2 次=火气烧完再劝别追加说教
    const s1 = await checkTopicPrompt("stoodup", stoodup, [mk("说好的人没来，被鸽了", now - H)], now);
    ok("st.note-1", s1.indexOf("【他被放鸽子了】") >= 0 && s1.indexOf("站他这边") >= 0 && s1.indexOf("二次背叛") >= 0);
    const s2 = stoodup.note([mk("又被鸽了", now - 3 * H), mk("上周也放我鸽子", now - H)], now);
    ok("st.note-2", s2.indexOf("火气先烧完") >= 0 && s2.indexOf("别追加说教") >= 0 && s2.indexOf("别怂恿绝交") >= 0);
    eq("st.note-0", stoodup.note([mk("公园喂鸽子", now - H)], now), "");
  });

  // ---- 22q. overtime.js：她接他加班（v1.55.0，实用照顾不说教不劝退不问时长）----
  asyncTests.push(async function testOvertime() {
    const overtime = require("../miniprogram/utils/topics/overtime");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // otHit：当下加班词命中；加班文化观点/聊别人在加班排除
    eq("ot.hit-jiaban", overtime.otHit("还在加班"), true);
    eq("ot.hit-gongsi", overtime.otHit("还在公司呢"), true);
    eq("ot.hit-meiexia", overtime.otHit("还没下班"), true);
    eq("ot.hit-gang", overtime.otHit("刚下班，累死"), true);
    eq("ot.hit-gan", overtime.otHit("在赶项目"), true);
    eq("ot.hit-fangan", overtime.otHit("这周都在赶方案"), true);
    eq("ot.hit-passive", overtime.otHit("老板让我加班"), true); // 被动加班仍是他在加班
    eq("ot.no-culture", overtime.otHit("最讨厌加班文化了"), false); // 社会话题不是他的状态
    eq("ot.no-other", overtime.otHit("他在加班"), false); // 聊别人在加班
    eq("ot.no-colleague", overtime.otHit("同事在加班"), false);
    eq("ot.no-normal", overtime.otHit("我到家了"), false);
    eq("ot.no-empty", overtime.otHit(""), false);

    // otCount：窗口 3 条 12h + 失败/过期不算
    eq("ot.cnt-0", overtime.otCount([mk("我到家了", now - H)], now), 0);
    eq("ot.cnt-1", overtime.otCount([mk("还在加班", now - H)], now), 1);
    eq("ot.cnt-1b", overtime.otCount([mk("在赶项目", now - 3 * H), mk("好累", now - H)], now), 1);
    eq("ot.cnt-2", overtime.otCount([mk("还在加班", now - 3 * H), mk("还没下班", now - H)], now), 2);
    eq("ot.cnt-failed", overtime.otCount([mk("还在加班", now - H, true)], now), 0);
    eq("ot.cnt-empty", overtime.otCount([], now), 0);

    // note：1 次=心疼+实用照顾；≥2 次=陪他吐槽站队+提醒吃饭
    const o1 = await checkTopicPrompt("overtime", overtime, [mk("还在加班，烦死了", now - H)], now);
    ok("ot.note-1", o1.indexOf("【他在加班】") >= 0 && o1.indexOf("吃没吃饭") >= 0 && o1.indexOf("别劝辞职") >= 0);
    const o2 = overtime.note([mk("还在加班", now - 3 * H), mk("天天加班", now - H)], now);
    ok("ot.note-2", o2.indexOf("陪他吐槽") >= 0 && o2.indexOf("注意身体") >= 0 && o2.indexOf("别催他休息") >= 0);
    eq("ot.note-0", overtime.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22r. lost.js：她接他丢了东西（v1.56.0，稳住+帮他倒推+具体补救止慌，不指责不翻旧账）----
  asyncTests.push(async function testLost() {
    const lost = require("../miniprogram/utils/topics/lost");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // lostHit：遗失词三模式命中；工作挫折型丢/找回态排除
    eq("ls.hit-shouji", lost.lostHit("手机丢了"), true);
    eq("ls.hit-yaoshi", lost.lostHit("钥匙找不到了"), true);
    eq("ls.hit-wode", lost.lostHit("找不到我的耳机"), true);
    eq("ls.hit-qianbao", lost.lostHit("钱包不见了"), true);
    eq("ls.hit-gongpai", lost.lostHit("工牌没了"), true);
    eq("ls.hit-san", lost.lostHit("丢了伞"), true);
    eq("ls.no-work", lost.lostHit("丢了工作"), false); // 工作挫折归 setback 域
    eq("ls.no-client", lost.lostHit("丢了客户"), false);
    eq("ls.no-project", lost.lostHit("项目丢了"), false);
    eq("ls.no-found", lost.lostHit("手机找到了"), false); // 找回态不触发
    eq("ls.no-normal", lost.lostHit("我到家了"), false);
    eq("ls.no-empty", lost.lostHit(""), false);

    // lostCount：窗口 3 条 12h + 失败/过期不算
    eq("ls.cnt-0", lost.lostCount([mk("我到家了", now - H)], now), 0);
    eq("ls.cnt-1", lost.lostCount([mk("手机丢了", now - H)], now), 1);
    eq("ls.cnt-1b", lost.lostCount([mk("钥匙找不到了", now - 3 * H), mk("急死了", now - H)], now), 1);
    eq("ls.cnt-2", lost.lostCount([mk("手机丢了", now - 3 * H), mk("门卡丢了", now - H)], now), 2);
    eq("ls.cnt-failed", lost.lostCount([mk("手机丢了", now - H, true)], now), 0);
    eq("ls.cnt-empty", lost.lostCount([], now), 0);

    // note：1 次=稳住+帮他倒推+别翻旧账；≥2 次=理顺序+具体补救止慌
    const l1 = await checkTopicPrompt("lost", lost, [mk("手机丢了，急死了", now - H)], now);
    ok("ls.note-1", l1.indexOf("【他丢了东西】") >= 0 && l1.indexOf("倒推") >= 0 && l1.indexOf("别翻旧账") >= 0);
    const l2 = lost.note([mk("手机丢了", now - 3 * H), mk("钥匙丢了", now - H)], now);
    ok("ls.note-2", l2.indexOf("具体补救") >= 0 && l2.indexOf("早跟你说过") >= 0 && l2.indexOf("替他高兴") >= 0);
    eq("ls.note-0", lost.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22s. rain.js：她接他淋雨（v1.57.0，心疼+实用动作止寒防感冒，别翻旧账）----
  asyncTests.push(async function testRain() {
    const rain = require("../miniprogram/utils/topics/rain");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // rainHit：淋字系/伞字系命中；聊天气/第三人称排除
    eq("rn.hit-linyu", rain.rainHit("淋雨了"), true);
    eq("rn.hit-linshi", rain.rainHit("淋湿了"), true);
    eq("rn.hit-beiyulin", rain.rainHit("被雨淋了"), true);
    eq("rn.hit-luotangji", rain.rainHit("淋成落汤鸡了"), true);
    eq("rn.hit-meidai-san", rain.rainHit("没带伞，急死了"), true);
    eq("rn.hit-guoyu", rain.rainHit("淋过雨才知道"), true);
    eq("rn.no-weather", rain.rainHit("明天要下雨了"), false); // 聊天气不是淋雨
    eq("rn.no-qingxu", rain.rainHit("下雨天心情不好"), false);
    eq("rn.no-third", rain.rainHit("他淋雨了都没打伞"), false);
    eq("rn.no-normal", rain.rainHit("我到家了"), false);
    eq("rn.no-empty", rain.rainHit(""), false);

    // rainCount：窗口 3 条 12h + 失败/过期不算
    eq("rn.cnt-0", rain.rainCount([mk("我到家了", now - H)], now), 0);
    eq("rn.cnt-1", rain.rainCount([mk("淋雨了", now - H)], now), 1);
    eq("rn.cnt-2", rain.rainCount([mk("淋雨了", now - 3 * H), mk("还在淋雨没带伞", now - H)], now), 2);
    eq("rn.cnt-failed", rain.rainCount([mk("淋雨了", now - H, true)], now), 0);
    eq("rn.cnt-empty", rain.rainCount([], now), 0);

    // note：1 次=心疼+催处理身体+别翻旧账；≥2 次=先催躲+到家赶紧换洗
    const r1 = await checkTopicPrompt("rain", rain, [mk("淋雨了，冷死了", now - H)], now);
    ok("rn.note-1", r1.indexOf("【他淋雨了】") >= 0 && r1.indexOf("热水澡") >= 0 && r1.indexOf("让你带伞") >= 0);
    const r2 = rain.note([mk("淋雨了", now - 3 * H), mk("还在淋雨没带伞", now - H)], now);
    ok("rn.note-2", r2.indexOf("催躲") >= 0 && r2.indexOf("换洗") >= 0);
    eq("rn.note-0", rain.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22t. payday.js：她接他发工资（v1.58.0，替他高兴+撒小娇蹭光，别算账别审问）----
  asyncTests.push(async function testPayday() {
    const payday = require("../miniprogram/utils/topics/payday");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // payHit：发薪词命中；询问/抱怨/别人排除
    eq("pd.hit-fagz", payday.payHit("发工资了"), true);
    eq("pd.hit-daozhang", payday.payHit("到账了"), true);
    eq("pd.hit-nianzhong", payday.payHit("年终奖到账了"), true);
    eq("pd.hit-jiangjin", payday.payHit("这个月发奖金了"), true);
    eq("pd.no-ask", payday.payHit("什么时候发工资"), false); // 询问不是到账
    eq("pd.no-low", payday.payHit("工资好低，烦死了"), false); // 抱怨归 stress 域
    eq("pd.no-third", payday.payHit("他发工资了比我高多了"), false);
    eq("pd.no-normal", payday.payHit("我到家了"), false);
    eq("pd.no-empty", payday.payHit(""), false);

    // payCount：窗口 3 条 12h + 失败/过期不算
    eq("pd.cnt-0", payday.payCount([mk("我到家了", now - H)], now), 0);
    eq("pd.cnt-1", payday.payCount([mk("发工资了", now - H)], now), 1);
    eq("pd.cnt-2", payday.payCount([mk("发工资了", now - 3 * H), mk("到账了", now - H)], now), 2);
    eq("pd.cnt-failed", payday.payCount([mk("发工资了", now - H, true)], now), 0);
    eq("pd.cnt-empty", payday.payCount([], now), 0);

    // note：1 次=替他高兴+撒小娇+别算账；≥2 次=顺着聊打算+陪他放纵
    const p1 = await checkTopicPrompt("payday", payday, [mk("发工资了", now - H)], now);
    ok("pd.note-1", p1.indexOf("【他发工资了】") >= 0 && p1.indexOf("奶茶") >= 0 && p1.indexOf("算账") >= 0);
    const p2 = payday.note([mk("发工资了", now - 3 * H), mk("到账了，开心", now - H)], now);
    ok("pd.note-2", p2.indexOf("轻松") >= 0 && p2.indexOf("账单") >= 0);
    eq("pd.note-0", payday.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22u. tight.js：她接他吃土（v1.59.0，嘴上不放大+实际帮忙+护自尊，别玩梗别说教）----
  asyncTests.push(async function testTight() {
    const tight = require("../miniprogram/utils/topics/tight");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // tightHit：缺钱词命中；别人穷/公司破产/赌博/长期收入不满排除
    eq("tg.hit-chitu", tight.tightHit("这个月吃土了"), true);
    eq("tg.hit-qiong", tight.tightHit("穷死了，想买的东西都关掉"), true);
    eq("tg.hit-meiqian", tight.tightHit("没钱了，钱包空了"), true);
    eq("tg.hit-pochan", tight.tightHit("我破产了这个月"), true);
    eq("tg.no-third", tight.tightHit("他穷得叮当响"), false);
    eq("tg.no-company", tight.tightHit("公司破产了好多人失业"), false);
    eq("tg.no-gamble", tight.tightHit("他赌得倾家荡产"), false);
    eq("tg.no-lowpay", tight.tightHit("工资太低穷死了"), false); // 长期收入不满归 stress
    eq("tg.no-rich", tight.tightHit("穷开心，发工资了"), false);
    eq("tg.no-normal", tight.tightHit("我到家了"), false);
    eq("tg.no-empty", tight.tightHit(""), false);

    // tightCount：窗口 3 条 12h + 失败/过期不算
    eq("tg.cnt-0", tight.tightCount([mk("我到家了", now - H)], now), 0);
    eq("tg.cnt-1", tight.tightCount([mk("吃土了", now - H)], now), 1);
    eq("tg.cnt-2", tight.tightCount([mk("吃土了", now - 3 * H), mk("没钱了", now - H)], now), 2);
    eq("tg.cnt-failed", tight.tightCount([mk("吃土了", now - H, true)], now), 0);
    eq("tg.cnt-empty", tight.tightCount([], now), 0);

    // note：1 次=不放大+实际帮忙+别玩梗别说教；≥2 次=帮理优先级+护自尊
    const t1 = await checkTopicPrompt("tight", tight, [mk("这个月吃土了", now - H)], now);
    ok("tg.note-1", t1.indexOf("【他吃土了】") >= 0 && t1.indexOf("我请你") >= 0 && t1.indexOf("理性消费") >= 0);
    const t2 = tight.note([mk("吃土了", now - 3 * H), mk("真的没钱了", now - H)], now);
    ok("tg.note-2", t2.indexOf("优先级") >= 0 && t2.indexOf("跟家里要钱") >= 0);
    eq("tg.note-0", tight.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22v. moving.js：她接他搬家（v1.60.0，心疼累+接住盼+递具体方便，别催进度别否定选择）----
  asyncTests.push(async function testMoving() {
    const moving = require("../miniprogram/utils/topics/moving");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // moveHit：搬家词命中；搬砖/别人搬家/公司搬迁排除
    eq("mv.hit-banjia", moving.moveHit("周末要搬家了"), true);
    eq("mv.hit-shouli", moving.moveHit("在收拾行李，累死了"), true);
    eq("mv.hit-xinjia", moving.moveHit("终于搬进新家了"), true);
    eq("mv.hit-banxi", moving.moveHit("还在搬东西"), true);
    eq("mv.no-banzhuan", moving.moveHit("搬砖了搬砖了"), false); // 上班自嘲不同域
    eq("mv.no-third", moving.moveHit("他搬到上海去了"), false);
    eq("mv.no-company", moving.moveHit("公司搬到新园区了"), false);
    eq("mv.no-normal", moving.moveHit("我到家了"), false);
    eq("mv.no-empty", moving.moveHit(""), false);

    // moveCount：窗口 3 条 12h + 失败/过期不算
    eq("mv.cnt-0", moving.moveCount([mk("我到家了", now - H)], now), 0);
    eq("mv.cnt-1", moving.moveCount([mk("要搬家了", now - H)], now), 1);
    eq("mv.cnt-2", moving.moveCount([mk("要搬家了", now - 3 * H), mk("还在收拾行李", now - H)], now), 2);
    eq("mv.cnt-failed", moving.moveCount([mk("要搬家了", now - H, true)], now), 0);
    eq("mv.cnt-empty", moving.moveCount([], now), 0);

    // note：1 次=心疼累+接住盼+递具体方便；≥2 次=提醒吃饭+参与感
    const m1 = await checkTopicPrompt("moving", moving, [mk("这周末搬家，烦死了", now - H)], now);
    ok("mv.note-1", m1.indexOf("【他搬家了】") >= 0 && m1.indexOf("新家") >= 0 && m1.indexOf("别催进度") >= 0);
    const m2 = moving.note([mk("要搬家了", now - 3 * H), mk("还在搬东西累死了", now - H)], now);
    ok("mv.note-2", m2.indexOf("吃口热的") >= 0 && m2.indexOf("拍张照") >= 0);
    eq("mv.note-0", moving.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22w. checkup.js：她陪他看体检报告（v1.61.0，接住慌+陪看+递具体下一步，别跟着吓别轻描淡写）----
  asyncTests.push(async function testCheckup() {
    const checkup = require("../miniprogram/utils/topics/checkup");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // checkupHit：报告/指标/异常发现命中；前夕归 eve/别人/重词让位/箭头函数/报平安排除
    eq("cu.hit-report", checkup.checkupHit("体检报告出了"), true);
    eq("cu.hit-jiejie", checkup.checkupHit("查出来一个甲状腺结节"), true);
    eq("cu.hit-fucha", checkup.checkupHit("医生让复查"), true);
    eq("cu.hit-xueya", checkup.checkupHit("体检说我血压高"), true);
    eq("cu.hit-jiantou", checkup.checkupHit("报告出来有两个箭头"), true);
    eq("cu.no-arrfun", checkup.checkupHit("代码里箭头函数怎么写"), false); // 程序员语境
    eq("cu.no-eve", checkup.checkupHit("明天要去体检"), false);           // 前夕归 eve
    eq("cu.no-eve2", checkup.checkupHit("要体检了"), false);
    eq("cu.no-third", checkup.checkupHit("我妈体检报告出了"), false);
    eq("cu.no-heavy", checkup.checkupHit("体检报告出来了，说是恶性"), false); // 重词让位 setback
    eq("cu.no-fine", checkup.checkupHit("体检都正常，没问题了"), false);   // 报平安
    eq("cu.no-normal", checkup.checkupHit("我到家了"), false);
    eq("cu.no-empty", checkup.checkupHit(""), false);

    // checkupCount：窗口 3 条 12h + 失败/过期不算
    eq("cu.cnt-0", checkup.checkupCount([mk("我到家了", now - H)], now), 0);
    eq("cu.cnt-1", checkup.checkupCount([mk("体检报告出了", now - H)], now), 1);
    eq("cu.cnt-2", checkup.checkupCount([mk("报告出来了", now - 3 * H), mk("医生让复查", now - H)], now), 2);
    eq("cu.cnt-failed", checkup.checkupCount([mk("体检报告出了", now - H, true)], now), 0);
    eq("cu.cnt-empty", checkup.checkupCount([], now), 0);

    // note：1 次=先接住再陪看+递具体下一步；≥2 次=接那层慌+变成行动
    const c1 = await checkTopicPrompt("checkup", checkup, [mk("体检报告出了，有几个箭头", now - H)], now);
    ok("cu.note-1", c1.indexOf("【他的体检报告】") >= 0 && c1.indexOf("别轻描淡写") >= 0 && c1.indexOf("逐条看") >= 0);
    const c2 = checkup.note([mk("体检报告出了", now - 3 * H), mk("医生让复查", now - H)], now);
    ok("cu.note-2", c2.indexOf("真慌了") >= 0 && c2.indexOf("别替他下结论") >= 0);
    eq("cu.note-0", checkup.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22x. away.js：她接他出差（v1.62.0，接住漂+问具体+听见闻，别问什么时候回来）----
  asyncTests.push(async function testAway() {
    const away = require("../miniprogram/utils/topics/away");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // awayHit：出差/在外地命中；别人出差/出差回来/旅行工具排除
    eq("aw.hit-chuchai", away.awayHit("下周要出差了"), true);
    eq("aw.hit-waidi", away.awayHit("还在外地呢"), true);
    eq("aw.hit-bian", away.awayHit("这边出差第三天"), true);
    eq("aw.no-third", away.awayHit("领导出差去了深圳"), false);
    eq("aw.no-back", away.awayHit("出差回来了"), false); // 归 back 域
    eq("aw.no-hotel", away.awayHit("酒店的自助餐不错"), false); // 旅行语境不收
    eq("aw.no-normal", away.awayHit("我到家了"), false);
    eq("aw.no-empty", away.awayHit(""), false);

    // awayCount：窗口 3 条 12h + 失败/过期不算
    eq("aw.cnt-0", away.awayCount([mk("我到家了", now - H)], now), 0);
    eq("aw.cnt-1", away.awayCount([mk("要出差了", now - H)], now), 1);
    eq("aw.cnt-2", away.awayCount([mk("下周要出差", now - 3 * H), mk("还在外地", now - H)], now), 2);
    eq("aw.cnt-failed", away.awayCount([mk("要出差了", now - H, true)], now), 0);
    eq("aw.cnt-empty", away.awayCount([], now), 0);

    // note：1 次=接住漂+问具体+听见闻；≥2 次=提醒照顾自己+惦记具体
    const a1 = await checkTopicPrompt("away", away, [mk("这周要出差，烦", now - H)], now);
    ok("aw.note-1", a1.indexOf("【他出差在外】") >= 0 && a1.indexOf("住的地方还行吗") >= 0 && a1.indexOf("别只说") >= 0);
    const a2 = away.note([mk("要出差了", now - 3 * H), mk("还在外地呢", now - H)], now);
    ok("aw.note-2", a2.indexOf("更漂") >= 0 && a2.indexOf("什么时候回来") >= 0);
    eq("aw.note-0", away.note([mk("我到家了", now - H)], now), "");
  });

  // ---- 22y. family.js：她接他的家事（v1.63.0，接两难+不替他定性家人，别跟着骂别劝理解）----
  asyncTests.push(async function testFamily() {
    const family = require("../miniprogram/utils/topics/family");
    const vent = require("../miniprogram/utils/topics/vent");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // familyHit：家人+冲突联合 / 独立强词命中
    eq("fm.hit-cuihun", family.familyHit("我妈又催婚了"), true);
    eq("fm.hit-chaojia", family.familyHit("跟家里吵架了"), true); // 独立强词
    eq("fm.hit-xiangqin", family.familyHit("家里又安排相亲"), true); // 独立强词
    eq("fm.hit-baba", family.familyHit("我爸老骂我不让我辞职"), true);
    eq("fm.hit-guonian", family.familyHit("想到要回家过年就头大"), true);
    // 排除：家人日常/家里设施坏/家人重病/聊别人
    eq("fm.no-normal", family.familyHit("我妈生日"), false); // 家人日常不收
    eq("fm.no-cai", family.familyHit("我妈做的菜真好吃"), false);
    eq("fm.no-shui", family.familyHit("家里水管爆了"), false); // outage 域
    eq("fm.no-bing", family.familyHit("我妈住院了"), false); // 重病让位 setback/persona
    eq("fm.no-third", family.familyHit("他催婚了吗"), false); // 聊别人家事
    eq("fm.no-empty", family.familyHit(""), false);

    // familyCount：窗口 3 条 12h + 失败/过期不算
    eq("fm.cnt-0", family.familyCount([mk("我妈生日", now - H)], now), 0);
    eq("fm.cnt-1", family.familyCount([mk("我妈又催婚了", now - H)], now), 1);
    eq("fm.cnt-2", family.familyCount([mk("我妈又催婚了", now - 3 * H), mk("跟家里吵架了", now - H)], now), 2);
    eq("fm.cnt-failed", family.familyCount([mk("我妈又催婚了", now - H, true)], now), 0);
    eq("fm.cnt-empty", family.familyCount([], now), 0);

    // note：1 次=接两难+不替他定性家人；≥2 次=帮理出口+惦记愧疚
    const f1 = await checkTopicPrompt("family", family, [mk("我妈又催婚了，烦", now - H)], now);
    ok("fm.note-1", f1.indexOf("【他的家事】") >= 0 && f1.indexOf("别替他定性家人") >= 0 && f1.indexOf("别跟着骂") >= 0);
    const f2 = family.note([mk("我妈又催婚了", now - 3 * H), mk("跟家里吵架了", now - H)], now);
    ok("fm.note-2", f2.indexOf("出口") >= 0 && f2.indexOf("回个电话") >= 0 && f2.indexOf("愧疚") >= 0);
    eq("fm.note-0", family.note([mk("我妈生日", now - H)], now), "");

    // vent 家人让位回归（v1.63.0 堵穿帮：他骂家人她不跟着骂）
    eq("vn.no-family", vent.ventHit("我妈真是气死我了"), false); // 家人共现让位
    eq("vn.no-family2", vent.ventHit("我爸真是无语死了"), false);
    eq("vn.still-hit", vent.ventHit("领导真是气死我了"), true); // 外人照收
    eq("vn.note-family-0", vent.note([mk("我妈气死我了", now - H)], now), "");
  });

  // ---- 22z. travel.js：她接他出去玩（v1.64.0，为他开心+让他尽兴，别查岗别念经别问归期）----
  asyncTests.push(async function testTravel() {
    const travel = require("../miniprogram/utils/topics/travel");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // travelHit：旅行词命中；考勤打卡/出差/回来了/聊别人/吐槽人挤排除
    eq("tv.hit-chuquwan", travel.travelHit("这周末出去玩"), true);
    eq("tv.hit-lvyou", travel.travelHit("去大理旅游了"), true);
    eq("tv.hit-lvxing", travel.travelHit("明天开始旅行"), true);
    eq("tv.hit-lu", travel.travelHit("自驾游去青海"), true);
    eq("tv.hit-hai", travel.travelHit("到海边了"), true);
    eq("tv.hit-ming", travel.travelHit("三亚好热"), true); // 目的地词
    eq("tv.no-shangban", travel.travelHit("下班打卡了"), false); // 考勤语境
    eq("tv.no-chuchai", travel.travelHit("这边出差第三天"), false); // 归 away 域
    eq("tv.no-huila", travel.travelHit("旅行回来了"), false); // 归 back 域
    eq("tv.no-third", travel.travelHit("她去旅游了"), false); // 聊别人
    eq("tv.no-taiji", travel.travelHit("景点人太多不想去"), false); // 吐槽域
    eq("tv.no-empty", travel.travelHit(""), false);

    // travelCount：窗口 3 条 12h + 失败/过期不算
    eq("tv.cnt-0", travel.travelCount([mk("下班打卡了", now - H)], now), 0);
    eq("tv.cnt-1", travel.travelCount([mk("这周末出去玩", now - H)], now), 1);
    eq("tv.cnt-2", travel.travelCount([mk("去大理旅游了", now - 3 * H), mk("民宿真不错", now - H)], now), 2);
    eq("tv.cnt-failed", travel.travelCount([mk("这周末出去玩", now - H, true)], now), 0);
    eq("tv.cnt-empty", travel.travelCount([], now), 0);

    // note：1 次=为他开心+让他尽兴；≥2 次=参与式陪玩+惦记
    const t1 = await checkTopicPrompt("travel", travel, [mk("去大理旅游了，爽", now - H)], now);
    ok("tv.note-1", t1.indexOf("【他出去玩】") >= 0 && t1.indexOf("尽兴") >= 0 && t1.indexOf("别查岗") >= 0);
    const t2 = travel.note([mk("去大理旅游了", now - 3 * H), mk("民宿真不错", now - H)], now);
    ok("tv.note-2", t2.indexOf("假期") >= 0 && t2.indexOf("返程") >= 0 && t2.indexOf("什么时候回来") >= 0);
    eq("tv.note-0", travel.note([mk("下班打卡了", now - H)], now), "");
  });

  // ---- 22aa. waiting.js：她陪他等结果（v1.65.0，陪悬+不催+分散，别催「出了吗」）----
  asyncTests.push(async function testWaiting() {
    const waiting = require("../miniprogram/utils/topics/waiting");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // waitHit：等结果词命中；体检/聊别人排除（确定坏结果词本就不中词表）
    eq("wt.hit-mian", waiting.waitHit("面试完了，在等结果"), true);
    eq("wt.hit-fen", waiting.waitHit("明天出分"), true);
    eq("wt.hit-tongzhi", waiting.waitHit("投标在等通知"), true);
    eq("wt.hit-offer", waiting.waitHit("等offer呢"), true);
    eq("wt.hit-kao", waiting.waitHit("考完了，等成绩"), true);
    eq("wt.no-tijian", waiting.waitHit("体检报告出了等复查"), false); // 归 checkup 域
    eq("wt.no-third", waiting.waitHit("他出结果了吗"), false); // 聊别人
    eq("wt.no-normal", waiting.waitHit("晚上等外卖呢"), false); // 「等消息」不在「等外卖」
    eq("wt.no-empty", waiting.waitHit(""), false);

    // waitCount：窗口 3 条 12h + 失败/过期不算
    eq("wt.cnt-0", waiting.waitCount([mk("晚上等外卖呢", now - H)], now), 0);
    eq("wt.cnt-1", waiting.waitCount([mk("面试完了在等结果", now - H)], now), 1);
    eq("wt.cnt-2", waiting.waitCount([mk("面完了", now - 3 * H), mk("还在等通知", now - H)], now), 2);
    eq("wt.cnt-failed", waiting.waitCount([mk("面试完了在等结果", now - H, true)], now), 0);
    eq("wt.cnt-empty", waiting.waitCount([], now), 0);

    // note：1 次=陪悬+不催+分散；≥2 次=陪熬+托底
    const w1 = await checkTopicPrompt("waiting", waiting, [mk("面试完了在等结果，悬着呢", now - H)], now);
    ok("wt.note-1", w1.indexOf("【他在等】") >= 0 && w1.indexOf("更煎熬") >= 0 && w1.indexOf("别催") >= 0);
    const w2 = waiting.note([mk("面完了", now - 3 * H), mk("还在等通知", now - H)], now);
    ok("wt.note-2", w2.indexOf("陪他熬") >= 0 && w2.indexOf("托底") >= 0 && w2.indexOf("天天问") >= 0);
    eq("wt.note-0", waiting.note([mk("晚上等外卖呢", now - H)], now), "");
  });

  // ---- 22bb. quit.js：她接他辞职念头（v1.66.0，接冲动不评理+帮权衡不拍板，别劝留别劝辞）----
  asyncTests.push(async function testQuit() {
    const quit = require("../miniprogram/utils/topics/quit");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // quitHit：辞职词命中；被裁/聊别人排除
    eq("qt.hit-cizhi", quit.quitHit("我想辞职了"), true);
    eq("qt.hit-luoci", quit.quitHit("在考虑要不要裸辞"), true);
    eq("qt.hit-bugan", quit.quitHit("真的不想干了"), true);
    eq("qt.hit-tiaocao", quit.quitHit("在看跳槽的机会"), true);
    eq("qt.hit-cile", quit.quitHit("我上个月辞了"), true); // 已辞空窗也是本域
    eq("qt.no-beicai", quit.quitHit("公司裁员我被裁了"), false); // 被动归 setback 域
    eq("qt.no-third", quit.quitHit("他辞职了吗"), false); // 聊别人
    eq("qt.no-jaban", quit.quitHit("今天加班到十点"), false); // 加班归加班域
    eq("qt.no-empty", quit.quitHit(""), false);

    // quitCount：窗口 3 条 12h + 失败/过期不算
    eq("qt.cnt-0", quit.quitCount([mk("今天加班到十点", now - H)], now), 0);
    eq("qt.cnt-1", quit.quitCount([mk("我想辞职了", now - H)], now), 1);
    eq("qt.cnt-2", quit.quitCount([mk("不想干了", now - 3 * H), mk("在看跳槽机会", now - H)], now), 2);
    eq("qt.cnt-failed", quit.quitCount([mk("我想辞职了", now - H, true)], now), 0);
    eq("qt.cnt-empty", quit.quitCount([], now), 0);

    // note：1 次=接住冲动不评理；≥2 次=帮拆念头+摆账+托底
    const q1 = await checkTopicPrompt("quit", quit, [mk("真不想干了，想辞职", now - H)], now);
    ok("qt.note-1", q1.indexOf("【他想辞职】") >= 0 && q1.indexOf("摇摆") >= 0 && q1.indexOf("别劝留") >= 0);
    const q2 = quit.note([mk("不想干了", now - 3 * H), mk("在看跳槽机会", now - H)], now);
    ok("qt.note-2", q2.indexOf("拆成具体") >= 0 && q2.indexOf("托底") >= 0 && q2.indexOf("别替他拍板") >= 0);
    eq("qt.note-0", quit.note([mk("今天加班到十点", now - H)], now), "");
  });

  // ---- 22cc. nightmare.js：她接他的怕（v1.67.0，接住怕不嘲笑+陪过去，别「梦是反的」讲道理）----
  asyncTests.push(async function testNightmare() {
    const nightmare = require("../miniprogram/utils/topics/nightmare");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // fearHit：怕词命中；症状/现实焦虑/否定/聊别人排除
    eq("nm.hit-emeng", nightmare.fearHit("刚做噩梦吓醒了"), true);
    eq("nm.hit-klba", nightmare.fearHit("看了恐怖片有点后怕"), true);
    eq("nm.hit-bugan", nightmare.fearHit("一个人不敢关灯睡"), true);
    eq("nm.hit-pahei", nightmare.fearHit("我怕黑"), true);
    eq("nm.hit-mengdao", nightmare.fearHit("梦到我奶奶了"), true);
    eq("nm.no-paleng", nightmare.fearHit("最近有点怕冷心慌"), false); // 症状归 sick 域
    eq("nm.no-pakao", nightmare.fearHit("好怕考不过"), false); // 现实焦虑归 stress 域
    eq("nm.no-fouding", nightmare.fearHit("我才不怕黑"), false); // 否定
    eq("nm.no-third", nightmare.fearHit("她说她做噩梦了"), false); // 聊别人
    eq("nm.no-empty", nightmare.fearHit(""), false);

    // fearCount：窗口 3 条 12h + 失败/过期不算
    eq("nm.cnt-0", nightmare.fearCount([mk("今天看了部电影", now - H)], now), 0);
    eq("nm.cnt-1", nightmare.fearCount([mk("做噩梦吓醒了", now - H)], now), 1);
    eq("nm.cnt-2", nightmare.fearCount([mk("刚看了恐怖片", now - 3 * H), mk("现在有点后怕不敢睡", now - H)], now), 2);
    eq("nm.cnt-failed", nightmare.fearCount([mk("做噩梦吓醒了", now - H, true)], now), 0);
    eq("nm.cnt-empty", nightmare.fearCount([], now), 0);

    // note：1 次=接住怕+让他讲出来；≥2 次=围着陪转
    const m1 = await checkTopicPrompt("nightmare", nightmare, [mk("做噩梦吓醒了，不敢睡", now - H)], now);
    ok("nm.note-1", m1.indexOf("【他被吓着了】") >= 0 && m1.indexOf("不好意思") >= 0 && m1.indexOf("别嘲笑") >= 0);
    const m2 = nightmare.note([mk("刚看了恐怖片", now - 3 * H), mk("现在后怕不敢关灯", now - H)], now);
    ok("nm.note-2", m2.indexOf("围着陪转") >= 0 && m2.indexOf("别催「赶紧睡吧」") >= 0);
    eq("nm.note-0", nightmare.note([mk("今天看了部电影", now - H)], now), "");
  });

  // ---- 22dd. fitness.js：她接他健身减肥（v1.68.0，看见具体进度+不当饮食警察，别教练上身）----
  asyncTests.push(async function testFitness() {
    const fitness = require("../miniprogram/utils/topics/fitness");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // fitHit：健身词命中；受伤/聊别人排除
    eq("ft.hit-jianshen", fitness.fitHit("我开始健身了"), true);
    eq("ft.hit-paobu", fitness.fitHit("今天跑了五公里"), true);
    eq("ft.hit-jianfei", fitness.fitHit("在减肥呢，瘦了两斤"), true);
    eq("ft.hit-tizhong", fitness.fitHit("今天称了体重，降了"), true);
    eq("ft.hit-jiro", fitness.fitHit("晚上去撸铁了"), true);
    eq("ft.no-lashang", fitness.fitHit("练的时候把腰拉伤了"), false); // 受伤归 sick 域
    eq("ft.no-third", fitness.fitHit("她减肥成功了"), false); // 聊别人
    eq("ft.no-empty", fitness.fitHit(""), false);

    // fitCount：窗口 3 条 12h + 失败/过期不算
    eq("ft.cnt-0", fitness.fitCount([mk("今天天气不错", now - H)], now), 0);
    eq("ft.cnt-1", fitness.fitCount([mk("今天跑了五公里", now - H)], now), 1);
    eq("ft.cnt-2", fitness.fitCount([mk("开始健身了", now - 3 * H), mk("昨晚撸铁到现在肌肉酸", now - H)], now), 2);
    eq("ft.cnt-failed", fitness.fitCount([mk("今天跑了五公里", now - H, true)], now), 0);
    eq("ft.cnt-empty", fitness.fitCount([], now), 0);

    // note：1 次=看见具体进度+关心别练伤；≥2 次=接丧+不当饮食警察
    const f1 = await checkTopicPrompt("fitness", fitness, [mk("今天跑了五公里，在减肥", now - H)], now);
    ok("ft.note-1", f1.indexOf("【他在健身】") >= 0 && f1.indexOf("夸到点上") >= 0 && f1.indexOf("别饮食警察") >= 0);
    const f2 = fitness.note([mk("开始健身了", now - 3 * H), mk("练了一周体重没变化好烦", now - H)], now);
    ok("ft.note-2", f2.indexOf("难熬段") >= 0 && f2.indexOf("平台期") >= 0 && f2.indexOf("别当饮食警察") >= 0);
    eq("ft.note-0", fitness.note([mk("今天天气不错", now - H)], now), "");
  });

  // ---- 22ee. study.js：她陪他备考学新东西（v1.69.0，接烦不查作业不灌方法，别「肯定能过」空洞打气）----
  asyncTests.push(async function testStudy() {
    const study = require("../miniprogram/utils/topics/study");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // studyHit：学习词命中；关口前夕/聊别人排除
    eq("st.hit-beikao", study.studyHit("在备考CPA呢"), true);
    eq("st.hit-xueche", study.studyHit("今天练科二，练到怀疑人生"), true);
    eq("st.hit-kanshu", study.studyHit("书看不进去了"), true);
    eq("st.hit-danci", study.studyHit("背单词背到崩溃"), true);
    eq("st.hit-kaoyan", study.studyHit("准备考研中"), true);
    eq("st.no-eve", study.studyHit("明天要考试了"), false); // 前夕归 eve 域
    eq("st.no-third", study.studyHit("他备考挺拼的"), false); // 聊别人
    eq("st.no-empty", study.studyHit(""), false);

    // studyCount：窗口 3 条 12h + 失败/过期不算
    eq("st.cnt-0", study.studyCount([mk("今天下班了", now - H)], now), 0);
    eq("st.cnt-1", study.studyCount([mk("在刷题，好烦", now - H)], now), 1);
    eq("st.cnt-2", study.studyCount([mk("在备考CPA", now - 3 * H), mk("书看不进去啊", now - H)], now), 2);
    eq("st.cnt-failed", study.studyCount([mk("在刷题", now - H, true)], now), 0);
    eq("st.cnt-empty", study.studyCount([], now), 0);

    // note：1 次=接住烦+让他歇会儿；≥2 次=陪松口气+接自我怀疑
    const s1 = await checkTopicPrompt("study", study, [mk("书看不进去了，烦死", now - H)], now);
    ok("st.note-1", s1.indexOf("【他在备考】") >= 0 && s1.indexOf("烦的是书不是你") >= 0 && s1.indexOf("别问进度") >= 0);
    const s2 = study.note([mk("在备考CPA", now - 3 * H), mk("刷题刷到怀疑自己，我是不是太笨了", now - H)], now);
    ok("st.note-2", s2.indexOf("熬着呢") >= 0 && s2.indexOf("不是你笨") >= 0 && s2.indexOf("别催进度") >= 0);
    eq("st.note-0", study.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testInvest() {
    const invest = require("../miniprogram/utils/topics/invest");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // lossHit：亏损词命中；摔跤跌/庆幸否定/聊别人排除
    eq("inv.hit-kui", invest.lossHit("基金又亏了"), true);
    eq("inv.hit-tao", invest.lossHit("股票被套牢了"), true);
    eq("inv.hit-lv", invest.lossHit("今天又绿了，服了"), true);
    eq("inv.hit-jiucai", invest.lossHit("我这韭菜当的"), true);
    eq("inv.hit-zhuigao", invest.lossHit("又追高了，肉疼"), true);
    eq("inv.no-shuai", invest.lossHit("一跤跌倒磕破皮"), false); // 摔跤的「跌」不是理财
    eq("inv.no-xing", invest.lossHit("还好没买那只基金"), false); // 庆幸否定
    eq("inv.no-third", invest.lossHit("他炒股亏了不少"), false); // 聊别人
    eq("inv.no-empty", invest.lossHit(""), false);

    // lossCount：窗口 3 条 12h + 失败/过期不算
    eq("inv.cnt-0", invest.lossCount([mk("今天下班了", now - H)], now), 0);
    eq("inv.cnt-1", invest.lossCount([mk("基金又绿了", now - H)], now), 1);
    eq("inv.cnt-2", invest.lossCount([mk("股票被套了", now - 3 * H), mk("唉又跌了", now - H)], now), 2);
    eq("inv.cnt-failed", invest.lossCount([mk("又跌了", now - H, true)], now), 0);
    eq("inv.cnt-empty", invest.lossCount([], now), 0);

    // note：1 次=接肉疼+嘴硬给台阶；≥2 次=陪看开+接自嘲
    const i1 = await checkTopicPrompt("invest", invest, [mk("基金又亏了，唉", now - H)], now);
    ok("inv.note-1", i1.indexOf("【他亏钱了】") >= 0 && i1.indexOf("接肉疼") >= 0 && i1.indexOf("别马后炮") >= 0);
    const i2 = invest.note([mk("股票被套了", now - 3 * H), mk("我这韭菜当的", now - H)], now);
    ok("inv.note-2", i2.indexOf("跌得他不痛快") >= 0 && i2.indexOf("别趁机劝退") >= 0);
    eq("inv.note-0", invest.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testFallout() {
    const fallout = require("../miniprogram/utils/topics/fallout");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // falloutHit：闹掰词命中；宠物误报/聊别人排除
    eq("fr.hit-naobai", fallout.falloutHit("跟发小闹掰了"), true);
    eq("fr.hit-buli", fallout.falloutHit("兄弟不理我了"), true);
    eq("fr.hit-juejiao", fallout.falloutHit("差点就绝交了"), true);
    eq("fr.hit-labei", fallout.falloutHit("他把我拉黑了"), true);
    eq("fr.hit-pair", fallout.falloutHit("跟朋友吵翻了，冷战了"), true); // 称谓+吵翻组合
    eq("fr.hit-pair2", fallout.falloutHit("和哥们决裂了"), true);
    eq("fr.no-cat", fallout.falloutHit("猫不理我了"), false); // 宠物误报
    eq("fr.no-third", fallout.falloutHit("他俩闹掰了"), false); // 聊别人
    eq("fr.no-plain", fallout.falloutHit("今天有点烦"), false);
    eq("fr.no-empty", fallout.falloutHit(""), false);

    // falloutCount：窗口 3 条 12h + 失败/过期不算
    eq("fr.cnt-0", fallout.falloutCount([mk("今天下班了", now - H)], now), 0);
    eq("fr.cnt-1", fallout.falloutCount([mk("跟发小闹掰了", now - H)], now), 1);
    eq("fr.cnt-2", fallout.falloutCount([mk("跟朋友冷战了", now - 3 * H), mk("兄弟不理我了", now - H)], now), 2);
    eq("fr.cnt-failed", fallout.falloutCount([mk("闹掰了", now - H, true)], now), 0);
    eq("fr.cnt-empty", fallout.falloutCount([], now), 0);

    // note：1 次=站他这边听完别当裁判；≥2 次=陪倒憋着的话+陪权衡
    const f1 = await checkTopicPrompt("fallout", fallout, [mk("跟发小闹掰了，唉", now - H)], now);
    ok("fr.note-1", f1.indexOf("【他跟朋友闹掰了】") >= 0 && f1.indexOf("站他这边") >= 0 && f1.indexOf("别当裁判") >= 0);
    const f2 = fallout.note([mk("跟朋友冷战了", now - 3 * H), mk("兄弟不理我了，唉", now - H)], now);
    ok("fr.note-2", f2.indexOf("过不去") >= 0 && f2.indexOf("不替他拍板") >= 0);
    eq("fr.note-0", fallout.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testBanquet() {
    const banquet = require("../miniprogram/utils/topics/banquet");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // banquetHit：应酬词命中；快乐局/戒酒/聊别人排除
    eq("bq.hit-yingchou", banquet.banquetHit("今晚又得应酬，烦"), true);
    eq("bq.hit-fanju", banquet.banquetHit("这破饭局躲不掉"), true);
    eq("bq.hit-pei", banquet.banquetHit("陪客户喝了一晚上"), true);
    eq("bq.hit-dangjiu", banquet.banquetHit("今天挡了三杯酒"), true);
    eq("bq.no-friend", banquet.banquetHit("跟朋友喝酒挺开心"), false); // 快乐局不在域内（词表未收「喝酒」）
    eq("bq.no-jiejiu", banquet.banquetHit("我决定戒酒了"), false); // 戒酒决心
    eq("bq.no-third", banquet.banquetHit("他应酬挺多的"), false); // 聊别人
    eq("bq.no-plain", banquet.banquetHit("今晚吃火锅"), false);
    eq("bq.no-empty", banquet.banquetHit(""), false);

    // banquetCount：窗口 3 条 12h + 失败/过期不算
    eq("bq.cnt-0", banquet.banquetCount([mk("今天下班了", now - H)], now), 0);
    eq("bq.cnt-1", banquet.banquetCount([mk("又得去陪领导吃饭", now - H)], now), 1);
    eq("bq.cnt-2", banquet.banquetCount([mk("今晚有饭局", now - 3 * H), mk("刚陪完客户回来，累瘫了", now - H)], now), 2);
    eq("bq.cnt-failed", banquet.banquetCount([mk("应酬去了", now - H, true)], now), 0);
    eq("bq.cnt-empty", banquet.banquetCount([], now), 0);

    // note：1 次=接身不由己+心疼不唠叨；≥2 次=多问少说+回来别追问
    const b1 = await checkTopicPrompt("banquet", banquet, [mk("今晚又得陪客户喝酒", now - H)], now);
    ok("bq.note-1", b1.indexOf("【他在应酬】") >= 0 && b1.indexOf("身不由己") >= 0 && b1.indexOf("别讲道理") >= 0);
    const b2 = banquet.note([mk("今晚有饭局", now - 3 * H), mk("应酬完累死了", now - H)], now);
    ok("bq.note-2", b2.indexOf("熬着呢") >= 0 && b2.indexOf("别追问细节") >= 0);
    eq("bq.note-0", banquet.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testDilemma() {
    const dilemma = require("../miniprogram/utils/topics/dilemma");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // dilemmaHit：纠结状态词命中；否定/聊别人/裸情话排除
    eq("dm.hit-jiujie", dilemma.dilemmaHit("好纠结啊，两个都放不下"), true);
    eq("dm.hit-nanxuan", dilemma.dilemmaHit("真的太难选了"), true);
    eq("dm.hit-nabuding", dilemma.dilemmaHit("两个 offer 拿不定主意"), true);
    eq("dm.hit-zuoyou", dilemma.dilemmaHit("现在左右为难"), true);
    eq("dm.hit-juexin", dilemma.dilemmaHit("就是下不了决心"), true);
    eq("dm.hit-liangbian", dilemma.dilemmaHit("两边都想要"), true);
    eq("dm.hit-shedebu", dilemma.dilemmaHit("舍不得换工作"), true); // 组合舍不得
    eq("dm.no-bie", dilemma.dilemmaHit("别纠结了，决定吧"), false); // 否定
    eq("dm.no-third", dilemma.dilemmaHit("他纠结好久了"), false); // 聊别人
    eq("dm.no-qinghua", dilemma.dilemmaHit("舍不得你"), false); // 裸情话
    eq("dm.no-yuyi", dilemma.dilemmaHit("犹豫了一下就买了"), false); // 裸犹豫不收
    eq("dm.no-plain", dilemma.dilemmaHit("今晚吃火锅"), false);
    eq("dm.no-empty", dilemma.dilemmaHit(""), false);

    // dilemmaCount：窗口 3 条 12h + 失败/过期不算
    eq("dm.cnt-0", dilemma.dilemmaCount([mk("今天下班了", now - H)], now), 0);
    eq("dm.cnt-1", dilemma.dilemmaCount([mk("好纠结啊", now - H)], now), 1);
    eq("dm.cnt-2", dilemma.dilemmaCount([mk("两个 offer 拿不定主意", now - 3 * H), mk("还是纠结", now - H)], now), 2);
    eq("dm.cnt-failed", dilemma.dilemmaCount([mk("太纠结了", now - H, true)], now), 0);
    eq("dm.cnt-empty", dilemma.dilemmaCount([], now), 0);

    // note：1 次=接住纠结+理清不拍板+给托底；≥2 次=陪说破+陪搁着
    const d1 = await checkTopicPrompt("dilemma", dilemma, [mk("好纠结，不知道怎么选", now - H)], now);
    ok("dm.note-1", d1.indexOf("【他在纠结】") >= 0 && d1.indexOf("不替他拍板") >= 0 && d1.indexOf("别替他做决定") >= 0);
    const d2 = dilemma.note([mk("太纠结了", now - 3 * H), mk("还是拿不定", now - H)], now);
    ok("dm.note-2", d2.indexOf("拖着") >= 0 && d2.indexOf("别催他拍板") >= 0);
    eq("dm.note-0", dilemma.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testCommute() {
    const commute = require("../miniprogram/utils/topics/commute");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // commuteHit：通勤煎熬词命中；好消息/聊别人/出行方式陈述排除
    eq("cm.hit-tongqin", commute.commuteHit("通勤来回仨小时，烦死了"), true);
    eq("cm.hit-jiditie", commute.commuteHit("挤地铁挤成沙丁鱼"), true);
    eq("cm.hit-du", commute.commuteHit("又堵在路上了"), true);
    eq("cm.hit-gaofeng", commute.commuteHit("晚高峰根本动不了"), true);
    eq("cm.hit-huanche", commute.commuteHit("今天倒了三趟车"), true);
    eq("cm.hit-zhan", commute.commuteHit("站了一路"), true);
    eq("cm.no-good", commute.commuteHit("今天一路畅通"), false); // 好消息
    eq("cm.no-bujia", commute.commuteHit("今天地铁居然不挤"), false); // 否定
    eq("cm.no-third", commute.commuteHit("他通勤挺远的"), false); // 聊别人
    eq("cm.no-mode", commute.commuteHit("坐地铁来找你"), false); // 出行方式陈述不是诉苦
    eq("cm.no-plain", commute.commuteHit("今晚吃火锅"), false);
    eq("cm.no-empty", commute.commuteHit(""), false);

    // commuteCount：窗口 3 条 12h + 失败/过期不算
    eq("cm.cnt-0", commute.commuteCount([mk("今天下班了", now - H)], now), 0);
    eq("cm.cnt-1", commute.commuteCount([mk("又堵车了", now - H)], now), 1);
    eq("cm.cnt-2", commute.commuteCount([mk("早高峰挤死", now - 3 * H), mk("还在堵", now - H)], now), 2);
    eq("cm.cnt-failed", commute.commuteCount([mk("通勤好烦", now - H, true)], now), 0);
    eq("cm.cnt-empty", commute.commuteCount([], now), 0);

    // note：1 次=接住钝磨+别给方案别除以十四亿；≥2 次=陪耗+不催
    const c1 = await checkTopicPrompt("commute", commute, [mk("挤地铁挤了一路", now - H)], now);
    ok("cm.note-1", c1.indexOf("【他通勤熬着】") >= 0 && c1.indexOf("钝磨") >= 0 && c1.indexOf("别急着给方案") >= 0);
    const c2 = commute.note([mk("早高峰挤死", now - 3 * H), mk("还在堵车", now - H)], now);
    ok("cm.note-2", c2.indexOf("天天都在磨") >= 0 && c2.indexOf("别再提换房换工作") >= 0);
    eq("cm.note-0", commute.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testGame() {
    const game = require("../miniprogram/utils/topics/game");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // gameHit：游戏输局词命中；快乐局/聊别人/活动陈述排除
    eq("gm.hit-liangui", game.gameHit("连跪五把，气死"), true);
    eq("gm.hit-diaofen", game.gameHit("掉回钻石了"), true);
    eq("gm.hit-duiy", game.gameHit("队友太坑了"), true);
    eq("gm.hit-jizhi", game.gameHit("匹配机制有毒"), true);
    eq("gm.hit-po", game.gameHit("这破游戏真恶心"), true);
    eq("gm.hit-xiezai", game.gameHit("差点卸载了"), true);
    eq("gm.no-win", game.gameHit("今天上分了"), false); // 快乐局归 cheer
    eq("gm.no-third", game.gameHit("他连跪一下午"), false); // 聊别人
    eq("gm.no-happy", game.gameHit("今晚开黑吗"), false); // 活动陈述
    eq("gm.no-plain", game.gameHit("今晚吃火锅"), false);
    eq("gm.no-empty", game.gameHit(""), false);

    // gameCount：窗口 3 条 12h + 失败/过期不算
    eq("gm.cnt-0", game.gameCount([mk("今天下班了", now - H)], now), 0);
    eq("gm.cnt-1", game.gameCount([mk("又连跪了", now - H)], now), 1);
    eq("gm.cnt-2", game.gameCount([mk("队友太坑", now - 3 * H), mk("还在掉分", now - H)], now), 2);
    eq("gm.cnt-failed", game.gameCount([mk("连跪气死", now - H, true)], now), 0);
    eq("gm.cnt-empty", game.gameCount([], now), 0);

    // note：1 次=接火气+别劝退别否定别教他玩；≥2 次=劝歇一口+陪等火灭
    const g1 = await checkTopicPrompt("game", game, [mk("连跪五把", now - H)], now);
    ok("gm.note-1", g1.indexOf("【他游戏连跪】") >= 0 && g1.indexOf("上头的胜负心") >= 0 && g1.indexOf("别劝退游戏") >= 0);
    const g2 = game.note([mk("队友太坑了", now - 3 * H), mk("又连跪", now - H)], now);
    ok("gm.note-2", g2.indexOf("手气背到家") >= 0 && g2.indexOf("别复盘他的失误") >= 0);
    eq("gm.note-0", game.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testRefund() {
    const refund = require("../miniprogram/utils/topics/refund");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // refundHit：踩坑维权词命中；快乐局/收尾/聊别人排除
    eq("rf.hit-buhuodui", refund.refundHit("货不对板，跟图片差远了"), true);
    eq("rf.hit-tuikuan", refund.refundHit("退款申请三天了客服一直踢皮球"), true);
    eq("rf.hit-jiuhuo", refund.refundHit("买到假货了，气死"), true);
    eq("rf.hit-xinmai", refund.refundHit("刚买的外套就开线"), true);
    eq("rf.hit-diaose", refund.refundHit("洗一次就掉色"), true);
    eq("rf.hit-cha", refund.refundHit("想给差评，商家还不让"), true);
    eq("rf.hit-caikeng", refund.refundHit("这店真踩坑"), true);
    eq("rf.no-zhenxiang", refund.refundHit("这家店真香，划算"), false); // 快乐局
    eq("rf.no-shouhuo", refund.refundHit("快递到了，拆快递去"), false); // 收货快乐局
    eq("rf.no-third", refund.refundHit("她踩坑买了一堆假货"), false); // 聊别人
    eq("rf.no-plain", refund.refundHit("周末去商场逛逛"), false);
    eq("rf.no-empty", refund.refundHit(""), false);

    // refundCount：窗口 3 条 12h + 失败/过期不算
    eq("rf.cnt-0", refund.refundCount([mk("今天加班到八点", now - H)], now), 0);
    eq("rf.cnt-1", refund.refundCount([mk("买的东西货不对板", now - H)], now), 1);
    eq("rf.cnt-2", refund.refundCount([mk("客服一直踢皮球", now - 3 * H), mk("气得我想打假", now - H)], now), 2);
    eq("rf.cnt-failed", refund.refundCount([mk("退货烦死了", now - H, true)], now), 0);
    eq("rf.cnt-empty", refund.refundCount([], now), 0);

    // note：1 次=接火不评他+别马后炮别教维权；≥2 次=陪骂+扯不扯他自己定
    const r1 = await checkTopicPrompt("refund", refund, [mk("刚买就开线，气死", now - H)], now);
    ok("rf.note-1", r1.indexOf("【他网购踩坑】") >= 0 && r1.indexOf("别马后炮") >= 0 && r1.indexOf("别教维权") >= 0);
    const r2 = refund.note([mk("客服踢皮球", now - 3 * H), mk("不想再跟他们扯皮了", now - H)], now);
    ok("rf.note-2", r2.indexOf("维权扯皮") >= 0 && r2.indexOf("别催他") >= 0);
    eq("rf.note-0", refund.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testOwe() {
    const owe = require("../miniprogram/utils/topics/owe");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // oweHit：借出钱要不回命中；他自己的债/收尾/聊别人排除
    eq("ow.hit-jiegei", owe.oweHit("借给哥们三千，两个月了一分没还"), true);
    eq("ow.hit-chuqu", owe.oweHit("借出去的钱就跟打了水漂似的"), true);
    eq("ow.hit-buhuan", owe.oweHit("欠的钱就是不还"), true);
    eq("ow.hit-meihuan", owe.oweHit("到现在还没还我"), true);
    eq("ow.hit-cui", owe.oweHit("催他还钱，他装没看见"), true);
    eq("ow.hit-laizhang", owe.oweHit("干脆想赖账了"), true);
    eq("ow.hit-qianzhe", owe.oweHit("一直欠着，提都不提"), true);
    eq("ow.no-zhai", owe.oweHit("这个月要还房贷，压力好大"), false); // 他自己的债
    eq("ow.no-jieru", owe.oweHit("我跟同事借了点钱周转"), false); // 他向别人借
    eq("ow.no-shouwei", owe.oweHit("他还完了，这事算了"), false); // 收尾
    eq("ow.no-third", owe.oweHit("他借了朋友一大笔钱不还"), false); // 聊别人
    eq("ow.no-empty", owe.oweHit(""), false);

    // oweCount：窗口 3 条 12h + 失败/过期不算
    eq("ow.cnt-0", owe.oweCount([mk("今天挺顺利的", now - H)], now), 0);
    eq("ow.cnt-1", owe.oweCount([mk("借给同事的钱还没还", now - H)], now), 1);
    eq("ow.cnt-2", owe.oweCount([mk("催了也不还", now - 3 * H), mk("就是赖着不还", now - H)], now), 2);
    eq("ow.cnt-failed", owe.oweCount([mk("欠钱不还气死我", now - H, true)], now), 0);
    eq("ow.cnt-empty", owe.oweCount([], now), 0);

    // note：1 次=接憋屈+站他这边别算账别教话术；≥2 次=陪捋这笔账他自己定
    const o1 = await checkTopicPrompt("owe", owe, [mk("借给哥们三千没还，不好意思催", now - H)], now);
    ok("ow.note-1", o1.indexOf("【他借钱要不回】") >= 0 && o1.indexOf("不好意思催") >= 0 && o1.indexOf("别教话术") >= 0);
    const o2 = owe.note([mk("催他还钱他装没看见", now - 3 * H), mk("这笔钱一直欠着", now - H)], now);
    ok("ow.note-2", o2.indexOf("硌在心里") >= 0 && o2.indexOf("别替他拍板") >= 0);
    eq("ow.note-0", owe.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testWasted() {
    const wasted = require("../miniprogram/utils/topics/wasted");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // wastedHit：心血归零命中；好消息/聊别人排除
    eq("wa.hit-baocun", wasted.wastedHit("写了一下午的文档没保存，全没了"), true);
    eq("wa.hit-lanping", wasted.wastedHit("电脑蓝屏了，改的东西全没了"), true);
    eq("wa.hit-shantui", wasted.wastedHit("录到一半软件闪退"), true);
    eq("wa.hit-baigan", wasted.wastedHit("今天算是白干了"), true);
    eq("wa.hit-chongxie", wasted.wastedHit("全得重写，烦死了"), true);
    eq("wa.hit-daimadui", wasted.wastedHit("代码丢了，三小时白敲"), true);
    eq("wa.hit-gongkui", wasted.wastedHit("就差最后一步，功亏一篑"), true);
    eq("wa.no-beifen", wasted.wastedHit("还好有备份，找回来了"), false); // 好消息
    eq("wa.no-huiwu", wasted.wastedHit("电脑有点卡，重启下"), false); // 卡了重连不是归零
    eq("wa.no-third", wasted.wastedHit("她说她文档没保存丢了"), false); // 聊别人
    eq("wa.no-empty", wasted.wastedHit(""), false);

    // wastedCount：窗口 3 条 12h + 失败/过期不算
    eq("wa.cnt-0", wasted.wastedCount([mk("今天挺顺的", now - H)], now), 0);
    eq("wa.cnt-1", wasted.wastedCount([mk("文档没保存全没了", now - H)], now), 1);
    eq("wa.cnt-2", wasted.wastedCount([mk("蓝屏了全没了", now - 3 * H), mk("全得重写", now - H)], now), 2);
    eq("wa.cnt-failed", wasted.wastedCount([mk("心血白干真崩溃", now - H, true)], now), 0);
    eq("wa.cnt-empty", wasted.wastedCount([], now), 0);

    // note：1 次=先接崩溃+自责别接茬别讲道理；≥2 次=让他先骂完+陪定重来步子
    const w1 = await checkTopicPrompt("wasted", wasted, [mk("写了一下午没保存全没了，我真蠢", now - H)], now);
    ok("wa.note-1", w1.indexOf("【他心血白干】") >= 0 && w1.indexOf("先接崩溃") >= 0 && w1.indexOf("别讲道理") >= 0);
    const w2 = wasted.note([mk("蓝屏了，一上午全没了", now - 3 * H), mk("全得重写", now - H)], now);
    ok("wa.note-2", w2.indexOf("让他先骂完") >= 0 && w2.indexOf("别提备份道理") >= 0);
    eq("wa.note-0", wasted.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testHaircut() {
    const haircut = require("../miniprogram/utils/topics/haircut");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // haircutHit：头上翻车命中；打算/满意/聊别人排除
    eq("hc.hit-jianhui", haircut.haircutHit("刚剪完，像狗啃的一样，剪毁了"), true);
    eq("hc.hit-caidan", haircut.haircutHit("刘海剪太短了，没脸出门"), true);
    eq("hc.hit-tanghuai", haircut.haircutHit("烫坏了，一整个炸毛"), true);
    eq("hc.hit-tony", haircut.haircutHit("tony 老师下手太重了，我不行了"), true);
    eq("hc.hit-jianfa", haircut.haircutHit("今天理发翻车了，花钱买罪受"), true);
    eq("hc.hit-duan", haircut.haircutHit("剪太短了，整个人都不好了"), true);
    eq("hc.no-dasuan", haircut.haircutHit("想去理发，换个精神点的"), false); // 打算咨询
    eq("hc.no-manyi", haircut.haircutHit("剪得挺好，这次靠谱"), false); // 满意
    eq("hc.no-bangwo", haircut.haircutHit("帮我剪一下这个视频"), false); // 别的语境
    eq("hc.no-third", haircut.haircutHit("她说她发型被剪毁了"), false); // 聊别人
    eq("hc.no-empty", haircut.haircutHit(""), false);

    // haircutCount：窗口 3 条 12h + 失败/过期不算
    eq("hc.cnt-0", haircut.haircutCount([mk("今天挺顺的", now - H)], now), 0);
    eq("hc.cnt-1", haircut.haircutCount([mk("理发翻车了，像狗啃的", now - H)], now), 1);
    eq("hc.cnt-2", haircut.haircutCount([mk("剪毁了，没脸出门", now - 3 * H), mk("发型毁了，全得重新留", now - H)], now), 2);
    eq("hc.cnt-failed", haircut.haircutCount([mk("头发剪残了真糟心", now - H, true)], now), 0);
    eq("hc.cnt-empty", haircut.haircutCount([], now), 0);

    // note：1 次=先接嫌弃+陪损 Tony 别追责别硬夸；≥2 次=递陪伴不反复提发型
    const h1 = await checkTopicPrompt("haircut", haircut, [mk("今天理发翻车了，剪得像狗啃的", now - H)], now);
    ok("hc.note-1", h1.indexOf("【他理发翻车】") >= 0 && h1.indexOf("先接嫌弃") >= 0 && h1.indexOf("别追责") >= 0);
    const h2 = haircut.note([mk("剪毁了，出门都没脸", now - 3 * H), mk("这发型毁了，还得顶着", now - H)], now);
    ok("hc.note-2", h2.indexOf("真在意自己的样子") >= 0 && h2.indexOf("别反复提发型") >= 0);
    eq("hc.note-0", haircut.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testBlunder() {
    const blunder = require("../miniprogram/utils/topics/blunder");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // blunderHit：社死瞬间命中；别的语境/聊别人排除
    eq("bl.hit-facuocuo", blunder.blunderHit("完了，吐槽老板的消息发错群了"), true);
    eq("bl.hit-chebuhui", blunder.blunderHit("撤回不了了，全公司都看到了"), true);
    eq("bl.hit-shesi", blunder.blunderHit("当众念错名字，直接社死"), true);
    eq("bl.hit-jiaozhi", blunder.blunderHit("脚趾抠地，抠出三室一厅"), true);
    eq("bl.hit-ganga", blunder.blunderHit("当场尴尬死了，想找个地缝钻进去"), true);
    eq("bl.hit-diuren", blunder.blunderHit("这回太丢人了，没脸见人"), true);
    eq("bl.hit-fachqu", blunder.blunderHit("消息发出去了才发现是发错对象"), true);
    eq("bl.no-hongbao", blunder.blunderHit("记得帮我发个红包"), false); // 别的发
    eq("bl.no-xiaosi", blunder.blunderHit("这个视频笑死我了"), false); // 他自己的开心
    eq("bl.no-third", blunder.blunderHit("她发错消息社死了，笑死"), false); // 聊别人
    eq("bl.no-empty", blunder.blunderHit(""), false);

    // blunderCount：窗口 3 条 12h + 失败/过期不算
    eq("bl.cnt-0", blunder.blunderCount([mk("今天挺顺的", now - H)], now), 0);
    eq("bl.cnt-1", blunder.blunderCount([mk("发错群了，社死", now - H)], now), 1);
    eq("bl.cnt-2", blunder.blunderCount([mk("发错群了，没脸见人", now - 3 * H), mk("还在脑内回放，太丢人了", now - H)], now), 2);
    eq("bl.cnt-failed", blunder.blunderCount([mk("发错消息社死了", now - H, true)], now), 0);
    eq("bl.cnt-empty", blunder.blunderCount([], now), 0);

    // note：1 次=先接烫+自己人先笑泄压别追问别说教；≥2 次=给时间感别复盘
    const b1 = await checkTopicPrompt("blunder", blunder, [mk("发错群了，脚趾抠地", now - H)], now);
    ok("bl.note-1", b1.indexOf("【他社死了】") >= 0 && b1.indexOf("先接住") >= 0 && b1.indexOf("别追问细节") >= 0);
    const b2 = blunder.note([mk("发错群了，撤回不了", now - 3 * H), mk("还在回放，太丢人了", now - H)], now);
    ok("bl.note-2", b2.indexOf("脑内回放") >= 0 && b2.indexOf("帮他复盘") >= 0);
    eq("bl.note-0", blunder.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testUtility() {
    const utility = require("../miniprogram/utils/topics/utility");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // utilityHit：断供命中；恢复/聊别人排除
    eq("ut.hit-tingdian", utility.utilityHit("停电了，热得睡不着"), true);
    eq("ut.hit-tiaozha", utility.utilityHit("跳闸了，全屋都黑了"), true);
    eq("ut.hit-tingshui", utility.utilityHit("停水了，澡都洗不成"), true);
    eq("ut.hit-duanwang", utility.utilityHit("断网了，游戏都上不去"), true);
    eq("ut.hit-dianti", utility.utilityHit("电梯坏了，爬了十八楼"), true);
    eq("ut.hit-wangduan", utility.utilityHit("网断了，正好在打游戏"), true);
    eq("ut.no-laidian", utility.utilityHit("来电了，终于凉快了"), false); // 恢复
    eq("ut.no-shouji", utility.utilityHit("手机没电了，充电宝也空了"), false); // 裸没电不收
    eq("ut.no-kale", utility.utilityHit("网有点卡，急死"), false); // 卡了不是断供
    eq("ut.no-third", utility.utilityHit("他们小区停电了，停了一晚上"), false); // 聊别人
    eq("ut.no-empty", utility.utilityHit(""), false);

    // utilityCount：窗口 3 条 12h + 失败/过期不算
    eq("ut.cnt-0", utility.utilityCount([mk("今天挺顺的", now - H)], now), 0);
    eq("ut.cnt-1", utility.utilityCount([mk("停电了，热死了", now - H)], now), 1);
    eq("ut.cnt-2", utility.utilityCount([mk("跳闸了，全黑", now - 3 * H), mk("停电都仨小时了，热得受不了", now - H)], now), 2);
    eq("ut.cnt-failed", utility.utilityCount([mk("停电了真烦", now - H, true)], now), 0);
    eq("ut.cnt-empty", utility.utilityCount([], now), 0);

    // note：1 次=先接烦+陪损物业别讲道理别比惨；≥2 次=让他倒烦+递实心关心
    const u1 = await checkTopicPrompt("utility", utility, [mk("停电了，热得睡不着", now - H)], now);
    ok("ut.note-1", u1.indexOf("【他家里断供】") >= 0 && u1.indexOf("先接烦") >= 0 && u1.indexOf("别比惨") >= 0);
    const u2 = utility.note([mk("跳闸了，全黑", now - 3 * H), mk("停电都仨小时了，热得受不了", now - H)], now);
    ok("ut.note-2", u2.indexOf("让他把烦倒完") >= 0 && u2.indexOf("别催「快报修」") >= 0);
    eq("ut.note-0", utility.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testNeighbor() {
    const neighbor = require("../miniprogram/utils/topics/neighbor");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // neighborHit：噪音命中；恢复/吵架/聊别人排除
    eq("nb.hit-dianzuan", neighbor.neighborHit("楼上装修电钻从早响到晚"), true);
    eq("nb.hit-tuoyizi", neighbor.neighborHit("半夜还在拖椅子，吵得睡不着"), true);
    eq("nb.hit-taichao", neighbor.neighborHit("隔壁太吵了，头都大了"), true);
    eq("nb.hit-raomin", neighbor.neighborHit("这楼板太薄了，扰民"), true);
    eq("nb.no-anzhuang", neighbor.neighborHit("装修完了，终于安静了"), false); // 恢复
    eq("nb.no-chaojia", neighbor.neighborHit("他们跟邻居吵起来了"), false); // 吵架
    eq("nb.no-third", neighbor.neighborHit("她楼上在装修，真倒霉"), false); // 聊别人
    eq("nb.no-empty", neighbor.neighborHit(""), false);

    // neighborCount：窗口 3 条 12h + 失败/过期不算
    eq("nb.cnt-0", neighbor.neighborCount([mk("今天挺顺的", now - H)], now), 0);
    eq("nb.cnt-1", neighbor.neighborCount([mk("楼上又开始了，电钻吵死了", now - H)], now), 1);
    eq("nb.cnt-2", neighbor.neighborCount([mk("电钻从早响到晚", now - 3 * H), mk("半夜还在拖椅子", now - H)], now), 2);
    eq("nb.cnt-failed", neighbor.neighborCount([mk("楼上太吵了", now - H, true)], now), 0);
    eq("nb.cnt-empty", neighbor.neighborCount([], now), 0);

    // note：1 次=承认忍很久+跟着烦；≥2 次=忍到极限递「说出来不丢人」
    const n1 = await checkTopicPrompt("neighbor", neighbor, [mk("楼上装修电钻从早响到晚", now - H)], now);
    ok("nb.note-1", n1.indexOf("【他楼上噪音】") >= 0 && n1.indexOf("忍了很久") >= 0 && n1.indexOf("别比惨") >= 0);
    const n2 = neighbor.note([mk("电钻从早响到晚", now - 3 * H), mk("半夜还在拖椅子，吵得睡不着", now - H)], now);
    ok("nb.note-2", n2.indexOf("忍到极限了") >= 0 && n2.indexOf("别替他拍板") >= 0);
    eq("nb.note-0", neighbor.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testTicket() {
    const ticket = require("../miniprogram/utils/topics/ticket");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // ticketHit：扑空命中；成功/聊别人排除
    eq("tk.hit-miaomei", ticket.ticketHit("票秒没了，抢了三次都没抢到"), true);
    eq("tk.hit-huangniu", ticket.ticketHit("黄牛加价三千，根本抢不到"), true);
    eq("tk.hit-houbu", ticket.ticketHit("候补排着呢，一直没消息"), true);
    eq("tk.hit-shougu", ticket.ticketHit("开票就售罄了"), true);
    eq("tk.no-ok", ticket.ticketHit("抢到了！内场第三排"), false); // 成功
    eq("tk.no-hongbao", ticket.ticketHit("抢了个红包，五毛"), false); // 裸抢不收
    eq("tk.no-third", ticket.ticketHit("她没抢到演唱会的票，好可惜"), false); // 聊别人
    eq("tk.no-empty", ticket.ticketHit(""), false);

    // ticketCount：窗口 3 条 12h + 失败/过期不算
    eq("tk.cnt-0", ticket.ticketCount([mk("今天挺顺的", now - H)], now), 0);
    eq("tk.cnt-1", ticket.ticketCount([mk("票秒没了，气死", now - H)], now), 1);
    eq("tk.cnt-2", ticket.ticketCount([mk("抢了三次都没抢到", now - 3 * H), mk("黄牛还要加价三千", now - H)], now), 2);
    eq("tk.cnt-failed", ticket.ticketCount([mk("没抢到，烦", now - H, true)], now), 0);
    eq("tk.cnt-empty", ticket.ticketCount([], now), 0);

    // note：1 次=先接落差+陪骂黄牛别算账；≥2 次=倒不甘+递实心陪伴
    const t1 = await checkTopicPrompt("ticket", ticket, [mk("票秒没了，抢了三次都没抢到", now - H)], now);
    ok("tk.note-1", t1.indexOf("【他抢票扑空】") >= 0 && t1.indexOf("先接落差") >= 0 && t1.indexOf("算加价票值不值") >= 0);
    const t2 = ticket.note([mk("抢了三次都没抢到", now - 3 * H), mk("黄牛还要加价三千", now - H)], now);
    ok("tk.note-2", t2.indexOf("让他把不甘倒完") >= 0 && t2.indexOf("陪你去") >= 0);
    eq("tk.note-0", ticket.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testWaitline() {
    const waitline = require("../miniprogram/utils/topics/waitline");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // waitlineHit：等号命中；完成/聊别人排除
    eq("wl.hit-pai", waitline.waitlineHit("排了三小时，叫到我就五分钟"), true);
    eq("wl.hit-quhao", waitline.waitlineHit("取号前面还有四十个人"), true);
    eq("wl.hit-baipai", waitline.waitlineHit("白排了一上午，窗口说到下班就下班"), true);
    eq("wl.hit-charu", waitline.waitlineHit("还被人插队了，凭什么"), true);
    eq("wl.no-ok", waitline.waitlineHit("排到了，马上轮到我"), false); // 完成态
    eq("wl.no-dengren", waitline.waitlineHit("等他回复等到睡着了"), false); // 裸等不收
    eq("wl.no-third", waitline.waitlineHit("他排队买奶茶，排了俩小时"), false); // 聊别人
    eq("wl.no-empty", waitline.waitlineHit(""), false);

    // waitlineCount：窗口 3 条 12h + 失败/过期不算
    eq("wl.cnt-0", waitline.waitlineCount([mk("今天挺顺的", now - H)], now), 0);
    eq("wl.cnt-1", waitline.waitlineCount([mk("取号取到崩溃，前面还有四十个人", now - H)], now), 1);
    eq("wl.cnt-2", waitline.waitlineCount([mk("排了三小时了", now - 3 * H), mk("窗口又要下班了", now - H)], now), 2);
    eq("wl.cnt-failed", waitline.waitlineCount([mk("排队烦死了", now - H, true)], now), 0);
    eq("wl.cnt-empty", waitline.waitlineCount([], now), 0);

    // note：1 次=承认时间被吞+陪损流程别问多久别教预约；≥2 次=倒憋屈+递实心照顾
    const w1 = await checkTopicPrompt("waitline", waitline, [mk("排了三小时，叫到我就五分钟", now - H)], now);
    ok("wl.note-1", w1.indexOf("【他排队等号】") >= 0 && w1.indexOf("时间被吞") >= 0 && w1.indexOf("别教") >= 0);
    const w2 = waitline.note([mk("排了三小时了", now - 3 * H), mk("窗口又要下班了", now - H)], now);
    ok("wl.note-2", w2.indexOf("排到崩溃边缘") >= 0 && w2.indexOf("先照顾身体") >= 0);
    eq("wl.note-0", waitline.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testDelivery() {
    const delivery = require("../miniprogram/utils/topics/delivery");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // deliveryHit：超时命中；完成/技术语境/聊别人排除
    eq("dl.hit-yixiaoshi", delivery.deliveryHit("外卖一小时了还没到，饿死了"), true);
    eq("dl.hit-qishou", delivery.deliveryHit("骑手卡在三公里不动了"), true);
    eq("dl.hit-chaoshi", delivery.deliveryHit("配送超时了"), true);
    eq("dl.hit-qucan", delivery.deliveryHit("显示取餐但商家还没出餐"), true);
    eq("dl.no-ok", delivery.deliveryHit("外卖到了，开饭"), false); // 完成态
    eq("dl.no-pingshi", delivery.deliveryHit("今天点了外卖，还不错"), false); // 习惯陈述
    eq("dl.no-tech", delivery.deliveryHit("接口请求超时了"), false); // 技术语境
    eq("dl.no-third", delivery.deliveryHit("他外卖还没到，真倒霉"), false); // 聊别人
    eq("dl.no-empty", delivery.deliveryHit(""), false);

    // deliveryCount：窗口 3 条 12h + 失败/过期不算
    eq("dl.cnt-0", delivery.deliveryCount([mk("今天挺顺的", now - H)], now), 0);
    eq("dl.cnt-1", delivery.deliveryCount([mk("外卖还没到，饿死了", now - H)], now), 1);
    eq("dl.cnt-2", delivery.deliveryCount([mk("点的外卖一直没到", now - 3 * H), mk("骑手也不动了", now - H)], now), 2);
    eq("dl.cnt-failed", delivery.deliveryCount([mk("外卖超时了烦", now - H, true)], now), 0);
    eq("dl.cnt-empty", delivery.deliveryCount([], now), 0);

    // note：1 次=先接饿别道德审判别教投诉；≥2 次=递实心垫肚子+陪等
    const d1 = await checkTopicPrompt("delivery", delivery, [mk("外卖一小时了还没到，饿死了", now - H)], now);
    ok("dl.note-1", d1.indexOf("【他外卖超时】") >= 0 && d1.indexOf("先接饿") >= 0 && d1.indexOf("别替骑手说话") >= 0);
    const d2 = delivery.note([mk("点的外卖一直没到", now - 3 * H), mk("骑手也不动了", now - H)], now);
    ok("dl.note-2", d2.indexOf("先垫点东西") >= 0 && d2.indexOf("他的步子他定") >= 0);
    eq("dl.note-0", delivery.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testAccount() {
    const account = require("../miniprogram/utils/topics/account");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // accountHit：被锁命中；完成/裸词/聊别人排除
    eq("ac.hit-denglu", account.accountHit("登录不上，急死我了"), true);
    eq("ac.hit-mima", account.accountHit("密码忘了，折腾一上午了"), true);
    eq("ac.hit-suohao", account.accountHit("账号被锁了，弄半天进不去"), true);
    eq("ac.hit-yanzhengma", account.accountHit("验证码收不到，死循环"), true);
    eq("ac.hit-renlian", account.accountHit("人脸识别不过，气死"), true);
    eq("ac.hit-fenghao", account.accountHit("游戏号被封了"), true);
    eq("ac.hit-rengong", account.accountHit("转人工排了两小时还没到"), true);
    eq("ac.no-ok", account.accountHit("登进去了，搞定了"), false); // 完成态
    eq("ac.no-norm", account.accountHit("密码我设得很长"), false); // 裸密码不收
    eq("ac.no-third", account.accountHit("他账号被封了，好惨"), false); // 聊别人
    eq("ac.no-empty", account.accountHit(""), false);

    // accountCount：窗口 3 条 12h + 失败/过期不算
    eq("ac.cnt-0", account.accountCount([mk("今天挺顺的", now - H)], now), 0);
    eq("ac.cnt-1", account.accountCount([mk("登录不上，急死我了", now - H)], now), 1);
    eq("ac.cnt-2", account.accountCount([mk("密码忘了，折腾一上午", now - 3 * H), mk("验证码也收不到", now - H)], now), 2);
    eq("ac.cnt-failed", account.accountCount([mk("账号被锁了烦", now - H, true)], now), 0);
    eq("ac.cnt-empty", account.accountCount([], now), 0);

    // note：1 次=先接烦别教流程别怀疑他；≥2 次=倒憋屈+递实心+冤情接冤
    const a1 = await checkTopicPrompt("account", account, [mk("登录不上，急死我了", now - H)], now);
    ok("ac.note-1", a1.indexOf("【他账号被锁】") >= 0 && a1.indexOf("先接烦") >= 0 && a1.indexOf("别教流程") >= 0);
    const a2 = account.note([mk("密码忘了，折腾一上午", now - 3 * H), mk("验证码也收不到", now - H)], now);
    ok("ac.note-2", a2.indexOf("让他把憋屈倒完") >= 0 && a2.indexOf("他的步子他定") >= 0);
    eq("ac.note-0", account.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testNap() {
    const nap = require("../miniprogram/utils/topics/nap");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // napHit：睡砸命中；爽态/裸没睡成/聊别人排除
    eq("np.hit-meishuicheng", nap.napHit("午觉没睡成，下午人都是飘的"), true);
    eq("np.hit-miyihui", nap.napHit("想眯一会都没睡成"), true);
    eq("np.hit-shuiguto", nap.napHit("一觉睡到下午四点，头昏脑涨"), true);
    eq("np.hit-yixiaxiawu", nap.napHit("睡了一下午，起来更晕了"), true);
    eq("np.hit-shuimeng", nap.napHit("睡蒙了，醒来看天都黑了"), true);
    eq("np.hit-yueshuiyuekun", nap.napHit("越睡越困，干脆不睡了"), true);
    eq("np.hit-zhanle", nap.napHit("午睡被开会占了"), true);
    eq("np.hit-tangle", nap.napHit("躺了一小时没睡着"), true);
    eq("np.no-shuang", nap.napHit("昨晚睡得挺好的"), false); // 爽态
    eq("np.no-ziranxing", nap.napHit("周末睡到自然醒，爽"), false); // 爽态
    eq("np.no-zuowan", nap.napHit("昨晚没睡成，头疼"), false); // 裸没睡成不收（sick 语境）
    eq("np.no-third", nap.napHit("他睡了一下午，真舒服"), false); // 聊别人
    eq("np.no-empty", nap.napHit(""), false);

    // napCount：窗口 3 条 12h + 失败/过期不算
    eq("np.cnt-0", nap.napCount([mk("今天挺顺的", now - H)], now), 0);
    eq("np.cnt-1", nap.napCount([mk("午觉没睡成，好困", now - H)], now), 1);
    eq("np.cnt-2", nap.napCount([mk("睡了一下午", now - 3 * H), mk("越睡越困，头昏", now - H)], now), 2);
    eq("np.cnt-failed", nap.napCount([mk("午觉睡砸了烦", now - H, true)], now), 0);
    eq("np.cnt-empty", nap.napCount([], now), 0);

    // note：1 次=分清哪种砸（没睡成接困/睡过头卸自责）；≥2 次=今晚早点睡+下午轻着过
    const n1 = await checkTopicPrompt("nap", nap, [mk("一觉睡到下午四点，头昏脑涨", now - H)], now);
    ok("np.note-1", n1.indexOf("【他午觉睡砸】") >= 0 && n1.indexOf("先分清哪种砸") >= 0 && n1.indexOf("别笑话他") >= 0);
    const n2 = nap.note([mk("睡了一下午", now - 3 * H), mk("越睡越困", now - H)], now);
    ok("np.note-2", n2.indexOf("今晚早点睡，我陪你") >= 0 && n2.indexOf("别帮着算") >= 0);
    eq("np.note-0", nap.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testParcel() {
    const parcel = require("../miniprogram/utils/topics/parcel");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // parcelHit：驿站/假签收/不送上门命中；完成态/聊别人排除
    eq("pc.hit-yizhan", parcel.parcelHit("快递又被扔驿站了"), true);
    eq("pc.hit-zhaohu", parcel.parcelHit("电话都不打一个直接放驿站"), true);
    eq("pc.hit-qianshou", parcel.parcelHit("显示已签收，人根本没见着"), true);
    eq("pc.hit-kuaidiyuan", parcel.parcelHit("快递员连电话都不打"), true);
    eq("pc.hit-qujianma", parcel.parcelHit("取件码又得跑一趟"), true);
    eq("pc.hit-gui", parcel.parcelHit("快递柜满了，又扔驿站"), true);
    eq("pc.hit-budong", parcel.parcelHit("快递一直不动，急死"), true);
    eq("pc.hit-dajian", parcel.parcelHit("大件也让自取，扛上楼累死"), true);
    eq("pc.no-daosanjiao", parcel.parcelHit("快递送上门了，真快"), false); // 完成态
    eq("pc.no-dao", parcel.parcelHit("快递到了，下楼取了一下"), false); // 完成态
    eq("pc.no-third", parcel.parcelHit("她取快递去了，顺便遛弯"), false); // 聊别人
    eq("pc.no-empty", parcel.parcelHit(""), false);

    // parcelCount：窗口 3 条 12h + 失败/过期不算
    eq("pc.cnt-0", parcel.parcelCount([mk("今天挺顺的", now - H)], now), 0);
    eq("pc.cnt-1", parcel.parcelCount([mk("快递又被扔驿站了", now - H)], now), 1);
    eq("pc.cnt-2", parcel.parcelCount([mk("快递又被扔驿站了", now - 3 * H), mk("电话都不打直接放驿站", now - H)], now), 2);
    eq("pc.cnt-failed", parcel.parcelCount([mk("驿站取件烦死了", now - H, true)], now), 0);
    eq("pc.cnt-empty", parcel.parcelCount([], now), 0);

    // note：1 次=接这口气+陪损；≥2 次=憋屈倒完+实心关心
    const n1 = await checkTopicPrompt("parcel", parcel, [mk("快递又被扔驿站了，电话都不打", now - H)], now);
    ok("pc.note-1", n1.indexOf("【他快递被扔驿站】") >= 0 && n1.indexOf("接这口气") >= 0 && n1.indexOf("别讲道理") >= 0);
    const n2 = parcel.note([mk("快递又被扔驿站了", now - 3 * H), mk("大件也让自取", now - H)], now);
    ok("pc.note-2", n2.indexOf("憋屈倒完") >= 0 && n2.indexOf("别逞强") >= 0 && n2.indexOf("别催他") >= 0);
    eq("pc.note-0", parcel.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testErrand() {
    const errand = require("../miniprogram/utils/topics/errand");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // errandHit：白跑/材料被拒/窗口时间命中；完成态/聊别人排除
    eq("er.hit-baipao", errand.errandHit("又白跑一趟，气死"), true);
    eq("er.hit-kongtang", errand.errandHit("办个证跑空趟，白排队"), true);
    eq("er.hit-cailiao", errand.errandHit("材料没带全，被打回来了"), true);
    eq("er.hit-chuangkou", errand.errandHit("窗口只上午办，下午去了白去"), true);
    eq("er.hit-pai-daoban", errand.errandHit("排到我前面就下班了"), true);
    eq("er.hit-gaizhang", errand.errandHit("盖个章跑了三趟"), true);
    eq("er.hit-zhengming", errand.errandHit("这证明难开得很，来回折腾"), true);
    eq("er.hit-yuyue", errand.errandHit("预约根本约不上"), true);
    eq("er.no-done", errand.errandHit("居然办好了，一次就过"), false); // 完成态
    eq("er.no-shunli", errand.errandHit("今天办事挺顺利的"), false); // 完成态
    eq("er.no-third", errand.errandHit("他材料没带全白跑了，笑死"), false); // 聊别人
    eq("er.no-empty", errand.errandHit(""), false);

    // errandCount：窗口 3 条 12h + 失败/过期不算
    eq("er.cnt-0", errand.errandCount([mk("今天挺顺的", now - H)], now), 0);
    eq("er.cnt-1", errand.errandCount([mk("又白跑一趟", now - H)], now), 1);
    eq("er.cnt-2", errand.errandCount([mk("材料被打回来了", now - 3 * H), mk("白跑一趟", now - H)], now), 2);
    eq("er.cnt-failed", errand.errandCount([mk("白跑一趟烦死了", now - H, true)], now), 0);
    eq("er.cnt-empty", errand.errandCount([], now), 0);

    // note：1 次=接冤+陪损制度+卸自责；≥2 次=帮查材料+让他歇
    const n1 = await checkTopicPrompt("errand", errand, [mk("材料没带全又白跑一趟", now - H)], now);
    ok("er.note-1", n1.indexOf("【他办事跑空趟】") >= 0 && n1.indexOf("先接冤") >= 0 && n1.indexOf("别马后炮") >= 0);
    const n2 = errand.note([mk("又白跑一趟", now - 3 * H), mk("窗口只上午办", now - H)], now);
    ok("er.note-2", n2.indexOf("帮你查下要带什么") >= 0 && n2.indexOf("好好歇") >= 0 && n2.indexOf("别催他") >= 0);
    eq("er.note-0", errand.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testForget() {
    const forget = require("../miniprogram/utils/topics/forget");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // forgetHit：忘带命中；伞归 rain/解决态/聊别人排除
    eq("fg.hit-gongpai", forget.forgetHit("忘带工牌了，门口进不去"), true);
    eq("fg.hit-dianjiubao", forget.forgetHit("充电宝忘家里了"), true);
    eq("fg.hit-erji", forget.forgetHit("耳机没带，一路难受"), true);
    eq("fg.hit-shouji", forget.forgetHit("手机快没电了，借个充电宝"), true);
    eq("fg.hit-qianbao", forget.forgetHit("钱包忘在公司了，结不了账"), true);
    eq("fg.hit-yaoshi", forget.forgetHit("钥匙忘在桌上没拿"), true);
    eq("fg.hit-luo", forget.forgetHit("忘带了，尴尬"), true);
    eq("fg.hit-mmdai", forget.forgetHit("门禁卡没带，被前台拦下"), true);
    eq("fg.no-san", forget.forgetHit("雨伞忘带了"), false); // 伞归 rain
    eq("fg.no-done", forget.forgetHit("充电宝借到了，满血复活"), false); // 解决态
    eq("fg.no-third", forget.forgetHit("他忘带工牌被拦，笑死"), false); // 聊别人
    eq("fg.no-empty", forget.forgetHit(""), false);

    // forgetCount：窗口 3 条 12h + 失败/过期不算
    eq("fg.cnt-0", forget.forgetCount([mk("今天挺顺的", now - H)], now), 0);
    eq("fg.cnt-1", forget.forgetCount([mk("忘带工牌了", now - H)], now), 1);
    eq("fg.cnt-2", forget.forgetCount([mk("充电宝忘家里了", now - 3 * H), mk("耳机没带", now - H)], now), 2);
    eq("fg.cnt-failed", forget.forgetCount([mk("忘带东西烦死了", now - H, true)], now), 0);
    eq("fg.cnt-empty", forget.forgetCount([], now), 0);

    // note：1 次=接窘+实用动作+拆两难+卸自责；≥2 次=递终点
    const n1 = await checkTopicPrompt("forget", forget, [mk("忘带工牌了进不去门", now - H)], now);
    ok("fg.note-1", n1.indexOf("【他忘带东西】") >= 0 && n1.indexOf("实用动作") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = forget.note([mk("充电宝忘家里了", now - 3 * H), mk("耳机没带一路难受", now - H)], now);
    ok("fg.note-2", n2.indexOf("到家就踏实了") >= 0 && n2.indexOf("别帮他数") >= 0);
    eq("fg.note-0", forget.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testTeam() {
    const team = require("../miniprogram/utils/topics/team");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // teamHit：团建命中；正面/解脱态/聊别人排除
    eq("tm.hit-tuanjian", team.teamHit("又要团建了，烦死"), true);
    eq("tm.hit-poshan", team.teamHit("明天全公司爬山，周末没了"), true);
    eq("tm.hit-poobing", team.teamHit("破冰环节想死，互相按摩那种"), true);
    eq("tm.hit-suozhi", team.teamHit("被拉去素质拓展，累"), true);
    eq("tm.hit-beipo", team.teamHit("被迫参加集体聚餐，社恐想跑"), true);
    eq("tm.hit-youshi", team.teamHit("周日团建，又占我一天"), true);
    eq("tm.no-cancel", team.teamHit("团建取消了，爽"), false); // 解脱态
    eq("tm.no-fun", team.teamHit("团建挺好玩的，玩了剧本杀"), false); // 正面
    eq("tm.no-third", team.teamHit("他们团建去爬山，没叫我"), false); // 聊别人
    eq("tm.no-empty", team.teamHit(""), false);

    // teamCount：窗口 3 条 12h + 失败/过期不算
    eq("tm.cnt-0", team.teamCount([mk("今天摸鱼挺爽", now - H)], now), 0);
    eq("tm.cnt-1", team.teamCount([mk("又要团建了", now - H)], now), 1);
    eq("tm.cnt-2", team.teamCount([mk("明天全公司爬山", now - 3 * H), mk("破冰环节想死", now - H)], now), 2);
    eq("tm.cnt-failed", team.teamCount([mk("团建烦死了", now - H, true)], now), 0);
    eq("tm.cnt-empty", team.teamCount([], now), 0);

    // note：1 次=接身不由己+陪损+接社恐苦；≥2 次=递终点
    const n1 = await checkTopicPrompt("team", team, [mk("又要团建了，破冰想死", now - H)], now);
    ok("tm.note-1", n1.indexOf("【他团建】") >= 0 && n1.indexOf("身不由己") >= 0 && n1.indexOf("别劝参加") >= 0);
    const n2 = team.note([mk("明天全公司爬山", now - 3 * H), mk("素质拓展又来", now - H)], now);
    ok("tm.note-2", n2.indexOf("耗干了") >= 0 && n2.indexOf("留点好吃的") >= 0);
    eq("tm.note-0", team.note([mk("今天下班了", now - H)], now), "");
  });

  asyncTests.push(async function testDelay() {
    const delay = require("../miniprogram/utils/topics/delay");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // delayHit：延误命中；解决态/否定/聊别人排除
    eq("dl.hit-hangban", delay.delayHit("航班延误待定，人在候机楼干坐"), true);
    eq("dl.hit-huochep", delay.delayHit("火车又晚点一小时"), true);
    eq("dl.hit-gaiqian", delay.delayHit("改签还要加钱，气死"), true);
    eq("dl.hit-zhiliu", delay.delayHit("滞留机场四个钟头了"), true);
    eq("dl.hit-wuji", delay.delayHit("差点误机，赶不上开会了"), true);
    eq("dl.hit-qvgxiao", delay.delayHit("航班取消了，明早的"), true);
    eq("dl.hit-ganbushang", delay.delayHit("赶不上高铁了，票白买"), true);
    eq("dl.no-done", delay.delayHit("落地了，刚到家"), false); // 解决态
    eq("dl.no-neg", delay.delayHit("没延误，准点起飞"), false); // 否定陈述
    eq("dl.no-third", delay.delayHit("他航班延误晚点两小时，可怜"), false); // 聊别人
    eq("dl.no-empty", delay.delayHit(""), false);

    // delayCount：窗口 3 条 12h + 失败/过期不算
    eq("dl.cnt-0", delay.delayCount([mk("今天顺利到公司", now - H)], now), 0);
    eq("dl.cnt-1", delay.delayCount([mk("航班延误待定", now - H)], now), 1);
    eq("dl.cnt-2", delay.delayCount([mk("火车又晚点一小时", now - 3 * H), mk("滞留车站干等", now - H)], now), 2);
    eq("dl.cnt-failed", delay.delayCount([mk("延误气死了", now - H, true)], now), 0);
    eq("dl.cnt-empty", delay.delayCount([], now), 0);

    // note：1 次=接悬着+实用动作+陪骂；≥2 次=递终点
    const n1 = await checkTopicPrompt("delay", delay, [mk("航班延误待定，最磨人", now - H)], now);
    ok("dl.note-1", n1.indexOf("【他延误】") >= 0 && n1.indexOf("没有准信") >= 0 && n1.indexOf("别马后炮") >= 0);
    const n2 = delay.note([mk("火车晚点一小时", now - 3 * H), mk("滞留车站干等", now - H)], now);
    ok("dl.note-2", n2.indexOf("到家我就放心了") >= 0 && n2.indexOf("别帮他算") >= 0);
    eq("dl.note-0", delay.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testTooth() {
    const tooth = require("../miniprogram/utils/topics/tooth");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // toothHit：牙科命中；缓解/解决态/聊别人排除
    eq("tt.hit-yateng", tooth.toothHit("牙疼死了，半边脸都牵上了"), true);
    eq("tt.hit-zhichi", tooth.toothHit("智齿发炎，肿得说话都费劲"), true);
    eq("tt.hit-buyane", tooth.toothHit("又要去补牙了，怕"), true);
    eq("tt.hit-kangui", tooth.toothHit("看牙真贵，一次八百"), true);
    eq("tt.hit-baya", tooth.toothHit("明天去拔智齿，有点怂"), true);
    eq("tt.hit-genguane", tooth.toothHit("根管要跑三趟，烦"), true);
    eq("tt.no-relief", tooth.toothHit("牙不疼了，好多了"), false); // 缓解态
    eq("tt.no-done", tooth.toothHit("补完了，终于"), false); // 解决态
    eq("tt.no-third", tooth.toothHit("她牙疼得请假去看牙"), false); // 聊别人
    eq("tt.no-empty", tooth.toothHit(""), false);

    // toothCount：窗口 3 条 12h + 失败/过期不算
    eq("tt.cnt-0", tooth.toothCount([mk("今天吃得挺香", now - H)], now), 0);
    eq("tt.cnt-1", tooth.toothCount([mk("牙疼死了", now - H)], now), 1);
    eq("tt.cnt-2", tooth.toothCount([mk("智齿发炎了", now - 3 * H), mk("疼得半边脸肿", now - H)], now), 2);
    eq("tt.cnt-failed", tooth.toothCount([mk("牙疼到怀疑人生", now - H, true)], now), 0);
    eq("tt.cnt-empty", tooth.toothCount([], now), 0);

    // note：1 次=接疼+实用招+拆两难+接怕；≥2 次=递终点
    const n1 = await checkTopicPrompt("tooth", tooth, [mk("牙疼得睡不着", now - H)], now);
    ok("tt.note-1", n1.indexOf("【他牙疼】") >= 0 && n1.indexOf("凉水") >= 0 && n1.indexOf("别轻描淡写") >= 0);
    const n2 = tooth.note([mk("智齿发炎", now - 3 * H), mk("看牙贵得离谱", now - H)], now);
    ok("tt.note-2", n2.indexOf("炖点软乎的") >= 0 && n2.indexOf("别催第三遍") >= 0);
    eq("tt.note-0", tooth.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testBlister() {
    const blister = require("../miniprogram/utils/topics/blister");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // blisterHit：磨脚命中；缓解/解决态/聊别人排除
    eq("bl.hit-mojiao", blister.blisterHit("新鞋磨脚，磨得走不动路"), true);
    eq("bl.hit-hougen", blister.blisterHit("后跟磨破了，一步一疼"), true);
    eq("bl.hit-pao", blister.blisterHit("脚上磨出个泡"), true);
    eq("bl.hit-yaojiao", blister.blisterHit("这鞋咬脚，烦死了"), true);
    eq("bl.hit-xinxie", blister.blisterHit("新鞋顶脚，不跟脚"), true);
    eq("bl.hit-mochu", blister.blisterHit("脚磨出血了"), true);
    eq("bl.no-relief", blister.blisterHit("脚不磨了，好多了"), false); // 缓解态
    eq("bl.no-done", blister.blisterHit("创可贴贴好了"), false); // 解决态
    eq("bl.no-third", blister.blisterHit("她磨脚了，走路一瘸一拐"), false); // 聊别人
    eq("bl.no-empty", blister.blisterHit(""), false);

    // blisterCount：窗口 3 条 12h + 失败/过期不算
    eq("bl.cnt-0", blister.blisterCount([mk("今天路挺顺", now - H)], now), 0);
    eq("bl.cnt-1", blister.blisterCount([mk("新鞋磨脚", now - H)], now), 1);
    eq("bl.cnt-2", blister.blisterCount([mk("后跟磨破了", now - 3 * H), mk("磨出个泡", now - H)], now), 2);
    eq("bl.cnt-failed", blister.blisterCount([mk("磨脚磨到怀疑人生", now - H, true)], now), 0);
    eq("bl.cnt-empty", blister.blisterCount([], now), 0);

    // note：1 次=接疼+实用止血招+给盼头；≥2 次=递终点
    const n1 = await checkTopicPrompt("blister", blister, [mk("新鞋磨脚疼死了", now - H)], now);
    ok("bl.note-1", n1.indexOf("【他磨脚】") >= 0 && n1.indexOf("创可贴") >= 0 && n1.indexOf("别轻描淡写") >= 0);
    const n2 = blister.note([mk("后跟磨破了", now - 3 * H), mk("脚磨出个泡", now - H)], now);
    ok("bl.note-2", n2.indexOf("泡个脚") >= 0 && n2.indexOf("别追问") >= 0);
    eq("bl.note-0", blister.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testRhinitis() {
    const rhinitis = require("../miniprogram/utils/topics/rhinitis");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // rhinitisHit：鼻炎命中；缓解/解决态/聊别人排除
    eq("rh.hit-biyan", rhinitis.rhinitisHit("鼻炎犯了，喷嚏打个不停"), true);
    eq("rh.hit-bisai", rhinitis.rhinitisHit("鼻子不通气，睡也睡不好"), true);
    eq("rh.hit-penti", rhinitis.rhinitisHit("喷嚏停不下来，眼睛也痒"), true);
    eq("rh.hit-wenbudao", rhinitis.rhinitisHit("闻不到味，吃饭都不香了"), true);
    eq("rh.hit-liubiti", rhinitis.rhinitisHit("流鼻涕一天一包纸"), true);
    eq("rh.hit-bigan", rhinitis.rhinitisHit("鼻干得难受，半夜还堵醒"), true);
    eq("rh.no-relief", rhinitis.rhinitisHit("鼻子不塞了，好多了"), false); // 缓解态
    eq("rh.no-done", rhinitis.rhinitisHit("治好了，终于通气了"), false); // 解决态
    eq("rh.no-third", rhinitis.rhinitisHit("她鼻炎犯了，一直在打喷嚏"), false); // 聊别人
    eq("rh.no-empty", rhinitis.rhinitisHit(""), false);

    // rhinitisCount：窗口 3 条 12h + 失败/过期不算
    eq("rh.cnt-0", rhinitis.rhinitisCount([mk("今天天气不错", now - H)], now), 0);
    eq("rh.cnt-1", rhinitis.rhinitisCount([mk("鼻炎犯了", now - H)], now), 1);
    eq("rh.cnt-2", rhinitis.rhinitisCount([mk("鼻子不通气", now - 3 * H), mk("喷嚏打个不停", now - H)], now), 2);
    eq("rh.cnt-failed", rhinitis.rhinitisCount([mk("鼻炎熬到怀疑人生", now - H, true)], now), 0);
    eq("rh.cnt-empty", rhinitis.rhinitisCount([], now), 0);

    // note：1 次=接慢性苦+实用过渡招+同病相怜；≥2 次=递终点
    const n1 = await checkTopicPrompt("rhinitis", rhinitis, [mk("鼻炎犯了难受死了", now - H)], now);
    ok("rh.note-1", n1.indexOf("【他鼻炎】") >= 0 && n1.indexOf("盐水洗鼻") >= 0 && n1.indexOf("别当感冒治") >= 0);
    const n2 = rhinitis.note([mk("鼻子不通气", now - 3 * H), mk("喷嚏打个不停", now - H)], now);
    ok("rh.note-2", n2.indexOf("闻着香的") >= 0 && n2.indexOf("别帮他数") >= 0);
    eq("rh.note-0", rhinitis.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testMosquito() {
    const mosquito = require("../miniprogram/utils/topics/mosquito");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // mosquitoHit：蚊虫命中；缓解/解决态/聊别人/动物咬伤排除
    eq("mq.hit-wenzi", mosquito.mosquitoHit("蚊子好多，嗡嗡吵死"), true);
    eq("mq.hit-bao", mosquito.mosquitoHit("腿上全是蚊子包"), true);
    eq("mq.hit-yaoxing", mosquito.mosquitoHit("半夜被咬醒，越挠越痒"), true);
    eq("mq.hit-hualushui", mosquito.mosquitoHit("花露水根本不管用"), true);
    eq("mq.hit-zhuanyao", mosquito.mosquitoHit("屋里就咬我一个"), true); // 专咬我的冤
    eq("mq.hit-dianwenxiang", mosquito.mosquitoHit("蚊香点上了还是被咬"), true);
    eq("mq.no-relief", mosquito.mosquitoHit("包消了，不痒了"), false); // 缓解态
    eq("mq.no-dasile", mosquito.mosquitoHit("蚊子打死了，清净了"), false); // 解决态
    eq("mq.no-gou", mosquito.mosquitoHit("被狗咬了怎么办"), false); // 动物咬伤
    eq("mq.no-mao", mosquito.mosquitoHit("被猫抓咬了"), false); // 动物咬伤
    eq("mq.no-third", mosquito.mosquitoHit("她被咬了好几个包"), false); // 聊别人
    eq("mq.no-empty", mosquito.mosquitoHit(""), false);

    // mosquitoCount：窗口 3 条 12h + 失败/过期不算
    eq("mq.cnt-0", mosquito.mosquitoCount([mk("今天挺安静", now - H)], now), 0);
    eq("mq.cnt-1", mosquito.mosquitoCount([mk("蚊子好多", now - H)], now), 1);
    eq("mq.cnt-2", mosquito.mosquitoCount([mk("腿上全是蚊子包", now - 3 * H), mk("半夜被咬醒", now - H)], now), 2);
    eq("mq.cnt-failed", mosquito.mosquitoCount([mk("被咬到怀疑人生", now - H, true)], now), 0);
    eq("mq.cnt-empty", mosquito.mosquitoCount([], now), 0);

    // note：1 次=接痒+实用止痒招+接冤；≥2 次=递终点
    const n1 = await checkTopicPrompt("mosquito", mosquito, [mk("蚊子咬得睡不着", now - H)], now);
    ok("mq.note-1", n1.indexOf("【他被咬】") >= 0 && n1.indexOf("炉甘石") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = mosquito.note([mk("腿上全是蚊子包", now - 3 * H), mk("半夜被咬醒", now - H)], now);
    ok("mq.note-2", n2.indexOf("留没留印子") >= 0 && n2.indexOf("别帮他数") >= 0);
    eq("mq.note-0", mosquito.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testRoach() {
    const roach = require("../miniprogram/utils/topics/roach");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // roachHit：虫鼠命中；解决态/宠物语境/聊别人排除
    eq("rc.hit-zhanglang", roach.roachHit("屋里进蟑螂了"), true);
    eq("rc.hit-xiaoqiang", roach.roachHit("小强又在厨房冒出来了"), true);
    eq("rc.hit-caisi", roach.roachHit("踩死一只还有小的"), true);
    eq("rc.hit-laoshu", roach.roachHit("老鼠半夜窜过去了"), true);
    eq("rc.hit-chongpa", roach.roachHit("虫子爬到床上了"), true);
    eq("rc.hit-shachongji", roach.roachHit("杀虫剂喷了它还在"), true);
    eq("rc.no-relief", roach.roachHit("蟑螂灭光了，清净了"), false); // 解决态
    eq("rc.no-cangshu", roach.roachHit("我的仓鼠跑了"), false); // 宠物语境
    eq("rc.no-third", roach.roachHit("她家里有蟑螂"), false); // 聊别人
    eq("rc.no-empty", roach.roachHit(""), false);

    // roachCount：窗口 3 条 12h + 失败/过期不算
    eq("rc.cnt-0", roach.roachCount([mk("今天家里挺安静", now - H)], now), 0);
    eq("rc.cnt-1", roach.roachCount([mk("屋里进蟑螂了", now - H)], now), 1);
    eq("rc.cnt-2", roach.roachCount([mk("蟑螂爬过厨房", now - 3 * H), mk("踩死一只还有小的", now - H)], now), 2);
    eq("rc.cnt-failed", roach.roachCount([mk("蟑螂把我吓到怀疑人生", now - H, true)], now), 0);
    eq("rc.cnt-empty", roach.roachCount([], now), 0);

    // note：1 次=接怕+实用招+洗冤；≥2 次=递终点
    const n1 = await checkTopicPrompt("roach", roach, [mk("屋里进蟑螂了，吓得我头皮发麻", now - H)], now);
    ok("rc.note-1", n1.indexOf("【他家进虫鼠】") >= 0 && n1.indexOf("蟑螂屋") >= 0 && n1.indexOf("别嫌弃") >= 0);
    const n2 = roach.note([mk("踩死一只还有小的", now - 3 * H), mk("杀虫剂喷了它还在", now - H)], now);
    ok("rc.note-2", n2.indexOf("封个下水道口") >= 0 && n2.indexOf("别渲染") >= 0);
    eq("rc.note-0", roach.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testPhone() {
    const phone = require("../miniprogram/utils/topics/phone");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // phoneHit：设备伤命中；解决态/俗语/聊别人排除
    eq("ph.hit-suiping", phone.phoneHit("手机摔了屏碎了"), true);
    eq("ph.hit-pingmu", phone.phoneHit("屏幕裂了个口子"), true);
    eq("ph.hit-jinshui", phone.phoneHit("手机进水了，开不了机"), true);
    eq("ph.hit-heiping", phone.phoneHit("电脑黑屏了，里面的文档还在跑"), true); // 设备死接法通用
    eq("ph.hit-shuiping", phone.phoneHit("昨天刚贴的膜，屏幕碎了"), true); // 屏+碎态
    eq("ph.no-meiandian", phone.phoneHit("手机没电了"), false); // 没电归 forget 语境
    eq("ph.no-suyu", phone.phoneHit("你是不是脑子进水"), false); // 俗语
    eq("ph.no-relief", phone.phoneHit("手机修好了，不耽误用"), false); // 解决态
    eq("ph.no-third", phone.phoneHit("他的手机屏碎了"), false); // 聊别人
    eq("ph.no-empty", phone.phoneHit(""), false);

    // phoneCount：窗口 3 条 12h + 失败/过期不算
    eq("ph.cnt-0", phone.phoneCount([mk("今天手机挺正常", now - H)], now), 0);
    eq("ph.cnt-1", phone.phoneCount([mk("手机摔了", now - H)], now), 1);
    eq("ph.cnt-2", phone.phoneCount([mk("屏碎了一个角", now - 3 * H), mk("碎屏险查了下没买", now - H)], now), 2);
    eq("ph.cnt-failed", phone.phoneCount([mk("手机摔到怀疑人生", now - H, true)], now), 0);
    eq("ph.cnt-empty", phone.phoneCount([], now), 0);

    // note：1 次=接那一秒+实用招+接钱包之痛；≥2 次=递终点
    const n1 = await checkTopicPrompt("phone", phone, [mk("手机摔了，屏全碎了，心都凉了", now - H)], now);
    ok("ph.note-1", n1.indexOf("【他手机伤】") >= 0 && n1.indexOf("碎屏险") >= 0 && n1.indexOf("别马后炮") >= 0);
    const n2 = phone.note([mk("屏碎了一个角", now - 3 * H), mk("碎屏险查了下没买", now - H)], now);
    ok("ph.note-2", n2.indexOf("新膜压压惊") >= 0 && n2.indexOf("别催他") >= 0);
    eq("ph.note-0", phone.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testHairloss() {
    const hairloss = require("../miniprogram/utils/topics/hairloss");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // hairlossHit：脱发命中；缓解态/聊别人/剪头发排除
    eq("hl.hit-diaofa", hairloss.hairlossHit("洗头掉一大把头发"), true);
    eq("hl.hit-fajixian", hairloss.hairlossHit("发际线后移了"), true);
    eq("hl.hit-tu", hairloss.hairlossHit("我要秃了"), true);
    eq("hl.hit-tuding", hairloss.hairlossHit("斑秃突然秃了一块"), true);
    eq("hl.hit-toufadiaole", hairloss.hairlossHit("头发越掉越少，下水口一团"), true);
    eq("ph.no-relief-x", hairloss.hairlossHit("最近没那么掉了"), false); // 缓解态
    eq("hl.no-changhui", hairloss.hairlossHit("头发长回来了"), false); // 缓解态
    eq("hl.no-third", hairloss.hairlossHit("他脱发好严重"), false); // 聊别人
    eq("hl.no-haircut", hairloss.hairlossHit("剪头发去了"), false); // haircut 域
    eq("hl.no-empty", hairloss.hairlossHit(""), false);

    // hairlossCount：窗口 3 条 12h + 失败/过期不算
    eq("hl.cnt-0", hairloss.hairlossCount([mk("今天状态不错", now - H)], now), 0);
    eq("hl.cnt-1", hairloss.hairlossCount([mk("发际线后移了", now - H)], now), 1);
    eq("hl.cnt-2", hairloss.hairlossCount([mk("洗头掉了一大把头发", now - 3 * H), mk("我要秃了", now - H)], now), 2);
    eq("hl.cnt-failed", hairloss.hairlossCount([mk("掉头发掉到怀疑人生", now - H, true)], now), 0);
    eq("hl.cnt-empty", hairloss.hairlossCount([], now), 0);


    // note：1 次=接慌+实用护法+接自嘲；≥2 次=递终点
    const n1 = await checkTopicPrompt("hairloss", hairloss, [mk("洗头掉一大把头发，吓死我了", now - H)], now);
    ok("hl.note-1", n1.indexOf("【他掉头发】") >= 0 && n1.indexOf("偏方") >= 0 && n1.indexOf("别帮他数") >= 0);
    const n2 = hairloss.note([mk("发际线后移了", now - 3 * H), mk("我要秃了", now - H)], now);
    ok("hl.note-2", n2.indexOf("陪你高兴一下") >= 0 && n2.indexOf("别帮他数") >= 0);
    eq("hl.note-0", hairloss.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testInjury() {
    const injury = require("../miniprogram/utils/topics/injury");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // injuryHit：皮外伤命中；缓解态/摔的是东西/聊别人排除
    eq("inj.hit-waijiao", injury.injuryHit("崴脚了，走路一瘸一拐"), true);
    eq("inj.hit-shuaijiao", injury.injuryHit("刚才下楼梯摔了一跤"), true);
    eq("inj.hit-geDao", injury.injuryHit("切菜割到手了"), true);
    eq("inj.hit-capo", injury.injuryHit("膝盖擦破皮了"), true);
    eq("inj.hit-yuqing", injury.injuryHit("小腿淤青了一大块"), true);
    eq("inj.hit-kedao", injury.injuryHit("磕到桌角了，起了个包"), true); // 家具磕碰同苦
    eq("inj.hit-chuangketie", injury.injuryHit("买了创可贴先贴上"), true); // 处理伤口语境
    eq("inj.hit-dianfu", injury.injuryHit("用碘伏消了消毒"), true);
    eq("inj.no-relief", injury.injuryHit("不疼了，结痂了"), false); // 缓解态
    eq("inj.no-shouji", injury.injuryHit("手机摔了，屏幕碎了"), false); // phone 域
    eq("inj.no-third", injury.injuryHit("他崴脚了让我陪他去拍片子"), false); // 聊别人
    eq("inj.no-empty", injury.injuryHit(""), false);

    // injuryCount：窗口 3 条 12h + 失败/过期不算
    eq("inj.cnt-0", injury.injuryCount([mk("今天走位风骚", now - H)], now), 0);
    eq("inj.cnt-1", injury.injuryCount([mk("崴脚了", now - H)], now), 1);
    eq("inj.cnt-2", injury.injuryCount([mk("下楼梯摔了一跤", now - 3 * H), mk("膝盖擦破皮了", now - H)], now), 2);
    eq("inj.cnt-failed", injury.injuryCount([mk("摔得惨不忍睹", now - H, true)], now), 0);
    eq("inj.cnt-empty", injury.injuryCount([], now), 0);

    // note：1 次=接那一疼+问伤情+实用处理+接逞强；≥2 次=递终点
    const n1 = await checkTopicPrompt("injury", injury, [mk("崴脚了，疼得不敢踩地", now - H)], now);
    ok("inj.note-1", n1.indexOf("【他摔伤】") >= 0 && n1.indexOf("冰敷") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = injury.note([mk("摔了一跤", now - 3 * H), mk("切菜划破了手", now - H)], now);
    ok("inj.note-2", n2.indexOf("掉痂") >= 0 && n2.indexOf("别替他喊疼") >= 0);
    eq("inj.note-0", injury.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testEye() {
    const eye = require("../miniprogram/utils/topics/eye");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // eyeHit：屏幕眼命中；嫉妒眼红/过敏眼痒/聊别人排除
    eq("eye.hit-gan", eye.eyeHit("盯了一天屏幕眼睛好干"), true);
    eq("eye.hit-suan", eye.eyeHit("眼睛酸得睁不开了"), true);
    eq("eye.hit-yaoshui", eye.eyeHit("滴了眼药水才舒服点"), true);
    eq("eye.hit-jinshi", eye.eyeHit("感觉近视又加深了"), true);
    eq("eye.hit-shili", eye.eyeHit("体检视力下降了"), true);
    eq("eye.hit-hong", eye.eyeHit("眼睛红的，揉多了"), true); // 带睛的红收
    eq("eye.no-yanhong", eye.eyeHit("我都看眼红了"), false); // 嫉妒义不带睛
    eq("eye.no-yang", eye.eyeHit("眼睛痒，一直揉"), false); // 过敏语境归 rhinitis
    eq("eye.no-relief", eye.eyeHit("眼睛不干了，清爽多了"), false); // 缓解态
    eq("eye.no-third", eye.eyeHit("她近视又涨了"), false); // 聊别人
    eq("eye.no-empty", eye.eyeHit(""), false);

    // eyeCount：窗口 3 条 12h + 失败/过期不算
    eq("eye.cnt-0", eye.eyeCount([mk("今天屏幕休了", now - H)], now), 0);
    eq("eye.cnt-1", eye.eyeCount([mk("眼睛好干", now - H)], now), 1);
    eq("eye.cnt-2", eye.eyeCount([mk("眼睛酸了一天", now - 3 * H), mk("近视又加深了", now - H)], now), 2);
    eq("eye.cnt-failed", eye.eyeCount([mk("眼睛干到怀疑人生", now - H, true)], now), 0);
    eq("eye.cnt-empty", eye.eyeCount([], now), 0);

    // note：1 次=接酸涩+实用护眼招+接视力焦虑；≥2 次=递终点
    const n1 = await checkTopicPrompt("eye", eye, [mk("盯屏幕盯得眼睛疼", now - H)], now);
    ok("eye.note-1", n1.indexOf("【他眼酸】") >= 0 && n1.indexOf("20-20-20") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = eye.note([mk("眼睛酸了一天", now - 3 * H), mk("近视又加深了", now - H)], now);
    ok("eye.note-2", n2.indexOf("清爽点了") >= 0 && n2.indexOf("别把 20-20-20 讲成课堂") >= 0);
    eq("eye.note-0", eye.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testBurn() {
    const burn = require("../miniprogram/utils/topics/burn");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // burnHit：热力伤命中；美发烫/比喻/缓解态/聊别人排除
    eq("brn.hit-kaishui", burn.burnHit("被开水烫了，火辣辣的"), true);
    eq("brn.hit-you", burn.burnHit("切菜油崩到手上烫了一下"), true);
    eq("brn.hit-shou", burn.burnHit("烫到手了，赶紧冲了水"), true);
    eq("brn.hit-pao", burn.burnHit("烫出个泡，不敢碰"), true);
    eq("brn.hit-shuipao", burn.burnHit("水泡破了疼得很"), true);
    eq("brn.hit-shetou", burn.burnHit("喝热水被烫到舌头了"), true);
    eq("brn.no-relief", burn.burnHit("已经不疼了，退红了"), false); // 缓解态
    eq("brn.no-toufa", burn.burnHit("去烫头发了，新发型"), false); // 美发归 haircut
    eq("brn.no-toufaHuai", burn.burnHit("上次烫坏了一个月才长回来"), false); // 美发烫坏
    eq("brn.no-biyu", burn.burnHit("这个项目烫手山芋，没人接"), false); // 比喻
    eq("brn.no-jiu", burn.burnHit("开了一瓶起泡酒庆祝"), false); // 酒
    eq("brn.no-third", burn.burnHit("她烫伤了让我查处理方法"), false); // 聊别人
    eq("brn.no-empty", burn.burnHit(""), false);

    // burnCount：窗口 3 条 12h + 失败/过期不算
    eq("brn.cnt-0", burn.burnCount([mk("今天火锅不过分", now - H)], now), 0);
    eq("brn.cnt-1", burn.burnCount([mk("被烫到了", now - H)], now), 1);
    eq("brn.cnt-2", burn.burnCount([mk("油溅到手了", now - 3 * H), mk("烫出个泡", now - H)], now), 2);
    eq("brn.cnt-failed", burn.burnCount([mk("烫得惨不忍睹", now - H, true)], now), 0);
    eq("brn.cnt-empty", burn.burnCount([], now), 0);

    // note：1 次=接那一烫+冷静指挥+接逞强；≥2 次=递终点
    const n1 = await checkTopicPrompt("burn", burn, [mk("被开水烫了手背", now - H)], now);
    ok("brn.note-1", n1.indexOf("【他烫伤】") >= 0 && n1.indexOf("凉水冲 15 分钟") >= 0 && n1.indexOf("别追责") >= 0);
    const n2 = burn.note([mk("油溅到手了", now - 3 * H), mk("烫出个泡", now - H)], now);
    ok("brn.note-2", n2.indexOf("退红结痂") >= 0 && n2.indexOf("冲水别偷懒") >= 0);
    eq("brn.note-0", burn.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testPimple() {
    const pimple = require("../miniprogram/utils/topics/pimple");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // pimpleHit：爆痘命中；缓解态/水痘/挤地铁/聊别人排除
    eq("pmp.hit-changdou", pimple.pimpleHit("下巴长痘了，又疼又红"), true);
    eq("pmp.hit-baodou", pimple.pimpleHit("最近爆痘爆得离谱"), true);
    eq("pmp.hit-ji", pimple.pimpleHit("忍不住挤了颗痘，后悔死了"), true);
    eq("pmp.hit-yin", pimple.pimpleHit("痘印好难消，还有痘坑"), true);
    eq("pmp.hit-mao", pimple.pimpleHit("熬夜第二天冒痘"), true);
    eq("pmp.hit-qu", pimple.pimpleHit("买了祛痘的产品试试"), true);
    eq("pmp.hit-men", pimple.pimpleHit("戴口罩闷痘了"), true);
    eq("pmp.hit-bikou", pimple.pimpleHit("有几颗闭口粉刺"), true);
    eq("pmp.no-relief", pimple.pimpleHit("痘痘消了，平了"), false); // 缓解态
    eq("pmp.no-shuidou", pimple.pimpleHit("小时候长过水痘"), false); // 病归 sick
    eq("pmp.no-jiditie", pimple.pimpleHit("早上挤地铁累死"), false); // 挤地铁语义杂
    eq("pmp.no-third", pimple.pimpleHit("她脸上长痘了"), false); // 聊别人
    eq("pmp.no-empty", pimple.pimpleHit(""), false);

    // pimpleCount：窗口 3 条 12h + 失败/过期不算
    eq("pmp.cnt-0", pimple.pimpleCount([mk("今天皮肤安分", now - H)], now), 0);
    eq("pmp.cnt-1", pimple.pimpleCount([mk("长痘了", now - H)], now), 1);
    eq("pmp.cnt-2", pimple.pimpleCount([mk("爆痘了", now - 3 * H), mk("痘印难消", now - H)], now), 2);
    eq("pmp.cnt-failed", pimple.pimpleCount([mk("痘烂到没眼看", now - H, true)], now), 0);
    eq("pmp.cnt-empty", pimple.pimpleCount([], now), 0);

    // note：1 次=接冤+实用战痘+接挤痘循环；≥2 次=递终点
    const n1 = await checkTopicPrompt("pimple", pimple, [mk("下巴爆痘了，照镜子都烦", now - H)], now);
    ok("pmp.note-1", n1.indexOf("【他爆痘】") >= 0 && n1.indexOf("痘痘贴") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = pimple.note([mk("又冒痘了", now - 3 * H), mk("痘印难消", now - H)], now);
    ok("pmp.note-2", n2.indexOf("痘平了那天") >= 0 && n2.indexOf("别再讲挤痘的道理") >= 0);
    eq("pmp.note-0", pimple.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testMotion() {
    const motionsick = require("../miniprogram/utils/topics/motionsick");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // motionHit：晕车命中；缓解态/聊别人/事故/单字排除
    eq("ms.hit-yunche", motionsick.motionHit("坐大巴晕车想吐"), true);
    eq("ms.hit-yao", motionsick.motionHit("晕车药吃了没用"), true);
    eq("ms.hit-changtu", motionsick.motionHit("长途大巴坐了八个小时熬死"), true);
    eq("ms.hit-panshan", motionsick.motionHit("盘山路坐车难受"), true);
    eq("ms.hit-pa", motionsick.motionHit("等会儿要坐三小时高铁，怕晕"), true);
    eq("ms.hit-chuan", motionsick.motionHit("晕船"), true);
    eq("ms.no-relief", motionsick.motionHit("下车就好多了"), false); // 缓解态
    eq("ms.no-relief2", motionsick.motionHit("今天好多了"), false); // 缓解态
    eq("ms.no-third", motionsick.motionHit("我哥晕车"), false); // 聊别人
    eq("ms.no-third2", motionsick.motionHit("爸妈晕车体质"), false); // 聊别人
    eq("ms.no-chehuo", motionsick.motionHit("出车祸了"), false); // 事故语境
    eq("ms.no-touyun", motionsick.motionHit("头晕"), false); // sick 域
    eq("ms.no-maiche", motionsick.motionHit("买车了"), false); // 车语义杂
    eq("ms.no-tu", motionsick.motionHit("吐了"), false); // 醉酒/食物域
    eq("ms.no-empty", motionsick.motionHit(""), false);

    // motionCount：窗口 3 条 12h + 失败/过期不算
    eq("ms.cnt-0", motionsick.motionCount([mk("今天挺顺", now - H)], now), 0);
    eq("ms.cnt-1", motionsick.motionCount([mk("晕车想吐", now - H)], now), 1);
    eq("ms.cnt-2", motionsick.motionCount([mk("又晕车了", now - 3 * H), mk("晕车药没用", now - H)], now), 2);
    eq("ms.cnt-failed", motionsick.motionCount([mk("晕车晕到没脾气", now - H, true)], now), 0);
    eq("ms.cnt-empty", motionsick.motionCount([], now), 0);

    // note：1 次=接生理没辙+实用防晕招+接预期焦虑；≥2 次=递终点
    const n1 = await checkTopicPrompt("motionsick", motionsick, [mk("坐大巴晕车想吐", now - H)], now);
    ok("ms.note-1", n1.indexOf("【他晕车】") >= 0 && n1.indexOf("提前半小时") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = motionsick.note([mk("又晕车了", now - 3 * H), mk("晕车药没用", now - H)], now);
    ok("ms.note-2", n2.indexOf("【他晕透】") >= 0 && n2.indexOf("缓过来再吃饭") >= 0);
    eq("ms.note-0", motionsick.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testMouth() {
    const mouthsore = require("../miniprogram/utils/topics/mouthsore");
    const H = 3600 * 1000;
    const now = 1700000000000;
    const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

    // mouthHit：口疮命中；缓解态/内科溃疡/聊别人/单字排除
    eq("mo.hit-kouqiang", mouthsore.mouthHit("口腔溃疡了，吃饭都疼"), true);
    eq("mo.hit-kouchuang", mouthsore.mouthHit("长口疮了"), true);
    eq("mo.hit-zuipo", mouthsore.mouthHit("嘴破了好疼"), true);
    eq("mo.hit-lanzui", mouthsore.mouthHit("烂嘴了"), true);
    eq("mo.hit-chang", mouthsore.mouthHit("嘴里长了溃疡"), true);
    eq("mo.hit-jiangjiao", mouthsore.mouthHit("嘴角裂了"), true);
    eq("mo.hit-shetou", mouthsore.mouthHit("舌头起泡了"), true);
    eq("mo.hit-fan", mouthsore.mouthHit("溃疡又犯了"), true);
    eq("mo.no-relief", mouthsore.mouthHit("好多了不疼了"), false); // 缓解态
    eq("mo.no-relief2", mouthsore.mouthHit("溃疡长好了"), false); // 缓解态
    eq("mo.no-wei", mouthsore.mouthHit("胃溃疡"), false); // 内科归 sick
    eq("mo.no-third", mouthsore.mouthHit("她口腔溃疡了"), false); // 聊别人
    eq("mo.no-qin", mouthsore.mouthHit("亲嘴"), false); // 嘴单字语义杂
    eq("mo.no-paocha", mouthsore.mouthHit("泡茶"), false); // 泡单字语义杂
    eq("mo.no-empty", mouthsore.mouthHit(""), false);

    // mouthCount：窗口 3 条 12h + 失败/过期不算
    eq("mo.cnt-0", mouthsore.mouthCount([mk("今天挺顺", now - H)], now), 0);
    eq("mo.cnt-1", mouthsore.mouthCount([mk("口腔溃疡了", now - H)], now), 1);
    eq("mo.cnt-2", mouthsore.mouthCount([mk("溃疡疼得难受", now - 3 * H), mk("嘴里长了溃疡", now - H)], now), 2);
    eq("mo.cnt-failed", mouthsore.mouthCount([mk("溃疡疼到没脾气", now - H, true)], now), 0);
    eq("mo.cnt-empty", mouthsore.mouthCount([], now), 0);

    // note：1 次=接吃饭酷刑+实用战疮招+接忍不住去碰；≥2 次=递终点
    const n1 = await checkTopicPrompt("mouthsore", mouthsore, [mk("口腔溃疡了吃饭都疼", now - H)], now);
    ok("mo.note-1", n1.indexOf("【他嘴破】") >= 0 && n1.indexOf("西瓜霜") >= 0 && n1.indexOf("别土方") >= 0);
    const n2 = mouthsore.note([mk("溃疡疼得难受", now - 3 * H), mk("嘴里长了溃疡", now - H)], now);
    ok("mo.note-2", n2.indexOf("【他溃疡】") >= 0 && n2.indexOf("吃顿辣的") >= 0);
    eq("mo.note-0", mouthsore.note([mk("今天到家了", now - H)], now), "");
  });

  asyncTests.push(async function testCold() {
    const coldhands = require("../miniprogram/utils/topics/coldhands");
    const now = Date.now();
    const H = 3600 * 1000;
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });

    // 词表：裸收+态收
    eq("cd.hit-1", coldhands.coldHit("手脚冰凉，捂半天都焐不热"), true);
    eq("cd.hit-2", coldhands.coldHit("手凉透了，敲键盘都疼"), true);
    eq("cd.hit-3", coldhands.coldHit("冻疮又痒了，一到暖和地方钻心的痒"), true);
    eq("cd.hit-4", coldhands.coldHit("脚冻僵了，握笔都握不住"), true);
    eq("cd.hit-5", coldhands.coldHit("脚半天暖不热"), true);
    eq("cd.hit-6", coldhands.coldHit("暖水袋贴着睡一晚上，脚还是冰的"), true);
    // NOT_RE：天气态天然不撞 / 缓解态 / 聊别人
    eq("cd.no-1", coldhands.coldHit("今天天气好冷"), false);
    eq("cd.no-2", coldhands.coldHit("冻死了外面"), false);
    eq("cd.no-3", coldhands.coldHit("这杯奶茶凉了"), false);
    eq("cd.no-4", coldhands.coldHit("心凉了"), false);
    eq("cd.no-5", coldhands.coldHit("手回暖了，不凉了"), false);
    eq("cd.no-6", coldhands.coldHit("她手脚冰凉"), false);
    eq("cd.no-7", coldhands.coldHit("我妈冻疮犯了"), false);
    // 过去时不排除（余威信号）
    eq("cd.past", coldhands.coldHit("去年脚冻疮痒了一冬天"), true);
    // 窗口
    const h = [mk("手脚冰凉，捂半天都焐不热", now - 3 * H), mk("脚还是凉的", now - H)];
    eq("cd.count-2", coldhands.coldCount(h, now), 2);
    eq("cd.count-0", coldhands.coldCount([mk("今天到家了", now - H)], now), 0);
    // note 分级
    const n1 = await checkTopicPrompt("coldhands", coldhands, [mk("手脚冰凉，捂半天都焐不热", now)], now);
    ok("cd.note-1", n1.indexOf("【他冻手】") >= 0 && n1.indexOf("泡脚") >= 0 && n1.indexOf("多喝热水") >= 0);
    const n2 = coldhands.note([mk("脚凉的睡不热", now - 3 * H), mk("手也是冰的", now - H)], now);
    ok("cd.note-2", n2.indexOf("【他冻透】") >= 0 && n2.indexOf("冻疮有没有少长点") >= 0);
    eq("cd.note-0", coldhands.note([mk("今天到家了", now - H)], now), "");
  });


  asyncTests.push(async function testAlarm() {
    const alarm = require("../miniprogram/utils/topics/alarm");
    const now = Date.now();
    const H = 3600 * 1000;
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });

    // 词表：裸收+态收
    eq("al.hit-1", alarm.alarmHit("闹钟响了七个，我还是起不来"), true);
    eq("al.hit-2", alarm.alarmHit("再睡五分钟，就五分钟"), true);
    eq("al.hit-3", alarm.alarmHit("被窝封印了我"), true);
    eq("al.hit-4", alarm.alarmHit("起床气大到想骂人"), true);
    eq("al.hit-5", alarm.alarmHit("闹钟放最远角，下床关就醒了"), true);
    eq("al.hit-6", alarm.alarmHit("要迟到了，脸都没洗"), true);
    eq("al.hit-7", alarm.alarmHit("赖床刷了半小时手机"), true);
    // NOT_RE：缓解态 / 延误语境 / 聊别人
    eq("al.no-1", alarm.alarmHit("我起来了，出门了"), false);
    eq("al.no-2", alarm.alarmHit("外卖要迟到了"), false);
    eq("al.no-3", alarm.alarmHit("他赖床到中午"), false);
    eq("al.no-4", alarm.alarmHit("今晚想早点睡"), false);
    eq("al.no-5", alarm.alarmHit("我哥闹钟响半天不听"), false);
    eq("al.no-6", alarm.alarmHit("航班延误两小时"), false);
    // 过去时不排除（余威信号）
    eq("al.past", alarm.alarmHit("昨天赖床迟到了十分钟"), true);
    // 窗口
    const h = [mk("闹钟响了七个", now - 3 * H), mk("还是起不来", now - H)];
    eq("al.count-2", alarm.alarmCount(h, now), 2);
    eq("al.count-0", alarm.alarmCount([mk("今天到家了", now - H)], now), 0);
    // note 分级
    const n1 = await checkTopicPrompt("alarm", alarm, [mk("被窝封印了我", now)], now);
    ok("al.note-1", n1.indexOf("【他赖床】") >= 0 && n1.indexOf("假闹钟") >= 0 && n1.indexOf("别说教") >= 0);
    const n2 = alarm.note([mk("赖床起不来", now - 3 * H), mk("再睡五分钟", now - H)], now);
    ok("al.note-2", n2.indexOf("【他赖透】") >= 0 && n2.indexOf("用了几个闹钟") >= 0);
    eq("al.note-0", alarm.note([mk("今天到家了", now - H)], now), "");
  });



  // ---- 22b. heater.js：她接他屋里冷取暖之苦（v1.108.0）----
  asyncTests.push(async function testHeater() {
      const heater = require("../miniprogram/utils/topics/heater");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("ht.hit-1", heater.heatHit("暖气烧了三天还是不热"), true);
    eq("ht.hit-2", heater.heatHit("屋里冷得像冰窖"), true);
    eq("ht.hit-3", heater.heatHit("空调开了半天不制热"), true);
    eq("ht.hit-4", heater.heatHit("排气阀放了一晚上水咕咕响"), true);
    eq("ht.hit-5", heater.heatHit("小太阳开着电表转飞起"), true);
    eq("ht.hit-6", heater.heatHit("供热费交了活没干"), true);
    eq("ht.hit-7", heater.heatHit("屋里好冷不想出门"), true);
    eq("ht.hit-8", heater.heatHit("湿冷魔法攻击受不了"), true);
    // 反例：报喜缓解 / 聊别人 / 天气单字 / 语义杂
    eq("ht.no-1", heater.heatHit("暖气来了屋里终于暖和了"), false);
    eq("ht.no-2", heater.heatHit("她家暖气不热"), false);
    eq("ht.no-3", heater.heatHit("今天降温好冷"), false);
    eq("ht.no-4", heater.heatHit("出去吃火锅暖暖"), false);
    eq("ht.no-5", heater.heatHit("装个空调要多少钱"), false);
    // 过去时不排除（余威信号）
    eq("ht.past", heater.heatHit("上周暖气坏了冻了三天"), true);
    // 窗口
    const hh = [mk("暖气还是不热", now - 5 * 60000), mk("屋里冷死了", now - 60000)];
    eq("ht.count-2", heater.heatCount(hh, now), 2);
    eq("ht.count-0", heater.heatCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const hn1 = await checkTopicPrompt("heater", heater, [mk("空调开半天不制热", now)], now);
    ok("ht.note-1", hn1.indexOf("【他屋里冷】") >= 0 && hn1.indexOf("风口朝下") >= 0 && hn1.indexOf("别凡尔赛") >= 0);
    const hn2 = heater.note([mk("暖气还是不热", now - 5 * 60000), mk("屋里冷死了", now - 60000)], now);
    ok("ht.note-2", hn2.indexOf("【他屋里冷】") >= 0 && hn2.indexOf("云烤个火") >= 0);
    eq("ht.note-0", heater.note([mk("到家了", now - 60000)], now), "");
  });


  // ---- 22c. dryskin.js：她接他皮肤干裂脱皮（v1.109.0）----
  asyncTests.push(async function testDryskin() {
    const dryskin = require("../miniprogram/utils/topics/dryskin");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("ds.hit-1", dryskin.dryHit("嘴唇干裂了说话都疼"), true);
    eq("ds.hit-2", dryskin.dryHit("洗完澡痒到跺脚"), true);
    eq("ds.hit-3", dryskin.dryHit("手背起皮了摸键盘剌手"), true);
    eq("ds.hit-4", dryskin.dryHit("身体乳用得比护肤勤"), true);
    eq("ds.hit-5", dryskin.dryHit("脚后跟干得掉渣"), true);
    eq("ds.hit-6", dryskin.dryHit("冬天皮肤干到挠出血"), true);
    eq("ds.hit-7", dryskin.dryHit("忍不住舔嘴唇结果裂了"), true);
    eq("ds.hit-8", dryskin.dryHit("指尖长了倒刺"), true);
    // 反例：缓解 / 聊别人 / 干单字语义杂 / mosquito 域
    eq("ds.no-1", dryskin.dryHit("好多了不痒了"), false);
    eq("ds.no-2", dryskin.dryHit("他嘴唇干裂"), false);
    eq("ds.no-3", dryskin.dryHit("今天风好大头发都吹干了"), false);
    eq("ds.no-4", dryskin.dryHit("中午吃干拌面"), false);
    eq("ds.no-5", dryskin.dryHit("腿上被蚊子咬了个包好痒"), false);
    // 过去时不排除（余威信号）
    eq("ds.past", dryskin.dryHit("上周干裂得走路都疼"), true);
    // 窗口
    const dh = [mk("嘴唇干裂了", now - 5 * 60000), mk("洗完澡痒死了", now - 60000)];
    eq("ds.count-2", dryskin.dryCount(dh, now), 2);
    eq("ds.count-0", dryskin.dryCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const dn1 = await checkTopicPrompt("dryskin", dryskin, [mk("手背起皮了", now)], now);
    ok("ds.note-1", dn1.indexOf("【他皮肤干】") >= 0 && dn1.indexOf("趁湿涂") >= 0 && dn1.indexOf("别说教") >= 0);
    const dn2 = dryskin.note([mk("嘴唇干裂了", now - 5 * 60000), mk("洗完澡痒死了", now - 60000)], now);
    ok("ds.note-2", dn2.indexOf("【他刺挠】") >= 0 && dn2.indexOf("冬天还长着呢") >= 0);
    eq("ds.note-0", dryskin.note([mk("到家了", now - 60000)], now), "");
  });
  // ---- 22d. slip.js：她接他冬天路滑（v1.110.0）----
  asyncTests.push(async function testSlip() {
    const slip = require("../miniprogram/utils/topics/slip");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("sl.hit-1", slip.slipHit("明天路面结冰不敢出门"), true);
    eq("sl.hit-2", slip.slipHit("差点摔了个屁股蹲"), true);
    eq("sl.hit-3", slip.slipHit("路上全是冰面走得跟企鹅似的"), true);
    eq("sl.hit-4", slip.slipHit("早上踩滑了一下吓死"), true);
    eq("sl.hit-5", slip.slipHit("走成企鹅步了"), true);
    eq("sl.hit-6", slip.slipHit("车轮打滑"), true);
    eq("sl.hit-7", slip.slipHit("下雪了路滑得很"), true);
    eq("sl.hit-8", slip.slipHit("摔了没伤丢死人了"), true);
    // 反例：已伤归 injury / 手机归 phone / 冰场运动 / 缓解 / 聊别人
    eq("sl.no-1", slip.slipHit("摔了一跤膝盖淤青了"), false);
    eq("sl.no-2", slip.slipHit("摔破皮了"), false);
    eq("sl.no-3", slip.slipHit("手机摔了屏幕碎了"), false);
    eq("sl.no-4", slip.slipHit("滑冰好玩"), false);
    eq("sl.no-5", slip.slipHit("好多了不滑了"), false);
    eq("sl.no-6", slip.slipHit("我哥摔了一跤"), false);
    // 过去时不排除（余威信号）
    eq("sl.past", slip.slipHit("昨天差点摔了一跤"), true);
    // 窗口
    const sh = [mk("路面结冰了", now - 5 * 60000), mk("差点摔了个屁股蹲", now - 60000)];
    eq("sl.count-2", slip.slipCount(sh, now), 2);
    eq("sl.count-0", slip.slipCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const sn1 = await checkTopicPrompt("slip", slip, [mk("路上全是冰面", now)], now);
    ok("sl.note-1", sn1.indexOf("【他路滑】") >= 0 && sn1.indexOf("企鹅步") >= 0 && sn1.indexOf("别说教") >= 0);
    const sn2 = slip.note([mk("路面结冰了", now - 5 * 60000), mk("踩滑了一下吓死", now - 60000)], now);
    ok("sl.note-2", sn2.indexOf("【他滑透】") >= 0 && sn2.indexOf("到家了跟我说一声") >= 0);
    eq("sl.note-0", slip.note([mk("到家了", now - 60000)], now), "");
  });



  // ---- 22e. zap.js：她接他冬天被静电电到（v1.111.0）----
  asyncTests.push(async function testZap() {
    const zap = require("../miniprogram/utils/topics/zap");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("zp.hit-1", zap.zapHit("摸门把手又被电了"), true);
    eq("zp.hit-2", zap.zapHit("冬天静电烦死了"), true);
    eq("zp.hit-3", zap.zapHit("开门被电了一下"), true);
    eq("zp.hit-4", zap.zapHit("一碰门就电"), true);
    eq("zp.hit-5", zap.zapHit("今天第四次被电了"), true);
    eq("zp.hit-6", zap.zapHit("头发全是静电炸毛"), true);
    eq("zp.hit-7", zap.zapHit("开车门被电了一下"), true);
    eq("zp.hit-8", zap.zapHit("脱衣服起电噼里啪啦的"), true);
    // 反例：电家族杂义 / 触电就医 / 缓解 / 聊别人
    eq("zp.no-1", zap.zapHit("手机没电了"), false);
    eq("zp.no-2", zap.zapHit("停电了屋里黑的"), false);
    eq("zp.no-3", zap.zapHit("修电闸差点触电"), false);
    eq("zp.no-4", zap.zapHit("电费这个月又涨了"), false);
    eq("zp.no-5", zap.zapHit("电脑又死机了"), false);
    eq("zp.no-6", zap.zapHit("今天没被电"), false);
    eq("zp.no-7", zap.zapHit("我妹今天被电了好几下"), false);
    eq("zp.no-8", zap.zapHit("他打来电话了"), false);
    // 过去时不排除（余威信号）
    eq("zp.past", zap.zapHit("刚才开门被电了三回"), true);
    // 窗口
    const zh = [mk("摸门把手又被电了", now - 5 * 60000), mk("一碰就电烦死", now - 60000)];
    eq("zp.count-2", zap.zapCount(zh, now), 2);
    eq("zp.count-0", zap.zapCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const zn1 = await checkTopicPrompt("zap", zap, [mk("开门被电了一下", now)], now);
    ok("zp.note-1", zn1.indexOf("【他被电】") >= 0 && zn1.indexOf("钥匙尖") >= 0 && zn1.indexOf("别科普") >= 0);
    const zn2 = zap.note([mk("摸门把手又被电了", now - 5 * 60000), mk("脱衣服起电噼里啪啦", now - 60000)], now);
    ok("zp.note-2", zn2.indexOf("【他电透】") >= 0 && zn2.indexOf("被电的账我听你算") >= 0);
    eq("zp.note-0", zap.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22f. laundry.js：她接他衣服晾不干（v1.112.0）----
  asyncTests.push(async function testLaundry() {
    const laundry = require("../miniprogram/utils/topics/laundry");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("ld.hit-1", laundry.laundryHit("衣服晾了三天还是潮的"), true);
    eq("ld.hit-2", laundry.laundryHit("袜子晾一星期都没干透"), true);
    eq("ld.hit-3", laundry.laundryHit("阴天晒不干衣服"), true);
    eq("ld.hit-4", laundry.laundryHit("回南天全潮了"), true);
    eq("ld.hit-5", laundry.laundryHit("借个烘干机用"), true);
    eq("ld.hit-6", laundry.laundryHit("空调抽湿开了一晚上"), true);
    eq("ld.hit-7", laundry.laundryHit("毛巾一直是潮的"), true);
    eq("ld.hit-8", laundry.laundryHit("没干透的味太难受"), true);
    // 反例：发型语境 / rain 域 / 缓解 / 杂义 / 聊别人
    eq("ld.no-1", laundry.laundryHit("头发还没干"), false);
    eq("ld.no-2", laundry.laundryHit("淋成落汤鸡了"), false);
    eq("ld.no-3", laundry.laundryHit("衣服终于干透了"), false);
    eq("ld.no-4", laundry.laundryHit("今天潮人穿搭好看"), false);
    eq("ld.no-5", laundry.laundryHit("我哥家衣服也晾不干"), false);
    eq("ld.no-6", laundry.laundryHit("她衣服早就干透了"), false);
    // 过去时不排除（余威信号）
    eq("ld.past", laundry.laundryHit("上周晾的衣服全是潮味"), true);
    // 窗口
    const lh = [mk("衣服晾了三天还是潮的", now - 5 * 60000), mk("袜子也潮了", now - 60000)];
    eq("ld.count-2", laundry.laundryCount(lh, now), 2);
    eq("ld.count-0", laundry.laundryCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const ln1 = await checkTopicPrompt("laundry", laundry, [mk("衣服晾不干好烦", now)], now);
    ok("ld.note-1", ln1.indexOf("【他晾衣】") >= 0 && ln1.indexOf("吹风机") >= 0 && ln1.indexOf("别说教") >= 0);
    const ln2 = laundry.note([mk("衣服晾了三天还是潮的", now - 5 * 60000), mk("袜子也潮了", now - 60000)], now);
    ok("ld.note-2", ln2.indexOf("【他潮透】") >= 0 && ln2.indexOf("烘干那天跟我说一声") >= 0);
    eq("ld.note-0", laundry.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22g. coldphone.js：她接他手机冻关机（v1.113.0）----
  asyncTests.push(async function testColdphone() {
    const coldphone = require("../miniprogram/utils/topics/coldphone");
    const phone = require("../miniprogram/utils/topics/phone");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("cp.hit-1", coldphone.coldphoneHit("手机冻关机了"), true);
    eq("cp.hit-2", coldphone.coldphoneHit("冻得开不了机"), true);
    eq("cp.hit-3", coldphone.coldphoneHit("电量掉得飞快"), true);
    eq("cp.hit-4", coldphone.coldphoneHit("零下手机直接关机"), true);
    eq("cp.hit-5", coldphone.coldphoneHit("暖宝宝贴手机上"), true);
    eq("cp.hit-6", coldphone.coldphoneHit("手机冻得黑屏了"), true);
    eq("cp.hit-7", coldphone.coldphoneHit("手机冻得不敢拿出来导航"), true);
    eq("cp.hit-8", coldphone.coldphoneHit("掉电太快了"), true);
    // 反例：phone 域 / 缓解 / 否认 / 聊别人
    eq("cp.no-1", coldphone.coldphoneHit("手机摔了屏幕碎了"), false);
    eq("cp.no-2", coldphone.coldphoneHit("进屋手机捂热了开机了"), false);
    eq("cp.no-3", coldphone.coldphoneHit("手机不怕冻"), false);
    eq("cp.no-4", coldphone.coldphoneHit("手机充电很慢"), false);
    eq("cp.no-5", coldphone.coldphoneHit("我哥手机冻关机了"), false);
    eq("cp.no-6", coldphone.coldphoneHit("她手机电量还有八成"), false);
    // 过去时不排除（余威信号）
    eq("cp.past", coldphone.coldphoneHit("早上冻关机了一次"), true);
    // 分工联动：冻态不进 phone，纯坏机照收
    eq("cp.ph-no", phone.phoneHit("手机冻得开不了机"), false);
    eq("cp.ph-yes", phone.phoneHit("手机开不了机了"), true);
    // 窗口
    const ch = [mk("手机冻关机了", now - 5 * 60000), mk("电池也狂掉", now - 60000)];
    eq("cp.count-2", coldphone.coldphoneCount(ch, now), 2);
    eq("cp.count-0", coldphone.coldphoneCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const cn1 = await checkTopicPrompt("coldphone", coldphone, [mk("手机冻关机了烦死", now)], now);
    ok("cp.note-1", cn1.indexOf("【他冻机】") >= 0 && cn1.indexOf("内袋") >= 0 && cn1.indexOf("别科普") >= 0);
    const cn2 = coldphone.note([mk("手机冻关机了", now - 5 * 60000), mk("电量掉得飞快", now - 60000)], now);
    ok("cp.note-2", cn2.indexOf("【他冻透】") >= 0 && cn2.indexOf("我等你报个平安") >= 0);
    eq("cp.note-0", coldphone.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22h. shower.js：她接他洗澡水温忽冷忽热（v1.114.0）----
  asyncTests.push(async function testShower() {
    const shower = require("../miniprogram/utils/topics/shower");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("sw.hit-1", shower.showerHit("洗澡水忽冷忽热，洗得我直哆嗦"), true);
    eq("sw.hit-2", shower.showerHit("洗到一半水变凉了"), true);
    eq("sw.hit-3", shower.showerHit("花洒水一会儿烫一会儿凉"), true);
    eq("sw.hit-4", shower.showerHit("冬天洗澡像渡劫"), true);
    eq("sw.hit-5", shower.showerHit("水温一跳一跳的烦死了"), true);
    eq("sw.hit-6", shower.showerHit("洗了个凉水澡"), true);
    eq("sw.hit-7", shower.showerHit("花洒水温不稳定"), true);
    eq("sw.hit-8", shower.showerHit("热水器水温忽高忽低"), true);
    // 反例：天气裸词 / 缓解 / 已伤 / 断供 / 聊别人
    eq("sw.no-1", shower.showerHit("天气忽冷忽热容易感冒"), false);
    eq("sw.no-2", shower.showerHit("水热了洗得很舒服"), false);
    eq("sw.no-3", shower.showerHit("烫伤了吗"), false);
    eq("sw.no-4", shower.showerHit("热水器坏了在保修"), false);
    eq("sw.no-5", shower.showerHit("她洗澡去了"), false);
    eq("sw.no-6", shower.showerHit("水温正好不错"), false);
    // 过去时不排除（余威信号）
    eq("sw.past", shower.showerHit("昨天洗到一半水凉透了"), true);
    // 窗口
    const ch = [mk("洗到一半水变凉了", now - 5 * 60000), mk("花洒水一会儿烫一会儿凉", now - 60000)];
    eq("sw.count-2", shower.showerCount(ch, now), 2);
    eq("sw.count-0", shower.showerCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const sn1 = await checkTopicPrompt("shower", shower, [mk("洗澡水忽冷忽热烦死了", now)], now);
    ok("sw.note-1", sn1.indexOf("【他水温】") >= 0 && sn1.indexOf("阀芯") >= 0 && sn1.indexOf("别科普") >= 0);
    const sn2 = shower.note([mk("洗到一半水变凉了", now - 5 * 60000), mk("水温一跳一跳的", now - 60000)], now);
    ok("sw.note-2", sn2.indexOf("【他水温】") >= 0 && sn2.indexOf("吹干头发早点钻被窝") >= 0);
    eq("sw.note-0", shower.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22i. eyefog.js：她接他镜片起雾（v1.115.0）----
  asyncTests.push(async function testEyefog() {
    const eyefog = require("../miniprogram/utils/topics/eyefog");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("ef.hit-1", eyefog.eyefogHit("从外面进屋眼镜瞬间全白"), true);
    eq("ef.hit-2", eyefog.eyefogHit("戴口罩哈气镜片全是雾"), true);
    eq("ef.hit-3", eyefog.eyefogHit("擦镜布永远找不到"), true);
    eq("ef.hit-4", eyefog.eyefogHit("镜片起雾了烦死"), true);
    eq("ef.hit-5", eyefog.eyefogHit("眼镜糊了什么都看不见"), true);
    eq("ef.hit-6", eyefog.eyefogHit("买了防雾喷雾"), true);
    eq("ef.hit-7", eyefog.eyefogHit("口罩戴上眼镜就蒙"), true);
    eq("ef.hit-8", eyefog.eyefogHit("进门镜片一层雾"), true);
    // 反例：天气雾 / 消费手术摘镜 / 缓解 / 聊别人
    eq("ef.no-1", eyefog.eyefogHit("外面雾霾大别出门"), false);
    eq("ef.no-2", eyefog.eyefogHit("想配副新眼镜"), false);
    eq("ef.no-3", eyefog.eyefogHit("近视手术做了就不糊了"), false);
    eq("ef.no-4", eyefog.eyefogHit("摘了眼镜看不清了"), false);
    eq("ef.no-5", eyefog.eyefogHit("大雾天开车慢点"), false);
    eq("ef.no-6", eyefog.eyefogHit("今天雾散了看得清了"), false);
    eq("ef.no-7", eyefog.eyefogHit("她眼镜挺好看的"), false);
    // 过去时不排除（余威信号）
    eq("ef.past", eyefog.eyefogHit("昨天进屋眼镜全白吓一跳"), true);
    // 窗口
    const ch = [mk("戴口罩哈气镜片全是雾", now - 5 * 60000), mk("眼镜糊了", now - 60000)];
    eq("ef.count-2", eyefog.eyefogCount(ch, now), 2);
    eq("ef.count-0", eyefog.eyefogCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const en1 = await checkTopicPrompt("eyefog", eyefog, [mk("镜片起雾了烦死了", now)], now);
    ok("ef.note-1", en1.indexOf("【他雾镜】") >= 0 && en1.indexOf("洗洁精") >= 0 && en1.indexOf("别科普") >= 0);
    const en2 = eyefog.note([mk("戴口罩哈气镜片全是雾", now - 5 * 60000), mk("镜片起雾了", now - 60000)], now);
    ok("ef.note-2", en2.indexOf("【他雾镜】") >= 0 && en2.indexOf("看清路了心里就有底") >= 0);
    eq("ef.note-0", eyefog.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22j. charging.js：她接他充电折腾（v1.116.0）----
  asyncTests.push(async function testCharging() {
    const charging = require("../miniprogram/utils/topics/charging");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("cg.hit-1", charging.chargingHit("充电线要摆一个角度才充得进"), true);
    eq("cg.hit-2", charging.chargingHit("充了一晚上才充到20%"), true);
    eq("cg.hit-3", charging.chargingHit("数据线又断了"), true);
    eq("cg.hit-4", charging.chargingHit("充电口接触不良"), true);
    eq("cg.hit-5", charging.chargingHit("充电慢死了"), true);
    eq("cg.hit-6", charging.chargingHit("线要缠着胶布凑合用"), true);
    eq("cg.hit-7", charging.chargingHit("手机充不进电"), true);
    eq("cg.hit-8", charging.chargingHit("充电口松了插不紧"), true);
    eq("cg.hit-9", charging.chargingHit("一晚上没充进去多少"), true);
    // 反例：忘带归 forget / 充电宝 / 缓解 / 聊别人 / 断电归 utility
    eq("cg.no-1", charging.chargingHit("充电宝忘带了"), false);
    eq("cg.no-2", charging.chargingHit("没带数据线出门"), false);
    eq("cg.no-3", charging.chargingHit("线换新了能充了"), false);
    eq("cg.no-4", charging.chargingHit("充满了够了"), false);
    eq("cg.no-5", charging.chargingHit("她充电线挺好看"), false);
    eq("cg.no-6", charging.chargingHit("家里没电了停电了"), false);
    // 过去时不排除（余威信号）
    eq("cg.past", charging.chargingHit("昨晚充了一宿才充到一半"), true);
    // 窗口
    const ch = [mk("充电线要摆角度才充得进", now - 5 * 60000), mk("数据线又断了", now - 60000)];
    eq("cg.count-2", charging.chargingCount(ch, now), 2);
    eq("cg.count-0", charging.chargingCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const gn1 = await checkTopicPrompt("charging", charging, [mk("充电线又要摆角度烦死了", now)], now);
    ok("cg.note-1", gn1.indexOf("【他充电】") >= 0 && gn1.indexOf("牙签") >= 0 && gn1.indexOf("别科普") >= 0);
    const gn2 = charging.note([mk("充电线要摆角度才充得进", now - 5 * 60000), mk("充了一晚上才充到20%", now - 60000)], now);
    ok("cg.note-2", gn2.indexOf("【他充电】") >= 0 && gn2.indexOf("充得快了出门才有底气") >= 0);
    eq("cg.note-0", charging.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22k. wrist.js：她接他手腕劳损（v1.117.0）----
  asyncTests.push(async function testWrist() {
    const wrist = require("../miniprogram/utils/topics/wrist");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("wr.hit-1", wrist.wristHit("手腕疼死我了"), true);
    eq("wr.hit-2", wrist.wristHit("感觉快鼠标手了"), true);
    eq("wr.hit-3", wrist.wristHit("打字打到手腕酸"), true);
    eq("wr.hit-4", wrist.wristHit("腱鞘炎又犯了"), true);
    eq("wr.hit-5", wrist.wristHit("端个碗手腕都疼"), true);
    eq("wr.hit-6", wrist.wristHit("打字打到手酸"), true);
    eq("wr.hit-7", wrist.wristHit("护腕到了戴上了"), true);
    eq("wr.hit-8", wrist.wristHit("拧瓶盖手腕都没劲"), true);
    eq("wr.hit-9", wrist.wristHit("手腕麻得握不住笔"), true);
    // 反例：手冷归 coldhands / 外伤归 injury / 病态归 sick / 聊别人 / 缓解
    eq("wr.no-1", wrist.wristHit("手冷死了"), false);
    eq("wr.no-2", wrist.wristHit("手腕上戴了新手表"), false);
    eq("wr.no-3", wrist.wristHit("摔了一跤手腕破皮了"), false);
    eq("wr.no-4", wrist.wristHit("他手腕疼"), false);
    eq("wr.no-5", wrist.wristHit("好多了不疼了"), false);
    eq("wr.no-6", wrist.wristHit("腰疼了一晚"), false);
    eq("wr.no-7", wrist.wristHit("戴好护腕了"), false);
    // 过去时不排除（余威信号）
    eq("wr.past", wrist.wristHit("昨天打了一天字手腕废了"), true);
    // 窗口
    const wr = [mk("手腕疼死了", now - 5 * 60000), mk("还是手腕疼", now - 60000)];
    eq("wr.count-2", wrist.wristCount(wr, now), 2);
    eq("wr.count-0", wrist.wristCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const wn1 = await checkTopicPrompt("wrist", wrist, [mk("打字打到手腕酸死了", now)], now);
    ok("wr.note-1", wn1.indexOf("【他手腕】") >= 0 && wn1.indexOf("热敷别揉") >= 0 && wn1.indexOf("别科普") >= 0);
    const wn2 = wrist.note([mk("手腕疼死了", now - 5 * 60000), mk("还是手腕疼", now - 60000)], now);
    ok("wr.note-2", wn2.indexOf("【他手腕】") >= 0 && wn2.indexOf("吃饭的手得金贵着") >= 0);
    eq("wr.note-0", wrist.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22l. eyelid.js：她接他眼皮跳（v1.118.0）----
  asyncTests.push(async function testEyelid() {
    const eyelid = require("../miniprogram/utils/topics/eyelid");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("el.hit-1", eyelid.eyelidHit("眼皮跳个不停"), true);
    eq("el.hit-2", eyelid.eyelidHit("眼皮跳了一天了"), true);
    eq("el.hit-3", eyelid.eyelidHit("右眼跳得心慌"), true);
    eq("el.hit-4", eyelid.eyelidHit("左眼跳财右眼跳灾"), true);
    eq("el.hit-5", eyelid.eyelidHit("左眼跳了一上午"), true);
    eq("el.hit-6", eyelid.eyelidHit("眼皮又跳了烦死了"), true);
    eq("el.hit-7", eyelid.eyelidHit("眼皮跳了好几天了"), true);
    // 反例：双眼皮/眼皮肿/困意归 goodnight/聊别人/缓解/跳绳/eye 域
    eq("el.no-1", eyelid.eyelidHit("双眼皮挺好"), false);
    eq("el.no-2", eyelid.eyelidHit("眼皮肿了"), false);
    eq("el.no-3", eyelid.eyelidHit("困了眼皮打架了"), false);
    eq("el.no-4", eyelid.eyelidHit("他眼皮跳"), false);
    eq("el.no-5", eyelid.eyelidHit("眼皮不跳了终于消停了"), false);
    eq("el.no-6", eyelid.eyelidHit("去跑步跳绳"), false);
    eq("el.no-7", eyelid.eyelidHit("眼睛干涩"), false);
    // 过去时不排除（余威信号）
    eq("el.past", eyelid.eyelidHit("昨晚眼皮跳了一宿"), true);
    // 窗口
    const el = [mk("眼皮跳个不停", now - 5 * 60000), mk("眼皮还是跳", now - 60000)];
    eq("el.count-2", eyelid.eyelidCount(el, now), 2);
    eq("el.count-0", eyelid.eyelidCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const en1 = await checkTopicPrompt("eyelid", eyelid, [mk("眼皮跳了一天了烦死了", now)], now);
    ok("el.note-1", en1.indexOf("【他眼皮跳】") >= 0 && en1.indexOf("热毛巾") >= 0 && en1.indexOf("别科普") >= 0 && en1.indexOf("别吓人") >= 0);
    const en2 = eyelid.note([mk("眼皮跳个不停", now - 5 * 60000), mk("眼皮还是跳", now - 60000)], now);
    ok("el.note-2", en2.indexOf("【他眼皮跳】") >= 0 && en2.indexOf("觉要好好补") >= 0);
    eq("el.note-0", eyelid.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22m. toilet.js：她接他下水堵（v1.119.0）----
  asyncTests.push(async function testToilet() {
    const toilet = require("../miniprogram/utils/topics/toilet");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("tl.hit-1", toilet.toiletHit("马桶堵了"), true);
    eq("tl.hit-2", toilet.toiletHit("马桶堵了半天冲不下去"), true);
    eq("tl.hit-3", toilet.toiletHit("下水道返味"), true);
    eq("tl.hit-4", toilet.toiletHit("地漏往上返水"), true);
    eq("tl.hit-5", toilet.toiletHit("洗手池下水慢"), true);
    eq("tl.hit-6", toilet.toiletHit("搋子怼了半天没通"), true);
    eq("tl.hit-7", toilet.toiletHit("买了管道疏通剂"), true);
    eq("tl.hit-8", toilet.toiletHit("通马桶通到半夜"), true);
    // 反例：路上堵归 commute / 解决态 / 刷马桶 / 聊别人 / 停水归 utility
    eq("tl.no-1", toilet.toiletHit("路上堵车"), false);
    eq("tl.no-2", toilet.toiletHit("又堵在路上"), false);
    eq("tl.no-3", toilet.toiletHit("下水通了"), false);
    eq("tl.no-4", toilet.toiletHit("地漏不返味了"), false);
    eq("tl.no-5", toilet.toiletHit("马桶刷干净了"), false);
    eq("tl.no-6", toilet.toiletHit("他马桶堵了"), false);
    eq("tl.no-7", toilet.toiletHit("停电了"), false);
    eq("tl.no-8", toilet.toiletHit("水停了"), false);
    // 过去时不排除（余威信号）
    eq("tl.past", toilet.toiletHit("昨晚马桶堵了折腾到一点"), true);
    // 窗口
    const tl = [mk("马桶堵了", now - 5 * 60000), mk("地漏还在返水", now - 60000)];
    eq("tl.count-2", toilet.toiletCount(tl, now), 2);
    eq("tl.count-0", toilet.toiletCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const tn1 = await checkTopicPrompt("toilet", toilet, [mk("马桶堵了冲不下去", now)], now);
    ok("tl.note-1", tn1.indexOf("【他下水堵】") >= 0 && tn1.indexOf("搋子先怼别冲水") >= 0 && tn1.indexOf("别科普") >= 0 && tn1.indexOf("别笑话他") >= 0);
    const tn2 = toilet.note([mk("马桶堵了", now - 5 * 60000), mk("地漏还在返水", now - 60000)], now);
    ok("tl.note-2", tn2.indexOf("【他下水堵】") >= 0 && tn2.indexOf("别自己跟它耗到半夜") >= 0);
    eq("tl.note-0", toilet.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22n. pet.js：她接他宠物折腾（v1.120.0）----
  asyncTests.push(async function testPet() {
    const pet = require("../miniprogram/utils/topics/pet");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
    // 高置信正例
    eq("pt.hit-1", pet.petHit("猫又拆家了"), true);
    eq("pt.hit-2", pet.petHit("猫把沙发挠烂了"), true);
    eq("pt.hit-3", pet.petHit("掉毛季满屋都是毛"), true);
    eq("pt.hit-4", pet.petHit("它半夜跑酷把我吵醒"), true);
    eq("pt.hit-5", pet.petHit("它蔫了不吃东西"), true);
    eq("pt.hit-6", pet.petHit("下楼遛狗呢"), true);
    eq("pt.hit-7", pet.petHit("粘毛器又用完了"), true);
    eq("pt.hit-8", pet.petHit("它把花盆刨了"), true);
    // 反例：人际归 fallout / 平息态 / 虐待语境 / 聊别人 / 掉毛蛋糕类
    eq("pt.no-1", pet.petHit("猫不理我"), false);
    eq("pt.no-2", pet.petHit("它又崩了"), false);
    eq("pt.no-3", pet.petHit("不闹了乖了"), false);
    eq("pt.no-4", pet.petHit("打过疫苗了"), false);
    eq("pt.no-5", pet.petHit("别打它"), false);
    eq("pt.no-6", pet.petHit("他家的狗拆家"), false);
    eq("pt.no-7", pet.petHit("撒狗粮"), false);
    eq("pt.no-8", pet.petHit("想吃掉毛蛋糕吗"), false);
    // 过去时不排除（余威信号）
    eq("pt.past", pet.petHit("昨晚它把花盆全刨了"), true);
    // 窗口
    const pt2 = [mk("猫又拆家了", now - 5 * 60000), mk("它还乱尿了", now - 60000)];
    eq("pt.count-2", pet.petCount(pt2, now), 2);
    eq("pt.count-0", pet.petCount([mk("到家了", now - 60000)], now), 0);
    // note 分级
    const pn1 = await checkTopicPrompt("pet", pet, [mk("猫把沙发挠烂了", now)], now);
    ok("pt.note-1", pn1.indexOf("【他宠物折腾】") >= 0 && pn1.indexOf("耐抓的罩子") >= 0 && pn1.indexOf("别劝弃养") >= 0 && pn1.indexOf("别笑话") >= 0);
    const pn2 = pet.note([mk("猫又拆家了", now - 5 * 60000), mk("它还乱尿了", now - 60000)], now);
    ok("pt.note-2", pn2.indexOf("【他宠物折腾】") >= 0 && pn2.indexOf("睡个整觉") >= 0);
    eq("pt.note-0", pet.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22o. headset.js：她接他耳机罢工（v1.121.0）----
  asyncTests.push(async () => {
    const hs = require("../miniprogram/utils/topics/headset.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：单边哑 / 断连 / 降噪 / 丢一只 / 进水 / 电流声 / 左右省主语 / 余威
    ok("hs.hit-1", hs.headsetHit("耳机右边没声了"));
    ok("hs.hit-2", hs.headsetHit("蓝牙一直断，烦死了"));
    ok("hs.hit-3", hs.headsetHit("降噪失灵了"));
    ok("hs.hit-4", hs.headsetHit("耳机丢了一只"));
    ok("hs.hit-5", hs.headsetHit("AirPods 丢了一只"));
    ok("hs.hit-6", hs.headsetHit("耳机有电流声"));
    ok("hs.hit-7", hs.headsetHit("左边不响了"));
    ok("hs.hit-8", hs.headsetHit("昨晚耳机又断了我歌单都没听完"));
    // 不命中：解决态 / 忘带归 forget / 充电归 charging / 听歌日常 / 聊别人 / 语义杂
    ok("hs.no-1", !hs.headsetHit("耳机修好了"));
    ok("hs.no-2", !hs.headsetHit("新耳机到了"));
    ok("hs.no-3", !hs.headsetHit("忘带耳机了"));
    ok("hs.no-4", !hs.headsetHit("耳机没电了"));
    ok("hs.no-5", !hs.headsetHit("耳机充不进电"));
    ok("hs.no-6", !hs.headsetHit("戴耳机听歌呢"));
    ok("hs.no-7", !hs.headsetHit("她耳机坏了"));
    ok("hs.no-8", !hs.headsetHit("手断了"));
    // 过去时不排除（余威信号，hs.hit-8 已覆盖）
    // 计数：窗口内 2 命中 / 0 命中
    eq("hs.count-2", hs.headsetCount([mk("耳机右边没声了", now), mk("蓝牙还连不上", now - 1000)], now), 2);
    eq("hs.count-0", hs.headsetCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接哑的烦+实用排查招；≥2 次=递终点；0 次=空串
    ok("hs.note-1", (await checkTopicPrompt("headset", hs, [mk("耳机右边没声了", now)], now)).startsWith("\n\n【他耳机罢工】先接哑的烦"));
    ok("hs.note-2", hs.note([mk("耳机右边没声了", now), mk("蓝牙还连不上", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("hs.note-0", hs.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22p. doorlock.js：她接他门锁钥匙之苦（v1.122.0）----
  asyncTests.push(async () => {
    const dl = require("../miniprogram/utils/topics/doorlock.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：锁外 / 钥匙断 / 锁芯涩 / 反锁出不去 / 落屋里 / 工具动作 / 余威
    ok("dl.hit-1", dl.doorlockHit("被锁门外了"));
    ok("dl.hit-2", dl.doorlockHit("钥匙断在锁里了"));
    ok("dl.hit-3", dl.doorlockHit("锁芯涩拧不动"));
    ok("dl.hit-4", dl.doorlockHit("反锁了出不去"));
    ok("dl.hit-5", dl.doorlockHit("钥匙落在屋里了"));
    ok("dl.hit-6", dl.doorlockHit("叫开锁师傅"));
    ok("dl.hit-7", dl.doorlockHit("进不去家门"));
    ok("dl.hit-8", dl.doorlockHit("昨晚被锁门外站了半小时"));
    // 不命中：解决态 / 忘带归 forget / 数字身份归 account / 聊别人 / 上锁
    ok("dl.no-1", !dl.doorlockHit("门开了"));
    ok("dl.no-2", !dl.doorlockHit("换好了"));
    ok("dl.no-3", !dl.doorlockHit("忘带钥匙了"));
    ok("dl.no-4", !dl.doorlockHit("钥匙没带"));
    ok("dl.no-5", !dl.doorlockHit("账号被锁"));
    ok("dl.no-6", !dl.doorlockHit("密码锁了"));
    ok("dl.no-7", !dl.doorlockHit("她钥匙丢了"));
    ok("dl.no-8", !dl.doorlockHit("上锁了"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("dl.count-2", dl.doorlockCount([mk("被锁门外了", now), mk("钥匙还断锁里了", now - 1000)], now), 2);
    eq("dl.count-0", dl.doorlockCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接锁外的窘+实用开门招；≥2 次=递终点；0 次=空串
    ok("dl.note-1", (await checkTopicPrompt("doorlock", dl, [mk("被锁门外了", now)], now)).startsWith("\n\n【他门锁钥匙】先接锁外的窘"));
    ok("dl.note-2", dl.note([mk("被锁门外了", now), mk("钥匙还断锁里了", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("dl.note-0", dl.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22q. renter.js：她接他租住之苦（v1.123.0）----
  asyncTests.push(async () => {
    const rn = require("../miniprogram/utils/topics/renter.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：押金被扣 / 房东不修 / 涨租 / 中介坑 / 房租裸收 / 退租 / 维修拉锯 / 余威
    ok("rn.hit-1", rn.renterHit("押金被扣了"));
    ok("rn.hit-2", rn.renterHit("房东又不来修了"));
    ok("rn.hit-3", rn.renterHit("下个月房租又涨了"));
    ok("rn.hit-4", rn.renterHit("中介坑死了"));
    ok("rn.hit-5", rn.renterHit("这月房租好贵"));
    ok("rn.hit-6", rn.renterHit("房东让我月底搬走，退租闹心"));
    ok("rn.hit-7", rn.renterHit("涨租通知下来了，涨三百"));
    ok("rn.hit-8", rn.renterHit("上次退租押金被扣了三百"));
    // 排除：解决态 / 买房语境 / 聊别人 / 正面房东
    ok("rn.no-1", !rn.renterHit("押金退到手了"));
    ok("rn.no-2", !rn.renterHit("房东谈好了"));
    ok("rn.no-3", !rn.renterHit("我打算攒钱买房"));
    ok("rn.no-4", !rn.renterHit("房贷压力不小"));
    ok("rn.no-5", !rn.renterHit("她房东人不错"));
    ok("rn.no-6", !rn.renterHit("房东人挺好的"));
    ok("rn.no-7", !rn.renterHit("找中介看房呢"));
    ok("rn.no-8", !rn.renterHit("搬好了"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("rn.count-2", rn.renterCount([mk("押金被扣了", now), mk("房东还不来修", now - 1000)], now), 2);
    eq("rn.count-0", rn.renterCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接租住的悬+实用维权招；≥2 次=递终点；0 次=空串
    ok("rn.note-1", (await checkTopicPrompt("renter", rn, [mk("押金被扣了", now)], now)).startsWith("\n\n【他租住之苦】先接租住的悬"));
    ok("rn.note-2", rn.note([mk("押金被扣了", now), mk("房东还不来修", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("rn.note-0", rn.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22r. glasses.js：她接他眼镜之苦（v1.124.0）----
  asyncTests.push(async () => {
    const gl = require("../miniprogram/utils/topics/glasses.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：断腿 / 歪框 / 花片 / 隐形滑移 / 配镜贵 / 验光 / 散架 / 余威
    ok("gl.hit-1", gl.glassesHit("眼镜腿断了"));
    ok("gl.hit-2", gl.glassesHit("眼镜摔歪了"));
    ok("gl.hit-3", gl.glassesHit("镜片花了"));
    ok("gl.hit-4", gl.glassesHit("隐形眼镜滑到眼皮上了"));
    ok("gl.hit-5", gl.glassesHit("新配的眼镜贵死了"));
    ok("gl.hit-6", gl.glassesHit("去验光了，度数涨了"));
    ok("gl.hit-7", gl.glassesHit("眼镜散架了"));
    ok("gl.hit-8", gl.glassesHit("上周眼镜摔坏了，花了八百"));
    // 排除：解决态 / 丢归 lost / 起雾归 eyefog / 聊别人 / 镜头语境 / 手术
    ok("gl.no-1", !gl.glassesHit("眼镜换好了，看清楚了"));
    ok("gl.no-2", !gl.glassesHit("新眼镜戴上了"));
    ok("gl.no-3", !gl.glassesHit("眼镜找不着了"));
    ok("gl.no-4", !gl.glassesHit("眼镜起雾了全白"));
    ok("gl.no-5", !gl.glassesHit("她眼镜好看"));
    ok("gl.no-6", !gl.glassesHit("拍照镜头花了"));
    ok("gl.no-7", !gl.glassesHit("去问近视手术了"));
    ok("gl.no-8", !gl.glassesHit("眼镜不花了"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("gl.count-2", gl.glassesCount([mk("眼镜腿断了", now), mk("镜片也花了", now - 1000)], now), 2);
    eq("gl.count-0", gl.glassesCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接戴镜的窘+实用眼镜招；≥2 次=递终点；0 次=空串
    ok("gl.note-1", (await checkTopicPrompt("glasses", gl, [mk("眼镜腿断了", now)], now)).startsWith("\n\n【他眼镜之苦】先接戴镜的窘"));
    ok("gl.note-2", gl.note([mk("眼镜腿断了", now), mk("镜片也花了", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("gl.note-0", gl.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22s. fishbone.js：她接他鱼刺卡喉（v1.125.0）----
  asyncTests.push(async () => {
    const fb = require("../miniprogram/utils/topics/fishbone.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：鱼刺裸收 / 刺扎 / 卡刺 / 吃鱼语境 / 喉咙卡 / 吞饭踩坑 / 喝醋踩坑 / 余威
    ok("fb.hit-1", fb.fishboneHit("鱼刺卡嗓子了"));
    ok("fb.hit-2", fb.fishboneHit("被刺扎了，咽不下去"));
    ok("fb.hit-3", fb.fishboneHit("卡了根刺，吐不出来"));
    ok("fb.hit-4", fb.fishboneHit("吃鱼卡了"));
    ok("fb.hit-5", fb.fishboneHit("喉咙卡了个异物"));
    ok("fb.hit-6", fb.fishboneHit("在吞饭团压"));
    ok("fb.hit-7", fb.fishboneHit("我妈让我喝醋"));
    ok("fb.hit-8", fb.fishboneHit("中午被鱼刺卡了到现在"));
    // 排除：解决态 / 卡顿语义 / 仙人掌 / 聊别人
    ok("fb.no-1", !fb.fishboneHit("刺取出来了，没事了"));
    ok("fb.no-2", !fb.fishboneHit("鱼刺咽下去了"));
    ok("fb.no-3", !fb.fishboneHit("网又卡顿了"));
    ok("fb.no-4", !fb.fishboneHit("显卡烧了"));
    ok("fb.no-5", !fb.fishboneHit("仙人掌的刺扎手"));
    ok("fb.no-6", !fb.fishboneHit("喉咙有痰"));
    ok("fb.no-7", !fb.fishboneHit("他鱼刺卡了吧"));
    ok("fb.no-8", !fb.fishboneHit("到我下班了"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("fb.count-2", fb.fishboneCount([mk("鱼刺卡嗓子了", now), mk("还在吞饭压", now - 1000)], now), 2);
    eq("fb.count-0", fb.fishboneCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接卡住的悬+拦偏方递正招；≥2 次=递终点；0 次=空串
    ok("fb.note-1", (await checkTopicPrompt("fishbone", fb, [mk("鱼刺卡嗓子了", now)], now)).startsWith("\n\n【他鱼刺卡喉】先接卡住的悬"));
    ok("fb.note-2", fb.note([mk("鱼刺卡嗓子了", now), mk("还在吞饭压", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("fb.note-0", fb.note([mk("到家了", now - 60000)], now), "");
  });


  // ---- 22t. badmeal.js：她接他外卖餐品踩雷（v1.126.0）----
  asyncTests.push(async () => {
    const bm = require("../miniprogram/utils/topics/badmeal.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：吃出物 / 物+餐倒装 / 馊 / 夹生 / 难吃 / 外卖吐态 / 这顿毁 / 余威
    ok("bm.hit-1", bm.badmealHit("吃出头发了"));
    ok("bm.hit-2", bm.badmealHit("外卖里吃出虫子"));
    ok("bm.hit-3", bm.badmealHit("这碗面馊了"));
    ok("bm.hit-4", bm.badmealHit("肉是夹生的"));
    ok("bm.hit-5", bm.badmealHit("太难吃了根本没法吃"));
    ok("bm.hit-6", bm.badmealHit("外卖吃一口就想吐"));
    ok("bm.hit-7", bm.badmealHit("这顿饭毁了倒胃口"));
    ok("bm.hit-8", bm.badmealHit("中午外卖吃出塑料到现在还反胃"));
    // 排除：解决态 / 正面餐评 / 聊别人 / 无餐语境吐 / 等待态归 delivery
    ok("bm.no-1", !bm.badmealHit("平台把钱退回来了"));
    ok("bm.no-2", !bm.badmealHit("赔了五十块这事算了"));
    ok("bm.no-3", !bm.badmealHit("这家真好吃"));
    ok("bm.no-4", !bm.badmealHit("我妈炒的菜馊了"));
    ok("bm.no-5", !bm.badmealHit("头有点晕想吐"));
    ok("bm.no-6", !bm.badmealHit("外卖还没到超时了"));
    ok("bm.no-7", !bm.badmealHit("他外卖被坑了吧"));
    ok("bm.no-8", !bm.badmealHit("到我这顿了"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("bm.count-2", bm.badmealCount([mk("外卖吃出虫子", now), mk("虫子还在饭里商家不认", now - 1000)], now), 2);
    eq("bm.count-0", bm.badmealCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接倒胃口+维权抓手；≥2 次=递终点；0 次=空串
    ok("bm.note-1", (await checkTopicPrompt("badmeal", bm, [mk("外卖里吃出虫子", now)], now)).startsWith("\n\n【他外卖踩雷】先接倒胃口"));
    ok("bm.note-2", bm.note([mk("外卖里吃出虫子", now), mk("虫子还在饭里商家不认", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("bm.note-0", bm.note([mk("到家了", now - 60000)], now), "");
  });


  // ---- 22u. washbad.js：她接他洗坏衣服（v1.127.0）----
  asyncTests.push(async () => {
    const wb = require("../miniprogram/utils/topics/washbad.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：白衣变粉 / 缩水 / 洗衣机吞袜 / 洗褪色 / 染上色 / 洗丢 / 余威 / 串色
    ok("wb.hit-1", wb.washbadHit("白卫衣洗成粉色了"));
    ok("wb.hit-2", wb.washbadHit("毛衣缩水成童装了"));
    ok("wb.hit-3", wb.washbadHit("洗衣机把袜子吞了"));
    ok("wb.hit-4", wb.washbadHit("新牛仔裤洗褪色了"));
    ok("wb.hit-5", wb.washbadHit("白T恤被染上色了"));
    ok("wb.hit-6", wb.washbadHit("袜子洗丢了"));
    ok("wb.hit-7", wb.washbadHit("中午洗坏的白卫衣到现在还心疼"));
    ok("wb.hit-8", wb.washbadHit("昨天那缸衣服串色了"));
    // 排除：解决态 / 染发 / 聊别人 / 商品质量归 refund / 晾不干归 laundry / 无苦语境
    ok("wb.no-1", !wb.washbadHit("衣服洗好了"));
    ok("wb.no-2", !wb.washbadHit("白回来了"));
    ok("wb.no-3", !wb.washbadHit("染了个头发"));
    ok("wb.no-4", !wb.washbadHit("我妈说我衣服洗坏了"));
    ok("wb.no-5", !wb.washbadHit("外套起球了刚买就掉色"));
    ok("wb.no-6", !wb.washbadHit("衣服晾不干回南天"));
    ok("wb.no-7", !wb.washbadHit("他卫衣洗坏了"));
    ok("wb.no-8", !wb.washbadHit("洗衣机嗡嗡响"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("wb.count-2", wb.washbadCount([mk("白卫衣洗成粉色了", now), mk("红袜子串色害的", now - 1000)], now), 2);
    eq("wb.count-0", wb.washbadCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接毁色的痛；≥2 次=递终点；0 次=空串
    ok("wb.note-1", (await checkTopicPrompt("washbad", wb, [mk("白卫衣洗成粉色了", now)], now)).startsWith("\n\n【他洗坏衣服】先接毁色的痛"));
    ok("wb.note-2", wb.note([mk("白卫衣洗成粉色了", now), mk("红袜子串色害的", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("wb.note-0", wb.note([mk("到家了", now - 60000)], now), "");
  });


  // ---- 22v. park.js：她接他停车之苦（v1.128.0）----
  asyncTests.push(async () => {
    const pk = require("../miniprogram/utils/topics/park.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：贴条 / 罚单 / 占位 / 绕圈 / 被堵 / 挪车 / 违停 / 余威
    ok("pk.hit-1", pk.parkHit("被贴条了"));
    ok("pk.hit-2", pk.parkHit("收到一张罚单"));
    ok("pk.hit-3", pk.parkHit("车位被别人占了"));
    ok("pk.hit-4", pk.parkHit("绕了三圈没车位"));
    ok("pk.hit-5", pk.parkHit("被堵住出不来了"));
    ok("pk.hit-6", pk.parkHit("打挪车电话没人接"));
    ok("pk.hit-7", pk.parkHit("违停了被拍"));
    ok("pk.hit-8", pk.parkHit("昨天被贴条了到现在还堵心"));
    // 排除：解决态 / 中性购车学车 / 聊别人 / 堵车归 commute / 换车中性
    ok("pk.no-1", !pk.parkHit("处理好了交完了"));
    ok("pk.no-2", !pk.parkHit("挪开了"));
    ok("pk.no-3", !pk.parkHit("买个新车"));
    ok("pk.no-4", !pk.parkHit("他在学考驾照"));
    ok("pk.no-5", !pk.parkHit("我妈说小区车位难找"));
    ok("pk.no-6", !pk.parkHit("堵车堵了一个小时"));
    ok("pk.no-7", !pk.parkHit("想换车了"));
    ok("pk.no-8", !pk.parkHit("停好车吃饭"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("pk.count-2", pk.parkCount([mk("被贴条了", now), mk("挪车电话打不通", now - 1000)], now), 2);
    eq("pk.count-0", pk.parkCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接停车的烦；≥2 次=递终点；0 次=空串
    ok("pk.note-1", (await checkTopicPrompt("park", pk, [mk("被贴条了", now)], now)).startsWith("\n\n【他停车之苦】先接停车的烦"));
    ok("pk.note-2", pk.note([mk("被贴条了", now), mk("挪车电话打不通", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("pk.note-0", pk.note([mk("到家了", now - 60000)], now), "");
  });


  // ---- 22w. overshot.js：她接他坐过站（v1.129.0）----
  asyncTests.push(async () => {
    const os = require("../miniprogram/utils/topics/overshot.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：坐过站 / 坐反 / 下错站 / 多坐 / 过站 / 余威 / 错方向 / 公交坐反
    ok("os.hit-1", os.overshotHit("坐过站了"));
    ok("os.hit-2", os.overshotHit("地铁坐反方向了"));
    ok("os.hit-3", os.overshotHit("下错站了"));
    ok("os.hit-4", os.overshotHit("多坐了一站"));
    ok("os.hit-5", os.overshotHit("玩着手机过站了"));
    ok("os.hit-6", os.overshotHit("刚才坐过站白走了两公里"));
    ok("os.hit-7", os.overshotHit("车坐错方向了"));
    ok("os.hit-8", os.overshotHit("公交坐反了"));
    // 排除：解决态 / 票归 ticket / 经过站误中 / 聊别人 / 顺路中性
    ok("os.no-1", !os.overshotHit("到站了马上出来"));
    ok("os.no-2", !os.overshotHit("赶上了没耽误"));
    ok("os.no-3", !os.overshotHit("抢票又没抢到"));
    ok("os.no-4", !os.overshotHit("地铁经过站牌"));
    ok("os.no-5", !os.overshotHit("他坐过站了吧"));
    ok("os.no-6", !os.overshotHit("买票买错了"));
    ok("os.no-7", !os.overshotHit("到家了"));
    ok("os.no-8", !os.overshotHit("今天坐地铁挺顺"));
    // 计数：窗口内 2 命中 / 0 命中
    eq("os.count-2", os.overshotCount([mk("坐过站了", now), mk("还坐反了车", now - 1000)], now), 2);
    eq("os.count-0", os.overshotCount([mk("到家了", now - 60000)], now), 0);
    // note 分级：1 次=接坐错的懵；≥2 次=递终点；0 次=空串
    ok("os.note-1", (await checkTopicPrompt("overshot", os, [mk("坐过站了", now)], now)).startsWith("\n\n【他坐过站】先接坐错车的懵"));
    ok("os.note-2", os.note([mk("坐过站了", now), mk("还坐反了车", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("os.note-0", os.note([mk("到家了", now - 60000)], now), "");
  });

  // ---- 22x. elevator.js：她接他电梯之苦（v1.130.0）----
  asyncTests.push(async () => {
    const el = require("../miniprogram/utils/topics/elevator.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("el.hit-1", el.elevatorHit("等了十分钟电梯还没来，一层一停我服了"));
    ok("el.hit-2", el.elevatorHit("早高峰电梯真慢"));
    ok("el.hit-3", el.elevatorHit("挤电梯挤到手机都掏不出来"));
    ok("el.hit-4", el.elevatorHit("被困电梯里了，警铃按了没人应"));
    ok("el.hit-5", el.elevatorHit("电梯一晃一晃的，吓得我腿软"));
    ok("el.hit-6", el.elevatorHit("电梯急停了一下"));
    ok("el.hit-7", el.elevatorHit("电梯满员直通顶楼"));
    ok("el.hit-8", el.elevatorHit("电梯超重响个不停"));
    ok("el.no-1", !el.elevatorHit("电梯坏了爬了十八楼")); // 设备停摆归 utility
    ok("el.no-2", !el.elevatorHit("电梯停了物业在修")); // 同上
    ok("el.no-3", !el.elevatorHit("要是这楼装个电梯多好")); // 愿望语境
    ok("el.no-4", !el.elevatorHit("他家电梯真高级")); // 聊别人
    ok("el.no-5", !el.elevatorHit("电梯修好了舒服了")); // 解决态
    ok("el.no-6", !el.elevatorHit("电梯到了快走吧")); // 到达中性
    ok("el.no-7", !el.elevatorHit("困了先睡吧明天再说")); // 「困」单字语义杂
    ok("el.no-8", !el.elevatorHit("被困电梯里终于被救出来了")); // 解决态
    eq("el.count-2", el.elevatorCount([mk("被困电梯里了", now), mk("困在电梯里出不去", now - 1000)], now), 2);
    eq("el.count-0", el.elevatorCount([mk("电梯到了快走吧", now - 60000)], now), 0);
    // note 分级：1 次=接电梯的苦+实用自救招；≥2 次=递终点；0 次=空串
    ok("el.note-1", (await checkTopicPrompt("elevator", el, [mk("挤电梯挤到手机都掏不出来", now)], now)).startsWith("\n\n【他电梯之苦】先接电梯的苦"));
    ok("el.note-2", el.note([mk("被困电梯里了", now), mk("困在电梯里出不去", now - 1000)], now).indexOf("隔着电梯门") > 0);
    eq("el.note-0", el.note([mk("电梯到了快走吧", now - 60000)], now), "");
  });

  // ---- 22y. powerbank.js：她接他共享充电宝之苦（v1.131.0）----
  asyncTests.push(async () => {
    const pb = require("../miniprogram/utils/topics/powerbank.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：共享租赁语境各形态
    ok("pb.hit-1", pb.powerbankHit("共享充电宝忘还了，扣了99"));
    ok("pb.hit-2", pb.powerbankHit("充电宝还了还在扣，人都到家了"));
    ok("pb.hit-3", pb.powerbankHit("借充电宝的时候满街都是，还的时候一路灰的"));
    ok("pb.hit-4", pb.powerbankHit("充电宝柜机全满，还不了急死了"));
    ok("pb.hit-5", pb.powerbankHit("手机快没电了，扫了个充电宝押金又涨"));
    ok("pb.hit-6", pb.powerbankHit("充电宝找不到还的地方"));
    ok("pb.hit-7", pb.powerbankHit("租个充电宝这么贵，计费看不懂"));
    // 排除：解决态/购买中性/设备之锅/聊别人/语义杂
    ok("pb.no-1", !pb.powerbankHit("客服把多扣的退回来了")); // 解决态
    ok("pb.no-2", !pb.powerbankHit("我买了个新充电宝自带出门")); // 购买+正面习惯
    ok("pb.no-3", !pb.powerbankHit("充电宝没电了先歇会儿")); // 设备中性
    ok("pb.no-4", !pb.powerbankHit("她充电宝都买三个了")); // 聊别人
    ok("pb.no-5", !pb.powerbankHit("充电线要摆角度才充得进")); // 设备之锅归 charging
    ok("pb.no-6", !pb.powerbankHit("工资被扣了绩效")); // 「扣」单字语义杂
    // 窗口计数
    eq("pb.count-2", pb.powerbankCount([mk("共享充电宝忘还扣了99", now), mk("充电宝还了还在扣", now - 1000)], now), 2);
    eq("pb.count-0", pb.powerbankCount([mk("我买了个新充电宝", now - 60000)], now), 0);
    // note 分级：1 次=接扣费的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("pb.note-1", (await checkTopicPrompt("powerbank", pb, [mk("共享充电宝忘还扣了99", now)], now)).startsWith("\n\n【他共享充电宝之苦】先接扣费的冤"));
    ok("pb.note-2", pb.note([mk("充电宝还了还在扣", now), mk("充电宝还不了满柜机", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("pb.note-0", pb.note([mk("我买了个新充电宝", now - 60000)], now), "");
  });

  // ---- 22z. autorenew.js：她接他自动续费之苦（v1.132.0）----
  asyncTests.push(async () => {
    const ar = require("../miniprogram/utils/topics/autorenew.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：订阅扣款语境各形态
    ok("ar.hit-1", ar.autorenewHit("视频会员又自动续费了，烦死了"));
    ok("ar.hit-2", ar.autorenewHit("忘了关自动续费，被扣了25"));
    ok("ar.hit-3", ar.autorenewHit("找不到取消自动续费的入口在哪"));
    ok("ar.hit-4", ar.autorenewHit("开了个月卡结果被扣了年费的钱"));
    ok("ar.hit-5", ar.autorenewHit("莫名扣款，一查是订阅在续费"));
    ok("ar.hit-6", ar.autorenewHit("免密支付又被扣了，视频会员的"));
    ok("ar.hit-7", ar.autorenewHit("这个月年费又白扣了"));
    // 排除：解决态/需求中性/聊别人/语义杂
    ok("ar.no-1", !ar.autorenewHit("客服把当月扣的退回来了")); // 解决态
    ok("ar.no-2", !ar.autorenewHit("我把自动续费关掉了，安心了")); // 解决态
    ok("ar.no-3", !ar.autorenewHit("视频会员马上到期，该续费了")); // 续费是需求不是苦
    ok("ar.no-4", !ar.autorenewHit("他自动续费都忘了关好几次")); // 聊别人
    ok("ar.no-5", !ar.autorenewHit("工资被扣了绩效")); // 「扣」单字语义杂
    ok("ar.no-6", !ar.autorenewHit("我去那个UP主的页面订阅了一下")); // 「订阅」单字语义杂
    // 窗口计数
    eq("ar.count-2", ar.autorenewCount([mk("视频会员又自动续费了", now), mk("忘了关自动续费被扣了25", now - 1000)], now), 2);
    eq("ar.count-0", ar.autorenewCount([mk("我去UP主页面订阅了一下", now - 60000)], now), 0);
    // note 分级：1 次=接被扣的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("ar.note-1", (await checkTopicPrompt("autorenew", ar, [mk("视频会员又自动续费了", now)], now)).startsWith("\n\n【他自动续费之苦】先接被扣的冤"));
    ok("ar.note-2", ar.note([mk("视频会员又自动续费了", now), mk("莫名扣款一查是订阅", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("ar.note-0", ar.note([mk("我去UP主页面订阅了一下", now - 60000)], now), "");
  });

  // ---- 22aa. taxi.js：她接他打车之苦（v1.133.0）----
  asyncTests.push(async () => {
    const tx = require("../miniprogram/utils/topics/taxi.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：打车服务语境各形态
    ok("tx.hit-1", tx.taxiHit("司机绕路，20分钟的路走成40分钟"));
    ok("tx.hit-2", tx.taxiHit("等车十分钟了车还在地图上画圈"));
    ok("tx.hit-3", tx.taxiHit("下雨天加价翻倍不坐也得坐"));
    ok("tx.hit-4", tx.taxiHit("拼车进了个满载的人贴人"));
    ok("tx.hit-5", tx.taxiHit("师傅开到一半取消订单又派个更远的"));
    ok("tx.hit-6", tx.taxiHit("被司机宰了，不打表看着给"));
    ok("tx.hit-7", tx.taxiHit("这单打车贵了一半，不知道绕哪去了"));
    // 排除：解决态/正面态/购车语境/公共交通/聊别人
    ok("tx.no-1", !tx.taxiHit("到了，司机人不错挺顺利")); // 解决态+正面
    ok("tx.no-2", !tx.taxiHit("我想买辆车代步")); // 购车语境
    ok("tx.no-3", !tx.taxiHit("地铁挤成相片")); // 公共交通归 commute
    ok("tx.no-4", !tx.taxiHit("她打车来接我了")); // 聊别人
    ok("tx.no-5", !tx.taxiHit("加价三千也没抢到票")); // 黄牛加价归 ticket 防撞
    ok("tx.no-6", !tx.taxiHit("下雨天在家画画")); // 「雨天」单字中性
    // 窗口计数
    eq("tx.count-2", tx.taxiCount([mk("司机绕路贵了一半", now), mk("等车十分钟还在画圈", now - 1000)], now), 2);
    eq("tx.count-0", tx.taxiCount([mk("打车去超市挺顺利", now - 60000)], now), 0);
    // note 分级：1 次=接绕路被宰的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("tx.note-1", (await checkTopicPrompt("taxi", tx, [mk("司机绕路贵了一半", now)], now)).startsWith("\n\n【他打车之苦】先接绕路被宰的冤"));
    ok("tx.note-2", tx.note([mk("司机绕路贵了一半", now), mk("等车十分钟还在画圈", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("tx.note-0", tx.note([mk("打车去超市挺顺利", now - 60000)], now), "");
  });

  // ---- 22bb. photo.js：她接他拍照翻车之苦（v1.134.0）----
  asyncTests.push(async () => {
    const ph = require("../miniprogram/utils/topics/photo.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：拍照翻车各形态
    ok("ph.hit-1", ph.photoHit("拍了三十张全是糊的")); // 拍…糊（gap 8 内）
    ok("ph.hit-2", ph.photoHit("逆光拍的人黑成一片")); // 逆光裸收
    ok("ph.hit-3", ph.photoHit("这相机拍出来全是废片")); // 废片裸收
    ok("ph.hit-4", ph.photoHit("手抖拍虚了，焦都没对上")); // 手抖+拍虚
    ok("ph.hit-5", ph.photoHit("照片删不动，挑不出一张能发的")); // 照片+删不动+挑不出
    ok("ph.hit-6", ph.photoHit("拍不出一张能发的，白来一趟")); // 拍…不出
    ok("ph.hit-7", ph.photoHit("跑焦了，人像糊成一团")); // 跑焦裸收
    // 排除：解决态/正面态/聊别人/中性/语义杂
    ok("ph.no-1", !ph.photoHit("今天出片了，发朋友圈了")); // 解决态
    ok("ph.no-2", !ph.photoHit("修好了，精修挺好看")); // 解决态
    ok("ph.no-3", !ph.photoHit("她拍照好看，教教我")); // 聊别人
    ok("ph.no-4", !ph.photoHit("周末一起去拍照呀")); // 「拍照」单字中性
    ok("ph.no-5", !ph.photoHit("脑子糊了想不动了")); // 「糊」语义杂
    ok("ph.no-6", !ph.photoHit("别拿这事儿糊弄我")); // 糊弄防误杀
    ok("ph.no-7", !ph.photoHit("这条新闻被曝光了")); // 曝光=爆料语义不裸收
    // 窗口计数
    eq("ph.count-2", ph.photoCount([mk("拍的全是糊的", now), mk("逆光黑成一片", now - 1000)], now), 2);
    eq("ph.count-0", ph.photoCount([mk("一起拍照挺开心", now - 60000)], now), 0);
    // note 分级：1 次=接废片的冤+实用动作；≥2 次=递终点；0 次=空串
    ok("ph.note-1", (await checkTopicPrompt("photo", ph, [mk("拍的全是糊的", now)], now)).startsWith("\n\n【他拍照之苦】先接废片的冤"));
    ok("ph.note-2", ph.note([mk("拍的全是糊的", now), mk("逆光黑成一片", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("ph.note-0", ph.note([mk("一起拍照挺开心", now - 60000)], now), "");
  });

  // ---- 22cc. bike.js：她接他共享单车之苦（v1.135.0）----
  asyncTests.push(async () => {
    const bk = require("../miniprogram/utils/topics/bike.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：共享单车服务语境各形态
    ok("bk.hit-1", bk.bikeHit("车还了，计费没关一直在跑")); // 计费+没关
    ok("bk.hit-2", bk.bikeHit("扫了三辆都是坏的，锁不上")); // 扫了三辆+锁不上
    ok("bk.hit-3", bk.bikeHit("找不到还车点，绕了半天")); // 找不到+还车点
    ok("bk.hit-4", bk.bikeHit("出了运营区，扣了调度费")); // 运营区+调度费
    ok("bk.hit-5", bk.bikeHit("单车忘还了，扣了十五")); // 忘还+单车…扣
    ok("bk.hit-6", bk.bikeHit("小蓝车扫不开，换一辆还是坏的")); // 扫不开
    ok("bk.hit-7", bk.bikeHit("共享单车又涨价，骑一趟比公交贵")); // 单车…涨
    // 排除：解决态/正面态/还款语境/聊别人/中性
    ok("bk.no-1", !bk.bikeHit("还完了，挺顺利到家")); // 解决态
    ok("bk.no-2", !bk.bikeHit("调度费退回来了")); // 解决态
    ok("bk.no-3", !bk.bikeHit("这个月花呗没还上")); // 还款语境归 tight/owe
    ok("bk.no-4", !bk.bikeHit("她骑车来接我了")); // 聊别人
    ok("bk.no-5", !bk.bikeHit("骑单车上班出了身汗挺舒服")); // 运动正面态
    ok("bk.no-6", !bk.bikeHit("地铁挤成相片")); // 公共交通归 commute
    ok("bk.no-7", !bk.bikeHit("周末想买辆自行车")); // 购车语境
    // 窗口计数
    eq("bk.count-2", bk.bikeCount([mk("计费没关一直在跑", now), mk("找不到还车点", now - 1000)], now), 2);
    eq("bk.count-0", bk.bikeCount([mk("骑单车挺舒服", now - 60000)], now), 0);
    // note 分级：1 次=接被扣的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("bk.note-1", (await checkTopicPrompt("bike", bk, [mk("计费没关一直在跑", now)], now)).startsWith("\n\n【他单车之苦】先接被扣的冤"));
    ok("bk.note-2", bk.note([mk("计费没关一直在跑", now), mk("找不到还车点", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("bk.note-0", bk.note([mk("骑单车挺舒服", now - 60000)], now), "");
  });

  // ---- 22dd. net.js：她接他断网卡顿之苦（v1.136.0）----
  asyncTests.push(async () => {
    const nt = require("../miniprogram/utils/topics/net.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：断网卡顿语境各形态
    ok("nt.hit-1", nt.netHit("家里Wi-Fi突然断了")); // Wi-Fi 裸收
    ok("nt.hit-2", nt.netHit("打游戏300延迟，一把没赢")); // 游戏+延迟
    ok("nt.hit-3", nt.netHit("视频通话卡成PPT，对不上口型")); // 视频+卡成
    ok("nt.hit-4", nt.netHit("下载一直转圈，半天不动")); // 下载+转圈
    ok("nt.hit-5", nt.netHit("流量又超了，扣了十五")); // 流量超
    ok("nt.hit-6", nt.netHit("光猫红灯闪了，网全断")); // 光猫裸收
    ok("nt.hit-7", nt.netHit("家里网太卡，视频都看不了")); // 网+太卡
    // 不命中：解决态/硬件名/聊别人/邻域
    ok("nt.no-1", !nt.netHit("网好了，重启路由器就好了")); // 解决态
    ok("nt.no-2", !nt.netHit("现在挺流畅的，一点不卡")); // 正面态
    ok("nt.no-3", !nt.netHit("她那边断网了，联系不上")); // 聊别人
    ok("nt.no-4", !nt.netHit("这个网卡怎么样")); // 网卡是硬件
    ok("nt.no-5", !nt.netHit("游戏又连跪了，心态崩了")); // 连跪归 lose，心态崩无网前缀
    ok("nt.no-6", !nt.netHit("地铁里信号不太好")); // 信号+差不绑（通勤语境）
    ok("nt.no-7", !nt.netHit("充完电满格了")); // 满格无信号前缀
    // 窗口计数
    eq("nt.count-2", nt.netCount([mk("家里Wi-Fi断了", now), mk("游戏300延迟", now - 1000)], now), 2);
    eq("nt.count-0", nt.netCount([mk("现在挺流畅的", now - 60000)], now), 0);
    // note 分级：1 次=接断网的冤+实用排查招；≥2 次=递终点；0 次=空串
    ok("nt.note-1", (await checkTopicPrompt("net", nt, [mk("家里Wi-Fi断了", now)], now)).startsWith("\n\n【他网之苦】先接断网的冤"));
    ok("nt.note-2", nt.note([mk("家里Wi-Fi断了", now), mk("游戏300延迟", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("nt.note-0", nt.note([mk("现在挺流畅的", now - 60000)], now), "");
  });

  // ---- 22de. fix.js：她接他维修被宰之苦（v1.137.0）----
  asyncTests.push(async () => {
    const fx = require("../miniprogram/utils/topics/fix.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：维修被宰语境各形态
    ok("fx.hit-1", fx.fixHit("洗衣机坏了，一缸衣服还泡着")); // 家电+坏
    ok("fx.hit-2", fx.fixHit("热水器不制热了，冬天没法洗澡")); // 家电+不制热
    ok("fx.hit-3", fx.fixHit("维修报价六百，零件才八十")); // 维修+报价
    ok("fx.hit-4", fx.fixHit("师傅张口工费三百，比零件还贵")); // 工费裸收
    ok("fx.hit-5", fx.fixHit("售后来回踢皮球，没人管")); // 售后+踢皮球
    ok("fx.hit-6", fx.fixHit("空调维修被宰了，小零件收四百")); // 维修+被宰
    ok("fx.hit-7", fx.fixHit("洗碗机罢工三天，碗堆成山")); // 家电+罢工
    // 不命中：解决态/购买语境/聊别人/邻域
    ok("fx.no-1", !fx.fixHit("洗衣机修好了，终于能用了")); // 解决态
    ok("fx.no-2", !fx.fixHit("空调挺凉快，制冷很好")); // 正面态
    ok("fx.no-3", !fx.fixHit("新买的冰箱到了，以旧换新挺划算")); // 购买语境
    ok("fx.no-4", !fx.fixHit("热水器换新的了，热得快")); // 换新正面态
    ok("fx.no-5", !fx.fixHit("他说他家空调坏了半天")); // 聊别人
    ok("fx.no-6", !fx.fixHit("我去装修房子看了半天建材")); // 装修不领家电不收
    ok("fx.no-7", !fx.fixHit("上门取快递的到了，签收一下")); // 上门费≠上门
    // 窗口计数
    eq("fx.count-2", fx.fixCount([mk("洗衣机坏了", now), mk("维修报价六百", now - 1000)], now), 2);
    eq("fx.count-0", fx.fixCount([mk("洗衣机修好了", now - 60000)], now), 0);
    // note 分级：1 次=接被宰的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("fx.note-1", (await checkTopicPrompt("fix", fx, [mk("洗衣机坏了", now)], now)).startsWith("\n\n【他修之苦】先接被宰的冤"));
    ok("fx.note-2", fx.note([mk("洗衣机坏了", now), mk("维修报价六百", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("fx.note-0", fx.note([mk("洗衣机修好了", now - 60000)], now), "");
  });

  // ---- 22df. job.js：她接他求职被拒之苦（v1.138.0）----
  asyncTests.push(async () => {
    const jb = require("../miniprogram/utils/topics/job.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：求职被拒语境各形态
    ok("jb.hit-1", jb.jobHit("简历投了二十家没一个回的")); // 简历+没一个回
    ok("jb.hit-2", jb.jobHit("面试又被刷了，二面挂了")); // 面试+挂了
    ok("jb.hit-3", jb.jobHit("投出去全石沉大海，连拒信都没有")); // 裸收
    ok("jb.hit-4", jb.jobHit("offer黄了，入职前一天人家毁约")); // offer+黄了
    ok("jb.hit-5", jb.jobHit("笔试没过，都没进面")); // 笔试+没过
    ok("jb.hit-6", jb.jobHit("投了三份已读不回")); // 投了+已读不回
    ok("jb.hit-7", jb.jobHit("终面被拒了，面了四轮")); // 面试+被拒
    // 不命中：解决态/等待期/裁员/聊别人/邻域
    ok("jb.no-1", !jb.jobHit("面试过了，等offer里")); // 解决态
    ok("jb.no-2", !jb.jobHit("拿到offer了，下月入职")); // 正面态
    ok("jb.no-3", !jb.jobHit("面试完了等通知，挺顺利的")); // 等待期归waiting
    ok("jb.no-4", !jb.jobHit("他被裁了，公司裁员整层都散了")); // 裁员排除
    ok("jb.no-5", !jb.jobHit("她说她面试过了，恭喜她")); // 聊别人
    ok("jb.no-6", !jb.jobHit("想辞职不想干了，跳槽得了")); // 辞职念头归quit
    ok("jb.no-7", !jb.jobHit("明天要面试，背背自我介绍")); // 备考过程归study
    // 窗口计数
    eq("jb.count-2", jb.jobCount([mk("二面挂了", now), mk("投了二十家没回", now - 1000)], now), 2);
    eq("jb.count-0", jb.jobCount([mk("面试过了等通知", now - 60000)], now), 0);
    // note 分级：1 次=接被拒的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("jb.note-1", (await checkTopicPrompt("job", jb, [mk("二面挂了", now)], now)).startsWith("\n\n【他求之苦】先接被拒的冤"));
    ok("jb.note-2", jb.note([mk("二面挂了", now), mk("投了没回", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("jb.note-0", jb.note([mk("面试过了", now - 60000)], now), "");
  });

  // ---- 22dg. pc.js：她接他电脑罢工之苦（v1.140.0 让路 wasted：只管机器趴窝账）----
  asyncTests.push(async () => {
    const pc = require("../miniprogram/utils/topics/pc.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：机器趴窝语境各形态（蓝屏/死机/闪退/没保存/文件丢已让路 wasted，见 22dh）
    ok("pc.hit-1", pc.pcHit("电脑卡死了，急死了")); // 电脑+卡死
    ok("pc.hit-2", pc.pcHit("笔记本开不了机了")); // 笔记本+开不了机
    ok("pc.hit-3", pc.pcHit("电脑崩了，重启也没用")); // 电脑+崩了
    ok("pc.hit-4", pc.pcHit("电脑跑不动了，开个网页都转圈")); // 电脑+跑不动
    ok("pc.hit-5", pc.pcHit("主机烧了")); // 主机+烧了
    ok("pc.hit-6", pc.pcHit("电脑太卡了，动不动就卡住")); // 电脑+太卡/卡住
    ok("pc.hit-7", pc.pcHit("台式机花屏了，上周才修过")); // 台式机+花屏
    // 不命中：解决态/购买语境/聊别人/邻域
    ok("pc.no-1", !pc.pcHit("电脑修好了，重启就好了")); // 解决态
    ok("pc.no-2", !pc.pcHit("新买的电脑到了，挺流畅")); // 购买语境
    ok("pc.no-3", !pc.pcHit("他电脑坏了送去修了")); // 聊别人
    ok("pc.no-4", !pc.pcHit("天黑了屋里黑屏一片没开灯")); // 黑屏不裸收
    ok("pc.no-5", !pc.pcHit("我没保存他微信")); // 没保存归wasted域
    ok("pc.no-6", !pc.pcHit("打游戏300延迟又掉线了")); // 游戏/延迟归net
    ok("pc.no-7", !pc.pcHit("洗衣机坏了衣服泡一缸")); // 家电归fix
    // 窗口计数
    eq("pc.count-2", pc.pcCount([mk("电脑卡死了", now), mk("电脑还是卡住了", now - 1000)], now), 2);
    eq("pc.count-0", pc.pcCount([mk("电脑修好了", now - 60000)], now), 0);
    // note 分级：1 次=接罢工的冤+实用止损招；≥2 次=递终点；0 次=空串
    ok("pc.note-1", (await checkTopicPrompt("pc", pc, [mk("电脑卡死了", now)], now)).startsWith("\n\n【他电之苦】先接罢工的冤"));
    ok("pc.note-2", pc.note([mk("电脑卡死了", now), mk("电脑还是卡住了", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("pc.note-0", pc.note([mk("电脑修好了", now - 60000)], now), "");
  });

  // ---- 22dh. pc.js×wasted.js 让路边界（v1.140.0）：归零账归 wasted，机器趴窝账归 pc ----
  asyncTests.push(async () => {
    const pc = require("../miniprogram/utils/topics/pc.js");
    const wasted = require("../miniprogram/utils/topics/wasted.js");
    // 让路：归零账语境 pc 不接、wasted 接（WASTED_RE 裸收蓝屏/死机/闪退/没保存/白干）
    ok("pc-yield.lanping", !pc.pcHit("电脑蓝屏了稿子没保存") && wasted.wastedHit("电脑蓝屏了稿子没保存"));
    ok("pc-yield.siji", !pc.pcHit("电脑死机了，鼠标都动不了") && wasted.wastedHit("电脑死机了，鼠标都动不了"));
    ok("pc-yield.baocun", !pc.pcHit("画了三小时没保存，电脑崩了") && wasted.wastedHit("画了三小时没保存，电脑崩了"));
    ok("pc-yield.shantui", !pc.pcHit("软件闪退又闪退") && wasted.wastedHit("软件闪退又闪退"));
    ok("pc-yield.baigan", !pc.pcHit("文档丢了白干一下午") && wasted.wastedHit("文档丢了白干一下午"));
    // 反向确认：wasted 不抢机器趴窝账（卡死/开不了机不在 WASTED_RE）
    ok("pc-yield.reverse", !wasted.wastedHit("电脑卡死了") && !wasted.wastedHit("笔记本开不了机了"));
    const now = Date.now();
    const history = [{ role: "user", content: "电脑蓝屏了稿子没保存", ts: now }];
    const ing = await chatFlow.buildPayload({ personaPrompt: "" }, history, null, "", now);
    const system = asm.assemble(ing.core, ing.softs).sys; // v1.423.0 原料经服务端拼装
    const expected = wasted.note(history, now);
    ok("payload.pc-yields-to-wasted", expected.length > 0 && system.includes(expected) && !system.includes("【他电之苦】"));
  });

  // ---- 22di. storage.js：她接他手机存储告急之苦（v1.141.0）----
  asyncTests.push(async () => {
    const storage = require("../miniprogram/utils/topics/storage.js");
    const photo = require("../miniprogram/utils/topics/photo.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：存苦高置信词（裸收 + 领着主语）
    ok("storage.hit-1", storage.storageHit("手机内存满了，照片都没法拍了")); // 手机+内存+满
    ok("storage.hit-2", storage.storageHit("存储空间不足，App都装不下了")); // 裸收
    ok("storage.hit-2b", storage.storageHit("存储空间不足App装不下了")); // 装不下了不踩装下了排除
    ok("storage.hit-3", storage.storageHit("微信缓存几十个G清不掉")); // 缓存+清不掉
    ok("storage.hit-4", storage.storageHit("清了一遍缓存，过两天又满了")); // 徒劳打转（桥可跨逗号）
    ok("storage.hit-5", storage.storageHit("换个手机太麻烦了，数据怕丢")); // 换机迁移
    ok("storage.hit-6", storage.storageHit("手机空间不够了，微信都打不开")); // 手机+空间+不够
    ok("storage.hit-7", storage.storageHit("内存爆了，一直在转圈")); // 裸收
    // 不命中：解决态/购买语境/硬件语境/聊别人/邻域
    ok("storage.no-1", !storage.storageHit("缓存清完了，腾出20G")); // 解决态
    ok("storage.no-2", !storage.storageHit("买了新手机，内存大多了")); // 购买语境
    ok("storage.no-3", !storage.storageHit("想买个手机内存大点的")); // 想买
    ok("storage.no-4", !storage.storageHit("内存卡坏了照片读不出来")); // 内存卡硬件语境
    ok("storage.no-5", !storage.storageHit("我哥手机内存满了，让我帮他看看")); // 聊别人
    ok("storage.no-6", !storage.storageHit("手机屏幕摔碎了")); // 摔碎屏归phone
    ok("storage.no-7", !storage.storageHit("照片糊了删不动")); // 拍废的片子归photo
    // 让路交叉：photo 接拍废的片子、不抢存苦账（防双注入，教训同 v1.140 pc×wasted）
    ok("storage-yield.photo", photo.photoHit("照片糊了删不动") && !photo.photoHit("手机内存满了"));
    // 窗口计数
    eq("storage.count-2", storage.storageCount([mk("手机内存满了", now), mk("微信缓存还是清不掉", now - 1000)], now), 2);
    eq("storage.count-0", storage.storageCount([mk("缓存清完了", now - 60000)], now), 0);
    // note 分级：1 次=接删的肉疼+实用止损招；≥2 次=递终点；0 次=空串
    ok("storage.note-1", (await checkTopicPrompt("storage", storage, [mk("手机内存满了", now)], now)).startsWith("\n\n【他存之苦】先接删的肉疼"));
    ok("storage.note-2", storage.note([mk("手机内存满了", now), mk("微信缓存还是清不掉", now - 1000)], now).indexOf("他连着在说") > 0);
    eq("storage.note-0", storage.note([mk("缓存清完了", now - 60000)], now), "");
  });

  // ---- 22dj. printer.js：她接他打印机罢工之苦（v1.142.0）----
  asyncTests.push(async () => {
    const printer = require("../miniprogram/utils/topics/printer.js");
    const pc = require("../miniprogram/utils/topics/pc.js");
    const photo = require("../miniprogram/utils/topics/photo.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：印苦高置信词（裸收 + 领着主语 + 打出来锚）
    ok("printer.hit-1", printer.printerHit("打印机又卡纸了")); // 打印机+卡
    ok("printer.hit-2", printer.printerHit("没墨了打出来全是白的")); // 裸收没墨
    ok("printer.hit-3", printer.printerHit("硒鼓用完了换一个两百多")); // 裸收硒鼓
    ok("printer.hit-4", printer.printerHit("打印机连不上电脑一直脱机")); // 连不上+裸收脱机
    ok("printer.hit-5", printer.printerHit("打出来全是歪的一道一道")); // 打出来锚（无打印二字）
    ok("printer.hit-6", printer.printerHit("打印稿颜色跟屏幕上差十万八千里全是色差")); // 裸收色差
    ok("printer.hit-7", printer.printerHit("加墨加一次五六十真坑")); // 裸收加墨
    ok("printer.hit-8", printer.printerHit("上周打印机卡纸害我交稿差点迟到")); // 过去时不排除（余威）
    // 不命中：解决态/购买语境/聊别人/中性提及/邻域
    ok("printer.no-1", !printer.printerHit("终于打好了不卡了")); // 解决态
    ok("printer.no-2", !printer.printerHit("修好了清晰多了")); // 解决态
    ok("printer.no-3", !printer.printerHit("换了新墨盒挺清楚的")); // 换墨盒+正面态
    ok("printer.no-4", !printer.printerHit("想买个打印机放家里")); // 购买语境
    ok("printer.no-5", !printer.printerHit("新打印机就是好使")); // 购买语境
    ok("printer.no-6", !printer.printerHit("我姐打印店里上班")); // 聊别人
    ok("printer.no-7", !printer.printerHit("公司打印机随便用")); // 中性提及（无苦态）
    ok("printer.no-8", !printer.printerHit("我把合同打印出来签了")); // 打印动作（无苦态）
    ok("printer.no-9", !printer.printerHit("Wi-Fi连不上了")); // 断网归net
    // 分工交叉：pc 管电脑趴窝不抢打印设备；photo 管拍废的片子不抢打印出来糊
    ok("printer-x.pc", pc.pcHit("电脑卡死了开不了机") && !pc.pcHit("打印机卡纸了"));
    ok("printer-x.photo", photo.photoHit("照片糊得删不动") && printer.printerHit("照片打印出来糊成一片"));
    // 窗口计数
    eq("printer.count-2", printer.printerCount([mk("打印机又卡纸了", now), mk("卡纸抽出来一半撕滚轮里了", now - 1000)], now), 2);
    eq("printer.count-0", printer.printerCount([mk("终于打好了", now - 60000)], now), 0);
    // note 分级：1 次=接专挑急时卡的烦+实用止损招；≥2 次=递终点；0 次=空串
    ok("printer.note-1", (await checkTopicPrompt("printer", printer, [mk("打印机卡纸了", now)], now)).startsWith("\n\n【他印之苦】先接专挑急时卡的烦"));
    ok("printer.note-2", printer.note([mk("打印机又卡纸了", now), mk("越弄越糟", now - 1000)], now).indexOf("打印机救回来了跟我说一声") > 0);
    eq("printer.note-0", printer.note([mk("终于打好了", now - 60000)], now), "");
  });

  // ---- 22dk. roommate.js：她接他室友合租之苦（v1.143.0）----
  asyncTests.push(async () => {
    const roommate = require("../miniprogram/utils/topics/roommate.js");
    const neighbor = require("../miniprogram/utils/topics/neighbor.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：合租苦高置信词（领主语 + 苦态链）
    ok("roommate.hit-1", roommate.roommateHit("我的室友又开始半夜打游戏外放了")); // 领主语+外放
    ok("roommate.hit-2", roommate.roommateHit("室友的垃圾堆了三天都不倒")); // 垃圾链
    ok("roommate.hit-3", roommate.roommateHit("合租真是太糟了天天抢厕所")); // 合租+糟
    ok("roommate.hit-4", roommate.roommateHit("室友把她男朋友带回来过夜")); // 带人回来
    ok("roommate.hit-5", roommate.roommateHit("室友把我冰箱里贴名字的酸奶吃了")); // 冰箱被吃
    ok("roommate.hit-6", roommate.roommateHit("跟室友抢厕所抢到迟到")); // 抢厕所
    ok("roommate.hit-7", roommate.roommateHit("室友在屋里抽烟满屋子味")); // 烟
    ok("roommate.hit-8", roommate.roommateHit("上周室友看剧外放吵得我没睡好")); // 过去时不排除（余威）
    // 不命中：正面态/解决态/离场态/否定态/聊别人/中性提及/邻域
    ok("roommate.no-1", !roommate.roommateHit("我室友人挺好的")); // 正面态
    ok("roommate.no-2", !roommate.roommateHit("遇到个神仙室友")); // 神仙=正面
    ok("roommate.no-3", !roommate.roommateHit("跟室友说好了轮流拖地")); // 解决态
    ok("roommate.no-4", !roommate.roommateHit("室友搬走了终于能自己住了")); // 离场态
    ok("roommate.no-5", !roommate.roommateHit("我室友不吵不闹很安静")); // 否定态
    ok("roommate.no-6", !roommate.roommateHit("我姐的室友人不错")); // 聊别人
    ok("roommate.no-7", !roommate.roommateHit("我室友是湖南人")); // 中性提及（无苦态）
    ok("roommate.no-8", !roommate.roommateHit("新室友帮了我不少忙")); // 帮了我=正面
    ok("roommate.no-9", !roommate.roommateHit("楼上装修电钻吵死了")); // 楼上归neighbor（不同屋檐）
    ok("roommate.no-10", !roommate.roommateHit("电脑又卡死了")); // 电脑归pc
    // 分工交叉：vent 管对人的当场火气（兼容双注入=帮腔+懂账不冲突）；neighbor 管不同屋檐不抢同屋
    ok("roommate-x.vent", roommate.roommateHit("室友外放我受不了了") && vent.ventHit("室友外放我受不了了"));
    ok("roommate-x.neighbor", neighbor.neighborHit("楼上装修电钻吵死了") && !roommate.roommateHit("楼上装修电钻吵死了"));
    // 窗口计数
    eq("roommate.count-2", roommate.roommateCount([mk("室友外放吵死了", now), mk("室友的垃圾也不倒", now - 1000)], now), 2);
    eq("roommate.count-0", roommate.roommateCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接同屋檐的憋屈+实用止损招；≥2 次=递终点；0 次=空串
    ok("roommate.note-1", (await checkTopicPrompt("roommate", roommate, [mk("室友半夜外放", now)], now)).startsWith("\n\n【他室友之苦】先接同屋檐的憋屈"));
    ok("roommate.note-2", roommate.note([mk("室友外放吵死了", now), mk("室友的垃圾也不倒", now - 1000)], now).indexOf("这事了结了跟我说一声") > 0);
    eq("roommate.note-0", roommate.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22dl. pie.js：她接他领导画饼之苦（v1.144.0）----
  asyncTests.push(async () => {
    const pie = require("../miniprogram/utils/topics/pie.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const quit = require("../miniprogram/utils/topics/quit.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：画饼苦高置信词（裸专词 / 领主语+饼态 / 落空链 / 承诺延期链）
    ok("pie.hit-1", pie.pieHit("领导又画饼了")); // 裸「画饼」
    ok("pie.hit-2", pie.pieHit("又画大饼，工资一分没动")); // 画大饼（前桥逗号在饼后不跨苦态桥，裸词兜住）
    ok("pie.hit-3", pie.pieHit("领导说好的涨薪到现在没动静")); // 领主语+涨薪没动静
    ok("pie.hit-4", pie.pieHit("说好年后调薪又没兑现")); // 承诺延期链（桥内禁逗号）
    ok("pie.hit-5", pie.pieHit("年终奖到现在没影")); // 落空链
    ok("pie.hit-6", pie.pieHit("老板说以后给期权")); // 期权饼
    ok("pie.hit-7", pie.pieHit("开大会讲愿景讲了俩小时")); // 讲愿景裸收
    ok("pie.hit-8", pie.pieHit("上周画的饼到现在还没影")); // 过去时不排除（余威）
    // 不命中：解决态/正面态/聊别人/中性提及/离场态/否定态/邻域
    ok("pie.no-1", !pie.pieHit("涨薪到账了，开心")); // 解决态
    ok("pie.no-2", !pie.pieHit("年终奖发下来了")); // 解决态
    ok("pie.no-3", !pie.pieHit("领导答应的年终奖真给了")); // 兑现=解决态
    ok("pie.no-4", !pie.pieHit("我们领导人不错，有活真给")); // 正面态
    ok("pie.no-5", !pie.pieHit("我哥他们老板画饼画得凶")); // 聊别人
    ok("pie.no-6", !pie.pieHit("今天领导找我谈话了")); // 中性提及（无苦态）
    ok("pie.no-7", !pie.pieHit("离职了，那饼再大也不用吃了")); // 离场态
    ok("pie.no-8", !pie.pieHit("领导这次没画饼，直接给了调薪单")); // 否定态
    ok("pie.no-9", !pie.pieHit("投了十份简历都石沉大海")); // 求职归job
    ok("pie.no-10", !pie.pieHit("等绩效结果呢，还没出")); // 等结果归waiting
    // 分工交叉：vent 管对人的当场火气（双注入=帮腔+懂账不冲突）；quit 管纯辞职（无饼态不抢）
    ok("pie-x.vent", pie.pieHit("领导画饼气死我了") && vent.ventHit("领导画饼气死我了"));
    ok("pie-x.quit", quit.quitHit("不想干了想辞职") && !pie.pieHit("不想干了想辞职"));
    // 窗口计数
    eq("pie.count-2", pie.pieCount([mk("领导又画饼了", now), mk("说好的涨薪没动静", now - 1000)], now), 2);
    eq("pie.count-0", pie.pieCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接被吊着的憋屈+实用落纸招；≥2 次=递终点；0 次=空串
    ok("pie.note-1", (await checkTopicPrompt("pie", pie, [mk("领导又画饼了", now)], now)).startsWith("\n\n【他画饼之苦】先接被吊着的憋屈"));
    ok("pie.note-2", pie.note([mk("领导又画饼了", now), mk("涨薪没动静", now - 1000)], now).indexOf("涨薪到账跟我说一声") > 0);
    eq("pie.note-0", pie.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22dm. blame.js：她接他背锅之苦（v1.145.0）----
  asyncTests.push(async () => {
    const blame = require("../miniprogram/utils/topics/blame.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const selfmock = require("../miniprogram/utils/topics/selfmock.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：背锅苦高置信词（裸专词 / 领主语+锅态 / 错账指向 / 倒装 / 锅不该 / 无辜声明）
    ok("blame.hit-1", blame.blameHit("领导又把锅甩给我了")); // 领主语+甩给我
    ok("blame.hit-2", blame.blameHit("这锅不该我背")); // 锅不该链
    ok("blame.hit-3", blame.blameHit("老板让我背锅，明明是同事的数据错了")); // 裸背锅+明明句
    ok("blame.hit-4", blame.blameHit("替别人背黑锅，太冤了")); // 裸黑锅+冤死链
    ok("blame.hit-5", blame.blameHit("项目出了问题全算我头上")); // 错账指向链
    ok("blame.hit-6", blame.blameHit("不是我的错，但他们都赖我")); // 无辜声明+赖我
    ok("blame.hit-7", blame.blameHit("组里就找我顶罪")); // 裸顶罪
    ok("blame.hit-8", blame.blameHit("上周甩给我的锅到现在还没消")); // 倒装链+过去时余威
    // 不命中：厨房语境/真自责/解决态/否定态/聊别人/自嘲/邻域
    ok("blame.no-1", !blame.blameHit("锅里炖着排骨呢")); // 锅=厨房（单字不裸收）
    ok("blame.no-2", !blame.blameHit("新买的炒锅到了")); // 厨房
    ok("blame.no-3", !blame.blameHit("是我自己的问题，怪不得别人")); // 真自责→selfmock
    ok("blame.no-4", !blame.blameHit("怪我咯，谁让我手滑")); // 自嘲→selfmock
    ok("blame.no-5", !blame.blameHit("锅已经甩回去了，说清了")); // 解决态
    ok("blame.no-6", !blame.blameHit("他们没让我背这个")); // 否定态（桥内禁「没」）
    ok("blame.no-7", !blame.blameHit("我爸替他领导背过黑锅")); // 聊别人
    ok("blame.no-8", !blame.blameHit("锅我认了，下次注意")); // 接受态
    ok("blame.no-9", !blame.blameHit("面试挂了好难受")); // 结果归setback
    ok("blame.no-10", !blame.blameHit("文件没保存全没了")); // 白干归wasted
    // 分工交叉：vent 管当场火气（双注入=帮腔+懂账不冲突）；selfmock 管自嘲（真自责不接锅）
    ok("blame-x.vent", blame.blameHit("锅甩给我气死我了") && vent.ventHit("锅甩给我气死我了"));
    ok("blame-x.selfmock", selfmock.selfmockHit ? selfmock.selfmockHit("怪我咯，谁让我手滑") && !blame.blameHit("怪我咯，谁让我手滑") : !blame.blameHit("怪我咯，谁让我手滑"));
    // 窗口计数
    eq("blame.count-2", blame.blameCount([mk("领导又把锅甩给我了", now), mk("这锅不该我背", now - 1000)], now), 2);
    eq("blame.count-0", blame.blameCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接被冤的委屈+实用摆平招；≥2 次=递终点；0 次=空串
    ok("blame.note-1", (await checkTopicPrompt("blame", blame, [mk("领导又把锅甩给我了", now)], now)).startsWith("\n\n【他背锅之苦】先接被冤的委屈"));
    ok("blame.note-2", blame.note([mk("领导又把锅甩给我了", now), mk("这锅不该我背", now - 1000)], now).indexOf("这锅到底算谁的") > 0);
    eq("blame.note-0", blame.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22do. redo.js：她接他毙稿重做之苦（v1.146.0）----
  asyncTests.push(async () => {
    const redo = require("../miniprogram/utils/topics/redo.js");
    const wasted = require("../miniprogram/utils/topics/wasted.js");
    const setback = require("../miniprogram/utils/topics/setback.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：毙稿苦高置信词（裸被动毙/打回 + 领主语毙态 + 宾语不行链 + 版本循环 + 第几）
    ok("redo.hit-1", redo.redoHit("方案又被毙了")); // 裸被毙
    ok("redo.hit-2", redo.redoHit("领导看了半天说没感觉")); // 领主语+没感觉（玄学判定）
    ok("redo.hit-3", redo.redoHit("客户说差点意思")); // 领主语+差点意思
    ok("redo.hit-4", redo.redoHit("改到第八版了")); // 版本循环链
    ok("redo.hit-5", redo.redoHit("方案被打回重改")); // 裸打回
    ok("redo.hit-6", redo.redoHit("需求又被推翻了")); // 宾语链+推翻
    ok("redo.hit-7", redo.redoHit("总监让我重画")); // 领主语+让我重
    ok("redo.hit-8", redo.redoHit("这都第几版了")); // 第几链
    // 不命中：romance/setback 让路/wasted/解决态/游戏/聊别人/否定态/真自责
    ok("redo.no-1", !redo.redoHit("表白被拒了，好难受")); // romance→setback
    ok("redo.no-2", !redo.redoHit("面试被毙了")); // 面试毙→setback 域让路
    ok("redo.no-3", !redo.redoHit("她说对我没感觉")); // romance（她不在领主语）
    ok("redo.no-4", !redo.redoHit("文件没保存全没了")); // wasted 域
    ok("redo.no-5", !redo.redoHit("重做完了，这回过了")); // 解决态
    ok("redo.no-6", !redo.redoHit("游戏里这局重来")); // 游戏语境
    ok("redo.no-7", !redo.redoHit("读了三遍才看懂")); // 版本链只认改做画写弄
    ok("redo.no-8", !redo.redoHit("我同事的方案被毙了")); // 聊别人
    ok("redo.no-9", !redo.redoHit("领导没让我重做，让我先歇会")); // 否定态
    ok("redo.no-10", !redo.redoHit("是我自己的问题，没做好")); // 真自责→selfmock
    // 分工交叉：wasted 管心血归零（「被毙了重写」双注入不冲突）；setback 管结果落地（面试毙让路）
    ok("redo-x.wasted", redo.redoHit("方案被毙了重写吧") && wasted.wastedHit("方案被毙了重写吧"));
    ok("redo-x.setback", !redo.redoHit("面试被毙了") && setback.setbackHit ? setback.setbackHit("面试没过") : !redo.redoHit("面试被毙了"));
    // 窗口计数
    eq("redo.count-2", redo.redoCount([mk("方案又被毙了", now), mk("改到第八版了", now - 1000)], now), 2);
    eq("redo.count-0", redo.redoCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接被毙的憋屈+实用逼问招；≥2 次=递终点；0 次=空串
    ok("redo.note-1", (await checkTopicPrompt("redo", redo, [mk("方案又被毙了", now)], now)).startsWith("\n\n【他毙稿重做之苦】先接被毙的憋屈"));
    ok("redo.note-2", redo.note([mk("方案又被毙了", now), mk("这都第几版了", now - 1000)], now).indexOf("这版到底定不定得下来") > 0);
    eq("redo.note-0", redo.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22pl. plant.js：她接他养绿植之苦（v1.147.0）----
  asyncTests.push(async () => {
    const plant = require("../miniprogram/utils/topics/plant.js");
    const setback = require("../miniprogram/utils/topics/setback.js");
    const pet = require("../miniprogram/utils/topics/pet.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：绿植苦高置信词（专名苦态桥 + 叶子链 + 多肉黑话 + 浇水/忘浇 + 死亡链 + 阳台桥）
    ok("plant.hit-1", plant.plantHit("绿萝死了")); // 专名+死
    ok("plant.hit-2", plant.plantHit("我家绿萝又黄了两片叶子")); // 专名桥+黄
    ok("plant.hit-3", plant.plantHit("多肉化水了")); // 多肉黑话裸收
    ok("plant.hit-4", plant.plantHit("浇水浇多了烂根")); // 浇水链+烂根
    ok("plant.hit-5", plant.plantHit("出差回来忘了浇水全枯了")); // 忘浇链
    ok("plant.hit-6", plant.plantHit("养死了第三盆了")); // 死亡链
    ok("plant.hit-7", plant.plantHit("阳台的花全蔫了")); // 阳台桥+蔫
    ok("plant.hit-8", plant.plantHit("叶子黄了快掉光")); // 叶子链
    // 不命中：喜态/中立态/pet 让路/聊别人/秋天语境/头发/无苦态
    ok("plant.no-1", !plant.plantHit("绿萝发新芽了")); // 喜态
    ok("plant.no-2", !plant.plantHit("绿萝救活了")); // 救活态
    ok("plant.no-3", !plant.plantHit("想养盆绿萝")); // 还没养无苦
    ok("plant.no-4", !plant.plantHit("它蔫了不吃东西")); // pet 域（蔫不裸收）
    ok("plant.no-5", !plant.plantHit("鱼死了")); // 宠物→pet 域
    ok("plant.no-6", !plant.plantHit("我同事的绿萝养死了")); // 聊别人
    ok("plant.no-7", !plant.plantHit("秋天到了叶子黄了")); // 秋天语境
    ok("plant.no-8", !plant.plantHit("头发枯了毛躁")); // 发质不是植物
    ok("plant.no-9", !plant.plantHit("绿萝怎么养")); // 求教程无苦态
    ok("plant.no-10", !plant.plantHit("买盆绿萝真好看")); // 夸赞喜态
    // 分工交叉：setback「黄了」双命中（既成事实子串，v1.42 模糊带先例）；pet 分工边界
    ok("plant-x.setback", plant.plantHit("绿萝叶子黄了") && setback.setbackHit("绿萝叶子黄了")); // 双注入不冲突
    ok("plant-x.pet", !plant.plantHit("它蔫了不吃东西") && pet.petHit("它蔫了不吃东西")); // pet 地盘
    // 窗口计数
    eq("plant.count-2", plant.plantCount([mk("绿萝死了", now), mk("叶子黄了快掉光", now - 1000)], now), 2);
    eq("plant.count-0", plant.plantCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接心疼+实用停水招；≥2 次=递终点；0 次=空串
    ok("plant.note-1", (await checkTopicPrompt("plant", plant, [mk("绿萝死了", now)], now)).startsWith("\n\n【他养绿植之苦】先接心疼"));
    ok("plant.note-2", plant.note([mk("绿萝死了", now), mk("养死了第三盆了", now - 1000)], now).indexOf("我陪你盯着") > 0);
    eq("plant.note-0", plant.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22ev. ev.js：她接他电动车之苦（v1.148.0）----
  asyncTests.push(async () => {
    const ev = require("../miniprogram/utils/topics/ev.js");
    const charging = require("../miniprogram/utils/topics/charging.js");
    const bike = require("../miniprogram/utils/topics/bike.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：电动车苦高置信词（专名苦态桥 + 电瓶链 + 胎链 + 半路没电 + 被偷 + 充电桩 + 扎钉余威）
    ok("ev.hit-1", ev.evHit("电动车没电了")); // 专名+没电
    ok("ev.hit-2", ev.evHit("我的电动车又坏了")); // 专名桥+坏
    ok("ev.hit-3", ev.evHit("电瓶鼓包了")); // 电瓶链+鼓包
    ok("ev.hit-4", ev.evHit("车胎破了")); // 胎链+破
    ok("ev.hit-5", ev.evHit("半路没电推了两公里")); // 半路没电裸收
    ok("ev.hit-6", ev.evHit("电瓶被偷了")); // 被偷裸收（语义极专）
    ok("ev.hit-7", ev.evHit("楼下充电桩全被占了")); // 充电桩链
    ok("ev.hit-8", ev.evHit("上个月扎了钉子补了三十块")); // 扎钉链+过去时余威
    // 不命中：喜态/解决态/无苦/四轮/bike 地盘/charging 地盘/rain 地盘/聊别人/slip 地盘/新车
    ok("ev.no-1", !ev.evHit("电动车修好了")); // 解决态
    ok("ev.no-2", !ev.evHit("想买辆电动车")); // 还没苦无苦
    ok("ev.no-3", !ev.evHit("电动车哪个牌子好")); // 求推荐无苦
    ok("ev.no-4", !ev.evHit("开车加油太贵了")); // 四轮语境
    ok("ev.no-5", !ev.evHit("共享单车扫不开码")); // bike 地盘
    ok("ev.no-6", !ev.evHit("手机充不进电了")); // charging 地盘
    ok("ev.no-7", !ev.evHit("电动车淋雨了")); // rain 地盘
    ok("ev.no-8", !ev.evHit("我同事的电动车被偷了")); // 聊别人
    ok("ev.no-9", !ev.evHit("骑电动车打滑差点摔")); // slip 地盘（打滑|摔不收）
    ok("ev.no-10", !ev.evHit("新买的电动车真快")); // 新车喜态
    // 分工交叉：charging/bike 并存不冲突（各自词面零撞）；ev 与 bike 让路边界
    ok("ev-x.charging", ev.evHit("电瓶车没电了") && charging.chargingHit("手机充不进电了")); // 两域并存
    ok("ev-x.bike", !ev.evHit("哈啰单车调度费好贵") && bike.bikeHit("哈啰单车调度费好贵")); // bike 地盘让路
    // 窗口计数
    eq("ev.count-2", ev.evCount([mk("电动车没电了", now), mk("电瓶还鼓包了", now - 1000)], now), 2);
    eq("ev.count-0", ev.evCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接车瘫日程乱+实用修车摊招；≥2 次=递终点；0 次=空串
    ok("ev.note-1", (await checkTopicPrompt("ev", ev, [mk("电动车没电了", now)], now)).startsWith("\n\n【他电动车之苦】先接车瘫日程乱"));
    ok("ev.note-2", ev.note([mk("电动车没电了", now), mk("电瓶还鼓包了", now - 1000)], now).indexOf("我陪你等它满电") > 0);
    eq("ev.note-0", ev.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22ck. cook.js：她接他做饭翻车之苦（v1.149.0）----
  asyncTests.push(async () => {
    const cook = require("../miniprogram/utils/topics/cook.js");
    const badmeal = require("../miniprogram/utils/topics/badmeal.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：做饭翻车高置信词（动词糊链 + 咸淡链 + 盐链 + 油溅 + 翻车链 + 余威）
    ok("cook.hit-1", cook.cookHit("菜炒糊了")); // 动词糊链
    ok("cook.hit-2", cook.cookHit("汤炖咸了")); // 咸淡链+咸了（带食物宾语）
    ok("cook.hit-3", cook.cookHit("盐放多了")); // 盐链
    ok("cook.hit-4", cook.cookHit("做饭翻车了")); // 翻车链
    ok("cook.hit-5", cook.cookHit("我就是黑暗料理界新星")); // 黑暗料理裸收（语义极专）
    ok("cook.hit-6", cook.cookHit("被油溅了一身")); // 油溅链
    ok("cook.hit-7", cook.cookHit("锅底烧焦了")); // 烧焦裸收
    ok("cook.hit-8", cook.cookHit("上个月煮糊的那锅粥我到现在还惦记")); // 过去时余威
    // 不命中：喜态/无苦/injury 地盘/聊别人/方案语境/感情淡
    ok("cook.no-1", !cook.cookHit("第一次做红烧肉很成功")); // 喜态
    ok("cook.no-2", !cook.cookHit("这菜真香")); // 夸赞
    ok("cook.no-3", !cook.cookHit("想学做饭")); // 还没做无苦
    ok("cook.no-4", !cook.cookHit("红烧肉怎么做")); // 求教程无苦
    ok("cook.no-5", !cook.cookHit("切菜切到手了")); // injury 地盘（切到手）
    ok("cook.no-6", !cook.cookHit("被开水烫了")); // injury 地盘（烫字整体让路）
    ok("cook.no-7", !cook.cookHit("我妈妈炒糊了")); // 聊别人（妈妈叠字白名单）
    ok("cook.no-8", !cook.cookHit("她说她炖汤翻车了")); // 聊别人（她+动词）
    ok("cook.no-9", !cook.cookHit("方案做砸了")); // 做砸不裸收防项目语境
    ok("cook.no-10", !cook.cookHit("感情太淡了")); // 太淡不裸收（咸淡链要食物宾语）
    // 分工交叉：badmeal 并存零撞（难吃|夹生归 badmeal，糊|咸|翻车归 cook）；脏话前缀防误杀
    ok("cook-x.badmeal", cook.cookHit("粥煮糊了") && badmeal.badmealHit("外卖吃出头发")); // 两域并存
    ok("cook-x.profanity", cook.cookHit("我他妈煮糊了")); // 他妈≠我妈——他/她链排除中间「妈」
    // 窗口计数
    eq("cook.count-2", cook.cookCount([mk("菜炒糊了", now), mk("汤炖咸了", now - 1000)], now), 2);
    eq("cook.count-0", cook.cookCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接这顿废了+实用救锅招；≥2 次=递终点；0 次=空串
    ok("cook.note-1", (await checkTopicPrompt("cook", cook, [mk("菜炒糊了", now)], now)).startsWith("\n\n【他做饭翻车之苦】先接这顿废了的狼狈"));
    ok("cook.note-2", cook.note([mk("菜炒糊了", now), mk("盐放多了", now - 1000)], now).indexOf("我云监工") > 0);
    eq("cook.note-0", cook.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22li. license.js：她接他驾考挂科之苦（v1.150.0）----
  asyncTests.push(async () => {
    const license = require("../miniprogram/utils/topics/license.js");
    const setback = require("../miniprogram/utils/topics/setback.js");
    const study = require("../miniprogram/utils/topics/study.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：驾考苦高置信词（挂科/补考裸收 + 专名苦态桥 + 动作链 + 教练链 + 余威）
    ok("license.hit-1", license.licenseHit("科二挂科了")); // 挂科裸收（study/setback 都不收「挂科」二字）
    ok("license.hit-2", license.licenseHit("补考费三百八又没了")); // 补考裸收（全家零撞）
    ok("license.hit-3", license.licenseHit("科二挂了")); // 专名+苦态桥
    ok("license.hit-4", license.licenseHit("驾照没考过")); // 专名桥没考过
    ok("license.hit-5", license.licenseHit("倒库又压线了")); // 动作链（倒库裸收）
    ok("license.hit-6", license.licenseHit("起步就熄火")); // 熄火裸收（语义极专）
    ok("license.hit-7", license.licenseHit("教练又骂我了")); // 教练链（fitness 健身教练零撞）
    ok("license.hit-8", license.licenseHit("去年科二挂的那次想起来还堵")); // 过去时余威
    // 不命中：喜态/无苦/聊别人/study 地盘/setback 地盘/不收词面
    ok("license.no-1", !license.licenseHit("科二过了")); // 喜态
    ok("license.no-2", !license.licenseHit("驾照拿到手了")); // 喜态（到手）
    ok("license.no-3", !license.licenseHit("科三一把过")); // 喜态（一把过）
    ok("license.no-4", !license.licenseHit("想考驾照")); // 还没考无苦
    ok("license.no-5", !license.licenseHit("约了下周科二考试")); // 约考无苦
    ok("license.no-6", !license.licenseHit("我哥科二挂了")); // 聊别人（叠字白名单）
    ok("license.no-7", !license.licenseHit("她说她补考又挂了")); // 聊别人（她+链）
    ok("license.no-8", !license.licenseHit("今天练科二")); // 纯进行时无苦归 study
    ok("license.no-9", !license.licenseHit("面试挂了")); // 无驾考词面，纯 setback 地盘
    ok("license.no-10", !license.licenseHit("驾照被吊销了")); // 吊销词面不收（宁漏勿滥）
    // 分工交叉：setback/study 并存双注（同 plant×setback 先例）；脏话前缀防误杀
    ok("license-x.setback", license.licenseHit("科二挂了") && setback.setbackHit("科二挂了")); // 双注：setback 心疼结果+license 接账理
    ok("license-x.study", license.licenseHit("科二挂了") && study.studyHit("科二挂了")); // study 裸收科二并存零冲突
    // 窗口计数
    eq("license.count-2", license.licenseCount([mk("科二挂了", now), mk("教练骂我", now - 1000)], now), 2);
    eq("license.count-0", license.licenseCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接挂了的懵+她科二挂过的台阶+实用点位招+接补考的悬；≥2 次=递终点；0 次=空串
    ok("license.note-1", (await checkTopicPrompt("license", license, [mk("科二挂了", now)], now)).startsWith("\n\n【他驾考挂科之苦】先接挂了的懵"));
    ok("license.note-2", license.note([mk("科二挂了", now), mk("倒库压线", now - 1000)], now).indexOf("第一个副驾留给我") > 0);
    eq("license.note-0", license.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22gm. giftmoney.js：她接他人情份子钱之苦（v1.151.0）----
  asyncTests.push(async () => {
    const giftmoney = require("../miniprogram/utils/topics/giftmoney.js");
    const tight = require("../miniprogram/utils/topics/tight.js");
    const owe = require("../miniprogram/utils/topics/owe.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：人情份子钱高置信词（随礼/份子/请帖/喜酒/礼金/人情债/红色炸弹裸收 + 婚礼账桥 + 请帖桥 + 随了钱桥 + 人情桥 + 余威）
    ok("giftmoney.hit-1", giftmoney.giftmoneyHit("随礼随到心都凉了")); // 随礼裸收（全家零撞）
    ok("giftmoney.hit-2", giftmoney.giftmoneyHit("这个月份子钱八百没了")); // 份子裸收
    ok("giftmoney.hit-3", giftmoney.giftmoneyHit("又收到请帖了")); // 请帖裸收
    ok("giftmoney.hit-4", giftmoney.giftmoneyHit("下周去喝喜酒")); // 喜酒裸收（banquet 零撞）
    ok("giftmoney.hit-5", giftmoney.giftmoneyHit("人情债这辈子都还不完")); // 人情债裸收
    ok("giftmoney.hit-6", giftmoney.giftmoneyHit("群里又蹦一个红色炸弹")); // 红色炸弹裸收（语义极专）
    ok("giftmoney.hit-7", giftmoney.giftmoneyHit("同事结婚随了八百")); // 婚礼账桥
    ok("giftmoney.hit-8", giftmoney.giftmoneyHit("他婚礼又要包红包肉疼")); // 婚礼账桥肉疼
    ok("giftmoney.hit-9", giftmoney.giftmoneyHit("上周随了两千")); // 随了钱桥
    ok("giftmoney.hit-10", giftmoney.giftmoneyHit("人情随不完快被吃穷了")); // 人情桥
    ok("giftmoney.hit-11", giftmoney.giftmoneyHit("去年随的那两千想起来还肉疼")); // 过去时不排除（余威，同 nap 先例）
    ok("giftmoney.hit-12", giftmoney.giftmoneyHit("礼金还没凑够")); // 礼金裸收
    // 不命中：喜态（他自己的大喜事）/聊别人/娱乐/借还让路/纯聊
    ok("giftmoney.no-1", !giftmoney.giftmoneyHit("我要结婚了！")); // 喜态（他自己的大喜事绝不接成苦，同 sick 好多了排除）
    ok("giftmoney.no-2", !giftmoney.giftmoneyHit("我们下个月领证")); // 喜态
    ok("giftmoney.no-3", !giftmoney.giftmoneyHit("她订婚了真开心")); // 喜态
    ok("giftmoney.no-4", !giftmoney.giftmoneyHit("我哥结婚我随了两千")); // 聊别人叠字（同全家先例）
    ok("giftmoney.no-5", !giftmoney.giftmoneyHit("他随礼随了两千")); // 聊别人他
    ok("giftmoney.no-6", !giftmoney.giftmoneyHit("她收到请帖去了")); // 聊别人她
    ok("giftmoney.no-7", !giftmoney.giftmoneyHit("群里抢红包抢了五十")); // 抢红包娱乐非人情苦
    ok("giftmoney.no-8", !giftmoney.giftmoneyHit("借出去的钱还没还")); // 借还地盘 owe 让路
    ok("giftmoney.no-9", !giftmoney.giftmoneyHit("婚礼现场布置得好漂亮")); // 纯婚礼聊不裸收
    ok("giftmoney.no-10", !giftmoney.giftmoneyHit("买完游戏机彻底吃土了")); // 纯吃土归 tight（无人情词面）
    ok("giftmoney.no-11", !giftmoney.giftmoneyHit("过年发红包真热闹")); // 过年红包非本域
    // 分工：tight 双注并存（随礼随到吃土=人情账+钱包紧语义互补，同 plant×setback 双注先例）；owe 纯借让路；借钱随礼语境仍收
    ok("giftmoney.x-tight", giftmoney.giftmoneyHit("随礼随到吃土了") && tight.tightHit("随礼随到吃土了")); // 双注并存
    ok("giftmoney.x-owe", !giftmoney.giftmoneyHit("借了他八百还没还") && owe.oweHit("借了他八百还没还")); // 借字全让路 owe
    ok("giftmoney.x-owe-gift", giftmoney.giftmoneyHit("借钱也要把这份随礼凑上")); // 借是手段随是苦，仍收
    // 窗口计数：3 条/12h
    eq("giftmoney.count-2", giftmoney.giftmoneyCount([mk("又收到请帖了", now), mk("份子钱八百", now - 1000)], now), 2);
    eq("giftmoney.count-0", giftmoney.giftmoneyCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接账单狼狈+债务哲学账理+伴娘难友桥+接吃席小乐趣；≥2 次=递终点；0 次=空串
    ok("giftmoney.note-1", (await checkTopicPrompt("giftmoney", giftmoney, [mk("又收到请帖了", now)], now)).indexOf("债务条") > 0);
    ok("giftmoney.note-2", giftmoney.note([mk("收到请帖", now), mk("婚礼随了八百", now - 1000)], now).indexOf("把钱包补回来") > 0);
    eq("giftmoney.note-0", giftmoney.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22ps. petstay.js：她接他宠物寄养分离之苦（v1.152.0）----
  asyncTests.push(async () => {
    const petstay = require("../miniprogram/utils/topics/petstay.js");
    const pet = require("../miniprogram/utils/topics/pet.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：寄养/应激/托运裸收（全家零撞）+ 猫狗它桥 + 接回桥 + 余威
    ok("petstay.hit-1", petstay.petstayHit("把猫送去寄养了")); // 寄养裸收
    ok("petstay.hit-2", petstay.petstayHit("寄养一天八十比猫粮还贵")); // 寄养费裸收
    ok("petstay.hit-3", petstay.petstayHit("接回来应激得厉害")); // 应激裸收
    ok("petstay.hit-4", petstay.petstayHit("宠物托运折腾了一整天")); // 托运裸收
    ok("petstay.hit-5", petstay.petstayHit("猫住院了三天")); // 猫桥住院（人看病归 sick）
    ok("petstay.hit-6", petstay.petstayHit("接回来它爱答不理")); // 它桥爱答不理
    ok("petstay.hit-7", petstay.petstayHit("明天去接猫回家")); // 接回桥
    ok("petstay.hit-8", petstay.petstayHit("猫寄养回来绝食了")); // 猫桥绝食
    ok("petstay.hit-9", petstay.petstayHit("它一直躲在床底不出来")); // 它桥躲床底
    ok("petstay.hit-10", petstay.petstayHit("上次寄养它瘦了一圈想起来还心疼")); // 过去时不排除（余威，同 nap 先例）
    ok("petstay.hit-11", petstay.petstayHit("毛孩子寄养三天我不放心")); // 毛孩子桥
    ok("petstay.hit-12", petstay.petstayHit("狗接回来认生得不行")); // 狗桥认生
    // 不命中：喜态/非宠物托运寄存/聊别人/纯日常归 pet/人出差
    ok("petstay.no-1", !petstay.petstayHit("接回来了！")); // 喜态（正向恢复，同 sick 好多了排除）
    ok("petstay.no-2", !petstay.petstayHit("猫到家了开始撒欢")); // 喜态
    ok("petstay.no-3", !petstay.petstayHit("行李托运超重要交钱")); // 行李托运非宠物场景
    ok("petstay.no-4", !petstay.petstayHit("高铁站寄存了行李")); // 行李寄存（寄存不裸收）
    ok("petstay.no-5", !petstay.petstayHit("我哥把他家猫送去寄养")); // 聊别人叠字（同全家先例）
    ok("petstay.no-6", !petstay.petstayHit("他出差把狗寄养了")); // 聊别人他
    ok("petstay.no-7", !petstay.petstayHit("她寄养了两只猫")); // 聊别人她
    ok("petstay.no-8", !petstay.petstayHit("猫又拆家了")); // 纯日常归 pet
    ok("petstay.no-9", !petstay.petstayHit("这个月都在出差")); // 人出差无宠物词面
    ok("petstay.no-10", !petstay.petstayHit("买了一袋新猫粮")); // 猫粮购买非分离苦
    ok("petstay.no-11", !petstay.petstayHit("它半夜跑酷")); // 纯它闹腾归 pet
    // 分工：pet 双注并存（寄养回来猫拆家=分离语境+日常闹腾，同 plant×setback 先例）；pet 不理我让路；纯病态让路
    ok("petstay.x-pet-both", petstay.petstayHit("寄养回来猫拆家") && pet.petHit("寄养回来猫拆家")); // 双注并存
    ok("petstay.x-pet-yield", petstay.petstayHit("猫寄养三天回来不理我") && !pet.petHit("猫寄养三天回来不理我")); // pet NOT_RE 亲口排除不理我
    ok("petstay.x-pet-sick", !petstay.petstayHit("猫不吃东西蔫蔫的") && pet.petHit("猫不吃东西蔫蔫的")); // 纯病态归 pet
    // 窗口计数：3 条/12h
    eq("petstay.count-2", petstay.petstayCount([mk("又寄养了", now), mk("应激得厉害", now - 1000)], now), 2);
    eq("petstay.count-0", petstay.petstayCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接牵挂狼狈+蛋黄软肋桥+旧衣服实用招；≥2 次=递终点；0 次=空串
    ok("petstay.note-1", (await checkTopicPrompt("petstay", petstay, [mk("把猫寄养了", now)], now)).indexOf("旧衣服") > 0);
    ok("petstay.note-2", petstay.note([mk("送去寄养", now), mk("应激不吃", now - 1000)], now).indexOf("你的味道") > 0);
    eq("petstay.note-0", petstay.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22kd. kiddo.js：她接他熊孩子闹场毁物之苦（v1.154.0，裸收+和稀泥名句+称谓桥；毛孩子归 pet、邻居噪音归 neighbor）----
  asyncTests.push(async () => {
    const kiddo = require("../miniprogram/utils/topics/kiddo.js");
    const pet = require("../miniprogram/utils/topics/pet.js");
    const neighbor = require("../miniprogram/utils/topics/neighbor.js");
    const jealousy = require("../miniprogram/utils/topics/jealousy.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收 + 和稀泥名句直收 + 称谓桥 + 余威
    ok("kiddo.hit-1", kiddo.kiddoHit("熊孩子把我手办拆了")); // 熊孩子裸收
    ok("kiddo.hit-2", kiddo.kiddoHit("餐厅里小屁孩一直尖叫")); // 小屁孩裸收
    ok("kiddo.hit-3", kiddo.kiddoHit("我说他两句，他爸说他还是个孩子")); // 和稀泥名句
    ok("kiddo.hit-4", kiddo.kiddoHit("总不能跟孩子计较吧，可我咽不下")); // 计较名句
    ok("kiddo.hit-5", kiddo.kiddoHit("小孩把我的画册涂鸦了")); // 小孩锚桥涂鸦
    ok("kiddo.hit-6", kiddo.kiddoHit("我侄子把我游戏存档删了")); // 侄子桥删
    ok("kiddo.hit-7", kiddo.kiddoHit("亲戚家孩子在餐厅又哭又闹")); // 亲戚桥闹
    ok("kiddo.hit-8", kiddo.kiddoHit("高铁上后座娃一直踢我椅背")); // 娃桥踢
    ok("kiddo.hit-9", kiddo.kiddoHit("小外甥把我的耳机弄丢了")); // 外甥桥弄丢
    ok("kiddo.hit-10", kiddo.kiddoHit("我小时候被熊孩子抢过玩具")); // 过去时不排除（余威，同 nap 先例）
    ok("kiddo.hit-11", kiddo.kiddoHit("别人家的娃清空了我的收藏夹")); // 别人家的娃桥
    ok("kiddo.hit-12", kiddo.kiddoHit("表弟来我家乱按我电脑")); // 表弟桥乱按
    // 不命中：回忆自嘲/喜态/纯宠物/无毁动词/外域
    ok("kiddo.no-1", !kiddo.kiddoHit("我小时候就是个熊孩子，拆过收音机")); // 回忆自嘲（历史陈述无当下苦）
    ok("kiddo.no-2", !kiddo.kiddoHit("他小时候特别皮")); // 聊别人回忆
    ok("kiddo.no-3", !kiddo.kiddoHit("我侄子考上大学了")); // 亲缘喜态（升学不在动词表）
    ok("kiddo.no-4", !kiddo.kiddoHit("亲戚家孩子考得不错")); // 喜态
    ok("kiddo.no-5", !kiddo.kiddoHit("猫又拆家了")); // 纯日常归 pet
    ok("kiddo.no-6", !kiddo.kiddoHit("毛孩子半夜闹腾") && pet.petHit("毛孩子半夜闹腾")); // 宠物孩子归 pet
    ok("kiddo.no-7", !kiddo.kiddoHit("那小孩长得好可爱")); // 无毁动词
    ok("kiddo.no-8", !kiddo.kiddoHit("他家孩子会背古诗了")); // 无毁动词
    ok("kiddo.no-9", !kiddo.kiddoHit("我妈又给我安排相亲了")); // 相亲归 family/jealous 域
    ok("kiddo.no-10", !kiddo.kiddoHit("今天天气不错")); // 空文
    // 分工：neighbor 双注并存（邻居的孩子闹=噪音苦+毁闹苦）；毛孩子/纯噪音让路；吃醋域不抢
    ok("kiddo.x-neighbor-both", kiddo.kiddoHit("邻居的孩子在楼道闹") && neighbor.neighborHit("邻居的孩子在楼道闹")); // 双注并存
    ok("kiddo.x-neighbor-pure", !kiddo.kiddoHit("邻居装修吵得头疼") && neighbor.neighborHit("邻居装修吵得头疼")); // 纯噪音归 neighbor
    ok("kiddo.x-pet-yield", !kiddo.kiddoHit("毛孩子寄养回来不吃东西") && pet.petHit("毛孩子寄养回来不吃东西")); // 毛孩子让路 pet
    ok("kiddo.x-jealousy", kiddo.kiddoHit("熊孩子把我手办拆了") && !jealousy.jealousHit("熊孩子把我手办拆了")); // 吃醋域不抢
    // 窗口计数：12h
    eq("kiddo.count-2", kiddo.kiddoCount([mk("熊孩子拆我手办", now), mk("他爸说他还是个孩子", now - 1000)], now), 2);
    eq("kiddo.count-0", kiddo.kiddoCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=双层痛+分寸线+实用招；≥2 次=递终点+压惊费；0 次=空串
    ok("kiddo.note-1", (await checkTopicPrompt("kiddo", kiddo, [mk("被熊孩子毁了一下午", now)], now)).indexOf("拍张照") > 0);
    ok("kiddo.note-2", kiddo.note([mk("熊孩子把我手办拆了", now), mk("他爸说他还是个孩子，你说气不气", now - 1000)], now).indexOf("奶茶") > 0);
    eq("kiddo.note-0", kiddo.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22cp. cramp.js：她接他抽筋之苦（v1.155.0，抽筋裸收+部位桥+运动桥；眼皮痉挛归 eyelid、健身场景与 fit 双注并存）----
  asyncTests.push(async () => {
    const cramp = require("../miniprogram/utils/topics/cramp.js");
    const sick = require("../miniprogram/utils/topics/sick.js");
    const eyelid = require("../miniprogram/utils/topics/eyelid.js");
    const fit = require("../miniprogram/utils/topics/fitness.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收 + 部位桥 + 运动桥
    ok("cramp.hit-1", cramp.crampHit("腿抽筋了")); // 抽筋裸收
    ok("cramp.hit-2", cramp.crampHit("睡到半夜转筋疼醒")); // 转筋裸收
    ok("cramp.hit-3", cramp.crampHit("小腿抽了")); // 部位桥
    ok("cramp.hit-4", cramp.crampHit("脚趾痉挛")); // 部位桥痉挛
    ok("cramp.hit-5", cramp.crampHit("肩膀抽住了")); // 部位桥抽住
    ok("cramp.hit-6", cramp.crampHit("脖子抽筋不敢转头")); // 部位桥
    ok("cramp.hit-7", cramp.crampHit("夜里小腿抽筋疼醒了")); // 夜里疼醒（被动疼醒非失眠，sick 无此词面）
    ok("cramp.hit-8", cramp.crampHit("游泳时腿抽筋")); // 游泳桥（危险场她要真紧张）
    ok("cramp.hit-9", cramp.crampHit("爬山下山腿抽筋")); // 爬山桥
    ok("cramp.hit-10", cramp.crampHit("爬完楼小腿抽了")); // 爬楼桥
    ok("cramp.hit-11", cramp.crampHit("拉伸的时候抽了")); // 拉伸桥
    ok("cramp.hit-12", cramp.crampHit("肌肉痉挛")); // 肌肉桥
    // 不命中：眼皮（eyelid 域）/笑态/sick 词/纯健身/抽卡抽烟/无部位单字抽
    ok("cramp.no-1", !cramp.crampHit("眼皮一直在跳，眼轮匝肌痉挛吧")); // 眼皮痉挛归 eyelid
    ok("cramp.no-2", !cramp.crampHit("眼睑痉挛")); // 眼睑排除
    ok("cramp.no-3", !cramp.crampHit("笑得我腿都抽了")); // 笑态排除
    ok("cramp.no-4", !cramp.crampHit("笑到脚抽筋")); // 笑到排除
    ok("cramp.no-5", !cramp.crampHit("我感冒了")); // sick 域
    ok("cramp.no-6", !cramp.crampHit("头疼得厉害")); // sick 域
    ok("cramp.no-7", !cramp.crampHit("又抽卡歪了")); // 抽卡不进桥
    ok("cramp.no-8", !cramp.crampHit("戒了三天烟没抽了")); // 抽烟不进桥
    ok("cramp.no-9", !cramp.crampHit("看到账单心里一抽")); // 无部位单字抽
    ok("cramp.no-10", !cramp.crampHit("今天天气不错")); // 空文
    // 分工：健身/跑步场景 fit 双注并存（同 petstay×pet 先例）；cramp 独占；fit 独占；eyelid 让路
    ok("cramp.x-both-fit", cramp.crampHit("健身的时候小腿抽了") && fit.fitHit("健身的时候小腿抽了")); // 双注并存
    ok("cramp.x-both-run", cramp.crampHit("跑步抽筋了") && fit.fitHit("跑步抽筋了")); // 双注并存
    ok("cramp.x-solo", cramp.crampHit("腿抽筋了") && !fit.fitHit("腿抽筋了") && !sick.sickHit("腿抽筋了")); // 独占
    ok("cramp.x-night", cramp.crampHit("夜里小腿抽筋疼醒了") && !sick.sickHit("夜里小腿抽筋疼醒了")); // sick 让位
    ok("cramp.x-fit-pure", !cramp.crampHit("健身好累") && fit.fitHit("健身好累")); // 纯健身归 fit
    ok("cramp.x-eyelid", !cramp.crampHit("眼皮跳了一天") && eyelid.eyelidHit("眼皮跳了一天")); // 眼皮归 eyelid
    // 窗口计数：12h
    eq("cramp.count-2", cramp.crampCount([mk("腿抽筋了", now), mk("小腿又抽了，疼死", now - 1000)], now), 2);
    eq("cramp.count-0", cramp.crampCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=实用招先给+河边跑步桥+游泳危险场认真；≥2 次=身体报警+递终点监工；0 次=空串
    ok("cramp.note-1", (await checkTopicPrompt("cramp", cramp, [mk("腿抽筋了", now)], now)).indexOf("脚掌往膝盖方向扳") > 0);
    ok("cramp.note-2", cramp.note([mk("腿抽筋了", now), mk("健身又抽了", now - 1000)], now).indexOf("监工") > 0);
    eq("cramp.note-0", cramp.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 22sc. scam.js：她接他被坑钱之苦（v1.156.0，被骗/骗局名裸收+钱务桥+游戏交易桥；玩笑态/聊别人/坑队友排除；蓝屏死机归 wasted）----
  asyncTests.push(async () => {
    const scam = require("../miniprogram/utils/topics/scam.js");
    const busy = require("../miniprogram/utils/topics/busy.js");
    const wasted = require("../miniprogram/utils/topics/wasted.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收 + 钱务桥 + 游戏交易桥
    ok("scam.hit-1", scam.scamHit("我被骗了")); // 被骗裸收
    ok("scam.hit-2", scam.scamHit("差点被诈骗电话骗了")); // 诈骗裸收
    ok("scam.hit-3", scam.scamHit("那个客服就是骗子")); // 骗子裸收
    ok("scam.hit-4", scam.scamHit("网上认识的那人像杀猪盘")); // 骗局名裸收
    ok("scam.hit-5", scam.scamHit("刷单返佣全是假的")); // 刷单裸收
    ok("scam.hit-6", scam.scamHit("约稿又被白嫖了")); // 白嫖裸收（她的亲历账）
    ok("scam.hit-7", scam.scamHit("被坑了两百")); // 被坑裸收
    ok("scam.hit-8", scam.scamHit("上当了，那个链接是假的")); // 上当裸收
    ok("scam.hit-9", scam.scamHit("房东押金要不回来了")); // 押金桥（她被房东坑过押金）
    ok("scam.hit-10", scam.scamHit("退款客服一直拖")); // 退款桥拖（钱务的拖）
    ok("scam.hit-11", scam.scamHit("中奖短信让我先交手续费")); // 中奖桥
    ok("scam.hit-12", scam.scamHit("卖游戏账号被骗了五百")); // 账号交易桥
    // 不命中：玩笑态/聊别人/坑队友/自欺/外域
    ok("scam.no-1", !scam.scamHit("你别骗我啊")); // 玩笑态（情侣口癖）
    ok("scam.no-2", !scam.scamHit("骗你的，逗你玩")); // 玩笑态
    ok("scam.no-3", !scam.scamHit("跟你开玩笑呢")); // 玩笑态
    ok("scam.no-4", !scam.scamHit("我朋友被骗了三万")); // 聊别人（宁漏勿滥）
    ok("scam.no-5", !scam.scamHit("同事被骗报了警")); // 聊别人
    ok("scam.no-6", !scam.scamHit("今天游戏坑了队友")); // 他坑人非被坑
    ok("scam.no-7", !scam.scamHit("收藏=学会是我骗自己的地方")); // 自欺
    ok("scam.no-8", !scam.scamHit("今晚又要加班") && busy.busyHit("今晚又要加班")); // 忙域让路
    ok("scam.no-9", !scam.scamHit("电脑蓝屏了") && wasted.wastedHit("电脑蓝屏了")); // 蓝屏归 wasted
    ok("scam.no-10", !scam.scamHit("今天天气不错")); // 空文
    // 分工：受挫域不抢坑钱苦；wasted 让路反向成立
    ok("scam.x-solo", scam.scamHit("我被骗了")); // 本域独占
    ok("scam.x-wasted", !scam.scamHit("电脑死机了") && wasted.wastedHit("电脑死机了")); // 死机归 wasted
    // 窗口计数：12h
    eq("scam.count-2", scam.scamCount([mk("我被骗了", now), mk("刷单的钱要不回来", now - 1000)], now), 2);
    eq("scam.count-0", scam.scamCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=双层痛+防坑哲学+按状态实用招；≥2 次=还在拉扯+递终点；0 次=空串
    ok("scam.note-1", (await checkTopicPrompt("scam", scam, [mk("我被骗了两百", now)], now)).indexOf("笨感") > 0);
    ok("scam.note-2", scam.note([mk("我被骗了", now), mk("退款客服一直拖", now - 1000)], now).indexOf("翻篇") > 0);
    eq("scam.note-0", scam.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 23th. thunder.js：她接他被雷声吓/雷雨夜苦（v1.157.0，打雷/雷声/雷雨/闪电/炸雷/轰隆/雷劈裸收；吐槽义雷/如雷贯耳排除；纯雷面 nightmare 不抢）----
  asyncTests.push(async () => {
    const thunder = require("../miniprogram/utils/topics/thunder.js");
    const nightmare = require("../miniprogram/utils/topics/nightmare.js");
    const badmeal = require("../miniprogram/utils/topics/badmeal.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收
    ok("thunder.hit-1", thunder.thunderHit("外面打雷了,好吓人"));
    ok("thunder.hit-2", thunder.thunderHit("雷声太响了睡不着"));
    ok("thunder.hit-3", thunder.thunderHit("外面雷雨下了一晚上"));
    ok("thunder.hit-4", thunder.thunderHit("闪电把房间都照白了"));
    ok("thunder.hit-5", thunder.thunderHit("刚被炸雷惊了一下"));
    ok("thunder.hit-6", thunder.thunderHit("外面轰隆轰隆的"));
    ok("thunder.hit-7", thunder.thunderHit("被雷声吓醒了"));
    ok("thunder.hit-8", thunder.thunderHit("打雷停了一晚上电"));
    ok("thunder.hit-9", thunder.thunderHit("楼顶天线被雷劈了"));
    // 不命中：吐槽义雷/形容名声/外域
    ok("thunder.no-1", !thunder.thunderHit("这个剧太雷人了"));
    ok("thunder.no-2", !thunder.thunderHit("我看到这操作被雷到了"));
    ok("thunder.no-3", !thunder.thunderHit("外卖踩雷了") && badmeal.badmealHit("外卖踩雷了"));
    ok("thunder.no-4", !thunder.thunderHit("他名声如雷贯耳"));
    ok("thunder.no-5", !thunder.thunderHit("这份攻略帮我避雷了"));
    ok("thunder.no-6", !thunder.thunderHit("今天天气不错"));
    // 分工：纯雷面 nightmare 不抢；吓醒复合双注并存；纯噩梦归 nightmare
    ok("thunder.x-nm-1", !nightmare.fearHit("外面打雷了") && thunder.thunderHit("外面打雷了"));
    ok("thunder.x-nm-2", thunder.thunderHit("被雷声吓醒"));
    ok("thunder.x-nm-3", nightmare.fearHit("做噩梦吓醒"));
    // 窗口计数：12h
    eq("thunder.count-2", thunder.thunderCount([mk("打雷了", now), mk("雷声又响了一阵", now - 1000)], now), 2);
    eq("thunder.count-0", thunder.thunderCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=视频借口+数秒实用招+外婆的话；≥2 次=摊一半牌陪到雷停；0 次=空串
    ok("thunder.note-1", (await checkTopicPrompt("thunder", thunder, [mk("外面打雷了睡不着", now)], now)).indexOf("雷公") > 0);
    ok("thunder.note-2", thunder.note([mk("打雷了", now), mk("闪电好亮", now - 1000)], now).indexOf("蒙着头") > 0);
    eq("thunder.note-0", thunder.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 24dr. draft.js：她接他漏风灌风之苦（v1.158.0，漏风/灌风/窗缝/门缝/透风/风钻裸收；走漏风声/漏风牙谐音排除；泛冷归 heater）----
  asyncTests.push(async () => {
    const draft = require("../miniprogram/utils/topics/draft.js");
    const heater = require("../miniprogram/utils/topics/heater.js");
    const rain = require("../miniprogram/utils/topics/rain.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收
    ok("draft.hit-1", draft.draftHit("窗户漏风,冷风直往屋里钻"));
    ok("draft.hit-2", draft.draftHit("门缝灌风,冻死人了"));
    ok("draft.hit-3", draft.draftHit("窗缝呼呼响了一晚上"));
    ok("draft.hit-4", draft.draftHit("门底下透风,脚冰凉"));
    ok("draft.hit-5", draft.draftHit("老房子到处透风"));
    ok("draft.hit-6", draft.draftHit("睡觉冷风钻脖子"));
    // 不命中：谐音陷阱/供暖域/淋雨域/外域
    ok("draft.no-1", !draft.draftHit("这事别走漏风声"));
    ok("draft.no-2", !draft.draftHit("他牙掉了说话漏风"));
    ok("draft.no-3", !draft.draftHit("缺了颗牙有点漏风"));
    ok("draft.no-4", !draft.draftHit("屋里好冷") && heater.heatHit("屋里好冷"));
    ok("draft.no-5", !draft.draftHit("暖气不热") && heater.heatHit("暖气不热"));
    ok("draft.no-6", !draft.draftHit("淋成落汤鸡了") && rain.rainHit("淋成落汤鸡了"));
    ok("draft.no-7", !draft.draftHit("今天天气不错"));
    // 分工：漏风+冷双注并存；代码白写归 wasted
    ok("draft.x-heater", draft.draftHit("窗户漏风屋里冷"));
    ok("draft.x-wasted", !draft.draftHit("代码白写了"));
    // 窗口计数：12h
    eq("draft.count-2", draft.draftCount([mk("窗户漏风", now), mk("门缝也灌风", now - 1000)], now), 2);
    eq("draft.count-0", draft.draftCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=四件套实用招；≥2 次=升级包+验收；0 次=空串
    ok("draft.note-1", (await checkTopicPrompt("draft", draft, [mk("窗户漏风冻死了", now)], now)).indexOf("密封条") > 0);
    ok("draft.note-2", draft.note([mk("窗户漏风", now), mk("门缝灌风", now - 1000)], now).indexOf("热水袋") > 0);
    eq("draft.note-0", draft.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 25mv. movie.js：她接他电影/剧烂之苦（v1.159.0，烂片/毁三观/剧情崩/尿点裸收+电影剧结局票钱桥；理发/画/考试难看排除；中性观影不接）----
  asyncTests.push(async () => {
    const movie = require("../miniprogram/utils/topics/movie.js");
    const haircut = require("../miniprogram/utils/topics/haircut.js");
    const badmeal = require("../miniprogram/utils/topics/badmeal.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收 + 桥
    ok("movie.hit-1", movie.movieHit("刚看的电影是烂片"));
    ok("movie.hit-2", movie.movieHit("那电影剧情毁三观"));
    ok("movie.hit-3", movie.movieHit("剧情拉胯到看不下去"));
    ok("movie.hit-4", movie.movieHit("这电影难看得我中途睡了两觉"));
    ok("movie.hit-5", movie.movieHit("追的剧结局崩了"));
    ok("movie.hit-6", movie.movieHit("票钱白花了,电影没法看"));
    ok("movie.hit-7", movie.movieHit("电影全程尿点"));
    // 不命中：理发/绘画/中性/外域
    ok("movie.no-1", !movie.movieHit("头发剪毁了") && haircut.haircutHit("头发剪毁了"));
    ok("movie.no-2", !movie.movieHit("我这张画画得难看"));
    ok("movie.no-3", !movie.movieHit("和同事看了场电影"));
    ok("movie.no-4", !movie.movieHit("外卖踩雷了") && badmeal.badmealHit("外卖踩雷了"));
    ok("movie.no-5", !movie.movieHit("别给我剧透"));
    ok("movie.no-6", !movie.movieHit("今天天气不错"));
    // 窗口计数：12h
    eq("movie.count-2", movie.movieCount([mk("电影是烂片", now), mk("剧情也崩", now - 1000)], now), 2);
    eq("movie.count-0", movie.movieCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接骂+美术生视角；≥2 次=骂透+垫片翻篇；0 次=空串
    ok("movie.note-1", (await checkTopicPrompt("movie", movie, [mk("刚看的电影是烂片", now)], now)).indexOf("骂") > 0);
    ok("movie.note-2", movie.note([mk("电影烂片", now), mk("剧情崩了", now - 1000)], now).indexOf("垫回来") > 0);
    eq("movie.note-0", movie.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 26bl. bloated.js：她接他胀气反酸之苦（v1.160.0，打嗝/胀气/反酸/烧心/嗳气/积食/不消化裸收；嗝屁/缓解/聊别人排除；胃疼归 sick）----
  asyncTests.push(async () => {
    const bloated = require("../miniprogram/utils/topics/bloated.js");
    const sick = require("../miniprogram/utils/topics/sick.js");
    const badmeal = require("../miniprogram/utils/topics/badmeal.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收
    ok("bloated.hit-1", bloated.bloatedHit("饭后一直打嗝"));
    ok("bloated.hit-2", bloated.bloatedHit("肚子胀气难受"));
    ok("bloated.hit-3", bloated.bloatedHit("半夜反酸烧心"));
    ok("bloated.hit-4", bloated.bloatedHit("嗳气嗝个不停"));
    ok("bloated.hit-5", bloated.bloatedHit("吃多了不消化,顶得慌"));
    ok("bloated.hit-6", bloated.bloatedHit("有点积食,胃里顶得难受"));
    // 不命中：嗝屁/缓解/聊别人/病痛域/餐雷/外域
    ok("bloated.no-1", !bloated.bloatedHit("累得跟嗝屁了似的"));
    ok("bloated.no-2", !bloated.bloatedHit("嗝出来了,舒服多了"));
    ok("bloated.no-3", !bloated.bloatedHit("我爸胃胀老毛病"));
    ok("bloated.no-4", !bloated.bloatedHit("胃疼得厉害") && sick.sickHit("胃疼得厉害"));
    ok("bloated.no-5", !bloated.bloatedHit("外卖吃出头发") && badmeal.badmealHit("外卖吃出头发"));
    ok("bloated.no-6", !bloated.bloatedHit("今天天气不错"));
    // 窗口计数：12h
    eq("bloated.count-2", bloated.bloatedCount([mk("打嗝不停", now), mk("还是胀气", now - 1000)], now), 2);
    eq("bloated.count-0", bloated.bloatedCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=实用招四件套；≥2 次=还粥+查一次；0 次=空串
    ok("bloated.note-1", (await checkTopicPrompt("bloated", bloated, [mk("肚子胀气难受", now)], now)).indexOf("揉") > 0);
    ok("bloated.note-2", bloated.note([mk("打嗝", now), mk("还是胀气", now - 1000)], now).indexOf("粥") > 0);
    eq("bloated.note-0", bloated.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 27bg. bargain.js：她接他砍一刀助力之苦（v1.161.0，砍一刀/砍价/助力/拼团/拼单/集赞/拉新/差一刀裸收；助力车/骗局排除；抢票归 ticket）----
  asyncTests.push(async () => {
    const bargain = require("../miniprogram/utils/topics/bargain.js");
    const ticket = require("../miniprogram/utils/topics/ticket.js");
    const scam = require("../miniprogram/utils/topics/scam.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收
    ok("bargain.hit-1", bargain.bargainHit("又被人拉去砍一刀"));
    ok("bargain.hit-2", bargain.bargainHit("砍价砍了三天还差一刀"));
    ok("bargain.hit-3", bargain.bargainHit("各种助力链接烦死了"));
    ok("bargain.hit-4", bargain.bargainHit("群里天天发拼团链接"));
    ok("bargain.hit-5", bargain.bargainHit("集赞集到第20个了"));
    ok("bargain.hit-6", bargain.bargainHit("就差一刀,谁能帮我点一下"));
    // 不命中：助力车/抢票/骗局/外域
    ok("bargain.no-1", !bargain.bargainHit("电动车助力踩着省劲"));
    ok("bargain.no-2", !bargain.bargainHit("票秒没了") && ticket.ticketHit("票秒没了"));
    ok("bargain.no-3", !bargain.bargainHit("砍价群被骗了五百") && scam.scamHit("砍价群被骗了五百"));
    ok("bargain.no-4", !bargain.bargainHit("今天天气不错"));
    // 窗口计数：12h
    eq("bargain.count-2", bargain.bargainCount([mk("又被拉砍一刀", now), mk("还差一刀", now - 1000)], now), 2);
    eq("bargain.count-0", bargain.bargainCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=接刀+实用招；≥2 次=分类+已读不回；0 次=空串
    ok("bargain.note-1", (await checkTopicPrompt("bargain", bargain, [mk("又被人拉去砍一刀", now)], now)).indexOf("点了") > 0);
    ok("bargain.note-2", bargain.note([mk("又被拉砍一刀", now), mk("还差一刀", now - 1000)], now).indexOf("已读不回") > 0);
    eq("bargain.note-0", bargain.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 27sn. stiffneck.js：她接他落枕/肩颈僵之苦（v1.162.0，落枕裸收+脖子/肩颈0-4字接僵疼酸痛转不动别住；重病让sick/健身酸让fitness/抽面归cramp/聊别人/报喜排除；瓶颈防御性排）----
  asyncTests.push(async () => {
    const stiffneck = require("../miniprogram/utils/topics/stiffneck.js");
    const sick = require("../miniprogram/utils/topics/sick.js");
    const cramp = require("../miniprogram/utils/topics/cramp.js");
    const fitness = require("../miniprogram/utils/topics/fitness.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收+桥
    ok("stiff.hit-1", stiffneck.stiffHit("落枕了"));
    ok("stiff.hit-2", stiffneck.stiffHit("睡落枕了,脖子都不敢转"));
    ok("stiff.hit-3", stiffneck.stiffHit("一觉醒来脖子疼"));
    ok("stiff.hit-4", stiffneck.stiffHit("肩颈酸了一下午"));
    ok("stiff.hit-5", stiffneck.stiffHit("脖子别住了"));
    ok("stiff.hit-6", stiffneck.stiffHit("坐了一下午脖子转不动"));
    // 不命中：外域/让路/聊别人/报喜/歧义
    ok("stiff.no-1", !stiffneck.stiffHit("今天天气不错"));
    ok("stiff.no-2", !stiffneck.stiffHit("遇到瓶颈了,项目卡住"));
    ok("stiff.no-3", !stiffneck.stiffHit("感冒了脖子也疼") && sick.sickHit("感冒了脖子也疼"));
    ok("stiff.no-4", !stiffneck.stiffHit("健身完肩膀酸") && fitness.fitHit("健身完肩膀酸"));
    ok("stiff.no-5", !stiffneck.stiffHit("她肩膀疼"));
    ok("stiff.no-6", !stiffneck.stiffHit("脖子好多了"));
    // 让路互证：sick 落枕让位本域、抽面归 cramp
    ok("stiff.yield-1", !sick.sickHit("睡落枕了") && stiffneck.stiffHit("睡落枕了"));
    ok("stiff.yield-2", cramp.crampHit("脖子抽筋") && !stiffneck.stiffHit("脖子抽筋"));
    // 窗口计数：12h
    eq("stiff.count-2", stiffneck.stiffCount([mk("落枕了", now), mk("脖子还僵", now - 1000)], now), 2);
    eq("stiff.count-0", stiffneck.stiffCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=热敷四件套；≥2 次=抬头规矩；0 次=空串
    ok("stiff.note-1", stiffneck.note([mk("落枕了", now)], now).indexOf("热毛巾") > 0);
    ok("stiff.note-2", stiffneck.note([mk("落枕了", now), mk("脖子还僵", now - 1000)], now).indexOf("抬头") > 0);
    eq("stiff.note-0", stiffneck.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 27sm. smog.js：她接他雾霾/大雾天之苦（v1.163.0，雾霾/大雾/雾天/扬尘/沙尘/空气差裸收+天灰蒙蒙桥；eyefog NOT_RE 亲口排雾霾=镜片雾归 eyefog、天气雾归本域；心情灰蒙蒙/报喜/聊别人排除）----
  asyncTests.push(async () => {
    const smog = require("../miniprogram/utils/topics/smog.js");
    const eyefog = require("../miniprogram/utils/topics/eyefog.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：裸收+桥
    ok("smog.hit-1", smog.smogHit("今天雾霾好严重"));
    ok("smog.hit-2", smog.smogHit("起大雾了,路上什么都看不清"));
    ok("smog.hit-3", smog.smogHit("雾天出门一鼻子灰"));
    ok("smog.hit-4", smog.smogHit("沙尘天窗户缝全进土"));
    ok("smog.hit-5", smog.smogHit("这几天空气差得不行"));
    ok("smog.hit-6", smog.smogHit("天灰蒙蒙的没精神"));
    // 不命中：外域/报喜/聊别人/情绪比喻
    ok("smog.no-1", !smog.smogHit("今天天气不错"));
    ok("smog.no-2", !smog.smogHit("心情灰蒙蒙的没劲"));
    ok("smog.no-3", !smog.smogHit("雾霾散了,空气好了"));
    ok("smog.no-4", !smog.smogHit("他那边大雾了吗"));
    ok("smog.no-5", !smog.smogHit("想画一张雾里看花的插画"));
    // 让路互证：纯镜片雾归 eyefog、天气雾主诉归本域
    ok("smog.yield-1", eyefog.eyefogHit("眼镜起雾了") && !smog.smogHit("眼镜起雾了"));
    ok("smog.yield-2", !eyefog.eyefogHit("雾天眼镜起雾") && smog.smogHit("雾天眼镜起雾"));
    // 窗口计数：12h
    eq("smog.count-2", smog.smogCount([mk("雾霾好大", now), mk("外面还是灰蒙蒙", now - 1000)], now), 2);
    eq("smog.count-0", smog.smogCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=KN95 四件套；≥2 次=错峰+等风来；0 次=空串
    ok("smog.note-1", smog.note([mk("雾霾好大", now)], now).indexOf("KN95") > 0);
    ok("smog.note-2", smog.note([mk("雾霾好大", now), mk("外面还是灰蒙蒙", now - 1000)], now).indexOf("错峰") > 0);
    eq("smog.note-0", smog.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 27fr. forcedreg.js：她接他被迫扫码关注/强制注册之苦（v1.164.0，关注公众号/扫码点餐/下载APP/要手机号/看广告解锁组合桥；被骗让scam/转发抽奖让bargain/单车扫码让bike/ev NOT_RE 亲口排扫码；聊别人/报喜/取关排除）----
  asyncTests.push(async () => {
    const forcedreg = require("../miniprogram/utils/topics/forcedreg.js");
    const bike = require("../miniprogram/utils/topics/bike.js");
    const bargain = require("../miniprogram/utils/topics/bargain.js");
    const scam = require("../miniprogram/utils/topics/scam.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：制度苦组合面
    ok("freg.hit-1", forcedreg.fregHit("去饭店吃饭让扫码点餐"));
    ok("freg.hit-2", forcedreg.fregHit("关注公众号才给看菜单"));
    ok("freg.hit-3", forcedreg.fregHit("点个外卖还要下载APP"));
    ok("freg.hit-4", forcedreg.fregHit("店员非要我手机号"));
    ok("freg.hit-5", forcedreg.fregHit("看广告才能解锁一集"));
    ok("freg.hit-6", forcedreg.fregHit("必须关注公众号才能连Wi-Fi"));
    // 不命中：无词面/聊别人/scam 让路/报喜/已解决
    ok("freg.no-1", !forcedreg.fregHit("今天天气不错"));
    ok("freg.no-2", !forcedreg.fregHit("她扫码点了个餐,真省事"));
    ok("freg.no-3", !forcedreg.fregHit("被坑钱了才退了会员"));
    ok("freg.no-4", !forcedreg.fregHit("关注上了,挺方便的"));
    ok("freg.no-5", !forcedreg.fregHit("取关了,清爽了"));
    // 让路互证：单车扫码归 bike、转发抽奖归 bargain、被骗归 scam
    ok("freg.yield-1", bike.bikeHit("共享单车扫码骑不了") && !forcedreg.fregHit("共享单车扫码骑不了"));
    ok("freg.yield-2", bargain.bargainHit("转发抽奖才能领") && !forcedreg.fregHit("转发抽奖才能领"));
    ok("freg.yield-3", scam.scamHit("扫码点餐被坑了") && !forcedreg.fregHit("扫码点餐被坑了"));
    // 窗口计数：12h
    eq("freg.count-2", forcedreg.fregCount([mk("扫码点餐真烦", now), mk("又要关注公众号", now - 1000)], now), 2);
    eq("freg.count-0", forcedreg.fregCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=取关四件套；≥2 次=家里没有二维码；0 次=空串
    ok("freg.note-1", forcedreg.note([mk("扫码点餐真烦", now)], now).indexOf("取关") > 0);
    ok("freg.note-2", forcedreg.note([mk("扫码点餐真烦", now), mk("又要关注公众号", now - 1000)], now).indexOf("家里没有二维码") > 0);
    eq("freg.note-0", forcedreg.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 27cp. cardpush.js：她接他被推销办卡/充卡之苦（v1.165.0，推销/死缠/忽悠办充/不办不让走/私教课/办充卡苦态桥/店型人物桥；自动扣费让autorenew/被骗让scam/被迫注册让forcedreg；聊别人/报喜/躲过排除）----
  asyncTests.push(async () => {
    const cardpush = require("../miniprogram/utils/topics/cardpush.js");
    const autorenew = require("../miniprogram/utils/topics/autorenew.js");
    const forcedreg = require("../miniprogram/utils/topics/forcedreg.js");
    const scam = require("../miniprogram/utils/topics/scam.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：被推销/办卡苦组合面
    ok("cpush.hit-1", cardpush.cpushHit("理发店办卡被推销了一路"));
    ok("cpush.hit-2", cardpush.cpushHit("健身房教练缠着我办私教课"));
    ok("cpush.hit-3", cardpush.cpushHit("被忽悠充了张美容卡"));
    ok("cpush.hit-4", cardpush.cpushHit("不办卡不让走,堵在门口"));
    ok("cpush.hit-5", cardpush.cpushHit("办了张健身卡现在根本不去"));
    ok("cpush.hit-6", cardpush.cpushHit("店员一直推销办会员"));
    // 不命中：无词面/聊别人/报喜/让路/躲过
    ok("cpush.no-1", !cardpush.cpushHit("今天天气不错"));
    ok("cpush.no-2", !cardpush.cpushHit("她办了张公交卡"));
    ok("cpush.no-3", !cardpush.cpushHit("办卡挺划算的,真值"));
    ok("cpush.no-4", !cardpush.cpushHit("会员自动续费被白扣了"));
    ok("cpush.no-5", !cardpush.cpushHit("卡退掉了,清爽了"));
    // 让路互证：自动扣费归 autorenew、被迫注册归 forcedreg、被骗归 scam
    ok("cpush.yield-1", autorenew.autorenewHit("健身卡被自动扣费了") && !cardpush.cpushHit("健身卡被自动扣费了"));
    ok("cpush.yield-2", forcedreg.fregHit("注册会员才能用") && !cardpush.cpushHit("注册会员才能用"));
    ok("cpush.yield-3", scam.scamHit("被忽悠充卡还被骗了五百") && !cardpush.cpushHit("被忽悠充卡还被骗了五百"));
    // 窗口计数：12h
    eq("cpush.count-2", cardpush.cpushCount([mk("理发店推销办卡真烦", now), mk("健身房又推销私教课", now - 1000)], now), 2);
    eq("cpush.count-0", cardpush.cpushCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=三件套；≥2 次=冷静三天规矩；0 次=空串
    ok("cpush.note-1", cardpush.note([mk("理发店推销办卡真烦", now)], now).indexOf("已经有会员了") > 0);
    ok("cpush.note-2", cardpush.note([mk("理发店推销办卡真烦", now), mk("健身房又推销私教课", now - 1000)], now).indexOf("冷静三天") > 0);
    eq("cpush.note-0", cardpush.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28ar. artref.js：她接他找素材/参考图之苦（v1.166.0，水印裸收/素材苦态桥/图库参考图/找搜画素材/高清免费桥/全是水印广告桥；聊别人/报喜/已解决排除；busy 开会防开会员误伤回归）----
  asyncTests.push(async () => {
    const artref = require("../miniprogram/utils/topics/artref.js");
    const busy = require("../miniprogram/utils/topics/busy.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：水印/素材/图库苦组合面
    ok("aref.hit-1", artref.arefHit("找参考图全是带水印的"));
    ok("aref.hit-2", artref.arefHit("素材网站全要会员"));
    ok("aref.hit-3", artref.arefHit("找了一下午素材没一张能用的"));
    ok("aref.hit-4", artref.arefHit("这图有水印没法用"));
    ok("aref.hit-5", artref.arefHit("图库都收费了"));
    ok("aref.hit-6", artref.arefHit("素材不够用了"));
    // 不命中：无词面/聊别人/报喜/已解决/让路面
    ok("aref.no-1", !artref.arefHit("今天天气不错"));
    ok("aref.no-2", !artref.arefHit("她找了张参考图"));
    ok("aref.no-3", !artref.arefHit("素材找到了,真不错"));
    ok("aref.no-4", !artref.arefHit("存好了,这批素材够用了"));
    ok("aref.no-5", !artref.arefHit("下载好了水印相机"));
    ok("aref.no-6", !artref.arefHit("打印店打这批素材"));
    // busy 回归：开(?!会员)会——正常开会仍命中，开会员不再误伤
    ok("aref.busy-r1", busy.busyHit("下午开会啦"));
    ok("aref.busy-r2", !busy.busyHit("高清图下载要开会员") && artref.arefHit("高清图下载要开会员"));
    // 窗口计数：12h
    eq("aref.count-2", artref.arefCount([mk("找参考图全是水印", now), mk("素材网站又全要会员", now - 1000)], now), 2);
    eq("aref.count-0", artref.arefCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=三件套；≥2 次=共用素材库规矩；0 次=空串
    ok("aref.note-1", artref.note([mk("找参考图全是水印", now)], now).indexOf("无水印") > 0);
    ok("aref.note-2", artref.note([mk("找参考图全是水印", now), mk("素材网站又全要会员", now - 1000)], now).indexOf("素材库分他一份") > 0);
    eq("aref.note-0", artref.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 29mn. manners.js：她接他公共素质之苦（v1.167.0，公共外放组合桥（地铁公交高铁餐馆排队等地点/有人旁边人无主语人群 0-6 字接外放刷视频刷抖音+短视频苦态）+电梯抽烟烟味桥；「外放」不裸收（roommate 室友面分工）；插队让 waitline/已解决/自我辩解/聊别人排除；persona petpeeves 三金句实锤）----
  asyncTests.push(async () => {
    const manners = require("../miniprogram/utils/topics/manners.js");
    const roommate = require("../miniprogram/utils/topics/roommate.js");
    const waitline = require("../miniprogram/utils/topics/waitline.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：外放/电梯烟组合面
    ok("man.hit-1", manners.manHit("地铁上有人外放刷短视频,吵死"));
    ok("man.hit-2", manners.manHit("公交车上旁边人刷抖音外放"));
    ok("man.hit-3", manners.manHit("电梯里有人抽烟,熏死了"));
    ok("man.hit-4", manners.manHit("电梯烟味太重了"));
    ok("man.hit-5", manners.manHit("有人一直外放刷视频没戴耳机"));
    ok("man.hit-6", manners.manHit("高铁上外放大声追剧"));
    // 不命中：无词面/室友让路/排队让路/聊别人/已解决/自我辩解
    ok("man.no-1", !manners.manHit("今天天气不错"));
    ok("man.no-2", !manners.manHit("室友外放打游戏真烦"));
    ok("man.no-3", !manners.manHit("排队排了一个小时"));
    ok("man.no-4", !manners.manHit("他朋友在宿舍外放"));
    ok("man.no-5", !manners.manHit("外放声音已经让他关了"));
    ok("man.no-6", !manners.manHit("我自己在房间外放咋了"));
    // 让路互证：室友外放归 roommate、纯排队归 waitline
    ok("man.yield-1", roommate.roommateHit("室友外放打游戏真烦"));
    ok("man.yield-2", waitline.waitlineHit("排队排了一个小时") && !manners.manHit("排队排了一个小时"));
    // 双注并存：具体苦+泛烦双注 vent、排队+外放双注 waitline（note 互补）
    ok("man.dual-1", manners.manHit("大声刷短视频烦死了"));
    // 窗口计数：12h
    eq("man.count-2", manners.manCount([mk("地铁有人外放刷视频", now), mk("电梯里又有人抽烟", now - 1000)], now), 2);
    eq("man.count-0", manners.manCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级：1 次=三件套；≥2 次=耳朵只对彼此开放规矩；0 次=空串
    ok("man.note-1", manners.note([mk("地铁上有人外放刷短视频", now)], now).indexOf("耳机库存") > 0);
    ok("man.note-2", manners.note([mk("地铁上有人外放刷短视频", now), mk("电梯里又有人抽烟", now - 1000)], now).indexOf("只对彼此开放") > 0);
    eq("man.note-0", manners.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28as. snide.js：她接他被阴阳怪气之苦（v1.168.0，阴阳我裸收/被阴阳被动/成语族裸收/领主语桥；阴阳师施刺已解决自我苛责排除；vent 气死双注）----
  asyncTests.push(async () => {
    const snide = require("../miniprogram/utils/topics/snide.js");
    const selfmock = require("../miniprogram/utils/topics/selfmock.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：指向形态/成语族/领主语桥
    ok("sn.hit-1", snide.snideHit("同事说话阴阳怪气的"));
    ok("sn.hit-2", snide.snideHit("领导阴阳我，什么意思啊"));
    ok("sn.hit-3", snide.snideHit("被阴阳了一下午，难受"));
    ok("sn.hit-4", snide.snideHit("有人一直冷嘲热讽"));
    ok("sn.hit-5", snide.snideHit("老板指桑骂槐含沙射影"));
    ok("sn.hit-6", snide.snideHit("他们说话夹枪带棒的"));
    // 不命中：无词/阴阳师/施刺/已解决/别指向/自我苛责
    ok("sn.no-1", !snide.snideHit("今天天气不错"));
    ok("sn.no-2", !snide.snideHit("我最近在玩阴阳师"));
    ok("sn.no-3", !snide.snideHit("我阴阳他两句怎么了"));
    ok("sn.no-4", !snide.snideHit("我怼回去了，他没话说了"));
    ok("sn.no-5", !snide.snideHit("别阴阳我，我不接招"));
    ok("sn.no-6", !snide.snideHit("我对自己太刻薄了"));
    // 域分工互证：自我苛责（自贬）归 selfmock，被刺归 snide——「对自己刻薄」snide 不收
    ok("sn.yield-selfmock", !snide.snideHit("我太没用了") && selfmock.mockHit("我太没用了"));
    // 双注并存：气死裸词 vent 泛吐槽兜底与具体域互补（同 v1.167 白名单先例）
    ok("sn.dual", snide.snideHit("领导阴阳我，气死我了") && vent.ventHit("领导阴阳我，气死我了"));
    // 计数
    eq("sn.count-2", snide.snideCount([mk("同事阴阳我", now), mk("又被冷嘲热讽", now - 1000)], now), 2);
    eq("sn.count-0", snide.snideCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级
    ok("sn.note-1", snide.note([mk("同事阴阳怪气我", now)], now).indexOf("回十句") > 0);
    ok("sn.note-2", snide.note([mk("同事阴阳怪气我", now), mk("又被冷嘲热讽", now - 1000)], now).indexOf("练一遍") > 0);
    eq("sn.note-0", snide.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28at. ungr.js：她接他帮人不被领情之苦（v1.169.0，不领情/好心没好报/白帮忙桥/谢字指向面/帮转头忘桥/领主语桥；已解决/帮倒忙自省/关心语境/忘了道谢排除；wasted 白干域分工/vent 气死双注）----
  asyncTests.push(async () => {
    const ungr = require("../miniprogram/utils/topics/ungr.js");
    const wasted = require("../miniprogram/utils/topics/wasted.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：不领情面/白帮桥/指向面/帮转头桥
    ok("un.hit-1", ungr.ungrHit("帮他忙了一下午，连句谢都没有"));
    ok("un.hit-2", ungr.ungrHit("同事把我的帮忙当理所当然"));
    ok("un.hit-3", ungr.ungrHit("好心帮了他，结果不领情"));
    ok("un.hit-4", ungr.ungrHit("白帮忙了，人家转头就不当回事"));
    ok("un.hit-5", ungr.ungrHit("帮完连个谢谢都不说"));
    ok("un.hit-6", ungr.ungrHit("帮了跟没帮一样，转头就忘"));
    // 不命中：已解决/自省/关心语境/转述/wasted 让路
    ok("un.no-1", !ungr.ungrHit("今天天气不错"));
    ok("un.no-2", !ungr.ungrHit("他谢我了，还挺客气"));
    ok("un.no-3", !ungr.ungrHit("我是不是帮倒忙了"));
    ok("un.no-4", !ungr.ungrHit("他把自己身体不当回事"));
    ok("un.no-5", !ungr.ungrHit("她朋友不领情，跟我没关系"));
    ok("un.no-6", !ungr.ungrHit("她帮我搬家，我转头就忘了道谢"));
    // 域分工互证：心血白干归 wasted、人情白帮归本域
    ok("un.yield-wasted", !ungr.ungrHit("白干了一下午") && wasted.wastedHit("白干了一下午"));
    // 双注并存：气死裸词 vent 泛吐槽兜底
    ok("un.dual", ungr.ungrHit("帮了他一下午连句谢都没有，气死我了") && vent.ventHit("帮了他一下午连句谢都没有，气死我了"));
    // 计数
    eq("un.count-2", ungr.ungrCount([mk("帮人白帮忙了", now), mk("同事又理所当然", now - 1000)], now), 2);
    eq("un.count-0", ungr.ungrCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级
    ok("un.note-1", ungr.note([mk("帮了他连句谢都没有", now)], now).indexOf("转头不当回事") > 0);
    ok("un.note-2", ungr.note([mk("帮了他连句谢都没有", now), mk("又白帮忙了", now - 1000)], now).indexOf("免费劳动力") > 0);
    eq("un.note-0", ungr.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28au. dismis.js：她接他被敷衍之苦（v1.170.0，敷衍裸收/好太真敷衍/拟态回复桥回个哦/打发桥/嗯哦随便三连；job 已读不回让路/refund 客服让路/嗯嗯双叠积极确认排除；vent 无语双注）----
  asyncTests.push(async () => {
    const dismis = require("../miniprogram/utils/topics/dismis.js");
    const job = require("../miniprogram/utils/topics/job.js");
    const refund = require("../miniprogram/utils/topics/refund.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：敷衍裸收/拟态回复/打发桥/三连
    ok("dis.hit-1", dismis.dismisHit("他回我全是嗯和哦"));
    ok("dis.hit-2", dismis.dismisHit("发了一大段，就回个哦"));
    ok("dis.hit-3", dismis.dismisHit("跟他说话好敷衍"));
    ok("dis.hit-4", dismis.dismisHit("同事回消息就回个嗯"));
    ok("dis.hit-5", dismis.dismisHit("一句哦就把我打发了"));
    ok("dis.hit-6", dismis.dismisHit("嗯哦随便三连，明显在赶我走"));
    // 不命中：job 让路/refund 让路/已解决/转述/积极确认
    ok("dis.no-1", !dismis.dismisHit("今天天气不错"));
    ok("dis.no-2", !dismis.dismisHit("投了简历已读不回"));
    ok("dis.no-3", !dismis.dismisHit("客服太敷衍了"));
    ok("dis.no-4", !dismis.dismisHit("他回复得很认真"));
    ok("dis.no-5", !dismis.dismisHit("他朋友敷衍他，跟我没关系"));
    ok("dis.no-6", !dismis.dismisHit("嗯嗯，好的"));
    // 域分工互证：求职已读不回归 job、客服敷衍归 refund
    ok("dis.yield-job", !dismis.dismisHit("投了简历已读不回") && job.jobHit("投了简历已读不回"));
    ok("dis.yield-refund", !dismis.dismisHit("客服太敷衍了") && refund.refundHit("客服太敷衍了"));
    // 双注并存：无语裸词 vent 泛吐槽兜底
    ok("dis.dual", dismis.dismisHit("他就回个哦，无语死了") && vent.ventHit("他就回个哦，无语死了"));
    // 计数
    eq("dis.count-2", dismis.dismisCount([mk("他就回个哦", now), mk("又好敷衍", now - 1000)], now), 2);
    eq("dis.count-0", dismis.dismisCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级
    ok("dis.note-1", dismis.note([mk("他就回个哦", now)], now).indexOf("用心收回来") > 0);
    ok("dis.note-2", dismis.note([mk("他就回个哦", now), mk("又好敷衍", now - 1000)], now).indexOf("优先级里安静地挪下去") > 0);
    eq("dis.note-0", dismis.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28av. gossip.js：她接他被背后说坏话之苦（v1.171.0，背后说我裸收/说坏话/嚼舌根/领主语桥/听见亲历桥/背后能写论文原话锚；当面直说/评理语境/施话方自省/已解决排除；vent 无语双注）----
  asyncTests.push(async () => {
    const gossip = require("../miniprogram/utils/topics/gossip.js");
    const vent = require("../miniprogram/utils/topics/vent.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中：背后说我/说坏话/嚼舌根/亲历桥/原话锚
    ok("gos.hit-1", gossip.gossipHit("有人在背后说我坏话"));
    ok("gos.hit-2", gossip.gossipHit("同事背后议论我"));
    ok("gos.hit-3", gossip.gossipHit("他们背后嚼舌根"));
    ok("gos.hit-4", gossip.gossipHit("当面不说，背后能写论文"));
    ok("gos.hit-5", gossip.gossipHit("听见他们背后说我"));
    ok("gos.hit-6", gossip.gossipHit("领导在背后编排我"));
    // 不命中：已解决/施话方自省/转述/中性议论/当面直说/评理语境
    ok("gos.no-1", !gossip.gossipHit("今天天气不错"));
    ok("gos.no-2", !gossip.gossipHit("说开了就好了"));
    ok("gos.no-3", !gossip.gossipHit("我不该在背后说他"));
    ok("gos.no-4", !gossip.gossipHit("他朋友背后说他，跟我没关系"));
    ok("gos.no-5", !gossip.gossipHit("大家都在议论这件事"));
    ok("gos.no-6", !gossip.gossipHit("他们当面说我坏话"));
    ok("gos.no-7", !gossip.gossipHit("背后议论别人真不好"));
    // 双注并存：无语裸词 vent 泛吐槽兜底
    ok("gos.dual", gossip.gossipHit("同事背后说我坏话，无语死了") && vent.ventHit("同事背后说我坏话，无语死了"));
    // 计数
    eq("gos.count-2", gossip.gossipCount([mk("有人背后说我坏话", now), mk("又听见他们议论我", now - 1000)], now), 2);
    eq("gos.count-0", gossip.gossipCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级
    ok("gos.note-1", gossip.note([mk("同事背后说我坏话", now)], now).indexOf("背后能写论文") > 0);
    ok("gos.note-2", gossip.note([mk("同事背后说我坏话", now), mk("又听见他们议论我", now - 1000)], now).indexOf("有话当面说") > 0);
    eq("gos.note-0", gossip.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28aw. emb.js：她接他被拿糗事当谈资之苦（v1.172.0，笑话我/被…笑话/开涮桥/谈资桥/反复讲桥/社交货币原话锚；自嘲/施话方/主动讲笑话/已解决排除；selfmock 我就是个笑话域分工）----
  asyncTests.push(async () => {
    const emb = require("../miniprogram/utils/topics/emb.js");
    const selfmock = require("../miniprogram/utils/topics/selfmock.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    // 命中
    ok("emb.hit-1", emb.embHit("他们老拿这事开玩笑"));
    ok("emb.hit-2", emb.embHit("被同事笑话了，说了一星期了"));
    ok("emb.hit-3", emb.embHit("领导拿那个开涮"));
    ok("emb.hit-4", emb.embHit("这事成了他们的段子，逢人就讲"));
    ok("emb.hit-5", emb.embHit("我的糗事成了笑柄，说个没完"));
    ok("emb.hit-6", emb.embHit("拿别人的糗事当社交货币，讲一次可以反复讲"));
    // 排除
    ok("emb.no-1", !emb.embHit("我先笑自己，主动权就还在"));
    ok("emb.no-2", !emb.embHit("我自己也拿这事说，都翻篇了"));
    ok("emb.no-3", !emb.embHit("讲个笑话给大家听"));
    ok("emb.no-4", !emb.embHit("这事翻篇了，没人再提"));
    ok("emb.no-5", !emb.embHit("我拿他的糗事开玩笑"));
    ok("emb.no-6", !emb.embHit("他今天讲了个笑话，挺好笑"));
    // 域分工：我就是个笑话归 selfmock 自贬域，本域不接
    ok("emb.no-7", !emb.embHit("我就是个笑话"));
    ok("emb.split", emb.embHit("被同事笑话了，说了一星期了") && selfmock.mockHit("我就是个笑话"));
    // 计数
    eq("emb.count-2", emb.embCount([mk("他们老拿这事开玩笑", now), mk("又把我当段子讲", now - 1000)], now), 2);
    eq("emb.count-0", emb.embCount([mk("今天天气不错", now - 60000)], now), 0);
    // note 分级
    ok("emb.note-1", emb.note([mk("他们老拿这事开玩笑", now)], now).indexOf("社交货币") > 0);
    ok("emb.note-2", emb.note([mk("他们老拿这事开玩笑", now), mk("又把我当段子讲", now - 1000)], now).indexOf("主动权") > 0);
    eq("emb.note-0", emb.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28ax. apolog.js：她接他被敷衍道歉之苦（v1.173.0，敷衍道歉裸收/对不起三连/道歉带但是/行了行了我错了不耐烦桥/说得太顺口原话锚；他是道歉方/已和解/评理语境排除）----
  asyncTests.push(async () => {
    const apolog = require("../miniprogram/utils/topics/apolog.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("apo.hit-1", apolog.apologHit("他敷衍道歉，一句对不起就完事"));
    ok("apo.hit-2", apolog.apologHit("对不起对不起对不起，说了十遍了"));
    ok("apo.hit-3", apolog.apologHit("道歉还带但是，有什么诚意"));
    ok("apo.hit-4", apolog.apologHit("行了行了我错了，你还要怎样"));
    ok("apo.hit-5", apolog.apologHit("我错了还不行吗，真是的"));
    ok("apo.hit-6", apolog.apologHit("一句抱歉就想翻篇，想得美"));
    ok("apo.no-1", !apolog.apologHit("我跟他道歉了，和好了"));
    ok("apo.no-2", !apolog.apologHit("我认错了，不该那样说话"));
    ok("apo.no-3", !apolog.apologHit("他认真道了歉，很有诚意"));
    ok("apo.no-4", !apolog.apologHit("该道歉的是他"));
    ok("apo.no-5", !apolog.apologHit("今天该道歉的是我"));
    eq("apo.count-2", apolog.apologCount([mk("他敷衍道歉，不走心", now), mk("又一句对不起完了", now - 1000)], now), 2);
    eq("apo.count-0", apolog.apologCount([mk("今天天气不错", now - 60000)], now), 0);
    ok("apo.note-1", apolog.note([mk("他敷衍道歉，不走心", now)], now).indexOf("说得太顺口") > 0);
    ok("apo.note-2", apolog.note([mk("他敷衍道歉，不走心", now), mk("又一句对不起完了", now - 1000)], now).indexOf("错在哪") > 0);
    eq("apo.note-0", apolog.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28ay. bossy.js：她接他被使唤之苦（v1.174.0，使唤我裸收/频次桥/拿我当佣人/呼之即来/被需要变成被使唤原话锚；主动帮忙/已解决/转述排除；errand 跑空趟域不撞）----
  asyncTests.push(async () => {
    const bossy = require("../miniprogram/utils/topics/bossy.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("bos.hit-1", bossy.bossyHit("他们天天使唤我，连个请字都没有"));
    ok("bos.hit-2", bossy.bossyHit("同事老支使我跑腿"));
    ok("bos.hit-3", bossy.bossyHit("把我当佣人使，呼来喝去的"));
    ok("bos.hit-4", bossy.bossyHit("拿我当免费劳动力，说跟我欠他一样"));
    ok("bos.hit-5", bossy.bossyHit("随叫随到，就像保姆似的"));
    ok("bos.hit-6", bossy.bossyHit("领导总喊我去打杂"));
    ok("bos.no-1", !bossy.bossyHit("我主动帮他，我乐意"));
    ok("bos.no-2", !bossy.bossyHit("麻烦你帮我拿一下快递"));
    ok("bos.no-3", !bossy.bossyHit("拜托你帮个忙"));
    ok("bos.no-4", !bossy.bossyHit("他不使唤我了，说开了"));
    ok("bos.no-5", !bossy.bossyHit("他朋友被人使唤，气死人"));
    eq("bos.count-2", bossy.bossyCount([mk("他们天天使唤我", now), mk("又喊我去跑腿", now - 1000)], now), 2);
    eq("bos.count-0", bossy.bossyCount([mk("今天天气不错", now - 60000)], now), 0);
    ok("bos.note-1", bossy.note([mk("他们天天使唤我", now)], now).indexOf("被使唤") > 0);
    ok("bos.note-2", bossy.note([mk("他们天天使唤我", now), mk("又喊我去跑腿", now - 1000)], now).indexOf("被使唤") > 0);
    eq("bos.note-0", bossy.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28az. squir.js：她接他收藏吃灰之苦（v1.175.0，收藏吃灰裸收/数字桥（persona 原话「收藏了一百个教程，打开过三个」接得住）/囤书课桥/知识的松鼠症原话锚；天天用/求推荐/整理收藏夹排除）----
  asyncTests.push(async () => {
    const squir = require("../miniprogram/utils/topics/squir.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("squ.hit-1", squir.squirHit("收藏了一百个教程，打开过三个"));
    ok("squ.hit-2", squir.squirHit("收藏夹全是吃灰的课"));
    ok("squ.hit-3", squir.squirHit("码住就等于看了"));
    ok("squ.hit-4", squir.squirHit("囤了一堆书从没打开"));
    ok("squ.hit-5", squir.squirHit("知识的松鼠症没救了"));
    ok("squ.hit-6", squir.squirHit("收藏了一堆课没打开过"));
    ok("squ.no-1", !squir.squirHit("这个教程收藏了天天用"));
    ok("squ.no-2", !squir.squirHit("那篇文章我反复看了好几遍"));
    ok("squ.no-3", !squir.squirHit("有什么好书推荐一下"));
    ok("squ.no-4", !squir.squirHit("我把收藏夹整理好了"));
    eq("squ.count-2", squir.squirCount([mk("收藏夹全是吃灰的", now), mk("又囤了一堆课", now - 1000)], now), 2);
    eq("squ.count-0", squir.squirCount([mk("今天天气不错", now - 60000)], now), 0);
    ok("squ.note-1", squir.note([mk("收藏夹全是吃灰的", now)], now).indexOf("松鼠症") > 0);
    ok("squ.note-2", squir.note([mk("收藏夹全是吃灰的", now), mk("又囤了一堆课", now - 1000)], now).indexOf("正在学") > 0);
    eq("squ.note-0", squir.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28ba. hate.js：她接他被网暴之苦（v1.176.0，被网暴/被人肉/被挂裸收/围攻桥/评论区沦陷/发帖被冲桥/冲人肉+陌生人审判原话锚；看客聊别人/已解决/正常批评排除）----
  asyncTests.push(async () => {
    const hate = require("../miniprogram/utils/topics/hate.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("hat.hit-1", hate.hateHit("发了个帖被一群人骂"));
    ok("hat.hit-2", hate.hateHit("被网暴了，评论区全在喷我"));
    ok("hat.hit-3", hate.hateHit("一堆人围攻我，上来就骂"));
    ok("hat.hit-4", hate.hateHit("我的评论被怼了，一群人跟着喷"));
    ok("hat.hit-5", hate.hateHit("被杠精围攻，删不过来"));
    ok("hat.hit-6", hate.hateHit("被人肉了，好可怕"));
    ok("hat.no-1", !hate.hateHit("大家在网暴那个明星"));
    ok("hat.no-2", !hate.hateHit("我删帖了，消停了"));
    ok("hat.no-3", !hate.hateHit("评论区有人说得对，批评得有道理"));
    ok("hat.no-4", !hate.hateHit("网暴他的人真过分"));
    eq("hat.count-2", hate.hateCount([mk("发帖被喷了", now), mk("评论区还在骂", now - 1000)], now), 2);
    eq("hat.count-0", hate.hateCount([mk("今天天气不错", now - 60000)], now), 0);
    ok("hat.note-1", hate.note([mk("发帖被喷了", now)], now).indexOf("陌生人审判") > 0);
    ok("hat.note-2", hate.note([mk("发帖被喷了", now), mk("评论区还在骂", now - 1000)], now).indexOf("围猎") > 0);
    eq("hat.note-0", hate.note([mk("今天天气不错", now - 60000)], now), "");
  });

  // ---- 28bb. voice.js：她接他被语音方阵轰炸之苦（v1.177.0，语音方阵/轰炸/长语音裸收/数量桥（量词可缺）/60秒时长桥/全是语音沟通桥/别发语音桥；自己要发/通话/转文字/已听/语音指挥/聊别人排除）----
  asyncTests.push(async () => {
    const voice = require("../miniprogram/utils/topics/voice.js");
    const now = Date.now();
    const mk = (t, ts) => ({ role: "user", content: t, ts });
    ok("voc.hit-1", voice.voiceHit("同事给我发了五条语音"));
    ok("voc.hit-2", voice.voiceHit("一串六十秒语音听不完"));
    ok("voc.hit-3", voice.voiceHit("又被人语音轰炸了"));
    ok("voc.hit-4", voice.voiceHit("发了一堆语音"));
    ok("voc.hit-5", voice.voiceHit("群里全是语音没人打字"));
    ok("voc.hit-6", voice.voiceHit("能不能别用语音"));
    ok("voc.no-1", !voice.voiceHit("我想发个语音给他"));
    ok("voc.no-2", !voice.voiceHit("打了个语音通话"));
    ok("voc.no-3", !voice.voiceHit("我把那几条转成文字了"));
    ok("voc.no-4", !voice.voiceHit("他朋友给我发语音方阵"));
    eq("voc.count-2", voice.voiceCount([mk("同事发了五条语音", now), mk("又是语音轰炸", now - 1000)], now), 2);
    eq("voc.count-0", voice.voiceCount([mk("今天天气不错", now - 60000)], now), 0);
    ok("voc.note-1", voice.note([mk("同事发了五条语音", now)], now).indexOf("出什么事了") > 0);
    ok("voc.note-2", voice.note([mk("同事发了五条语音", now), mk("又是语音轰炸", now - 1000)], now).indexOf("还在轰炸") > 0);
    eq("voc.note-0", voice.note([mk("今天天气不错", now - 60000)], now), "");
  });

  asyncTests.push(async function testTopicWindowsAndOrder() {
    const now = new Date(2026, 9, 1, 12).getTime();
    const user = (content) => ({ role: "user", content, ts: now });
    const printer = require("../miniprogram/utils/topics/printer");
    const busy = require("../miniprogram/utils/topics/busy");
    const history = [
      user("今晚要加班"),
      user("又收到请帖了"),
      user("打印机卡纸了"),
      { role: "ai", content: "打印机还是卡纸", ts: now },
      { ...user("打印机卡纸了"), failed: true },
      user("把猫寄养了"),
      { ...user(""), imgPath: "photo.jpg" },
      { role: "pat", content: "拍了拍", ts: now },
      user("被窝封印了我")
    ];
    const ing = await chatFlow.buildPayload({ personaPrompt: "", contextLimit: 2 }, history, null, "", now);
    const prompt = asm.assemble(ing.core, ing.softs).sys; // v1.423.0 原料经服务端拼装
    const once = printer.note([history[2]], now);
    ok("payload.recent-three-user-texts", once.length > 0 && prompt.includes(once));
    ok("payload.old-short-window-hit-ignored", !prompt.includes(busy.note([history[0]], now)));
    const order = ["【他印之苦】", "【人情份子钱】", "【宠物寄养分离】", "【他赖床】"].map((s) => prompt.indexOf(s));
    ok("payload.recent-and-history-notes-in-order", order.every((pos, i) => pos >= 0 && (!i || pos > order[i - 1])));
  });
}

module.exports = registerTopicTests;
