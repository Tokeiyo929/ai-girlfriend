// 微信运动（v1.413.0，微信「微信运动·步数排行榜」同构）：今日步数大数 + 好友排行榜 +
// 她那一行的点赞（微信同款 ♥/♡），点过置红。她给我点赞的账由 chatFlow 注入块消费
// （「她赞了你的步数」），这里只展示。入口：设置页「微信运动」按钮。
const sport = require("../../utils/sport");
const config = require("../../utils/config");
const me = require("../../utils/me");

Page({
  data: {
    rows: [], // sport.board(now)：{name,steps,me,her,rank}
    mySteps: 0,
    myRank: 0,
    liked: false, // 我今天给她点过赞（她的行 ♥ 置红，再点不动账）
    herLiked: false, // 她今天给我点过赞（微信运动通知同构灰字）
    herLikedText: "",
    herName: "" // 榜上她的名字 = personaName（无性别默认 TA，v1.431.0）
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const now = Date.now();
    const rows = sport.board(now);
    const mine = rows.find((r) => r.me) || { steps: 0, rank: 0 };
    // 我的行名字用「我的资料」昵称（moments 封面署名同源；board 纯函数里是中性的「我」）
    const meInfo = me.displayMe();
    rows.forEach((r) => {
      if (r.me) r.name = meInfo.nickname || "我";
    });
    const acc = sport.today(now);
    const t = acc && acc.herLikedTs ? new Date(acc.herLikedTs) : null;
    const hm = t ? (t.getHours() < 10 ? "0" + t.getHours() : "" + t.getHours()) + ":" + (t.getMinutes() < 10 ? "0" + t.getMinutes() : "" + t.getMinutes()) : "";
    this.setData({
      rows: rows,
      mySteps: mine.steps,
      myRank: mine.rank,
      liked: !!(acc && acc.mineLiked),
      herLiked: !!(acc && acc.herLiked),
      herLikedText: acc && acc.herLiked && hm ? "今天 " + hm + " 赞了你的步数" : "",
      herName: config.loadSettings().personaName || "TA"
    });
  },

  // 给她的步数点赞（微信同款）：今日已赞过再点只弹提示不动账（likeHer 返回 0）
  onLike() {
    const ok = sport.likeHer(Date.now());
    if (ok) wx.vibrateShort({ type: "light" });
    else wx.showToast({ title: "今天已经点过赞啦", icon: "none" });
    this.refresh();
  }
});
