// 我的收藏（v1.189.0，微信收藏同构）：长按消息存下来的独立副本清单。
// 清空聊天记录不清收藏；长按条目弹菜单（v1.194.0）：再发一次转发回聊天 / 删除（只删收藏副本，账本不动）。
const store = require("../../utils/store");
const config = require("../../utils/config");
const exporter = require("../../utils/exporter");
const { cleanDir } = require("../../utils/cleanup");
const handoffs = require("../../application/handoffs");
const files = require("../../platform/files");

// 收藏图目录：与聊天图（/aigf_chat）分开，清账本删不到这里
const DIR = files.root() + "/aigf_fav";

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
      who: f.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
      when: exporter.fmtTime(f.savedAt || f.ts),
      content: f.content,
      imgPath: f.imgPath,
      imageMime: f.imageMime || ""
    }));
    this.setData({ items });
  },

  // 长按菜单（v1.194.0，微信长按菜单形态）：再发一次（转发回聊天）/ 删除
  onItemLongPress(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target) return;
    wx.showActionSheet({
      itemList: ["再发一次", "删除"],
      success: (res) => {
        if (res.tapIndex === 0) this.resend(target);
        if (res.tapIndex === 1) this.removeItem(index);
      }
    });
  },

  // 再发一次（微信收藏→转发到聊天同构）：内容存进一次性交接键返回聊天页，
  // 由聊天页 onShow 消费发出；这里只交接不落库
  resend(target) {
    handoffs.put("favResend", { content: target.content, imgPath: target.imgPath, imageMime: target.imageMime });
    wx.navigateBack();
  },

  // 删除：确认弹窗后只从收藏清单移除，不动聊天账本
  removeItem(index) {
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
