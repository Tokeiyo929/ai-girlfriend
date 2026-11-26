// lorepack1：她的来历扩展卷（v1.272.0 分包词条第一包，共 6 域 23 条）
// 分包不占主包体积；词条由 chatFlow.loadLorePacks 预载挂进 persona 检索池。
// id 一律 lp1- 前缀，与主包 69 卷绝不撞车（addLore 按 id 去重）。
const entries = [].concat(
  require("./childhood2.js").entries, // 外婆针线/口头禅/菜市场/江堤/上学路
  require("./school2.js").entries,    // 学画年表/风格来路/画师谱系/练手日常
  require("./wuhan.js").entries,      // 武汉四年/寝室四人/第一次离家
  require("./shenzhen.js").entries,   // 深圳第一站/城中村/离职导火索/与深圳和解
  require("./workmates.js").entries,  // 公司生态/主美老郑/午饭搭子群像
  require("./drawlife.js").entries    // 画具家底/画画状态/私人画集《南方》
);
module.exports = { entries: entries };
