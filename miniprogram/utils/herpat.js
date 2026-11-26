// 她拍了拍你（v1.265.0，微信「对方拍了拍你」同构）：他拍她早就有（v1.8.1 语义+v1.204 后缀），
// 但拍一拍在微信里是双向的——有些时刻她也会主动伸手拍你一下：说话说high了闹一下、看到你
// 好久没动静唤一下、或者没什么理由就是想碰碰你。纯本地模拟零打扰（微信被拍头像轻晃+灰字，
// 这里灰字行同款；头像晃动是对方视角特效，她拍他这侧不演）。pat 家族同款账法：role:"pat"
// 灰字不进 LLM 历史，本轮 sysExtra 轻锚让她自然接住这个亲昵小动作。
// 纯函数 Node 可测：门控（情绪档位/轮数/冷却）+概率+拍法词表全在 decide，编排层只管落灰字行。

// 冷却：6 小时内最多一次（拍是超轻的小动作，太频就像在摇人讨关注）
const COOLDOWN_MS = 6 * 3600 * 1000;
// 至少聊过 6 条消息才可能出现（拍是熟络之后的动作，刚开聊就拍没有语境）
const MIN_ROUNDS = 6;
// 情绪档位（mood.TIERS key）→ 命中率：挺高兴最想闹你；心情不错偶尔逗一下；平淡时轻轻拍；
// 低落时不太想闹；有情绪的时候她不拍——气头上碰都不想碰
const CHANCE = { flat: 0.05, low: 0.03, upset: 0, good: 0.07, happy: 0.1 };

// 拍法词表（微信「XX 拍了拍你的 xxx」同构）：灰字行完整文案，「你的」后面随词表走
const ACTIONS = ["肩膀", "头", "脸", "手", "手臂"];

// 本轮注入 sysExtra 的轻锚：灰字他看得到，模型只需知道自己拍了拍他，
// 提醒自然接住（微信里被拍一下也没人郑重其事聊起这件事）
const NOTE =
  "\n\n【你拍了拍他】你刚才主动拍了拍他（微信拍一拍，亲昵的小动作，他看到灰字「她拍了拍你」）。" +
  "可以自然地接住这件事（顺势撒个娇、闹一下或带过都行），别郑重其事地提起。";

// 门控+概率+出票（纯函数）：全命中才出拍；返回 null = 这轮不拍。
// tier=她当前心情档位 key，rand=命中随机数，pick=选词随机数（生产 Math.random()，测试传
// 定值可复现），lastAt=上次出票时刻（store 冷却账），rounds=本轮账本条数，now=当前时刻。
function decide(opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || 0)) return null;
  const pick = typeof o.pick === "number" ? o.pick : Math.random();
  const action = ACTIONS[Math.floor(pick * ACTIONS.length) % ACTIONS.length];
  return { at: now, text: "她拍了拍你的" + action, note: NOTE };
}

module.exports = { decide, COOLDOWN_MS, MIN_ROUNDS, CHANCE, ACTIONS, NOTE };
