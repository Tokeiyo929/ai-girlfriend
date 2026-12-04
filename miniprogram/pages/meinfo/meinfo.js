// 个人信息卡（v1.303.0 我的资料，微信「头像昵称填写能力」同构；v1.429.12 自设置页迁出——
// 微信同构：聊天页点自己头像进这张卡）。头像 chooseAvatar 临时文件落盘，昵称 type="nickname"
// 输入即存；空串落成默认「我」，输入框不回写防打断打字。
// 拍一拍行已随 v1.528.0 拍一拍全功能退役。
const me = require("../../utils/me");

Page({
  data: {
    me: { nickname: me.DEFAULT_NICK, avatar: "", hasAvatar: false }
  },

  onShow() {
    this.setData({ me: me.displayMe() }); // 回页即刷新（同设置页家族口径）
  },

  onMeAvatar(e) {
    const temp = e.detail.avatarUrl;
    // v1.643.0 昵称取当下账本：页面数据是 onShow 冻结快照，选头像分钟级窗里另一实例改的昵称不被参数冲掉
    me.saveMe(me.displayMe().nickname, temp).then((next) => {
      this.setData({ me: { nickname: next.nickname, avatar: next.avatar, hasAvatar: !!next.avatar } });
      wx.showToast({ title: "头像已更新", icon: "none" });
    });
  },

  onMeNickname(e) {
    const v = e.detail.value;
    this.setData({ "me.nickname": v });
    me.saveMe(v).then(() => {});
  }
});
