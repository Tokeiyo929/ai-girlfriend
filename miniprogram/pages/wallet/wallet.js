// 钱包·零钱（v1.419.0，微信 我→服务→钱包→零钱 同构）：余额大数 + 收支流水列表。
// 账源是聊天记录里的三种钱消息（红包/我的转账/她的转账，落账即真话），wallet.summarize
// 纯函数扫账，本页只展示。入口：设置页「钱包」按钮（goSport 同款）。
const wallet = require("../../utils/wallet");
const store = require("../../utils/store");

Page({
  data: {
    balance: "0.00", // 两位小数字符串，模板直挂
    income: "0.00",
    spend: "0.00",
    rows: [], // {key,kind,title,note,amount,ts,date,amountText}
    empty: true
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const view = wallet.summarize(store.loadHistory() || []);
    const p2 = (v) => (v < 0 ? "-" + Math.abs(v).toFixed(2) : v.toFixed(2));
    const rows = view.rows.map((r) => ({
      key: r.key,
      kind: r.kind,
      title: r.title,
      note: r.note || "",
      amount: r.amount,
      date: wallet.fmtDate(r.ts),
      amountText: (r.kind === "in" ? "+" : "-") + r.amount.toFixed(2)
    }));
    this.setData({
      balance: p2(view.balance),
      income: p2(view.income),
      spend: p2(view.spend),
      rows: rows,
      empty: rows.length === 0
    });
  }
});
