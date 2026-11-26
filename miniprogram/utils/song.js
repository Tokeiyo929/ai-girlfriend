// 她分享歌曲（v1.270.0，微信音乐分享卡同构）：她偶尔把正在单曲循环的那首发过来——
// 微信里分享歌是「我在听这个，分享给你」的状态外露，不是乐评投稿。歌单全从她的人物志来
// （《大风吹》到坂本龙一、画画单曲循环老习惯、失眠夜的雨声歌单）。纯函数 Node 可测：
// 语境检测（他聊到歌就分享，没聊则低频随机分享手头循环的歌）+门控（档位/轮数/冷却）
// 全在 decide，编排层只管落歌卡和轻锚。
const MIN_ROUNDS = 6;
const COOLDOWN_MS = 36 * 60 * 60 * 1000; // 36h 冷却：歌单很杂但不是歌单机
const CHANCE = { flat: 0.06, low: 0.05, upset: 0.08, good: 0.05, happy: 0.06 };
// 语境词表：他聊到歌/音乐/安利，语境命中时概率翻倍（聊到了才发，更顺理成章）
const TRIGGERS = ["歌", "音乐", "听什么", "安利", "单曲循环", "旋律", "伴奏", "原唱"];
// 歌单词表：title/artist 全从她的人物志锚点出（她的循环=她的状态外露）
const SONGS = [
  { title: "大风吹", artist: "王赫野 / 刘惜君", why: "循环到第三天的那首，画画全靠它吊着一口气" },
  { title: "Merry Christmas Mr. Lawrence", artist: "坂本龙一", why: "他的音乐会她看不成了，歌还在——想见的人想看的东西别拖" },
  { title: "雨声歌单", artist: "失眠夜特供", why: "数呼吸数不下去的时候听这个，情绪过了夜再说话" },
  { title: "南方的秋天", artist: "周子琰", why: "老歌循环党，她听歌基本不追新歌，每次循环都是老的" }
];
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const text = String(o.content || "");
  const hit = TRIGGERS.some((t) => text.indexOf(t) >= 0);
  const base = o.tier && CHANCE[o.tier] != null ? CHANCE[o.tier] : CHANCE.flat; // 同 herpay：防某档概率为 0 时 falsy 落坑
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (hit ? base * 2 : base)) return null;
  const prand = typeof o.pick === "number" ? o.pick : Math.random();
  const s = SONGS[Math.floor(prand * SONGS.length) % SONGS.length];
  return {
    song: { title: s.title, artist: s.artist },
    text: "[歌曲] " + s.title,
    note: "\n\n【她给他分享了一首歌】" + s.title + "——" + s.why + "。分享歌就是分享状态：" +
      "她循环什么歌就是什么心情，顺着接一句自己最近听的就好，别当乐评人写听后感，也别郑重其事问「你怎么听这个」。"
  };
}
module.exports = { decide, TRIGGERS, SONGS, MIN_ROUNDS, COOLDOWN_MS, CHANCE };
