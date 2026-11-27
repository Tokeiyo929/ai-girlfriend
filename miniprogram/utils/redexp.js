// 红包过期退回（v1.420.0，微信「红包 24 小时未领取自动退回」同构）：真实微信里红包有效期
// 24 小时，过期未领取金额自动退回发送方零钱，红包卡显示「已过期」。本程序红包两侧都存在
// 未拆场景：我发的她 2-5s 拆，但发出后立刻退出（unloaded 守卫）就永远停在「待领取」；
// 她发的我点卡拆，不点也永远「待领取」——过期退回把这条死账收口。纯函数只读 messages。
// 豁免说明写死在源码：模拟账本不动真钱，退回只是状态字翻转（真实微信退回到零钱，
// 个人小程序拿不到支付能力，同 v1.419 钱包口径）。
"use strict";

// 有效期 24 小时（微信同款；红包卡上点开浮层写「已过期 · 金额已退回」）
const EXPIRE_MS = 24 * 3600e3;

// 扫消息出过期清单：state==="sent"（未领）且距落账 >= 24h 才翻，got/expired/撤回消息跳过
//（撤回即不存在，账留着无害但不再翻——撤回的红包卡本来就不渲染）。两侧统一看 msg.red，
// role 不参与判定（谁发的谁收的，过期规则一样）。返回需翻转的消息 id 清单，倒序无关
//（调用方逐条处理）。
function scan(msgs, now) {
  const out = [];
  for (const m of msgs || []) {
    if (!m || !m.red || m.recalled) continue;
    if (m.red.state !== "sent") continue;
    if (!(typeof m.ts === "number") || now - m.ts < EXPIRE_MS) continue;
    out.push({ id: m.id });
  }
  return out;
}

module.exports = {
  EXPIRE_MS,
  scan
};
