// 她发位置（v1.269.0，微信「对方发来位置」同构）：他问她在哪/说等你/要来接时，她偶尔
// 顺手把当前位置发过来——微信里位置卡是「给你个坐标别找错地方」的动作，不是自我介绍。
// 地点全从她的人物志来（燕子合租的家/公司工位/茶水间那栋楼/老城区肠粉店/江边/地铁），
// 地址行是人物志风的细节锚。纯函数 Node 可测：语境检测+门控（档位/轮数/冷却）全在
// decide，编排层只管落位置卡和轻锚。接招式：没问位置自发很怪，语境门未命中恒 null。
const MIN_ROUNDS = 4;
const COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h 冷却：问一次发一次就够
const CHANCE = { flat: 0.35, low: 0.3, upset: 0.25, good: 0.45, happy: 0.4 };
// 语境词表（他真在问路/等她/要来）：不命中恒 0——位置卡必须有人接才发
const TRIGGERS = ["在哪", "你在哪", "到哪", "等你", "来接", "接你", "出发", "过来", "定位", "地图", "怎么走", "导航"];
// 地点词表：name 是微信位置卡地名，address 是她人物志里的细节锚（真实待的地方），
// spot（v1.307.0）是 geo.PLACES 四态归属——发卡时她「此刻真实在哪」由 geo.spotOf 推断，
// 词表只出兼容当前所在地的卡，不再全表盲抽。
const SPOTS = [
  { name: "家 · 两室一厅", address: "朝南那间，窗台上两盆多肉", spot: "家" },
  { name: "公司 · 游戏大楼", address: "九楼画桌前，橡皮屑三足鼎立", spot: "公司" },
  { name: "茶水间", address: "九楼拐角，下午三点同款叹气处", spot: "公司" },
  { name: "老城区 · 肠粉店", address: "巷口第二家，好不好吃是试金石", spot: "外面", slot: "walk" },
  { name: "江边步道", address: "灯不好看但风好，适合说完白天没说完的话", spot: "外面" },
  // 时空对齐期（v1.387.0）：三张时段账的落点卡——bookNote 周日上午楼下旧书店、
  // runNote 周六傍晚河堤跑步道、persona:405 蛋黄的投喂契约在楼下便利店。
  // slot（v1.388.0 卡池时段精滤）：schedule.herSpotWindow 窗口内她「就在那」，池收窄
  // 到窗口落点卡，防书店时段随机发便利店卡（蛋黄蹲着等是下班场景）——无 slot=通用
  { name: "楼下旧书店", address: "铅笔标价写在扉页，橘猫宰相在书架顶上", spot: "外面", slot: "book" },
  { name: "河堤跑步道", address: "慢跑两公里，跑不完就站着看船", spot: "外面", slot: "run" },
  { name: "便利店门口", address: "关东煮多要一串鱼丸，蛋黄蹲着等", spot: "外面" },
  { name: "地铁上", address: "回家的线，哭过一场又睡过一觉的那条", spot: "路上" }
];
function decide(opts) {
  const o = opts || {};
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const now = typeof o.now === "number" ? o.now : Date.now();
  if (o.lastAt && now - o.lastAt < COOLDOWN_MS) return null;
  // 语境门：他没问位置/没在等她，不发（接招式——微信里也没人平白无故把定位甩过来）
  const text = String(o.content || "");
  const hit = TRIGGERS.some((t) => text.indexOf(t) >= 0);
  if (!hit) return null;
  // spot 门（v1.307.0）：她此刻所在地由 geo.spotOf 推断后传进来——在路上不发精确位置卡
  // （在途没有可去的坐标，铁律也说了路上见不了面），人在哪就只出哪类卡
  if (o.spot === "路上") return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || CHANCE.flat)) return null;
  const prand = typeof o.pick === "number" ? o.pick : Math.random();
  // 只在兼容当前所在地的卡里挑（公司→公司/茶水间，家→家，外面→肠粉店/江边）；
  // spot 没传（旧调用/测试）或过滤为空时保持全表，向后兼容
  const pool = o.spot ? SPOTS.filter((x) => x.spot === o.spot) : SPOTS;
  // 时段账窗口精滤（v1.388.0，时空对齐二期）：三账窗口内她「就在那」，外面池收窄到
  // 窗口落点卡（schedule.herSpotWindow 是日程权威）——书店时段不发便利店卡（蛋黄蹲
  // 着等是下班场景）。窗口外与不传 spot（旧调用）保持全池。
  let narrowed = pool;
  if (o.spot === "外面") {
    const w = require("./schedule").herSpotWindow(now);
    if (w) {
      const only = pool.filter((x) => x.slot === w);
      if (only.length) narrowed = only;
    }
  }
  const list = narrowed.length ? narrowed : SPOTS;
  const s = list[Math.floor(prand * list.length) % list.length];
  return {
    location: { name: s.name, address: s.address },
    text: "[位置] " + s.name,
    note: "\n\n【她给他发了位置】" + s.name + "（" + s.address + "）。这就是她此刻真实待的地方：" +
      "照着坐标说话就行，别把地址念成导游词，也别郑重其事问「你要来吗」——她发定位就是让你知道她在哪。"
  };
}
module.exports = { decide, TRIGGERS, SPOTS, MIN_ROUNDS, COOLDOWN_MS, CHANCE };
