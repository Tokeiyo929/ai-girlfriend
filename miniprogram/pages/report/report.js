// 我们的故事（v1.398.0，Spotify Wrapped 同构）：把 history 账本现场统计成年报——
// 天数/消息数/互发比/照片/深夜/最热的一天，底部她口吻结语。纯本地零网络零新 key。
const store = require("../../utils/store");
const report = require("../../utils/report");

Page({
  data: {
    empty: false, // 空账：显示引导文案
    stats: null, // analyzeStory 结果直接喂模板
    rows: [], // 统计卡片行 [{icon,label,value,sub}]
    moments: [], // 时刻卡（v1.399.0）：最长的一段话/最晚的深夜/第一张照片
    beat: null, // 心跳图（v1.400.0）：最近 30 天每日条数柱状数据
    tics: [], // 口头禅卡（v1.401.0）：[{text,n}] top3，短语单元整块换行不拆次数
    seasons: [], // 四季账（v1.402.0）：[{name,icon,span,count,hotText,hotCount}] 春夏秋冬四章
    week: null, // 周节律卡（v1.403.0）：{bars:[{key,label,count,h,best}],total,bestCount,bestText} 一周循环节律
    closing: ""
  },

  onLoad() {
    const now = Date.now();
    const history = store.loadHistory();
    const stats = report.analyzeStory(history, now);
    if (!stats) {
      this.setData({ empty: true });
      return;
    }
    const pct = stats.msgs ? Math.round((stats.his * 100) / stats.msgs) : 50;
    this.setData({
      stats,
      // 统计卡行首图标内联 SVG（v1.429.8，v1.429.4 灰线同族去 emoji）：日历/气泡/相机/月亮/火焰
      rows: [
        { icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHJlY3QgeD0iMyIgeT0iNCIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD0iMiIvPjxsaW5lIHgxPSIxNiIgeTE9IjIiIHgyPSIxNiIgeTI9IjYiLz48bGluZSB4MT0iOCIgeTE9IjIiIHgyPSI4IiB5Mj0iNiIvPjxsaW5lIHgxPSIzIiB5MT0iMTAiIHgyPSIyMSIgeTI9IjEwIi8+PC9zdmc+", label: "一起聊过", value: stats.days + " 天", sub: "从第一天到今天，中间隔了 " + stats.sinceFirstDays + " 天" },
        { icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIxIDExLjVhOC4zOCA4LjM4IDAgMCAxLS45IDMuOCA4LjUgOC41IDAgMCAxLTcuNiA0LjcgOC4zOCA4LjM4IDAgMCAxLTMuOC0uOUwzIDIxbDEuOS01LjdhOC4zOCA4LjM4IDAgMCAxLS45LTMuOCA4LjUgOC41IDAgMCAxIDQuNy03LjYgOC4zOCA4LjM4IDAgMCAxIDMuOC0uOWguNWE4LjQ4IDguNDggMCAwIDEgOCA4di41eiIvPjwvc3ZnPg==", label: "所有消息", value: stats.msgs + " 条", sub: "你发了 " + pct + "%，剩下的都是她回的" },
        { icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIzIDE5YTIgMiAwIDAgMS0yIDJIM2EyIDIgMCAwIDEtMi0yVjhhMiAyIDAgMCAxIDItMmg0bDItM2g2bDIgM2g0YTIgMiAwIDAgMSAyIDJ6Ii8+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMyIgcj0iNCIvPjwvc3ZnPg==", label: "你发来的照片", value: stats.photos + " 张", sub: stats.photos ? "都替你收着" : "还没发过，试试发一张" },
        { icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIxIDEyLjc5QTkgOSAwIDEgMSAxMS4yMSAzIDcgNyAwIDAgMCAyMSAxMi43OXoiLz48L3N2Zz4=", label: "深夜消息", value: stats.nights + " 条", sub: stats.nights ? "零点后还在聊，我记着这笔账" : "作息很好，一个熬夜的都没有" },
        {
          icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTguNSAxNC41QTIuNSAyLjUgMCAwIDAgMTEgMTJjMC0xLjM4LS41LTItMS0zLTEuMDcyLTIuMTQzLS4yMjQtNC4wNTQgMi02IC41IDIuNSAyIDQuOSA0IDYuNSAyIDEuNiAzIDMuNSAzIDUuNWE3IDcgMCAxIDEtMTQgMGMwLTEuMTUzLjQzMy0yLjI5NCAxLTNhMi41IDIuNSAwIDAgMCAyLjUgMi41eiIvPjwvc3ZnPg==",
          label: "最热聊的一天",
          value: stats.hotText || "—",
          sub: stats.hotText ? "那天一口气 " + stats.hotCount + " 条" : ""
        }
      ],
      beat: report.heartbeat(history, now),
      tics: report.pickTics(history),
      seasons: report.pickSeasons(history),
      week: report.pickWeekday(history),
      closing: report.pickClosing(stats),
      moments: report.pickMoments(history)
    });
  }
});
