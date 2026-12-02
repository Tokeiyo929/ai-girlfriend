const hisData = require("../../utils/hisData");

// 他的档案管理页（v1.440.0，ChatGPT 记忆管理/mem0 记忆面板同构，v1.437 记忆页姊妹篇）：
// 她了解的他此前只有设置页同步入口——2176 条事实整本黑箱，问出「你怎么知道这个」没法
// 自查。这里按卷筛选+关键词搜索逐条可见、删记错的/已过时的（ChatGPT「删除记忆」同款
// 单步轻删）。铁律沿 hisData：零虚构零改写——只显示他项目推送的真实事实原文；
// 同 key 多版本并存是时间线（mem0 新算法），注入时每 key 取最新一条当现状，旧条目
// 灰字留账本里。删除语义：真删本地这一条（无封存必要），他项目重推同事实会再进来。
const MONTH = (ts) => {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
};

Page({
  data: {
    total: 0,
    cats: [],
    activeCat: "全部",
    query: "",
    list: []
  },

  onShow() {
    this.reload();
  },

  reload() {
    const facts = hisData.loadFacts();
    // 卷筛选 chips：全部 + 实际有事实的卷（label 走 CATALOG，未知卷兜底「你的近况」）
    const buckets = {};
    facts.forEach((f) => {
      const label = (hisData.CATALOG[f.category] || { label: "你的近况" }).label;
      buckets[label] = (buckets[label] || 0) + 1;
    });
    const cats = ["全部"].concat(Object.keys(buckets)).map((label) => ({
      label,
      count: label === "全部" ? facts.length : buckets[label]
    }));
    this.setData({ total: facts.length, cats });
    this.render();
  },

  // 过滤渲染：卷 chips + 关键词双通道（关键词搜 fact 原文，来源/时间不搜——零加工）
  render() {
    const facts = hisData.loadFacts();
    const cat = this.data.activeCat;
    const q = String(this.data.query || "").trim();
    const list = facts
      .filter((f) => {
        const label = (hisData.CATALOG[f.category] || { label: "你的近况" }).label;
        return cat === "全部" || label === cat;
      })
      .filter((f) => !q || String(f.fact).indexOf(q) >= 0)
      .slice(0, 500)
      .map((f) => ({
        id: f.id || "",
        source: f.source || "",
        key: f.key || "",
        fact: f.fact,
        when: MONTH(f.ts)
      }));
    this.setData({ list });
  },

  onCat(e) {
    this.setData({ activeCat: e.currentTarget.dataset.cat || "全部" });
    this.render();
  },

  onQuery(e) {
    this.setData({ query: e.detail.value });
    this.render();
  },

  // 删除单条：真删本地（removeFact 幂等键定位，与 mergeProfile 合并键同款）
  onDelete(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const item = this.data.list[idx];
    if (!item) return;
    const r = hisData.removeFact(hisData.loadFacts(), item);
    if (r.ok) hisData.saveFacts(r.list);
    this.reload();
  }
});
