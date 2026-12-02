const days = require("../../utils/days");

// 纪念日管理页（v1.442.0，倒数日 App 同构，v1.437 记忆页/v1.440 档案页同族骨架）：
// 恋爱纪念日/发工资日/考试日这类没有聊天自动提取（生日有 birthday.js 单独认），手动
// 记下来她到点/临近自然提起。列表按倒计时排序（最近的排最前），底部添加表单即存即
// 生效（下一轮聊天就进注入），删除=真删单条。
Page({
  data: {
    list: [],
    name: "",
    month: "",
    day: ""
  },

  onShow() {
    this.reload();
  },

  reload() {
    this.setData({ list: days.rows() });
  },

  onName(e) {
    this.setData({ name: e.detail.value });
  },

  onMonth(e) {
    this.setData({ month: e.detail.value });
  },

  onDay(e) {
    this.setData({ day: e.detail.value });
  },

  // 添加：名称+月+日三格即存（越界月日丢弃不猜——add 层拦），成功清空表单刷新
  onAdd() {
    const r = days.add(days.load(), this.data.name, this.data.month, this.data.day);
    if (!r.ok) {
      wx.showToast({ title: "名称和月日都要填对", icon: "none" });
      return;
    }
    days.save(r.list);
    this.setData({ name: "", month: "", day: "" });
    wx.showToast({ title: "记下了 · 她下一轮就知道", icon: "none" });
    this.reload();
  },

  onDelete(e) {
    const r = days.remove(days.load(), e.currentTarget.dataset.id);
    if (r.ok) days.save(r.list);
    this.reload();
  }
});
