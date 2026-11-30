// 钱包·零钱（v1.419.0，微信 我→服务→钱包→零钱 同构；v1.420.0 补她发红包入账+红包过期
// 对齐；v1.421.0 转账过期/退还全对齐）：红包（v1.232 我发/v1.236 她发）/我的转账（v1.417）/
// 她的转账（v1.271 herpay）四路钱消息落账即真话，一直散在聊天记录里没有汇总处——微信里
// 转了钱有零钱明细可查，钱包把这些账本扫成余额+收支流水。纯函数只读 messages 数组。
// 豁免说明写死在源码：个人自用模拟账本不动真钱（个人小程序拿不到支付能力，
// wx.requestPayment 要商户号）。口径「发出即计、落定才算」：我发红包/我转账发出那刻就出
// 账（微信同款，钱已离手；v1.420.0 红包/v1.421.0 转账起过期退回的钱回来了不计支出）；
// 她发的只有我领了/收了（got）才计收入（v1.421.0 起 pay 同红包 got-only 口径——sent 未收
// 没进我账、expired 退回她/returned 我退还都不计）。
"use strict";

const config = require("./config");

// 金额守卫：正数两位小数，非法归零（零钱明细没有 0 元一笔，负数/NaN 不进账）
function pick(n) {
  const v = typeof n === "number" ? Math.round(n * 100) / 100 : 0;
  return v > 0 ? v : 0;
}

// 扫消息产流水：red/transfer（role user）是我的支出，pay/red（role ai）是她的支出=我的收入；
// role 双判防历史数据串位。过期退回（v1.420.0 红包/v1.421.0 转账）与退还（v1.421.0）对齐
// 实际：我发的 expired（对方没收退回我）零支出跳过，她发的只有 got（我领了/收了）才计收入
// ——sent 未收没进我账、expired 退回她/returned 我退还都不计。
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
      if (m.transfer.state === "expired") continue; // 过期退回：钱回来了不计支出（v1.421.0）
      const amt = pick(m.transfer.amount);
      if (amt) list.push({ key: "t" + m.id, kind: "out", title: "转账", note: (m.transfer.note || "").trim(), amount: amt, ts: m.ts });
    }
    if (m.role === "ai" && m.red) {
      if (m.red.state !== "got") continue; // 她发的红包：我领了才计收入（sent 未领/expired 退回都不计）
      const amt = pick(m.red.amount);
      if (amt) list.push({ key: "r" + m.id, kind: "in", title: "红包", note: (m.red.note || "").trim(), amount: amt, ts: m.ts });
    }
    if (m.role === "ai" && m.pay) {
      if (m.pay.state !== "got") continue; // 她转来的钱：我收了才计收入（v1.421.0 got-only，sent 未收/expired 退回她/returned 我退还都不计）
      const amt = pick(m.pay.amount);
      if (amt) list.push({ key: "p" + m.id, kind: "in", title: (config.loadSettings().personaName || "TA") + "的转账", note: (m.pay.note || "").trim(), amount: amt, ts: m.ts });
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
