const hisData = require("../../utils/hisData");
const http = require("../../platform/http");

// 他的档案管理页（v1.440.0 起建，v1.441.0 升按事分组时间线，mem0 记忆更新历史同构，
// v1.437 记忆页姊妹篇）：她了解的他此前只有设置页同步入口——2176 条事实整本黑箱，问出
// 「你怎么知道这个」没法自查。同 source+key 的多版本是她认知的演进（他项目每次推当前
// 状态），这里按卷筛选+关键词搜索+按事分组逐条可见：最新一条平铺，同 key 旧版本折叠
// 可展开（灰字留账本）。铁律沿 hisData：零虚构零改写——只显示他项目推送的真实事实
// 原文；删除=真删本地这一条（无封存必要），他项目重推同事实会再进来。
Page({
  data: {
    total: 0,
    groups: 0,
    cats: [],
    activeCat: "全部",
    query: "",
    list: [],
    syncing: false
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

  // 过滤渲染：卷 chips + 关键词双通道（关键词搜 fact 原文，来源/时间不搜——零加工），
  // 组内任何版本命中即整组保留（她认知的演进链是完整的，掐一半看不见来龙去脉）
  render() {
    const q = String(this.data.query || "").trim();
    const cat = this.data.activeCat;
    const list = hisData
      .groupFacts(hisData.loadFacts())
      .filter((g) => cat === "全部" || g.catLabel === cat)
      .filter((g) => !q || g.latest.fact.indexOf(q) >= 0 || g.versions.some((v) => v.fact.indexOf(q) >= 0))
      .slice(0, 500)
      .map((g) => ({ ...g, open: false }));
    this.setData({ groups: list.length, list });
  },

  onCat(e) {
    this.setData({ activeCat: e.currentTarget.dataset.cat || "全部" });
    this.render();
  },

  onQuery(e) {
    this.setData({ query: e.detail.value });
    this.render();
  },

  // 展开/收起同 key 旧版本（默认只看最新一条，点开看演进全程）
  onToggle(e) {
    const gi = Number(e.currentTarget.dataset.g);
    const item = this.data.list[gi];
    if (!item || !item.versions.length) return;
    this.setData({ ["list[" + gi + "].open"]: !item.open });
  },

  // 删除单行（最新或任一旧版本都行）：真删本地（removeFact 幂等键定位，与 mergeProfile
  // 合并键同款），删后 reload 回页即刷新；组内删空自然消失
  onDelete(e) {
    const gi = Number(e.currentTarget.dataset.g);
    const vi = Number(e.currentTarget.dataset.v);
    const g = this.data.list[gi];
    if (!g) return;
    const item = vi === 0 ? g.latest : g.versions[vi - 1];
    if (!item) return;
    const r = hisData.removeFact(hisData.loadFacts(), item);
    if (r.ok) hisData.saveFacts(r.list);
    this.reload();
  },

  // 从服务端重建（v1.614.0）：全量拉 /profile（不带 since）+ applyProfile 整卷替换，
  // 水位一起重算——autoSync 的 mergeProfile 是增量合并（按 factId 只增更），bridge 端
  // 撤掉的幽灵事实（如 Neon id 重发号前的旧键）本地永远删不掉，整卷替换是唯一清口。
  // 语义在此页明示：以服务端为准，本地手动删过的条目会被服务端卷回来（他项目重推
  // 同事实本来也会再进来，同族语义）。成功后落水位，后续 autoSync 照旧增量。
  onSync(e) {
    if (this.data.syncing) return;
    this.setData({ syncing: true });
    const base = hisData.loadBridgeBase();
    const pin = hisData.loadBridgePin();
    http.request({
      url: base + "/profile",
      method: "GET",
      header: pin ? { "X-Pin": pin } : {},
      timeout: 10000,
      success: (res) => {
        this.setData({ syncing: false });
        const ok = res.statusCode === 200 && hisData.applyProfile(res.data);
        wx.showToast({ title: ok ? "已按服务端重建" : "同步失败——检查地址/PIN", icon: "none" });
        if (ok) {
          const list = hisData.loadFacts();
          const maxTs = list.reduce((m, f) => Math.max(m, f.ts || 0), 0);
          if (maxTs) hisData.saveSyncTs(maxTs);
          this.reload();
        }
      },
      fail: () => {
        this.setData({ syncing: false });
        wx.showToast({ title: "同步失败——连不上 bridge", icon: "none" });
      }
    });
  }
});
