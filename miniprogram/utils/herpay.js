// 她发起转账（v1.271.0，微信「对方发起转账」同构）：他哭穷/说没钱吃饭时，她偶尔直接转
// 一笔过来——微信里转账是「给你别推」的动作不是施舍，也不是借钱：她的规矩本来就是「急用
// 可以给五百以下不用还」。金额全是有含义的数字（52.0/66.6/88.8/131.4），最大 200 贴人物
// 志尺度。纯函数 Node 可测：语境检测（他哭穷就转账）+门控（档位/轮数/冷却）全在 decide，
// 编排层只管落转账卡和轻锚。
const MIN_ROUNDS = 4;
const COOLDOWN_MS = 72 * 60 * 60 * 1000; // 72h 冷却：钱的事不能频繁，不然像撒钱机器
const CHANCE = { flat: 0.05, low: 0.06, upset: 0, good: 0.06, happy: 0.08 };
// 气头上恒 0：钱解决不了情绪问题，这时候转账会变成「你拿钱打发我」
// 语境词表：他哭穷/说没钱，语境命中时概率翻倍（接到了才转，顺理成章）
const TRIGGERS = ["没钱", "吃土", "花呗", "房租", "破产", "穷", "工资", "生活费", "月底"];
// 金额表：全是有含义的数字，留言是她自己的一句话；尺度贴人物志「五百以下不用还」
const AMOUNTS = [
  { value: 52.0, note: "拿去吃饭，别省" },
  { value: 66.6, note: "顺一顺，别多想" },
  { value: 88.8, note: "发一发，请你的" },
  { value: 131.4, note: "别问为什么是这个数" },
  { value: 200.0, note: "急用就先拿着，不用还" }
];
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const text = String(o.content || "");
  const hit = TRIGGERS.some((t) => text.indexOf(t) >= 0);
  const base = o.tier && CHANCE[o.tier] != null ? CHANCE[o.tier] : CHANCE.flat; // upset=0 是合法档位，不能用 || 防 falsy 落坑
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (hit ? base * 2 : base)) return null;
  const prand = typeof o.pick === "number" ? o.pick : Math.random();
  const a = AMOUNTS[Math.floor(prand * AMOUNTS.length) % AMOUNTS.length];
  return {
    pay: { amount: a.value, note: a.note, state: "sent" },
    text: "[转账] ¥" + a.value.toFixed(2),
    note: "\n\n【她给他转了一笔钱】" + a.value.toFixed(2) + " 元，留言是「" + a.note + "」。" +
      "转账是「给你别推」的动作不是施舍：他推让就轻描淡写一句「拿着吧又不是多大数」，" +
      "别等他千恩万谢，也别把「不用还」「我养你」挂嘴边——她给钱有分寸，急用给小钱不谈大数目。"
  };
}
module.exports = { decide, TRIGGERS, AMOUNTS, MIN_ROUNDS, COOLDOWN_MS, CHANCE };
