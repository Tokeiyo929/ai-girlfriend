// 钱包·零钱（v1.419.0，微信 我→服务→钱包→零钱 同构；v1.420.0 补她发红包入账+红包过期
// 对齐）：红包（v1.232 我发/v1.236 她发）/我的转账（v1.417）/她的转账（v1.271 herpay）四路
// 钱消息落账即真话，一直散在聊天记录里没有汇总处——微信里转了钱有零钱明细可查，钱包把
// 这些账本扫成余额+收支流水。纯函数只读 messages 数组。
// 豁免说明写死在源码：个人自用模拟账本不动真钱（个人小程序拿不到支付能力，
// wx.requestPayment 要商户号）。口径「发出即计」：我发红包/我转账发出那刻就出账（微信
// 同款，红包发出去钱已离手；v1.420.0 起过期退回的红包钱回来了不计支出）；她转来的
// pay 落卡即收、她发的红包我领了（got）才计收入（herpay 无收款确认流程，落卡即真话
// 同口径，模拟账不过未收款中间态）。
"use strict";

// 金额守卫：正数两位小数，非法归零（零钱明细没有 0 元一笔，负数/NaN 不进账）
function pick(n) {
  const v = typeof n === "number" ? Math.round(n * 100) / 100 : 0;
  return v > 0 ? v : 0;
}

// 扫消息产流水：red/transfer（role user）是我的支出，pay/red（role ai）是她的支出=我的收入；
// role 双判防历史数据串位。红包过期退回（v1.420.0）对齐实际：我发的 expired（她没领退回我）
// 零支出跳过，她发的只有 got（我领了）才计收入——sent 未领没进我账、expired 退回她都不计。
// ts 倒序最新在上（微信零钱明细同款）。
function rows(msgs) {
  const list = [];
  for (const m of msgs || []) {
    if (!m || !m.ts) continue;
    if (m.role === "user" && m.red) {
      if (m.red.state === "expired") continue; // 过期退回：钱回来了不计支出（v1.420.0）
      const amt = pick(m.red.amount);
      if (amt) list.push({ key: "r" + m.id, kind: "out", title: "红包", note: (m.red.note || "").trim(), amount: amt, ts: m.ts });
    }
    if (m.role === "user" && m.transfer) {
      const amt = pick(m.transfer.amount);
      if (amt) list.push({ key: "t" + m.id, kind: "out", title: "转账", note: (m.transfer.note || "").trim(), amount: amt, ts: m.ts });
    }
    if (m.role === "ai" && m.red) {
      if (m.red.state !== "got") continue; // 她发的红包：我领了才计收入（sent 未领/expired 退回都不计）
      const amt = pick(m.red.amount);
      if (amt) list.push({ key: "r" + m.id, kind: "in", title: "红包", note: (m.red.note || "").trim(), amount: amt, ts: m.ts });
    }
    if (m.role === "ai" && m.pay) {
      const amt = pick(m.pay.amount);
      if (amt) list.push({ key: "p" + m.id, kind: "in", title: "小雅的转账", note: (m.pay.note || "").trim(), amount: amt, ts: m.ts });
    }
  }
  list.sort((a, b) => b.ts - a.ts);
  return list;
}

// 汇总：余额 = Σ收入 - Σ支出（两位小数防浮点尾巴），流水行给页面直挂
function summarize(msgs) {
  const list = rows(msgs);
  let balance = 0;
  let income = 0;
  let spend = 0;
  for (const r of list) {
    if (r.kind === "in") { income += r.amount; balance += r.amount; }
    else { spend += r.amount; balance -= r.amount; }
  }
  balance = Math.round(balance * 100) / 100;
  income = Math.round(income * 100) / 100;
  spend = Math.round(spend * 100) / 100;
  return { balance, income, spend, rows: list };
}

// 日期行格式「11月27日 21:05」（微信零钱明细同款；页面层直接拼好省模板表达式）
function fmtDate(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  const p = (x) => (x < 10 ? "0" + x : "" + x);
  return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + p(d.getHours()) + ":" + p(d.getMinutes());
}

module.exports = {
  pick,
  rows,
  summarize,
  fmtDate
};
