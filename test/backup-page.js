// 恢复口运行时窗口用例（v1.682.0，v1.683.0 补字节量纲与选文件大小早退两态）：backupImport
// 整本覆盖链的配额断形——chat-page/ledger-page 的桩没走过这条链，验不了「storage.set
// 中途炸=前半新账后半旧账混合态不能装成功」。这里给可控桩：chooseMessageFromFile/
// readFile/showModal 全捕获，setStorageSync 可控炸（模拟 wx 配额异常），reLaunch/setTimeout
// 可观测——空间门红（含 CJK 字节边界）、执行段炸红、绿灯、取消、超大文件早退逐口验，
// 钉 smoke 形状钉之外的运行时行为形。
const assert = require("node:assert/strict");
const config = require("../miniprogram/utils/config");
const storage = new Map();
let payloadText = "{}"; // readFile 可控桩：用例先把备份 JSON 放进来
let modalCapture = null; // 可控确认窗：捕获 success，窗内断言后手动触发
let chooseCapture = null; // 可控选文件窗
const toasts = []; // showToast 捕获
const relaunches = []; // reLaunch 捕获
const timers = []; // setTimeout 捕获，用例手动放水
const flush = () => { while (timers.length) timers.shift()(); };
let failSetKey = null; // 指定键 setStorageSync 抛异常（模拟 wx 存储配额超限）
let setCalls = 0; // setStorageSync 调用计数（空间门红=一次都不许碰）
let readCalls = 0; // readFile 调用计数（超大文件早退=一次都不许读）
let infoSize = { currentSize: 100, limitSize: 10240 }; // getStorageInfoSync 可控值（KB）
const settle = () => new Promise((resolve) => setImmediate(resolve));
const files = {
  mkdir: ({ complete }) => complete(),
  readFile: (options) => { readCalls++; options.success({ data: payloadText }); }
};
global.wx = {
  env: { USER_DATA_PATH: "/test" },
  getFileSystemManager: () => files,
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getStorageSync: (key) => structuredClone(storage.get(key)),
  setStorageSync: (key, value) => {
    setCalls++;
    if (key === failSetKey) throw new Error("exceed storage max size");
    storage.set(key, structuredClone(value));
  },
  removeStorageSync: (key) => storage.delete(key),
  getStorageInfoSync: () => ({
    keys: [...storage.keys()],
    currentSize: infoSize.currentSize,
    limitSize: infoSize.limitSize
  }),
  // 选文件窗可控桩：不立即 success，用例先备好 payload 再触发
  chooseMessageFromFile: (options) => { chooseCapture = options; },
  // 确认窗可控桩：捕获 success，窗内断言写前/写中状态后手动触发
  showModal: (options) => { modalCapture = options.success; },
  showToast: (options) => toasts.push(options),
  reLaunch: (options) => relaunches.push(options && options.url),
  vibrateShort() {},
  setInnerAudioOption() {},
  createInnerAudioContext: () => ({ src: "", loop: false, onError() {}, stop() {}, play() {}, destroy() {} }),
  navigateTo() {},
  navigateBack() {},
  request: () => {}
};
global.getCurrentPages = () => [];
global.setTimeout = (tick) => { timers.push(tick); return tick; };
global.clearTimeout = () => {};

let definition;
global.Page = (page) => { definition = page; };
require("../miniprogram/pages/settings/settings");
const settingsPage = definition;

function openPage(spec) {
  const page = {
    ...spec, data: structuredClone(spec.data), writes: [],
    setData(patch) {
      for (const [path, value] of Object.entries(patch)) {
        const keys = path.match(/[^.[\]]+/g);
        this.writes.push(path);
        const field = keys.pop();
        const parent = keys.reduce((obj, key) => obj[key], this.data);
        parent[field] = structuredClone(value);
      }
    }
  };
  if (page.onLoad) page.onLoad();
  if (page.onShow) page.onShow();
  return page;
}

function reset() {
  storage.clear();
  payloadText = "{}";
  modalCapture = null;
  chooseCapture = null;
  toasts.length = 0;
  relaunches.length = 0;
  timers.length = 0;
  failSetKey = null;
  setCalls = 0;
  readCalls = 0;
  infoSize = { currentSize: 100, limitSize: 10240 };
}

// 驱动到确认窗：选文件→读文件→解析全同步，确认窗挂起后由用例决定 confirm/cancel
function openImport(page, payload) {
  payloadText = payload;
  page.backupImport();
  assert.equal(typeof chooseCapture, "object", "选文件窗应被打开（可控桩捕获 options）");
  chooseCapture.success({ tempFiles: [{ path: "/test/backup.json" }] });
  assert.equal(typeof modalCapture, "function", "备份应解析通过并挂起在覆盖确认窗（可控桩）");
}

const PAYLOAD_HEAD = { app: "aigf", schema: 1, exportedAt: "2026-12-01T00:00:00.000Z" };

// ── 绿灯：正常恢复整本覆盖 + 删残键 + reLaunch（v1.682.0 空间门不挡小备份）──
async function restoreGreen() {
  reset();
  storage.set("aigf_history", [{ role: "user", content: "旧账" }]);
  storage.set("aigf_ghost", "残键"); // 现在有备份没有 → 恢复计划应删掉
  const data = { aigf_history: [{ role: "assistant", content: "新账" }], aigf_memory: ["记忆一"] };
  openImport(openPage(settingsPage), JSON.stringify({ ...PAYLOAD_HEAD, data }));
  modalCapture({ confirm: true });
  await settle();
  flush();
  assert.deepEqual(storage.get("aigf_history"), data.aigf_history, "备份里的键写回（覆盖旧账）");
  assert.deepEqual(storage.get("aigf_memory"), data.aigf_memory, "备份里新增的键落账");
  assert.equal(storage.has("aigf_ghost"), false, "现在有备份没有的残键删掉（完整迁移不留残键）");
  assert.equal(toasts[toasts.length - 1].title, "已恢复", "绿灯才说已恢复");
  assert.deepEqual(relaunches, ["/pages/chat/chat"], "恢复成功 reLaunch 全页重载各页重读新账");
}

// ── 执行段炸红：storage.set 中途 false=前半新账后半旧账混合态，不许装成功（v1.682.0 核心）──
async function restoreHalfwayRed() {
  reset();
  storage.set("aigf_history", [{ role: "user", content: "旧账" }]);
  storage.set("aigf_ghost", "残键");
  const data = {
    aigf_history: [{ role: "assistant", content: "新账" }], // 第一个写：成功（前半新账——混合态的真实形状）
    aigf_memory: "x".repeat(4000), // 第二个写：模拟 wx 配额超限炸
    aigf_roles: ["r"] // 第三个写：没轮到
  };
  failSetKey = "aigf_memory";
  openImport(openPage(settingsPage), JSON.stringify({ ...PAYLOAD_HEAD, data }));
  modalCapture({ confirm: true });
  await settle();
  assert.deepEqual(storage.get("aigf_history"), data.aigf_history, "炸点之前的键已写入（混合态如实存在）");
  assert.equal(storage.has("aigf_memory"), false, "炸点的键没落");
  assert.equal(storage.has("aigf_roles"), false, "第一个 false 即停，后面的写不硬跑");
  assert.equal(storage.get("aigf_ghost"), "残键", "执行段炸红不硬跑 removes，残键原样");
  assert.equal(toasts.some((t) => t.title === "已恢复"), false, "混合态不许绿灯谎报已恢复");
  assert.equal(relaunches.length, 0, "炸红不 reLaunch（不能装成恢复成功藏进新账本页）");
  assert.equal(toasts[toasts.length - 1].title, "恢复没写完（存储空间不足），现有数据可能剩一半，清出空间后重新导入", "红字说真相");
}

// ── 空间门红：需求比剩余空间大=整口早退，现有数据一个键都没动（v1.682.0 前置门）──
async function restoreSpaceGateRed() {
  reset();
  storage.set("aigf_history", [{ role: "user", content: "旧账" }]);
  storage.set("aigf_ghost", "残键");
  infoSize = { currentSize: 10239, limitSize: 10240 }; // 剩 1KB
  const data = { aigf_history: [{ role: "assistant", content: "x".repeat(8000) }] }; // 需求 ~8KB > 剩 1KB
  openImport(openPage(settingsPage), JSON.stringify({ ...PAYLOAD_HEAD, data }));
  const callsBefore = setCalls;
  modalCapture({ confirm: true });
  await settle();
  assert.equal(setCalls, callsBefore, "空间门红：现有数据一个键都没动（写前拦截，失败可重试不损坏）");
  assert.equal(storage.get("aigf_history")[0].content, "旧账", "现有数据原样保留");
  assert.equal(storage.get("aigf_ghost"), "残键", "残键也不动");
  assert.equal(toasts.some((t) => t.title === "已恢复"), false, "空间门红不许绿灯");
  assert.equal(relaunches.length, 0, "空间门红不 reLaunch");
  assert.equal(toasts[toasts.length - 1].title, "手机剩余空间装不下这份备份，恢复不了，现有数据原样保留", "红字说真相");
}

// ── CJK 空间门字节边界（v1.683.0）：中文 3 字节/字，字符数把需求低估约 3 倍——
// 剩余 2000 字节，备份值「啊」×1000：按字节算需求 3002（JSON 含引号）> 2000 门拦下；
// utf8Bytes 退化成 .length 时需求只有 1002 ≤ 2000，门放行后执行段照跑（本用例当场翻车）──
async function restoreGateCjkRed() {
  reset();
  storage.set("aigf_history", [{ role: "user", content: "旧账" }]);
  infoSize = { currentSize: 10240 - 2000 / 1024, limitSize: 10240 }; // 剩 2000 字节（二进制精确）
  const data = { aigf_memory: "啊".repeat(1000) }; // 新键无现值，需求=整值：UTF-8 3002 字节，.length 只数 1002
  openImport(openPage(settingsPage), JSON.stringify({ ...PAYLOAD_HEAD, data }));
  const callsBefore = setCalls;
  modalCapture({ confirm: true });
  await settle();
  assert.equal(setCalls, callsBefore, "CJK 门边界：字节量纲下整口早退，一个键都没碰");
  assert.equal(storage.has("aigf_memory"), false, "需求超剩余空间的备份值没落账");
  assert.equal(storage.get("aigf_history")[0].content, "旧账", "现有数据原样保留");
  assert.equal(toasts.some((t) => t.title === "已恢复"), false, "门拦下不许绿灯");
  assert.equal(relaunches.length, 0, "门拦下不 reLaunch");
  assert.equal(toasts[toasts.length - 1].title, "手机剩余空间装不下这份备份，恢复不了，现有数据原样保留", "红字说真相");
}

// ── 超大文件早退（v1.683.0）：备份是纯文本 JSON 且内容全部来自 10MB 上限的 wx 存储，
// 文件超 10MB 必然不是备份——误选大视频整串读进内存白卡死，f.size 现成先看再读 ──
async function oversizeFileRed() {
  reset();
  pageDriveOversize(openPage(settingsPage));
  assert.equal(readCalls, 0, "超大文件根本不许进 readFile（不整串读进内存）");
  assert.equal(modalCapture, null, "超大文件不开确认窗（解析校验之前就早退）");
  assert.equal(toasts[toasts.length - 1].title, "这份文件太大了，不是本应用的备份文件，没导入", "红字说真相");
  assert.equal(relaunches.length, 0, "早退不 reLaunch");
}

// 超大文件驱动：选文件窗回一个 11MB 的假件（正常用例不带 size 走绿灯链）
function pageDriveOversize(page) {
  page.backupImport();
  assert.equal(typeof chooseCapture, "object", "选文件窗应被打开（可控桩捕获 options）");
  chooseCapture.success({ tempFiles: [{ path: "/test/big.mp4", size: 11 * 1024 * 1024 }] });
}

// ── 确认窗取消：整口不动（覆盖确认的守门语义）──
async function importCancel() {
  reset();
  storage.set("aigf_history", [{ role: "user", content: "旧账" }]);
  openImport(openPage(settingsPage), JSON.stringify({
    ...PAYLOAD_HEAD, data: { aigf_history: [{ role: "assistant", content: "新账" }] }
  }));
  modalCapture({ confirm: false });
  await settle();
  flush();
  assert.equal(storage.get("aigf_history")[0].content, "旧账", "取消不改账");
  assert.equal(toasts.some((t) => t.title === "已恢复"), false, "取消不绿灯");
  assert.equal(relaunches.length, 0, "取消不 reLaunch");
}

(async () => {
  await restoreGreen();
  await restoreHalfwayRed();
  await restoreSpaceGateRed();
  await restoreGateCjkRed();
  await oversizeFileRed();
  await importCancel();
  console.log("backup-page: pass（6 用例：绿灯/执行段炸红/空间门红/CJK 门边界/超大文件早退/取消）");
})().catch((e) => {
  console.error("backup-page: FAIL\n" + (e && e.stack || e));
  process.exit(1);
});
