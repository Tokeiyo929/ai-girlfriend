// 她分享歌曲（v1.270.0，微信音乐分享卡同构）：她偶尔把正在单曲循环的那首发过来——
// 微信里分享歌是「我在听这个，分享给你」的状态外露，不是乐评投稿。歌池 v1.612.0 起接
// 真实数据：他的 music_tracks 收藏歌单（Neon→bridge facts「他收藏的歌」→hisData）经
// poolFromFacts 解析成池传进来，她的分享变成「翻他歌单循环上了，分享回来」——情侣间
// 真听对方收藏的歌，比编出来的她自己的歌单更同构；没同步过 facts 时回落她的人物志池
// （《大风吹》到坂本龙一、画画单曲循环老习惯、失眠夜的雨声歌单），零数据世界功能不死。
// 纯函数 Node 可测：语境检测（他聊到歌就分享，没聊则低频随机分享手头循环的歌）+
// 门控（档位/轮数/冷却）全在 decide，编排层只管组池、落歌卡和轻锚。
const MIN_ROUNDS = 6;
const COOLDOWN_MS = 36 * 60 * 60 * 1000; // 36h 冷却：歌单很杂但不是歌单机
const CHANCE = { flat: 0.06, low: 0.05, upset: 0.08, good: 0.05, happy: 0.06 };
// 语境词表：他聊到歌/音乐/安利，语境命中时概率翻倍（聊到了才发，更顺理成章）
const TRIGGERS = ["歌", "音乐", "听什么", "安利", "单曲循环", "旋律", "伴奏", "原唱"];
// 歌单词表（零数据回落池）：title/artist 全从她的人物志锚点出（她的循环=她的状态外露）
const SONGS = [
  { title: "大风吹", artist: "王赫野 / 刘惜君", why: "循环到第三天的那首，画画全靠它吊着一口气" },
  { title: "Merry Christmas Mr. Lawrence", artist: "坂本龙一", why: "他的音乐会她看不成了，歌还在——想见的人想看的东西别拖" },
  { title: "雨声歌单", artist: "失眠夜特供", why: "数呼吸数不下去的时候听这个，情绪过了夜再说话" },
  { title: "南方的秋天", artist: "周子琰", why: "老歌循环党，她听歌基本不追新歌，每次循环都是老的" }
];
// 真实歌池上限：收藏歌单可能几百首，取最近 12 首足够轮换（facts 按 ts 降序存，头部即最新）
const POOL_CAP = 12;
// facts→歌池解析（v1.612.0）：只认 key 以 music: 开头的条目，fact 文案是 push-neon 的
// 固定格式「他收藏的歌「title」——artist（专辑《album》）」（artist/专辑/B站后缀都可缺省），
// 正则拆回结构；解析不出「」的残缺文案整条丢弃，同 title 去重（收藏改条目同歌重复），保持
// 入参顺序（调用方传 ts 降序的 currentFacts(loadFacts())——每 key 取 ts 最新再保序，即
// 「他现在收藏的、最近收藏优先」，v1.615.0 池源口径同家族）。纯函数，编排在 chatFlow。
function poolFromFacts(facts) {
  const seen = {};
  const pool = [];
  (Array.isArray(facts) ? facts : []).forEach((f) => {
    if (!f || typeof f.key !== "string" || f.key.indexOf("music:") !== 0) return;
    const m = /^他收藏的歌「(.+?)」(?:——([^（，]+))?/.exec(String(f.fact || ""));
    if (!m || !m[1]) return;
    if (seen[m[1]]) return;
    seen[m[1]] = 1;
    pool.push({ title: m[1], artist: m[2] || "" });
    if (pool.length >= POOL_CAP) return;
  });
  return pool;
}
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const text = String(o.content || "");
  const hit = TRIGGERS.some((t) => text.indexOf(t) >= 0);
  const base = o.tier && CHANCE[o.tier] != null ? CHANCE[o.tier] : CHANCE.flat;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (hit ? base * 2 : base)) return null;
  const prand = typeof o.pick === "number" ? o.pick : Math.random();
  const pool = Array.isArray(o.pool) && o.pool.length ? o.pool : SONGS;
  const s = pool[Math.floor(prand * pool.length) % pool.length];
  // 真实池的歌来自他收藏的歌单（他的档案里有），她的分享锚成「翻他歌单循环上了分享回来」
  // ——数据本身是「他收藏的歌」，锚成她自己的新发现会同页自相矛盾；人物志池无此
  // 事实，保留原 why 状态外露锚。行为锚（分享状态/别乐评人/别郑重其事）两池同款。
  const note = Array.isArray(o.pool) && o.pool.length
    ? "\n\n【她给他分享了一首歌】" + s.title + (s.artist ? "——" + s.artist : "") +
      "。这首是他收藏过的歌，她翻他的歌单循环上了，分享回来就是「我也在听这个」。分享歌就是分享状态：" +
      "顺着接一句自己最近听的就好，别当乐评人写听后感，也别郑重其事问「你怎么听这个」。"
    : "\n\n【她给他分享了一首歌】" + s.title + "——" + s.why + "。分享歌就是分享状态：" +
      "她循环什么歌就是什么心情，顺着接一句自己最近听的就好，别当乐评人写听后感，也别郑重其事问「你怎么听这个」。";
  return {
    song: { title: s.title, artist: s.artist },
    text: "[歌曲] " + s.title,
    note: note
  };
}
module.exports = { decide, poolFromFacts, TRIGGERS, SONGS, POOL_CAP, MIN_ROUNDS, COOLDOWN_MS, CHANCE };
