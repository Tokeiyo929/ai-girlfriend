// 时间格式化（收藏/搜索列表共用）：纯函数，Node 可测。
// （Markdown 导出随 v1.429.12 设置页瘦身砍除）
function two(n) {
  return (n < 10 ? "0" : "") + n;
}

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
}

module.exports = { fmtTime };
