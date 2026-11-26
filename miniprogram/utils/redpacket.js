// 她发红包（v1.264.0，微信 对方发红包 同构）：有些时刻她会主动塞来一个小红包——吵架后
// 哄你、高兴想分你一半、或只是想让你买个下午茶。纯本地模拟零支付（与 v1.232 用户侧红包
// 同一套账法：橙卡+留言+拆开状态字）；红包是她真实做的事，role:"ai" 消息照常进 LLM 历史
// （后续轮次她记得自己发过），本轮 sysExtra 只轻轻锚一句别把钱挂嘴边。
// 纯函数 Node 可测：门控（情绪档位/轮数/冷却）+概率+金额/留言全在 decide，编排层只管落卡。

// 冷却：72 小时内最多一次（红包比撤回重得多，太频就像在发工资）
const COOLDOWN_MS = 72 * 3600 * 1000;
// 至少聊过 10 条消息才可能出现（刚开聊就发红包没有语境）
const MIN_ROUNDS = 10;
// 情绪档位（mood.TIERS key）→ 命中率：吵架后她最会主动出手哄人；低落时想哄你开心一点点；
// 平淡/不错偶尔来一下；挺高兴想分你一半的劲头反而常在
const CHANCE = { flat: 0.04, low: 0.06, upset: 0.18, good: 0.04, happy: 0.06 };

// 档位 → 吉利金额 + 留言词表（微信红包数字讲究同构）：哄人偏「和好」数字，高兴偏「分喜」
const TABLE = {
  upset: {
    amounts: [5.2, 13.14, 66.66],
    notes: ["别生气了嘛", "一点心意，收下嘛", "先哄你一下"]
  },
  happy: {
    amounts: [8.88, 18.88, 66.66],
    notes: ["开心分你一半", "今天值得庆祝", "替我高兴一下"]
  },
  good: {
    amounts: [5.2, 8.88],
    notes: ["小小心意", "买个下午茶"]
  },
  low: {
    amounts: [5.2, 8.88],
    notes: ["想哄你开心一点", "抱抱你"]
  },
  flat: {
    amounts: [8.88],
    notes: ["买杯奶茶"]
  }
};

// 本轮注入 sysExtra 的轻锚：红包卡与留言他点开就能看到，模型只需知道「发了、等拆」，
// 提醒别把金额挂嘴边（微信里也没人聊天聊自己发了多少钱）
const NOTE =
  "\n\n【你给他发了个红包】你刚刚主动发了一个红包给他（金额和留言他点开就能看到），现在等他拆。" +
  "回复里可以自然地接住这件事（说说为什么突然想发），别把钱数挂在嘴边。";

// 门控+概率+出票（纯函数）：全命中才出红包；返回 null = 这轮不发。
// tier=她当前心情档位 key，rand=命中随机数，pick=选词随机数（生产 Math.random()，测试传
// 定值可复现），lastAt=上次发红包时刻（store 冷却账），rounds=本轮账本条数，now=当前时刻。
function decide(opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || 0)) return null;
  const row = TABLE[o.tier] || TABLE.flat;
  const pick = typeof o.pick === "number" ? o.pick : Math.random();
  const amount = row.amounts[Math.floor(pick * row.amounts.length) % row.amounts.length];
  const note = row.notes[Math.floor(pick * row.notes.length) % row.notes.length];
  return { at: now, amount: amount, note: note };
}

module.exports = { decide, COOLDOWN_MS, MIN_ROUNDS, CHANCE, TABLE, NOTE };
