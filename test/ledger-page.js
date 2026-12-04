// 离线运行真实 Page/编排链，模拟微信数据桥、文件与请求回调——账本回同步同族三钉的
// 运行时窗口用例（v1.646.0）。chat-page.js 的 showModal 桩是同步 success，验证不了
// 「确认窗/网络窗内另一实例落账」的窗口语义；这里三口都给可控桩：showModal 只捕获回
// 调、wx.request 只捕获请求，窗内改动由用例在中间注入，再手动触发回调走完落账链——
// 补 smoke 形状钉（gl.del-fresh/cf.digest-fresh/st.save-dirty）之外的运行时行为形。
const assert = require("node:assert/strict");
const config = require("../miniprogram/utils/config");
const flow = require("../miniprogram/utils/chatFlow");
const store = require("../miniprogram/utils/store");

const storage = new Map();
const timers = new Set();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const savedFiles = new Set();
let modalCapture = null; // 可控确认窗：捕获 success，窗内改动后手动触发
let requestCapture = null; // 可控网络窗：捕获 wx.request options，窗内改动后手动触发
const files = {
  readdir: ({ dirPath, success }) => success({ files: [...savedFiles].filter((p) => p.indexOf(dirPath + "/") === 0).map((path) => path.split("/").pop()) }),
  unlink: ({ filePath }) => savedFiles.delete(filePath),
  mkdir: ({ dirPath, complete }) => complete(),
  copyFile: ({ destPath, success }) => { savedFiles.add(destPath); success(); },
  readFile: ({ success }) => success({ data: "cGhvdG8=" })
};
global.wx = {
  env: { USER_DATA_PATH: "/test" },
  getFileSystemManager: () => files,
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getStorageSync: (key) => structuredClone(storage.get(key)),
  setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  removeStorageSync: (key) => storage.delete(key),
  // 确认窗可控桩：不立即 success，用例在「窗」里改账后再触发（窗内落账不被冲的核心时序）
  showModal: ({ success }) => { modalCapture = success; },
  showToast() {},
  vibrateShort() {},
  setInnerAudioOption() {},
  createInnerAudioContext: () => ({ src: "", loop: false, onError() {}, stop() {}, play() {}, destroy() {} }),
  navigateTo() {},
  navigateBack() {},
  // 网络窗可控桩：digestRound 的 http.request 落到这，捕获后用例改账再触发
  request: (options) => { requestCapture = options; }
};
global.getCurrentPages = () => [];
global.setTimeout = (tick) => { timers.add(tick); return tick; };
global.clearTimeout = (tick) => timers.delete(tick);

let definition;
global.Page = (page) => { definition = page; };
require("../miniprogram/pages/gallery/gallery");
const galleryPage = definition;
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
  savedFiles.clear();
  modalCapture = null;
  requestCapture = null;
}

// ── 相册批量删：确认窗内另一实例落的账不被整本冲掉（v1.642.0 gl.del-fresh 运行时形）──
async function galleryBatchDeleteWindow() {
  reset();
  const DIR = "/test/aigf_gallery";
  const kept = "/test/aigf_gallery/kept.jpg";
  const picked1 = "/test/aigf_gallery/pick1.jpg";
  const picked2 = "/test/aigf_gallery/pick2.jpg";
  const incoming = "/test/aigf_gallery/incoming.jpg"; // 确认窗里另一实例落的账
  store.saveGallery([kept, picked1, picked2]);
  [kept, picked1, picked2].forEach((p) => savedFiles.add(p)); // incoming 的文件窗内才落（onShow 存储卫生清清单外文件）
  const page = openPage(galleryPage);
  page.onManage();
  page.toggleSel({ currentTarget: { dataset: { path: picked1 } } });
  page.toggleSel({ currentTarget: { dataset: { path: picked2 } } });
  page.onDeleteSel();
  assert.equal(typeof modalCapture, "function", "删除确认窗应被打开并挂起（可控桩）");
  // 分钟级确认窗里，另一实例落的账进了账本（记录+文件一起落）：kept 之外多了 incoming
  store.saveGallery([kept, incoming]);
  savedFiles.add(incoming);
  modalCapture({ confirm: true });
  await settle();
  const ledger = store.loadGallery();
  assert.deepEqual(ledger, [kept, incoming], "窗内另一实例落的 incoming 不能被窗前镜像整本冲掉");
  assert.equal(page.data.photos.length, 2, "页面换装跟当下账本");
  assert.equal(page.data.selMode, false, "删完退多选");
  assert.equal(savedFiles.has(picked1) && savedFiles.has(picked2), false, "勾选两张的文件已删");
  assert.equal(savedFiles.has(kept) && savedFiles.has(incoming), true, "未选中与窗内新增的文件都在");
  // 取消分支不动账
  store.saveGallery([kept, incoming]);
  page.onManage(); page.toggleSel({ currentTarget: { dataset: { path: kept } } });
  page.onDeleteSel();
  modalCapture({ confirm: false });
  await settle();
  assert.deepEqual(store.loadGallery(), [kept, incoming], "确认窗点取消不改账");
  assert.equal(savedFiles.has(kept), true, "取消分支不删文件");
}

// ── 摘要轮网络窗：窗里清空聊天=放弃落账，并发推进=当下游标续算（v1.643.0 cf.digest-fresh 运行时形）──
async function digestRoundNetworkWindow() {
  const hist = Array.from({ length: 11 }, (_, i) => ({ role: "user", content: "第" + i + "句", ts: i }));
  const settings = { apiBase: "http://127.0.0.1:8787/chat", bridgePin: "test", model: "m", contextLimit: 2 };
  // 未碰过：正常落（证明整条链真跑通，防桩断导致 digestRound 提前 return false 假绿）
  reset();
  const okRun = flow.digestRound(settings, hist);
  assert.equal(requestCapture && typeof requestCapture.success, "function", "摘要请求应已发出并挂起（可控桩）");
  requestCapture.success({ data: { choices: [{ message: { content: "  正常摘要  " } }] } });
  assert.equal(await okRun, true, "网络窗未碰过分支正常落账");
  assert.deepEqual(store.loadDigestState(), { upTo: 9, digest: "正常摘要" }, "未碰过按窗前快照原样落账（trim 后入账）");
  // 窗里清空聊天（v1.259 口径）：放弃本口落账，摘要不复活已删对话——窗前账本非空才谈清空
  reset();
  store.saveDigestState({ upTo: 0, digest: "窗前已有的脉络" }); // 有旧脉络+攒够新批才谈被清空
  const clearRun = flow.digestRound(settings, hist);
  assert.equal(typeof requestCapture.success, "function");
  store.saveDigestState({}); // 窗内另一实例清空聊天 → 摘要账本清空
  requestCapture.success({ data: { choices: [{ message: { content: "不该复活的摘要" } }] } });
  assert.equal(await clearRun, false, "清成空账=放弃本口落账");
  assert.deepEqual(store.loadDigestState(), {}, "清空后摘要不复活");
  // 窗里并发轮推进过：从当下游标续算，不冲回窗前快照
  reset();
  const raceRun = flow.digestRound(settings, hist);
  store.saveDigestState({ upTo: 5, digest: "另一实例先摘的" });
  requestCapture.success({ data: { choices: [{ message: { content: "本批摘要" } }] } });
  assert.equal(await raceRun, true, "推进过分支照常落账");
  const raced = store.loadDigestState();
  assert.equal(raced.upTo > 5, true, "从当下游标续算，不回退到窗前 0");
  assert.equal(raced.digest, "本批摘要", "落的是本次摘得的文本");
}

// ── 设置页保存：窗里另一实例改的参数不被陈旧 form 整包冲回（v1.644.0 st.save-dirty 运行时形）──
async function settingsSaveWindow() {
  reset();
  config.saveSettings({ ...config.loadSettings(), think: true, effort: "high", contextLimit: 20, temperature: 0.5 });
  const page = openPage(settingsPage);
  assert.equal(page.data.thinkOn, true, "onShow 冻结快照装的是开页时账本");
  // 收起悬浮双实例栈：另一实例此刻把 think 翻 false、effort 改 low、contextLimit 改 40——本页 form 快照里看不见
  config.saveSettings({ ...config.loadSettings(), think: false, effort: "low", contextLimit: 40 });
  // 本页只动 effort（页内编辑 setData 口原样），没动 think/contextLimit/temperature
  page.setData({ "form.effort": "medium" });
  page.save();
  const after = config.loadSettings();
  assert.equal(after.effort, "medium", "本页改过的字段按本页意图落");
  assert.equal(after.think, false, "窗里另一实例改的 think 不能被陈旧 form 冲回 true");
  assert.equal(after.contextLimit, 40, "没动过的字段落当下值，不被快照覆写");
  assert.equal(after.temperature, 0.5, "窗里没被碰的字段原样");
  // 单实例窗口恒空：不编辑直接保存=零行为差（v1.644 边界条款的运行时形）
  config.saveSettings({ ...config.loadSettings(), think: true, effort: "low" });
  const before = config.loadSettings();
  const fresh = openPage(settingsPage);
  fresh.save();
  const after2 = config.loadSettings();
  assert.equal(after2.effort, before.effort, "零编辑整包语义原样：effort 落当下值");
  assert.equal(after2.think, before.think, "零编辑整包语义原样：think 落当下值");

  config.saveSettings({ personaRemark: "小橘", model: "旧模型", apiBase: "旧地址", personaPrompt: "旧人设" });
  const remarked = config.loadSettings();
  assert.equal(remarked.personaName, "小橘");
  assert.equal(remarked.model, config.DEFAULTS.model);
  assert.equal(remarked.personaPrompt, config.DEFAULTS.personaPrompt);
  assert.notEqual(remarked.apiBase, "旧地址");
  assert.equal(remarked.contextLimit, 40);
  config.saveSettings({ personaRemark: "" });
  assert.equal(config.loadSettings().personaName, config.DEFAULTS.personaName);
}

(async () => {
  await settingsSaveWindow();
  await galleryBatchDeleteWindow();
  await digestRoundNetworkWindow();
  console.log("ledger-page: pass");
})().catch((e) => {
  console.error("ledger-page: FAIL\n" + (e && e.stack || e));
  process.exit(1);
});
