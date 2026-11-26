// 她分享朋友的名片（v1.268.0，微信「推荐名片」同构）：他聊到她的朋友时，她偶尔顺手把
// 那个朋友的名片发过来——微信里名片就是「我给你引荐一下」的动作，不是介绍信。名片内容
// 全部来自人物志 friends 卷（阿棠/老周/方姐/圆圆/小鹿），导语是她会自己说的一句话。
// 纯函数 Node 可测：语境检测（他提到谁就发谁的名片，没提则随机）+门控（档位/轮数/冷却）
// 全在 decide，编排层只管落名片卡和轻锚。
const MIN_ROUNDS = 4;
const COOLDOWN_MS = 48 * 60 * 60 * 1000; // 48h 冷却：名片是引荐不是群发
const CHANCE = { flat: 0.08, low: 0.05, upset: 0.03, good: 0.08, happy: 0.08 };
const CONTACTS = [
  { name: "阿棠", role: "大学室友 · 杭州", line: "我大学室友，第一紧急联系人——上次她来我城市出差，我俩在酒店聊到凌晨三点" },
  { name: "老周", role: "同事 · 八年前端", line: "我工位搭子，损友不是暧昧——他吐槽策划的功力比我深，我画头像的功力比他深" },
  { name: "方姐", role: "前领导 · 深圳", line: "亦师亦友的方姐，我职业审美一半是她教的——现在半年不联系，联系就是大事" },
  { name: "圆圆", role: "老家发小 · 县城", line: "老家发小圆圆，俩娃的妈——每次回县城，她家永远有我一双拖鞋" },
  { name: "小鹿", role: "我徒弟", line: "我徒弟小鹿，现在敢跟我顶嘴了——不过她带的早饭是真好吃" }
];
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || CHANCE.flat)) return null;
  // 语境优先：他消息里提到谁的名，就发谁的名片（微信引荐同款——聊到才发，不是随机推销）；
  // 没提到任何人则按 pick 随机（8% 概率本身就是低频，这种兜底轮她发最想引荐的阿棠也合理）
  const text = o.content || "";
  let idx = -1;
  for (let i = 0; i < CONTACTS.length; i++) {
    if (text.indexOf(CONTACTS[i].name) >= 0) { idx = i; break; }
  }
  if (idx < 0) {
    const prand = typeof o.pick === "number" ? o.pick : Math.random();
    idx = Math.floor(prand * CONTACTS.length) % CONTACTS.length;
  }
  const c = CONTACTS[idx];
  return {
    contact: { name: c.name, role: c.role, line: c.line },
    text: "[名片] " + c.name,
    note: "\n\n【她给他发了" + c.name + "的名片】" + c.line + "。发名片是顺手一引荐：" +
      "一句话带过关系就好，别郑重其事地介绍——微信里没人发名片还配三段说明文，你自己后面的回复自然接话就行。"
  };
}
module.exports = { decide, CONTACTS, MIN_ROUNDS, COOLDOWN_MS, CHANCE };
