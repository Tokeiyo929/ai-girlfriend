// 红包/转账过期退回（v1.420.0 红包起步，v1.421.0 收口转账同款，微信「24 小时未领取自动
// 退回」同构）：真实微信里红包有效期 24 小时，转账同样 24h 未收钱自动退回发送方零钱，卡
// 显示「已过期」。本程序两类钱卡都存在未收场景：红包我发的她 2-5s 拆但她发的我点卡拆，
// 不点就永远「待领取/收钱」；转账我发的她 2-5s 收但她发的我点卡收，不点也永远停在原地
// ——过期退回把这几条死账收口。纯函数只读 messages。
// 豁免说明写死在源码：模拟账本不动真钱，退回只是状态字翻转（真实微信退回到零钱，
// 个人小程序拿不到支付能力，同 v1.419 钱包口径）。
"use strict";

// 有效期 24 小时（微信同款；红包点开浮层写「已过期 · 金额已退回」，转账卡状态字「已过期」）
const EXPIRE_MS = 24 * 3600e3;

// 扫消息出过期清单：state==="sent"（未领/未收）且距落账 >= 24h 才翻，got/expired/returned/
// 撤回消息跳过（撤回即不存在，账留着无害但不再翻——撤回的卡本来就不渲染）。三类统一看
// 卡字段：m.red（两侧红包）、m.pay（她转来的，role ai）、m.transfer（我转出的，role user），
// role 不参与判定（谁发的谁收的，过期规则一样）。返回需翻转的消息 id+字段，倒序无关
//（调用方逐条处理）。
function scan(msgs, now) {
  const out = [];
  for (const m of msgs || []) {
    if (!m || m.recalled) continue;
    const card = m.red || m.pay || m.transfer;
    if (!card || card.state !== "sent") continue;
    if (!(typeof m.ts === "number") || now - m.ts < EXPIRE_MS) continue;
    const field = m.red ? "red" : m.pay ? "pay" : "transfer";
    out.push({ id: m.id, field });
  }
  return out;
}

module.exports = {
  EXPIRE_MS,
  scan
};
