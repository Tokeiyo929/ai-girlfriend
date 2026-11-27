// 她转发链接卡（v1.416.0，微信「对方分享文章/链接卡」同构）：微信里刷到好文章会顺手转给
// 那个人——不是乐评投稿式的状态外露（song 卡），是「这篇你用得上/这篇说到我了」的动作。
// 她画师的身份给了自然内容池（插画/配色/构图/展览），日常掺一点健康/手帐。家族卡第十成员：
// 这轮回复前先落一张链接卡（role:"ai" 带 link，进 LLM 历史——她真实转过要被记住），
// content "[链接] 标题" 是给模型/搜索看的文字层。点卡不真开文章（个人小程序不能跳外部
// 链接，web-view 要企业主体），进自建预览浮层（同 herfile 文件浮层收窄手法，豁免说明
// 写死在浮层灰字）。纯函数 Node 可测：门控（情绪档位/轮数/冷却/语境双轨）+概率+词表
// 全在 decide，编排层只管落卡。

// 冷却：48 小时内最多一次（转发文章是分享欲驱动，比发文件低频——文件是活催的，文章是自己刷到的）
const COOLDOWN_MS = 48 * 3600 * 1000;
// 至少聊过 6 条消息才可能出现（刚开聊就甩链接像在推销，熟络之后才有「看到想到你」）
const MIN_ROUNDS = 6;
// 情绪档位（mood.TIERS key）→ 自发命中率：挺高兴分享欲旺；心情不错偶尔转；平淡低频；
// 低落时没心思刷文章；有情绪的时候她不发——气头上转篇「如何管理情绪」的文章像在阴阳怪气
const CHANCE = { flat: 0.03, low: 0.02, upset: 0, good: 0.06, happy: 0.09 };
// 他聊到文章/教程语境时的概率倍率（他先说「有没有教程」，她顺势把收藏的那篇甩过来）
const HIT_BOOST = 2;
// 语境命中词（窄词表防误中：「推荐」单放会撞歌/剧语境，收双字以上硬词）
const HIT_RE = /(文章|教程|公众号|安利|干货|链接|攻略)/;

// 链接词表（画师人设+日常）：title 显示名（微信卡上两行截断）、from 来源公众号名
//（卡底部灰字，微信同款）。名字都带真实公众号味：画风偏「星球/研究所」，不编造真实账号
const LINKS = [
  { title: "把光画对：侧光、逆光和伦勃朗光", from: "插画星球" },
  { title: "配色不翻车：三色原则实操指南", from: "优设配色所" },
  { title: "构图十讲（四）：对角线的张力", from: "绘学霸" },
  { title: "免费看展指南：本月画廊合集", from: "艺术野生" },
  { title: "久坐党的腰，还有救", from: "丁香生活研究所" },
  { title: "零基础练字 30 天路线图", from: "手帐研究所" }
];

// 本轮注入 sysExtra 的轻锚：卡他看得到，模型只需知道自己转了篇什么文章，
// 提醒自然接住（为什么想到他、说一句里面打动自己的点、或顺嘴带过都行），别念标题播报
const NOTE =
  "\n\n【你转了篇文章给他】你刚才给他转了篇文章「{title}」（来源 {from}，微信链接卡，他看得到卡）。" +
  "可以自然接住（为什么想到转给他、说一句里面打动你的点、或顺嘴带过都行），别念标题播报。";

// 门控+概率+出票（纯函数）：全命中才出链接；返回 null = 这轮不转。
// tier=她当前心情档位 key，rand=命中随机数，pick=选链接随机数（生产 Math.random()，
// 测试传定值可复现），lastAt=上次出票时刻（store 冷却账），rounds=本轮账本条数，
// content=他刚说的话（语境双轨），now=当前时刻。
function decide(opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  const hit = HIT_RE.test((o.content || ""));
  const chance = (CHANCE[o.tier] || 0) * (hit ? HIT_BOOST : 1);
  if (rand >= chance) return null;
  const pick = typeof o.pick === "number" ? o.pick : Math.random();
  const l = LINKS[Math.floor(pick * LINKS.length) % LINKS.length];
  return { at: now, link: { title: l.title, from: l.from }, text: "[链接] " + l.title, note: NOTE.replace("{title}", l.title).replace("{from}", l.from) };
}

module.exports = { decide, COOLDOWN_MS, MIN_ROUNDS, CHANCE, HIT_BOOST, HIT_RE, LINKS, NOTE };
