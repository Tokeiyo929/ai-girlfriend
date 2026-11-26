// lorepack1：她的来历扩展卷（v1.272.0 分包词条第一包，v1.273.0 扩至 10 域 40 条，v1.274.0 扩至 12 域 48 条，v1.275.0 扩至 15 域 60 条，v1.277.0 扩至 19 域 76 条，v1.278.0 扩至 21 域 84 条，v1.279.0 扩至 22 域 88 条，v1.280.0 扩至 25 域 100 条，v1.281.0 扩至 28 域 112 条，v1.282.0 扩至 30 域 120 条，v1.283.0 扩至 32 域 128 条，v1.284.0 扩至 34 域 136 条，v1.285.0 扩至 36 域 144 条，v1.286.0 扩至 38 域 152 条，v1.287.0 扩至 40 域 160 条，v1.288.0 扩至 42 域 168 条，v1.289.0 扩至 44 域 176 条，v1.290.0 扩至 46 域 184 条，v1.291.0 扩至 48 域 192 条，v1.292.0 扩至 50 域 200 条，v1.293.0 扩至 51 域 204 条，v1.294.0 扩至 53 域 212 条，v1.295.0 扩至 55 域 220 条，v1.296.0 扩至 57 域 228 条，v1.297.0 扩至 59 域 236 条）
// 分包不占主包体积；词条由 chatFlow.loadLorePacks 预载挂进 persona 检索池。
// id 一律 lp1- 前缀，与主包 69 卷绝不撞车（addLore 按 id 去重）。
const entries = [].concat(
  require("./childhood2.js").entries, // 外婆针线/口头禅/菜市场/江堤/上学路
  require("./school2.js").entries,    // 学画年表/风格来路/画师谱系/练手日常
  require("./wuhan.js").entries,      // 武汉四年/寝室四人/第一次离家
  require("./shenzhen.js").entries,   // 深圳第一站/城中村/离职导火索/与深圳和解
  require("./workmates.js").entries,  // 公司生态/主美老郑/午饭搭子群像
  require("./drawlife.js").entries,   // 画具家底/画画状态/私人画集《南方》
  require("./newyear.js").entries,    // 春运抢票/年夜饭两桌/走亲戚/断了的年初二/站台
  require("./family2.js").entries,    // 妈妈的小卖部/爸爸的讲台/阿哲护姐/家族群/父母婚姻
  require("./granny2.js").entries,    // 外婆离别/葬礼头七/遗物清单/梦与扫墓
  require("./childhood3.js").entries, // 弄堂游戏/电视模仿期/小卖部柜台/第一个朋友
  require("./artexam.js").entries,    // 画室在市里/罗老师/集训的量/联考校考（v1.274）
  require("./jiangxi.js").entries,    // 方言词库/名字来历/妈妈的味道/生日家庭版（v1.274）
  require("./gaokao.js").entries,     // 返校补文化/高考那两天/出分/志愿录取（v1.275）
  require("./oldstreet.js").entries,  // 老街铺面/豆腐坊王婶/街坊规矩/老街的现在（v1.275）
  require("./sketchtrip.js").entries, // 第一次写生/宏村下乡/写生规矩/没画完那张（v1.275）
  require("./trainlog.js").entries,   // 高铁座位/车窗心情/车上众生/窗外剧场（v1.276）
  require("./teachlog.js").entries,   // 代课缘起/小屁孩学员/教画三句话/求教边界（v1.276）
  require("./netage.js").entries,     // 非主流时期/贴吧考古/网名变迁/第一台电脑（v1.277）
  require("./airlog.js").entries,     // 第一次坐飞机/值机安检/机场众生/舷窗与云（v1.277）
  require("./anime.js").entries,      // 入坑国漫/追番现场/剧场版/手办账（v1.278）
  require("./dgame.js").entries,      // 小霸王/卡带收集/街机厅/现在的游戏观（v1.278）
  require("./summer.js").entries,     // 夏夜规矩/知了暑假/停电夜/涨水志（v1.279）
  require("./birth.js").entries,      // 出生那天/满月百日/小名来历/摇窝头三年（v1.280）
  require("./garden.js").entries,     // 屋后菜园/葱蒜自给/摘菜游戏/送菜留种（v1.280）
  require("./kidpet.js").entries,     // 蚕宝宝/捞蝌蚪/外婆狸花猫/放生规矩（v1.280）
  require("./winter.js").entries,     // 蜂窝煤炉子/暖水袋/灯下针线/寒假夜（v1.281）
  require("./peddlar.js").entries,    // 磨刀人/爆米花机/收废品/麦芽糖（v1.281）
  require("./zoo.js").entries,        // 第一次去动物园/猴山/猛兽区/长大后的动物园（v1.281）
  require("./sportday.js").entries,   // 第一次运动会/广播操眼保健操/值日生/运动会围观学（v1.282）
  require("./letters.js").entries,    // 第一封信/笔友/大学明信片/现在的信（v1.282）
  require("./fair.js").entries,       // 圩日/庙会/货郎/年货集（v1.283）
  require("./gymclass.js").entries,   // 体育课日常/乒乓羽球/单杠双杠/自由活动（v1.283）
  require("./radio.js").entries,      // 评书/点歌节目/修收音机/播客（v1.284）
  require("./vcd.js").entries,        // 录像厅/VCD机/租碟/擦碟（v1.284）
  require("./kw.js").entries,         // 暖壶/烧开水/打水/现在的水账（v1.285）
  require("./pf.js").entries,         // 鸡窝/喂鸡/公鸡年鸡/蛋账（v1.285）
  require("./movie.js").entries,      // 露天电影/放映员/占座/老电影重映（v1.286）
  require("./rice.js").entries,       // 姨婆家插秧/双抢晒谷/稻草/碾米（v1.286）
  require("./cricket.js").entries,    // 蛐蛐/蛐蛐罐/蝈蝈/现在的虫鸣（v1.287）
  require("./rhyme.js").entries,      // 摇篮谣/谜语/数数口诀/口哨（v1.287）
  require("./stationery.js").entries, // 书包/文具盒/转笔刀/错题本（v1.288）
  require("./classmoment.js").entries, // 早读/升旗/自习课/家长会（v1.288）
  require("./field.js").entries,      // 萤火虫/泥鳅黄鳝/钓龙虾/打水漂蒲公英（v1.289）
  require("./toymake.js").entries,    // 竹蜻蜓/柳笛/纸飞机/纸风车（v1.289）
  require("./carpenter.js").entries,  // 外公工具箱墨斗/刨花/家什/手艺去向（v1.290）
  require("./ferry.js").entries,      // 渡口渡船/过江规矩/渡口众生/大桥废渡（v1.290）
  require("./collect.js").entries,    // 糖纸/集邮/票根/现在的收集（v1.291）
  require("./ridebike.js").entries,   // 学骑车/爸爸的自行车/车铃/现在的自行车（v1.291）
  require("./bamboo.js").entries,     // 竹林挖笋/竹篾手艺/竹椅竹凳/竹器现在（v1.292）
  require("./well.js").entries,       // 井台打水/压水井/井的规矩/井现在（v1.292）
  require("./fisher.js").entries,     // 鱼竿学/看漂手艺/收竿规矩/钓客现在（v1.293）
  require("./tooth.js").entries,      // 第一颗牙/丢牙规矩/豁牙门牙/恒牙现在的牙（v1.294）
  require("./comics.js").entries,     // 旧书箱连环画/看画分镜/拍画片自己画/连环画报（v1.294）
  require("./firewood.js").entries,   // 捡柴松枝/劈柴顺纹/码柴堆/烧柴现在（v1.295）
  require("./hospit.js").entries,     // 留饭多做一口/添碗擦碗/上座席上/送客巷口（v1.295）
  require("./lantern.js").entries,    // 煤油灯/灯芯灯花/洋火划火柴/来电灯退场（v1.296）
  require("./photo.js").entries,      // 照相馆老罗师傅/布景背景布/洗照片/毕业照合影（v1.296）
  require("./mill.js").entries,       // 石磨推磨/磨盘磨眼/磨豆浆豆花/豆浆机石磨现在（v1.297）
  require("./tile.js").entries,       // 捡瓦/漏雨屋漏/瓦当滴水线/老屋青瓦现在（v1.297）
  require("./raingear.js").entries,   // 蓑衣棕衣/斗笠草帽/雨衣雨披换代/雨具晾干规矩（v1.298）
  require("./pound.js").entries       // 碓舂米/石臼杵/打糍粑/石磨石臼双匠（v1.298）
);
module.exports = { entries: entries };
