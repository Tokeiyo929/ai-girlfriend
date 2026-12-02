// 她给我动态点赞评论（v1.411.0，微信朋友圈双向互动同构）：此前朋友圈是单向的——我能赞
// 评论她的动态，我发的动态她从不反应；真实微信里朋友会刷到你的动态然后点赞评论。纯函数
// Node 可测：门控（发出时间窗）+情绪档位概率+词表池全在 react，编排层（moments 页刷新）
// 只管落账持久化与 toast。决策终身一次：某条动态一旦进入决策（可反应或看过没互动）就落
// hr 账，之后永不重掷——她不会今天点赞明天又补赞，也不会对你三天前的动态突然感兴趣。
//
// 反应时刻建模：她「刷到」你动态的时刻 = 发出后 10 分钟 ~ 最长 6 小时内的某刻（clamp 到
// 当前时刻之前），展示上就是动态发出一段时间后她点的赞，不出现未来时间戳。

// 门控：发出去至少 10 分钟她才刷到（秒赞像机器人盯屏）；超 72 小时的旧帖不补反应
const MIN_AGE_MS = 10 * 60 * 1000;
const MAX_AGE_MS = 72 * 3600 * 1000;
// 反应时刻跨度：发出后 10 分钟~最长 6 小时内的某刻
const REACT_SPAN_MS = 6 * 3600 * 1000;

// 情绪档位（mood.TIERS key）→ 点赞率：朋友圈点赞是低成本社交动作，心情正常就大概率点；
// 挺高兴几乎逢帖必赞；有情绪的时候懒得点赞
const LIKE_CHANCE = { flat: 0.55, low: 0.6, good: 0.75, happy: 0.8, upset: 0.2 };

// 评论率基表：评论要说一句话，比点赞门槛高；有图/长文更容易有话说
const CMT_CHANCE = { flat: 0.25, low: 0.2, good: 0.35, happy: 0.4, upset: 0.05 };
const CMT_BOOST_IMG = 0.1; // 有图 +
const CMT_BOOST_LONG = 0.1; // 正文 ≥ 40 字 +
const CMT_CAP = 0.5; // 评论率封顶（再好的心情也不会条条都评）
const LONG_TEXT = 40;

// 评论词表池（窄双字词防误中，同 herfile 语境词表纪律）：内容优先——正文命中话题池就聊
// 话题，没命中但有图就夸图，纯文字没话题落通用池。池子文案都带她画师+恋人的口吻。
const POOLS = [
  {
    re: /(旅行|出发|打卡|山上|海边|老街|古镇|爬山|风景|景区|日落)/,
    texts: ["拍得真好，下次带我一起", "这里我也想去，记下了", "看照片就想去"]
  },
  {
    re: /(吃|好吃|饭|菜|烤|火锅|咖啡|奶茶|甜|面|早餐|晚餐|宵夜)/,
    texts: ["看饿了，下次带我去", "这也太香了吧", "给我留一口"]
  },
  {
    re: /(加班|累|熬|忙|项目|上线|评审)/,
    texts: ["别熬太晚，早点睡", "忙完记得吃饭", "辛苦了，摸摸"]
  },
  {
    re: /(画|稿|速写|上色|灵感|线稿)/,
    texts: ["构图好舒服，谁画的这么厉害", "灵感来的时候就要抓住", "这线条我爱了"]
  }
];
const IMG_POOL = ["这张构图绝了", "随手拍都这么好看？", "色调好舒服"];
const GENERIC_POOL = ["哈哈哈", "记录生活挺好", "不错嘛", "看到了，不错"];

// 选池+选文案（纯函数）：话题池 > 夸图池 > 通用池
function pickComment(p, rng) {
  const text = (p && p.text) || "";
  const pool = POOLS.find((x) => x.re.test(text));
  const arr = pool ? pool.texts : ((p.images || []).length ? IMG_POOL : GENERIC_POOL);
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

// 批量决策（纯函数，不改入参，返回新数组）：
// list=我的动态（momentsMine.load 形状），opts.now=当前时刻，opts.rng=随机函数
//（生产 Math.random，测试传定值/计数闭包可复现），opts.tier=她当前心情档位 key。
// 返回 { changed, likeCount, cmtCount, list }——likeCount/cmtCount 是本轮新增的可见互动数
//（墓碑不计，页面只在新互动 > 0 时 toast）。
function react(list, opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const tier = o.tier || "flat";
  let likeCount = 0;
  let cmtCount = 0;
  // notices（v1.471.0）：本轮新增互动明细 [{postId, kind, text}]，给朋友圈铃铛通知账落账用
  const notices = [];
  const out = (Array.isArray(list) ? list : []).map((p) => {
    // 已决策过（有 hr 账）或脏数据：原样返回，终身不重掷
    // 私密动态（v1.485.0，微信发朋友圈「谁可以看→私密」同构）：vis===1 她根本看不到，
    // 不进决策机——不互动也不落墓碑（墓碑=她看过没兴趣，私密条没有「看过」这一说），
    // 日后改回公开照常从零决策
    if (!p || typeof p !== "object" || !p.id || p.hr || p.vis === 1) return p;
    const at = typeof p.at === "number" ? p.at : 0;
    const age = now - at;
    if (age < MIN_AGE_MS || age > MAX_AGE_MS) return p;
    const rLike = rng();
    const rCmt = rng();
    const like = rLike < (LIKE_CHANCE[tier] || LIKE_CHANCE.flat) ? 1 : 0;
    let chance = typeof CMT_CHANCE[tier] === "number" ? CMT_CHANCE[tier] : CMT_CHANCE.flat;
    if ((p.images || []).length) chance += CMT_BOOST_IMG;
    if (((p.text || "").length) >= LONG_TEXT) chance += CMT_BOOST_LONG;
    if (chance > CMT_CAP) chance = CMT_CAP;
    const doCmt = rCmt < chance;
    if (!like && !doCmt) {
      // 看过没互动：落墓碑账，之后永不重掷（她不会对旧帖突然感兴趣）
      // 重建保真（v1.477.0）：p 来自 load() 白名单，Object.assign 全量带过只覆盖决策账——
      // 原来只挑 {id,at,text,images,hr} 会把我侧动态的 video（v1.469）/loc（v1.474）/pinned
      // 在她互动落账那一刷全洗掉，动态掉成纯文字
      return Object.assign({}, p, { at: at, hr: { ts: 0, like: 0, comments: [] } });
    }
    // 反应时刻：发出后 10 分钟 ~ 最长 6 小时内的某刻，且不晚于当前时刻
    const span = Math.min(REACT_SPAN_MS, age) - MIN_AGE_MS;
    const delay = MIN_AGE_MS + (span > 0 ? rng() * span : 0);
    const ts = Math.min(now, at + delay);
    const comments = doCmt ? [{ text: pickComment(p, rng), ts: ts }] : [];
    if (like) likeCount += 1;
    if (comments.length) cmtCount += 1;
    if (like) notices.push({ postId: p.id, kind: "like", text: "", ts: ts });
    if (comments.length) notices.push({ postId: p.id, kind: "comment", text: comments[0].text, ts: comments[0].ts });
    return Object.assign({}, p, { at: at, hr: { ts: ts, like: like, comments: comments } });
  });
  return { changed: likeCount + cmtCount > 0, likeCount: likeCount, cmtCount: cmtCount, notices: notices, list: out };
}

module.exports = {
  react: react,
  pickComment: pickComment,
  MIN_AGE_MS: MIN_AGE_MS,
  MAX_AGE_MS: MAX_AGE_MS,
  REACT_SPAN_MS: REACT_SPAN_MS,
  LIKE_CHANCE: LIKE_CHANCE,
  CMT_CHANCE: CMT_CHANCE,
  CMT_BOOST_IMG: CMT_BOOST_IMG,
  CMT_BOOST_LONG: CMT_BOOST_LONG,
  CMT_CAP: CMT_CAP,
  LONG_TEXT: LONG_TEXT,
  POOLS: POOLS,
  IMG_POOL: IMG_POOL,
  GENERIC_POOL: GENERIC_POOL
};
