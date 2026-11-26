// 查找聊天内容（v1.188.0，微信聊天信息→查找聊天记录同构）：搜自己的账本原文。
// 引擎直接复用 historySearch.searchHistory（她翻聊天记录的同一套抽词/AND→OR 放宽），
// 用户侧传大 limit 全量出结果；点结果原路跳回聊天页滚到那条消息（storage 单条交接）。
const store = require("../../utils/store");
const hs = require("../../utils/historySearch");
const exporter = require("../../utils/exporter");

Page({
  data: {
    keyword: "",
    results: [],
    searched: false
  },

  onInput(e) {
    const q = e.detail.value;
    this.setData({ keyword: q });
    this.runSearch(q);
  },

  // 账本原文搜索：只收 user/ai 文字（纯图/失败/撤回灰字没字可搜，引擎已滤），
  // 命中零条且有关键词时给空态提示。结果带上聊天页跳转所需的历史下标。
  runSearch(q) {
    if (!String(q).trim()) {
      this.setData({ results: [], searched: false });
      return;
    }
    const history = store.loadHistory();
    const found = hs.searchHistory(history, q, { limit: 50 });
    const results = found
      ? found.hits.map((h) => ({
          index: h.index,
          who: h.role === "user" ? "我" : "小雅",
          when: exporter.fmtTime(h.ts),
          snippet: hs.makeSnippet(h.text, q)
        }))
      : [];
    this.setData({ results, searched: true });
  },

  // 点结果：把目标消息的历史下标交给聊天页（onShow 消费），原路返回聊天页
  onResultTap(e) {
    const index = e.currentTarget.dataset.index;
    wx.setStorageSync("searchJump", { index });
    wx.navigateBack({ delta: 2, fail: () => wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) }) });
  }
});
