// 字体大小（v1.196.0，微信 设置→聊天→字体大小 同构）：上半屏预览气泡，底部五档滑块，
// 拖动实时变+即存（微信同款），返回聊天页 onShow 读档位生效。档位与 rpx 映射共用 store 一份。
const store = require("../../utils/store");

Page({
  data: {
    level: 1, // 当前档位 0-4（1=标准，即聊天页现状默认）
    sizes: store.FONT_SIZES,
    labels: store.FONT_LABELS
  },

  onLoad() {
    this.setData({ level: store.loadFontSize() });
  },

  // 拖动中（bindchanging）与松手（bindchange）都实时生效：微信同款拖哪变哪
  onLevelChange(e) {
    const level = e.detail.value;
    this.setData({ level });
    store.saveFontSize(level);
  }
});
