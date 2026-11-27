// 她发文件卡（v1.409.0，微信「对方发送文件」同构）：微信里除了发文字图片，工作语境下人
// 也直接甩个文件过来——她画师的活（分镜/设定稿/合同），或日常琐事（采购清单）。家族卡
// 第九成员：这轮回复前先落一张她发的文件卡（role:"ai" 带 file，进 LLM 历史——她真实发过
// 的文件要被记住），content "[文件] 名字" 是给模型/搜索看的文字层。点卡不真开文档
//（个人小程序 openDocument 要真文件，本地造文件虚），进自建文件预览浮层（微信文件预览页
// 同构：类型角标+文件名+大小）。纯函数 Node 可测：门控（情绪档位/轮数/冷却/语境双轨）
// +概率+文件词表全在 decide，编排层只管落卡。
// 语境双轨沿 herpay 先例：他聊到画稿/作业/合同语境命中率翻倍，没聊低频自发。

// 冷却：24 小时内最多一次（发文件是有事才发，天天甩文件像在刷存在感）
const COOLDOWN_MS = 24 * 3600 * 1000;
// 至少聊过 6 条消息才可能出现（文件是熟络之后的交接，刚开聊就甩合同很怪）
const MIN_ROUNDS = 6;
// 情绪档位（mood.TIERS key）→ 自发命中率：挺高兴想分享成果；心情不错偶尔发；平淡低频；
// 低落时没心思发文件；有情绪的时候她不发——气头上甩个文件像在打官腔
const CHANCE = { flat: 0.04, low: 0.02, upset: 0, good: 0.07, happy: 0.1 };
// 他聊到工作/画稿语境时的概率倍率（他先提了「画稿」「作业」，她顺势把手头的真甩过来）
const HIT_BOOST = 2;
// 语境命中词（窄词表防误中：单字「图」「稿」会撞朋友圈/表情包语境，用双字以上组合）
const HIT_RE = /(画稿|分镜|作业|文件|合同|设定稿|速写|约稿|交稿)/;

// 文件词表（画师人设+日常）：name 显示名、kind 后缀（决定角标色，微信按后缀分色同款）、
// sizeKB 卡上大小行。名字都带真实的「活」味：版本号/月份/模板，不是干巴巴 test.pdf
const FILES = [
  { name: "枕边心跳_人设定稿v3.pdf", kind: "pdf", sizeKB: 2480 },
  { name: "期末分镜练习_第三稿.pdf", kind: "pdf", sizeKB: 1860 },
  { name: "灵感速写合集12月.pdf", kind: "pdf", sizeKB: 5420 },
  { name: "接稿报价单.pdf", kind: "pdf", sizeKB: 512 },
  { name: "约稿合同模板.docx", kind: "docx", sizeKB: 96 },
  { name: "周末采购清单.xlsx", kind: "xlsx", sizeKB: 34 }
];

// 本轮注入 sysExtra 的轻锚：卡他看得到，模型只需知道自己发了个什么文件，
// 提醒自然接住（催他看、解释是什么、或带过都行），别报路径式播报
const NOTE =
  "\n\n【你发了一个文件给他】你刚才主动给他发了个文件「{name}」（微信文件卡，他看得到卡）。" +
  "可以自然接住（说说这是什么、催他打开看看、或顺嘴带过都行），别报文件格式细节。";

// 门控+概率+出票（纯函数）：全命中才出文件；返回 null = 这轮不发。
// tier=她当前心情档位 key，rand=命中随机数，pick=选文件随机数（生产 Math.random()，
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
  const f = FILES[Math.floor(pick * FILES.length) % FILES.length];
  return { at: now, file: { name: f.name, kind: f.kind, sizeKB: f.sizeKB }, text: "[文件] " + f.name, note: NOTE.replace("{name}", f.name) };
}

module.exports = { decide, COOLDOWN_MS, MIN_ROUNDS, CHANCE, HIT_BOOST, HIT_RE, FILES, NOTE };
