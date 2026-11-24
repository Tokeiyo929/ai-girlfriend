const config = require("../../utils/config");
const store = require("../../utils/store");

Page({
  data: {
    form: null
  },

  onLoad() {
    this.setData({ form: config.loadSettings() });
  },

  // 通用字段绑定：data-field 指明写回哪个键
  onBind(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["form." + field]: e.detail.value });
  },

  resetPersona() {
    const d = config.DEFAULTS;
    this.setData({
      "form.personaName": d.personaName,
      "form.personaPrompt": d.personaPrompt
    });
  },

  save() {
    const form = this.data.form;
    if (!form.apiKey) {
      wx.showToast({ title: "API Key 还没填", icon: "none" });
      return;
    }
    config.saveSettings(form);
    wx.showToast({ title: "已保存", icon: "success" });
    setTimeout(() => wx.navigateBack(), 500);
  },

  clearChat() {
    wx.showModal({
      title: "清空聊天记录",
      content: "确定要清空全部聊天吗？清空后不可恢复。",
      confirmColor: "#ff7e9d",
      success: (res) => {
        if (res.confirm) {
          store.clearHistory();
          wx.showToast({ title: "已清空", icon: "success" });
        }
      }
    });
  }
});
