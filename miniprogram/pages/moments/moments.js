// 她的朋友圈（v1.8.0）：日记存档当动态源（diary.loadArchive），头像是她自己的小名片。
// 列表按日期倒序（archive push 顺序即时间序，渲染时反转）；下拉只做刷新视图，不做网络。
const persona = require("../../utils/persona");
const diary = require("../../utils/diary");

Page({
  data: {
    name: "",
    items: [],
    empty: false
  },

  onShow() {
    this.setData({ name: persona.PROFILE.name });
    this.refresh();
  },

  refresh() {
    const arc = diary.loadArchive();
    const items = arc
      .slice()
      .reverse()
      .map((d, i) => ({
        key: "p" + (arc.length - i),
        date: this.fmtDate(d.date),
        text: d.text
      }));
    this.setData({ items, empty: !items.length });
  },

  // "2026-11-25" → "11月25日"；当年之外显示年份
  fmtDate(key) {
    const p = String(key || "").split("-");
    if (p.length !== 3) return key;
    const now = new Date();
    const yearPart = Number(p[0]) === now.getFullYear() ? "" : p[0] + "年";
    return yearPart + Number(p[1]) + "月" + Number(p[2]) + "日";
  }
});
