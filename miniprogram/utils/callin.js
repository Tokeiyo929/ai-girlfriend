// 她主动发起通话（v1.267.0 语音来电，v1.463.0 扩视频——微信「对方邀请你语音/视频通话」同构）：
// 有些时刻她不想打字，直接打了个电话过来——气头上想当面把话说清楚，难过时就想听听他的
// 声音，高兴的事想第一时间说出口。视频是"想让你看见我"的升级款，只在高情绪档出现
// （低落/平淡时打视频反而刻意，微信里也没人状态平平还开视频）。微信里对方来电是屏幕
// 顶部浮条（接听/挂断），拒接了会话里也只留一条通话记录行，没人拿它聊天。
// 纯函数 Node 可测：门控（情绪档位/轮数/冷却）+来电语境全在 decide，编排层只管弹横幅、
// 接听时交接（opener=她接起第一句话，note=通话语境轻锚，mode=voice|video）。
const MIN_ROUNDS = 12; // 对话过了十二轮她才敢直接打电话（半熟不熟直接来电很冒昧）
const COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h 冷却：再想聊也在聊天里说
const CHANCE = { flat: 0.03, low: 0.08, upset: 0.12, good: 0.05, happy: 0.04 };
// 视频占比（v1.463.0）：情绪越高越想被看见；low/flat 恒语音（低落时打视频太刻意）
const VIDEO_CHANCE = { upset: 0.4, happy: 0.35, good: 0.2 };
// 她接起（其实是她拨的）先说的一句话——微信来电接通对方先开口同款
const OPENERS = ["喂？", "我在呢。", "怎么了，怎么不理我了？", "嗯——我打来的。"];
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || CHANCE.flat)) return null;
  const prand = typeof o.pick === "number" ? o.pick : Math.random();
  const opener = OPENERS[Math.floor(prand * OPENERS.length) % OPENERS.length];
  const tier = o.tier || "flat";
  // vrand 缺省恒 1=语音：老调用路径（测试/编排漏传）不致随机翻成视频
  const vrand = typeof o.vrand === "number" ? o.vrand : 1;
  const mode = vrand < (VIDEO_CHANCE[tier] || 0) ? "video" : "voice";
  const why = {
    upset: "这通电话多半是带着情绪打来的——想当面把话说清楚，或只是想确认你还在",
    low: "她有点低落，就想听听你的声音",
    flat: "没什么特别的事，就是想说话了",
    good: "有高兴的事，想第一时间说出来",
    happy: "乐坏了想第一时间讲给你听"
  }[tier] || "就是想说话了";
  const head = mode === "video" ? "【她主动打来了视频电话】" : "【她主动打来了语音电话】";
  return {
    opener: opener,
    mode: mode,
    note: "\n\n" + head + why + "。接通后你先说了一句「" + opener +
      "」。" + "这通电话是两个人聊天，口语短句，一次一两句。" +
      "别把这通电话说成打扰，也别郑重其事地提起——微信里没人给自己的来电写道歉信。"
  };
}
module.exports = { decide, OPENERS, MIN_ROUNDS, COOLDOWN_MS, CHANCE, VIDEO_CHANCE };
