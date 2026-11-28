// 存储空间（v1.201.0，微信 我→设置→通用→存储空间 同构）：算小程序用户目录各媒体资产占用。
// 可清的只有聊天图片与聊天视频（微信同款语义：清媒体留字，账本不动，气泡变灰块占位）；
// 收藏图片/表情包/聊天背景是主动资产，只显示不给清。
const { cleanDir, fmtSize, walkDir } = require("../../utils/cleanup");
const files = require("../../platform/files");

const ROOT = files.root();
// 目录清单单点维护：key 同时是清理入口的 dataset
const DIRS = [
  { key: "chat", name: "聊天图片", dir: ROOT + "/aigf_chat", clearable: true },
  { key: "video", name: "聊天视频", dir: ROOT + "/aigf_video", clearable: true },
  { key: "voice", name: "聊天语音", dir: ROOT + "/aigf_voice", clearable: true },
  { key: "fav", name: "收藏图片", dir: ROOT + "/aigf_fav", clearable: false },
  { key: "sticker", name: "表情包", dir: ROOT + "/aigf_sticker", clearable: false },
  { key: "bg", name: "聊天背景", dir: ROOT + "/aigf_chatbg", clearable: false }
];

Page({
  data: {
    items: [],
    totalText: ""
  },

  onShow() {
    this.collect();
  },

  // 逐目录递归求占用：sizeText 走 fmtSize，条数即文件数；total 汇总进顶部卡
  collect() {
    Promise.all(DIRS.map((d) => walkDir(d.dir))).then((stats) => {
      let total = 0;
      const items = DIRS.map((d, i) => {
        total += stats[i].size;
        return {
          key: d.key,
          name: d.name,
          clearable: d.clearable,
          count: stats[i].files,
          sizeText: fmtSize(stats[i].size)
        };
      });
      this.setData({ items, totalText: fmtSize(total) });
    });
  },

  // 微信同款二次确认：清的是媒体，文字保留；keepSet 空=全删，清完重算占用（v1.203.0 起图片/视频共用）
  onClearTap(e) {
    const item = DIRS.find((d) => d.key === e.currentTarget.dataset.key);
    if (!item || !item.clearable) return;
    wx.showModal({
      title: "清理" + item.name,
      content: "清理后聊天里的图片/视频将无法查看，文字仍会保留。",
      confirmText: "清理",
      success: (r) => {
        if (!r.confirm) return;
        cleanDir(item.dir, new Set()).then(() => {
          wx.showToast({ title: "已清理", icon: "none" });
          this.collect();
        });
      }
    });
  }
});
