// 个人信息卡（v1.303.0 我的资料，微信「头像昵称填写能力」同构；v1.429.12 自设置页迁出——
// 微信同构：聊天页点自己头像进这张卡）。头像 chooseAvatar 临时文件落盘，昵称 type="nickname"
// 输入即存；空串落成默认「我」，输入框不回写防打断打字。
// 拍一拍（v1.523.0，微信 我→头像→个人信息→拍一拍 同位迁移）：行显当前后缀，点开底部编辑浮层
// 保存落 store.savePatSuffix（v1.204.0 曾在设置页输入框，微信设置页没有拍一拍）。
const me = require("../../utils/me");
const store = require("../../utils/store");

Page({
  data: {
    me: { nickname: me.DEFAULT_NICK, avatar: "", hasAvatar: false },
    patSuffix: "",
    patOpen: false,
    patDraft: ""
  },

  onShow() {
    this.setData({ me: me.displayMe(), patSuffix: store.loadPatSuffix() }); // 回页即刷新（同设置页家族口径）
  },

  onMeAvatar(e) {
    const temp = e.detail.avatarUrl;
    me.saveMe(this.data.me.nickname, temp).then((next) => {
      this.setData({ me: { nickname: next.nickname, avatar: next.avatar, hasAvatar: !!next.avatar } });
      wx.showToast({ title: "头像已更新", icon: "none" });
    });
  },

  onMeNickname(e) {
    const v = e.detail.value;
    this.setData({ "me.nickname": v });
    me.saveMe(v).then(() => {});
  },

  // 拍一拍编辑浮层（v1.523.0）：点行开面板预填当前后缀，保存 trim 落库、空串=不带尾巴（原口径）
  onPatTap() {
    this.setData({ patDraft: this.data.patSuffix, patOpen: true });
  },

  onPatDraft(e) {
    this.setData({ patDraft: e.detail.value });
  },

  onPatClose() {
    this.setData({ patOpen: false });
  },

  // 面板内点击拦冒泡（点面板不关浮层，同 profile onRemarkPanelTap 族）
  onPatPanelTap() {},

  onPatSave() {
    const v = String(this.data.patDraft || "").trim();
    store.savePatSuffix(v);
    this.setData({ patSuffix: v, patOpen: false });
  }
});
