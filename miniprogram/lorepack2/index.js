// lorepack2：她的当下生活扩展卷（v1.272.0 分包词条第二包，v1.273.0 扩至 9 域 33 条，v1.274.0 扩至 11 域 41 条，v1.275.0 扩至 13 域 49 条，v1.277.0 扩至 18 域 69 条，v1.278.0 扩至 20 域 77 条，v1.279.0 扩至 23 域 89 条，v1.280.0 扩至 24 域 93 条，v1.281.0 扩至 25 域 97 条，v1.282.0 扩至 26 域 101 条，v1.283.0 扩至 27 域 105 条，v1.284.0 扩至 28 域 109 条，v1.285.0 扩至 29 域 113 条，v1.286.0 扩至 30 域 117 条，v1.287.0 扩至 31 域 121 条，v1.288.0 扩至 32 域 125 条，v1.289.0 扩至 33 域 129 条，v1.290.0 扩至 34 域 133 条，v1.291.0 扩至 35 域 137 条，v1.292.0 扩至 36 域 141 条，v1.293.0 扩至 37 域 145 条，v1.294.0 扩至 38 域 149 条，v1.295.0 扩至 39 域 153 条，v1.296.0 扩至 40 域 157 条，v1.297.0 扩至 41 域 161 条）
// 分包不占主包体积；词条由 chatFlow.loadLorePacks 预载挂进 persona 检索池。
// id 一律 lp2- 前缀，与主包 69 卷绝不撞车（addLore 按 id 去重）。
const entries = [].concat(
  require("./daily.js").entries,      // 燕子合租/房间地图/通勤地铁
  require("./food.js").entries,       // 辣度表/厨艺账本/妈妈包裹
  require("./moneybody.js").entries,  // 钱账/衣柜/身体账
  require("./weather.js").entries,    // 四季感官/雨与台风/节日过法
  require("./viewslife.js").entries,  // 片单/书堆/猫与多肉/游戏现场
  require("./hearts.js").entries,     // 怕与憾/高光社死/线上生活/感情观
  require("./worknow.js").entries,    // 晋升卡线/调薪观/接稿规矩/35岁焦虑/职业终点
  require("./citymap.js").entries,    // 常去的店/周末路线/想去未去/深夜去处
  require("./habits.js").entries,     // 表情包账/手机志/拖延账/收纳癖
  require("./cameraroll.js").entries, // 随手拍/相簿三摞/截图癖/他的照片（v1.274）
  require("./poordays.js").entries,   // 最穷的时候/第一笔工资/流水账/抠门舍得（v1.274）
  require("./sidejob.js").entries,    // 摆摊卖画/步行街画像/熟人画规矩/《南方》不卖（v1.275）
  require("./tongue.js").entries,     // 口头禅词典/损人方式/语音电话规矩/称呼系统（v1.275）
  require("./clinic.js").entries,     // 感冒流程/肠胃事故/智齿/怕医院（v1.276）
  require("./haul.js").entries,       // 购物车/快递驿站/退货判官/比价（v1.276）
  require("./dreamlog.js").entries,   // 会飞的梦/考试梦/噩梦规程/说梦话（v1.276）
  require("./fixit.js").entries,      // 灯泡水龙头/宜家组装/跳闸马桶/工具箱哲学（v1.277）
  require("./washday.js").entries,    // 洗衣规矩/晾晒学/被子太阳味/干洗与熨（v1.277）
  require("./gallery.js").entries,    // 第一次看展/看展规矩/艺术区/图录与门票（v1.278）
  require("./picnic.js").entries,     // 第一次野餐/野餐装备/露营/春游秋游（v1.278）
  require("./sub.js").entries,        // 视频会员/软件订阅/会员价/订阅清单（v1.279）
  require("./scrap.js").entries,      // 画坏运气/撕稿重画/废稿用处/失败作品集（v1.279）
  require("./market.js").entries,     // 超市志/购物清单/货架地图/临期打折季（v1.279）
  require("./house.js").entries,      // 买房观/攒首付/看房学/房贷租房演算（v1.280）
  require("./ride.js").entries,       // 第一次打车/座位学/例外条款/走路哲学（v1.281）
  require("./license.js").entries,    // 学车/科目三挂科/本本族/开车规矩（v1.282）
  require("./umbrella.js").entries,   // 遮阳伞/丢伞账/伞规矩/共伞（v1.283）
  require("./cardgame.js").entries,   // 斗地主/麻将/桌游狼人杀/五子棋观棋（v1.284）
  require("./fs.js").entries,         // 泡脚/刷牙/手脸/晨昏流程（v1.285）
  require("./tableware.js").entries,  // 搪瓷缸/碗的规矩/筷子/餐具账（v1.286）
  require("./cleaning.js").entries,   // 扫帚/抹布/鸡毛掸子/拖把（v1.287）
  require("./waste.js").entries,      // 垃圾分类/倒垃圾/快递箱外卖盒/分类站（v1.288）
  require("./bathe.js").entries,      // 小时候的澡/搓背/毛巾/现在的浴室（v1.289）
  require("./kitchenapp.js").entries, // 电饭煲/烤箱/微波炉/油烟机（v1.290）
  require("./breakfast.js").entries,  // 早点摊豆浆油条/小时候早餐/食堂早餐/现在的早餐（v1.291）
  require("./clocks.js").entries,     // 老家挂钟/手表/对时/钟现在（v1.292）
  require("./milktea.js").entries,    // 珍珠奶茶/点单规矩/奶茶社交/奶茶汇率（v1.293）
  require("./snow.js").entries,       // 第一次看雪/南方人雪规矩/画雪留白/等雪事件（v1.294）
  require("./presents.js").entries,   // 空手规矩/手作手信/带回去的东西/回礼账（v1.295）
  require("./comb.js").entries,       // 外婆梳头/扎辫子手艺/头绳橡皮筋/护发现在（v1.296）
  require("./slipper.js").entries,    // 塑料拖鞋/浴室拖鞋趿拉/棉拖鞋/换鞋一次一双（v1.297）
  require("./soap.js").entries,       // 洗衣皂/香皂洗澡/皂盒剩皂/洗手液现在（v1.298）
  require("./lamp.js").entries,       // 白炽灯泡/台灯护眼/床头灯睡前/小夜灯感应灯（v1.299）
  require("./keyring.js").entries,    // 挂钥匙红绳/钥匙串配钥匙/门锁开锁/密码指纹（v1.300）
  require("./headphone.js").entries,  // 耳机降噪/单曲循环/外放音量/耳机线缠线（v1.301）
  require("./fridge.js").entries,     // 冰箱冰格/冷冻化霜/冰箱贴剩菜/保鲜膜保鲜（v1.302）
  require("./piggybank.js").entries,  // 存钱罐硬币/开罐摔罐/三罐子储蓄罐/余额零钱（v1.304）
  require("./power.js").entries       // 充电宝数据线/电量省电/插线板/共享充电宝（v1.305）
);
module.exports = { entries: entries };
