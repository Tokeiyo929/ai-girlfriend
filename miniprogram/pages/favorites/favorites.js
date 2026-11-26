// 我的收藏（v1.189.0，微信收藏同构）：长按消息存下来的独立副本清单。
// 清空聊天记录不清收藏；长按条目可删（只删收藏副本，账本不动）。
const store = require("../../utils/store");
const exporter = require("../../utils/exporter");
const { cleanDir } = require("../../utils/cleanup");

// 收藏图目录：与聊天图（/aigf_chat）分开，清账本删不到这里
const DIR = wx.env.USER_DATA_PATH + "/aigf_fav";

Page({
  data: {
    items: []
  },

  onShow() {
    this.refresh();
    // 存储卫生：清单里已不存在的收藏图清掉（长按删除只删记录会留下孤儿文件）
    const favs = store.loadFavorites();
    cleanDir(DIR, new Set(favs.map((f) => f.imgPath).filter(Boolean)));
  },

  refresh() {
    const favs = store.loadFavorites();
    const items = favs.map((f, i) => ({
      index: i,
      who: f.role === "user" ? "我" : "小雅",
      when: exporter.fmtTime(f.savedAt || f.ts),
      content: f.content,
      imgPath: f.imgPath
    }));
    this.setData({ items });
  },

  // 长按删除：确认弹窗后只从收藏清单移除，不动聊天账本
  onItemLongPress(e) {
    const index = e.currentTarget.dataset.index;
    const items = this.data.items;
    const target = items[index];
    if (!target) return;
    wx.showModal({
      title: "删除收藏",
      content: "把这条从收藏里删掉？",
      success: (res) => {
        if (!res.confirm) return;
        const favs = store.loadFavorites();
        favs.splice(index, 1);
        store.saveFavorites(favs);
        this.refresh();
        wx.showToast({ title: "已删除", icon: "none" });
      }
    });
  }
});
