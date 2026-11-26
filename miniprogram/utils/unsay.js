// 她撤回了一条消息（v1.261.0，微信「打了又删」同构）：有些回复她先打了一小段又删掉，
// 只留一条灰字「她撤回了一条消息」，隔一拍才把真正想说的话发出来。删掉的原文是引擎
// 戏票——连模型都不知道（pat 行不进 LLM 历史，sysExtra 只告诉他「撤回了」），所以她
// 这轮的话可以带一点欲言又止的余味，却复述不出删掉的内容，天然穿不了帮。
// 纯函数 Node 可测：门控（情绪档位/轮数/冷却）+概率全在 decide，编排层只管落灰字行。

// 冷却：4 小时内最多一次（打了又删本来就是偶尔才有的小动作，太频就像在演）
const COOLDOWN_MS = 4 * 3600 * 1000;
// 至少聊过 8 条消息才可能出现（刚开聊就欲言又止没有语境）
const MIN_ROUNDS = 8;
// 情绪档位（mood.TIERS key）→ 命中率：平淡/低落/有情绪时才有话说不出口；心情不错偶尔
// 一点点；挺高兴时她想说的都敢说，不演这出
const CHANCE = { flat: 0.08, low: 0.08, upset: 0.08, good: 0.03, happy: 0 };

const NOTE =
  "\n\n【你撤回了一条消息】你刚才打了一小段话又撤回了（他那边只看到一条灰字「她撤回了一条消息」），" +
  "现在这句才是你最终决定说出口的。可以带一点欲言又止的余味，也可以完全不提，怎么自然怎么来；" +
  "别把他没看到的内容复述出来。";

// 门控+概率判定（纯函数）：全命中才出戏票；返回 null = 这轮不撤回。
// tier=她当前心情档位 key，rand=注入随机数（生产传 Math.random()，测试传定值可复现），
// lastAt=上次出票时刻（store 冷却账），rounds=本轮账本条数，now=当前时刻。
function decide(opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  if ((typeof o.rand === "number" ? o.rand : Math.random()) >= (CHANCE[o.tier] || 0)) return null;
  return { at: now, note: NOTE };
}

module.exports = { decide, COOLDOWN_MS, MIN_ROUNDS, CHANCE, NOTE };
