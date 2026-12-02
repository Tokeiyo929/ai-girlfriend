// 朋友圈楼中楼回复（v1.412.0，微信朋友圈评论回复同构）：评论此前都是单层——我评论她的
// 动态、她评论我的动态，但没人回复过评论；真实微信里楼中楼是标配，被评论的人会在评论区
// 直接回一句（「TA 回复 我：xxx」，TA=personaName）。纯函数 Node 可测，时间窗/反应时刻建模与 hermoments
// 同一把尺（require 复用，不另立山头）。决策终身一次：我的评论/我的回复一旦进入决策
//（被回复，或看过没回复落标记）就定案，之后永不重掷——她不会今天回了明天再补一句。
//
// 两个方向：
// ①herReply——她回复我在「她的动态」下的评论（feed 账）。她的评论落回同一条 comments
//   数组（{text, at, reply: 1}），紧跟在我那条评论后面（楼中楼贴着楼）。
// ②herAnswer——她回回我在「我的动态」楼中楼里的回复（momentsMine hr 账）。我的回复是
//   {reply: 1}，她的回回是 {reply: 2}，紧跟我那条；我的回复决策完落 ans: 1 标记。
// 渲染层靠 reply 数值区分说话人：无 reply=普通评论（他侧「我：」/她侧「她：」）、
// reply:1=我的回复、reply:2=她的回回，页面拼 label，模块只管决策。
//
// 豁免说明写死在源码：她的回复是词表池文案（不是 LLM），只回「反应」不回「问题」——
// 我的评论若是问句，池子兜底的共鸣短句也接得住（「要不要一起去？」→「好呀好呀」），
// 真问答走聊天（feed.block 注入她聊天里回应），两个频道并存同真实微信。

const hm = require("./hermoments");

// 情绪档位 → 回复率：楼中楼回复比点赞门槛高（要说一句）但比主动评论低（话题现成）；
// 她的动态被我评论了，礼貌+心动都会回；有情绪的时候懒得回
const REPLY_CHANCE = { flat: 0.4, low: 0.3, good: 0.55, happy: 0.6, upset: 0.1 };
const REPLY_CAP = 0.7; // 回复率封顶（再好的心情也不会句句都回）
// 我评论是夸奖的话 +（被夸了更想回）
const BOOST_PRAISE = 0.15;

// 回回率：我回了她的评论她再回一句，是轻量 ack，比主动回复更低成本
const ANSWER_CHANCE = { flat: 0.5, low: 0.4, good: 0.65, happy: 0.7, upset: 0.1 };

// 夸奖词表（窄词防误中，同 hermoments 池纪律）：我的评论命中才进谦虚池
const PRAISE_RE = /(厉害|好看|漂亮|可爱|真棒|羡慕|太强|绝了|不错|好棒)/;
// 约定词表：评论里带着「下次/一起」是邀约，她接住约定
const PLAN_RE = /(下次|带我|一起|想去|约我|带上我)/;

// 回复词表池（内容优先：被夸→谦虚池，被邀→约定池，其余→共鸣池；文案带她画师+恋人口吻）
const POOLS = {
  praise: ["过奖啦", "没有没有，一般般", "嘿嘿谢谢"],
  plan: ["说定了，到时候叫你", "拉钩，不许反悔", "好呀好呀"],
  generic: ["哈哈是的", "对呀", "必须的", "就是这么想的"]
};
// 回回池：对我回复的轻量 ack（语气词级，接什么都不断片）
const ACK_POOL = ["嘿嘿", "嗯嗯", "好呀", "哈哈哈"];

// 选回复文案（纯函数）：被夸→谦虚池 > 被邀→约定池 > 共鸣池
function pickReply(text, rng) {
  const t = text || "";
  const pool = PRAISE_RE.test(t) ? POOLS.praise : (PLAN_RE.test(t) ? POOLS.plan : POOLS.generic);
  return pool[Math.floor(rng() * pool.length) % pool.length];
}

// ①她回复我的评论（纯函数，不改入参，返回新数组）：
// list=她的动态（feed.load 形状），opts 同 hermoments.react（now/rng/tier）。
// 对每条「我的」评论（无 reply 字段且无 replied 标记）过决策：10min 内她还没刷到不动账；
// 超 72h 旧评论落墓碑（replied:1，不补回复）；窗内掷概率，中了落回复（时刻建模同
// hermoments：评论后 10min~6h 内某刻 clamp 到当前时刻之前）。返回 {changed, replyCount, list}。
function herReply(list, opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const tier = o.tier || "flat";
  let count = 0;
  // notices（v1.471.0）：本轮新增楼中楼回复明细 [{postId, kind, text}]，给朋友圈铃铛通知账落账用
  const notices = [];
  const out = (Array.isArray(list) ? list : []).map((p) => {
    if (!p || typeof p !== "object" || !p.id || !Array.isArray(p.comments)) return p;
    let dirty = false;
    const cs = [];
    for (let i = 0; i < p.comments.length; i += 1) {
      const c = p.comments[i];
      // 她自己的楼中楼回复（reply:1）与已决策的评论原样带过，终身不重掷
      if (!c || typeof c.text !== "string" || !c.text.trim() || c.reply || c.replied) {
        cs.push(c);
        continue;
      }
      const at = typeof c.at === "number" ? c.at : 0;
      const age = now - at;
      if (age < hm.MIN_AGE_MS) {
        // 还没到窗：未决策不落账（下次刷新再过）
        cs.push(c);
        continue;
      }
      dirty = true; // 进决策了：本轮必定落 replied 标记（回复或墓碑）
      let entry = null;
      if (age <= hm.MAX_AGE_MS) {
        const r = rng();
        let chance = typeof REPLY_CHANCE[tier] === "number" ? REPLY_CHANCE[tier] : REPLY_CHANCE.flat;
        if (PRAISE_RE.test(c.text)) chance += BOOST_PRAISE;
        if (chance > REPLY_CAP) chance = REPLY_CAP;
        if (r < chance) {
          const span = Math.min(hm.REACT_SPAN_MS, age) - hm.MIN_AGE_MS;
          const delay = hm.MIN_AGE_MS + (span > 0 ? rng() * span : 0);
          entry = { text: pickReply(c.text, rng), at: Math.min(now, at + delay), reply: 1 };
          count += 1;
          notices.push({ postId: p.id, kind: "reply", text: entry.text, ts: entry.at });
        }
      }
      cs.push({ text: c.text, at: at, served: c.served, replied: 1 });
      if (entry) cs.push(entry); // 楼中楼贴着楼：紧跟被回复的那条
    }
    if (!dirty) return p;
    return { id: p.id, at: p.at, text: p.text, liked: p.liked, likeNote: p.likeNote, comments: cs };
  });
  return { changed: count > 0, replyCount: count, notices: notices, list: out };
}

// ②她回回我的楼中楼回复（纯函数）：
// list=我的动态（momentsMine.load 形状）。对每条「我的回复」（reply:1 且无 ans 标记）过
// 决策：同样 10min~72h 窗+时刻建模；中了落 {text, ts, reply: 2}（她的回回），决策完落
// ans:1。返回 {changed, answerCount, list}。
function herAnswer(list, opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const tier = o.tier || "flat";
  let count = 0;
  // notices（v1.471.0）：本轮新增回回明细 [{postId, kind, text}]，给朋友圈铃铛通知账落账用
  const notices = [];
  const out = (Array.isArray(list) ? list : []).map((p) => {
    if (!p || typeof p !== "object" || !p.id || !p.hr || !Array.isArray(p.hr.comments)) return p;
    let dirty = false;
    const cs = [];
    for (let i = 0; i < p.hr.comments.length; i += 1) {
      const c = p.hr.comments[i];
      // 只决策「我的回复」（reply:1）且未决策（无 ans 标记）的；她的评论/回回原样带过
      if (!c || typeof c.text !== "string" || !c.text.trim() || c.reply !== 1 || c.ans) {
        cs.push(c);
        continue;
      }
      const ts = typeof c.ts === "number" ? c.ts : 0;
      const age = now - ts;
      if (age < hm.MIN_AGE_MS) {
        cs.push(c);
        continue;
      }
      dirty = true;
      let entry = null;
      if (age <= hm.MAX_AGE_MS) {
        const r = rng();
        const chance = typeof ANSWER_CHANCE[tier] === "number" ? ANSWER_CHANCE[tier] : ANSWER_CHANCE.flat;
        if (r < chance) {
          const span = Math.min(hm.REACT_SPAN_MS, age) - hm.MIN_AGE_MS;
          const delay = hm.MIN_AGE_MS + (span > 0 ? rng() * span : 0);
          entry = {
            text: ACK_POOL[Math.floor(rng() * ACK_POOL.length) % ACK_POOL.length],
            ts: Math.min(now, ts + delay),
            reply: 2
          };
          count += 1;
          notices.push({ postId: p.id, kind: "reply", text: entry.text, ts: entry.ts });
        }
      }
      cs.push({ text: c.text, ts: ts, reply: 1, ans: 1 });
      if (entry) cs.push(entry);
    }
    if (!dirty) return p;
    // 重建保真（v1.477.0，同 hermoments 口径）：Object.assign 全量带过只覆盖决策账，
    // video（v1.469）/loc（v1.474）/pinned 不再在她回回落账那一刷被洗掉
    return Object.assign({}, p, { hr: { ts: p.hr.ts, like: p.hr.like, comments: cs } });
  });
  return { changed: count > 0, answerCount: count, notices: notices, list: out };
}

module.exports = {
  herReply: herReply,
  herAnswer: herAnswer,
  pickReply: pickReply,
  REPLY_CHANCE: REPLY_CHANCE,
  REPLY_CAP: REPLY_CAP,
  BOOST_PRAISE: BOOST_PRAISE,
  ANSWER_CHANCE: ANSWER_CHANCE,
  PRAISE_RE: PRAISE_RE,
  PLAN_RE: PLAN_RE,
  POOLS: POOLS,
  ACK_POOL: ACK_POOL
};
