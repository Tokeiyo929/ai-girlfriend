// lorepack2：她的当下生活扩展卷（v1.272.0 分包词条第二包，共 6 域 18 条）
// 分包不占主包体积；词条由 chatFlow.loadLorePacks 预载挂进 persona 检索池。
// id 一律 lp2- 前缀，与主包 69 卷绝不撞车（addLore 按 id 去重）。
const entries = [].concat(
  require("./daily.js").entries,      // 燕子合租/房间地图/通勤地铁
  require("./food.js").entries,       // 辣度表/厨艺账本/妈妈包裹
  require("./moneybody.js").entries,  // 钱账/衣柜/身体账
  require("./weather.js").entries,    // 四季感官/雨与台风/节日过法
  require("./viewslife.js").entries,  // 片单/书堆/猫与多肉/游戏现场
  require("./hearts.js").entries      // 怕与憾/高光社死/线上生活/感情观
);
module.exports = { entries: entries };
