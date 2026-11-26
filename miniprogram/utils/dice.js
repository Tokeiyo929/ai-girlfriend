// 骰子/猜拳（v1.266.0，微信表情面板骰子/猜拳彩蛋同构）：微信表情面板角落一直藏着骰子和
// 猜拳两个小游戏——甩出去是几就是几，谁也做不了弊。他甩了她接：他点面板甩一个，她这轮
// 回复前也甩一个回来（role:"ai" 带 type 进 LLM 历史——她真实玩了要被记住，同红包先例），
// sysExtra 轻锚带胜负让她自然调侃。游戏轮专注游戏：她接了就不再演撤回/红包/拍一拍那些
// 自发戏码。纯函数 Node 可测：门控（情绪档位/轮数）+概率+胜负注解全在 decide，编排层
// 只管落消息（无冷却账——玩就玩，零 store 改动）。

// 至少聊过 3 条消息才接（刚开聊就接骰子没头没尾；他明着甩了想玩，门槛放轻）
const MIN_ROUNDS = 3;
// 情绪档位（mood.TIERS key）→ 陪你玩概率：玩是小开心，好心情基本都接；平淡/低落看心情；
// 有情绪的时候不接——气头上没心思玩骰子
const CHANCE = { flat: 0.7, low: 0.55, upset: 0, good: 0.85, happy: 0.9 };
// 猜拳出法（value 1/2/3 → 石头/剪刀/布，微信猜拳同款三态）
const RPS = ["石头", "剪刀", "布"];

// 甩骰子（1-6）/出拳（1-3）的纯随机：rand 传定值可复现（生产 Math.random()）
function rollValue(kind, rand) {
  const r = typeof rand === "number" ? rand : Math.random();
  const max = kind === "rps" ? 3 : 6;
  return Math.floor(r * max) % max + 1;
}

// 她接不接+甩出什么（纯函数）：rand=接不接，vrand=她甩的点数/出法，his=他甩出的值
// （注解胜负用）。返回 null=这轮不接。
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || 0)) return null;
  const kind = o.kind === "rps" ? "rps" : "dice";
  const vrand = typeof o.vrand === "number" ? o.vrand : Math.random();
  const value = rollValue(kind, vrand);
  const his = o.his || 1;
  let text, note;
  if (kind === "rps") {
    text = "[猜拳] " + RPS[value - 1];
    // 微信猜拳规则：石头赢剪刀、剪刀赢布、布赢石头——(his-value+3)%3===2 即他赢
    const heWin = (his - value + 3) % 3 === 2;
    note = "\n\n【你陪他玩了一把猜拳】他出了" + (RPS[his - 1] || RPS[0]) + "，你出了" + RPS[value - 1] +
      (heWin ? "，这把你输了——输就痛快认，可以闹着说下把翻盘" : (his === value ? "，平了——互相较劲一下挺好笑" : "，这把你赢了——可以小小得意一下")) +
      "。玩就是玩，别当真赌注，也别把钱挂嘴边。";
  } else {
    text = "[骰子] " + value;
    const cmp = value > his ? 1 : (value < his ? -1 : 0);
    note = "\n\n【你陪他玩了一把骰子】他甩出" + his + "点，你甩出" + value + "点" +
      (cmp > 0 ? "，你甩得比他大——可以调侃他手气" : (cmp < 0 ? "，他甩得比你大——自嘲一句这把让他" : "，平点——感叹一句真巧")) +
      "。玩就是玩，别当真赌注，也别把钱挂嘴边。";
  }
  return { kind, value, text, note };
}

module.exports = { decide, rollValue, MIN_ROUNDS, CHANCE, RPS };
