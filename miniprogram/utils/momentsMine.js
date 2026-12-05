const storage = require("../platform/storage");
// 我的动态（v1.303.0，朋友圈原生化）：他自己在朋友圈发的图文（文字 + 最多 9 图），
// 与她的动态（utils/feed）按时间混排展示。纯本地：图落盘 USER_DATA_PATH/aigf_moment/
// （chooseMedia 的 temp 路径会失效，必须拷贝；同 me.js 头像落盘先例）。
// v1.469.0 视频动态：微信右上角相机选视频的纯视频形态（视频+文字，图文/视频互斥），
// 视频同目录落盘（id-v.ext），remove 连视频一起清。
// 她的互动注入块只接她动态上的点赞/评论（feed.block）。
// v1.411.0 双向互动：我的动态带 hr 账（她给我点赞/评论，utils/hermoments 决策，
// sanitize 白名单收 hr 字段），朋友圈从单向变双向。
const files = require("../platform/files");
const store = require("./store");
const KEY = "aigf_moments_mine";
const DIR = files.root() + "/aigf_moment";
const CAP = 200; // storage 保险丝（自己发动态频率远低于她，够用）

function fsm() {
  return files.manager();
}

// 她的互动账白名单化（v1.411.0，hermoments.react 落的 hr；v1.412.0 收楼中楼 reply/ans）：
// ts/like/comments 收紧，防手改 storage 带进脏字段；评论文案截 80、最多 5 条（楼中楼
// 会比单层评论长一点，但仍不会刷屏）。条目形状：无 reply=她的评论；reply:1=我的回复
// （决策标记 ans 只在 reply:1 上出现——缺着=未决策，herAnswer 要靠它过账，白名单绝不能
// 把它补成 0，否则未决策被误判成墓碑、她永远不回回）；reply:2=她的回回。
function sanitizeHr(v) {
  if (!v || typeof v !== "object") return null;
  // 三字段全缺 = 手改垃圾（真墓碑 {ts:0,like:0,comments:[]} 的 ts 是有定义的 0）→ 整体弃掉，
  // 该动态回到未决策态，下次刷新由 hermoments 正常决策
  if (v.ts === undefined && v.like === undefined && v.comments === undefined) return null;
  const ts = typeof v.ts === "number" && v.ts >= 0 ? v.ts : 0;
  const like = v.like ? 1 : 0;
  let comments = Array.isArray(v.comments) ? v.comments : [];
  comments = comments
    .map((c) => {
      if (!c || typeof c.text !== "string" || !c.text.trim()) return null;
      const o = {
        text: c.text.trim().slice(0, 80),
        ts: typeof c.ts === "number" && c.ts >= 0 ? c.ts : ts
      };
      if (c.reply === 1 || c.reply === 2) o.reply = c.reply;
      if (o.reply === 1 && c.ans === 1) o.ans = 1;
      return o;
    })
    .filter(Boolean)
    .slice(0, 5);
  return { ts: ts, like: like, comments: comments };
}

// 位置字段白名单（v1.474.0，微信发朋友圈带「所在位置」同构）：坐标守卫同
// messageComposer.location（v1.473.0）——null/空串先排除防 Number("")===0 伪造 (0,0)，
// Number.isFinite + ±90/±180，不合法整块丢坐标留纯文字；name 必填（chooseLocation 必有 POI 名）
function sanitizeLoc(v) {
  if (!v || typeof v !== "object") return null;
  const name = typeof v.name === "string" ? v.name.trim().slice(0, 120) : "";
  if (!name) return null;
  const address = typeof v.address === "string" ? String(v.address).slice(0, 200) : "";
  const lat = v.lat == null || v.lat === "" ? NaN : Number(v.lat);
  const lon = v.lon == null || v.lon === "" ? NaN : Number(v.lon);
  const hasGeo = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return hasGeo ? { name, address, lat, lon } : { name, address };
}

// 入库结构白名单化：id/at/text/images（+v1.411.0 hr 她的互动账；+v1.469.0 video 视频动态；
// +v1.474.0 loc 所在位置；+v1.477.0 pinned 置顶；+v1.485.0 vis 私密标），防手改 storage 带进脏字段
function sanitize(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.id !== "string" || !v.id) return null;
  const at = typeof v.at === "number" ? v.at : 0;
  const text = typeof v.text === "string" ? v.text.slice(0, 600) : "";
  let images = Array.isArray(v.images) ? v.images : [];
  images = images.filter((x) => typeof x === "string" && x).slice(0, 9);
  const video = typeof v.video === "string" && v.video ? v.video : "";
  if (!text && !images.length && !video) return null;
  const post = { id: v.id, at: at, text: text, images: images };
  if (video) post.video = video; // 图文/视频互斥由 add() 保证，渲染视频优先
  const loc = sanitizeLoc(v.loc);
  if (loc) post.loc = loc;
  const hr = sanitizeHr(v.hr);
  if (hr) post.hr = hr;
  if (v.pinned === 1) post.pinned = 1; // 置顶（v1.477.0）只认 1，其余视作未置顶
  if (v.vis === 1) post.vis = 1; // 私密（v1.485.0）只认 1，其余视作公开（无字段=账形归一）
  if (v.edited === 1) post.edited = 1; // 已编辑标（v1.486.0）只认 1，其余视作未编辑（账形归一）
  return post;
}

function load() {
  try {
    const v = storage.get(KEY);
    if (!Array.isArray(v)) return [];
    return v.map(sanitize).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

// 目录确保（v1.681.0，同 chat.js TTS 落盘 v1.680.0 口径）：DIR 全仓无人 mkdir——全新安装
// 第一次发动态 copyFile 对不存在目录直炸，图文口每张 fail 跳过（发出无图动态）、视频口
// fail resolve 空串 add() 拒发，页面 toast「重试」但目录永远没人建，重试必炸死循环。
// 两口共用这一跳：mkdir recursive 后再启动拷贝链。
function ensureDir(done) {
  fsm().mkdir({ dirPath: DIR, recursive: true, complete: () => done() });
}

// 临时图拷进固定目录：temp 路径会失效；目标名用 post id + 序号，天然不撞
function copyImages(id, tempPaths) {
  return new Promise((resolve) => {
    const out = [];
    let done = false;
    const next = () => {
      if (done || out.length >= 9) {
        done = true;
        resolve(out);
        return;
      }
      const src = tempPaths[out.length];
      if (!src) {
        done = true;
        resolve(out);
        return;
      }
      const m = String(src).match(/\.([A-Za-z0-9]{1,4})$/);
      const dest = DIR + "/" + id + "-" + out.length + "." + (m ? m[1].toLowerCase() : "jpg");
      fsm().copyFile({
        srcPath: src,
        destPath: dest,
        success: () => {
          out.push(dest);
          next();
        },
        fail: () => next() // 单张拷贝失败就跳过，不整条卡死
      });
    };
    ensureDir(() => next());
  });
}

// 视频动态拷盘（v1.469.0，微信视频动态同款）：temp 视频路径会失效必须拷；目标名用
// post id + -v 后缀天然不撞。拷失败 resolve 空串，由 add() 不入库（发表失败可重试）。
function copyVideo(id, tempPath) {
  return new Promise((resolve) => {
    const m = String(tempPath || "").match(/\.([A-Za-z0-9]{1,4})$/);
    const dest = DIR + "/" + id + "-v." + (m ? m[1].toLowerCase() : "mp4");
    ensureDir(() => {
      fsm().copyFile({
        srcPath: tempPath,
        destPath: dest,
        success: () => resolve(dest),
        fail: () => resolve("")
      });
    });
  });
}

// 发一条我的动态（v1.303.0 图文；v1.469.0 收视频——微信相册混选的纯视频形态，
// 图文/视频互斥：带视频就不带图；v1.474.0 收第五参 loc 所在位置，非法值 sanitize 丢弃；
// v1.485.0 收第六参 vis 可见范围——1=私密仅自己可见，其余视作公开）。
// 返回 Promise<post|null>。
function add(text, tempPaths, now, videoPath, loc, vis) {
  const t = String(text || "").trim().slice(0, 600);
  const vid = typeof videoPath === "string" && videoPath ? videoPath : "";
  if (vid) {
    const id = "me" + (now || Date.now());
    return copyVideo(id, vid).then((video) => {
      if (!video) return null; // 视频拷失败不发，页面 toast 后可重试
      const post = sanitize({ id: id, at: now || Date.now(), text: t, images: [], video: video, loc: loc, vis: vis });
      const list = load();
      list.push(post);
      while (list.length > CAP) list.shift();
      save(list);
      return post;
    });
  }
  const imgs = (tempPaths || []).filter((x) => typeof x === "string" && x).slice(0, 9);
  if (!t && !imgs.length) return Promise.resolve(null);
  const id = "me" + (now || Date.now());
  return copyImages(id, imgs).then((images) => {
    if (!t && !images.length) return null; // 图全拷失败且无文字 → 不入库
    const post = sanitize({ id: id, at: now || Date.now(), text: t, images: images, loc: loc, vis: vis });
    const list = load();
    list.push(post);
    while (list.length > CAP) list.shift();
    save(list);
    return post;
  });
}

// 删除自己的动态：图片/视频文件一并清掉（unlink complete 兜底，文件不在也不炸）；
// 通知账连带清（v1.484.0，微信 动态删了消息页对应通知条跟着消失 同构——账里留着
// 只会点开落空）
function remove(id) {
  const list = load();
  const post = list.find((x) => x.id === id);
  if (!post) return false;
  (post.images || []).forEach((p) => {
    fsm().unlink({ filePath: p, complete: () => {} });
  });
  if (post.video) fsm().unlink({ filePath: post.video, complete: () => {} });
  save(list.filter((x) => x.id !== id));
  store.dropMomentNoticeByPost(id);
  return true;
}

// 我在楼中楼回复她的评论（v1.412.0，微信长按评论→回复 同构）：落 {text, ts, reply: 1}
// 追到 hr.comments 尾部（决策标记 ans 缺着=未决策，下次刷新由 herreply.herAnswer 过账）。
// 没有她的评论就没楼可回（hr.comments 空=她看过没互动或还没决策），拒发；楼已满 5 条
//（sanitizeHr 同款上限）也拒发——push 第 6 条会在下次 load 被 sanitize 静默截掉，宁可不发。
// 返回 1 成功 / 0 没发出去。
function addReply(id, text, now) {
  const t = String(text || "").trim().slice(0, 100);
  if (!t) return 0;
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p || !p.hr || !Array.isArray(p.hr.comments) || !p.hr.comments.length) return 0;
  if (p.hr.comments.length >= 5) return 0;
  p.hr.comments.push({ text: t, ts: now || Date.now(), reply: 1 });
  save(list);
  return 1;
}

// 置顶/取消置顶（v1.477.0，微信长按自己朋友圈→置顶 同构）：pinned 只落 1，取消直接删字段
// （sanitize 只收 1，账形归一=未置顶无 pinned）。只动账不动文件，返回 1 成功 / 0 没找到。
function setPinned(id, pinned) {
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p) return 0;
  if (pinned) p.pinned = 1;
  else delete p.pinned;
  save(list);
  return 1;
}

// 编辑动态文字（v1.486.0，微信长按自己朋友圈→编辑 同构）：只改 text，图/视频/位置/
// 置顶/私密/她的互动账（hr）全保留（微信同款：编辑后赞评不动）。编辑成功落 edited:1
//（微信重新发表后时间旁「已编辑」小字同构）。编辑成空文字：纯文字动态拒收（没内容
// 不发），带图/视频的允许（纯图/纯视频动态本来就没字）。返回 1 成功 / 0 没改成。
function edit(id, text) {
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p) return 0;
  const t = String(text == null ? "" : text).trim().slice(0, 600);
  if (!t && !p.images.length && !p.video) return 0; // 没图没视频不能编成空条
  p.text = t;
  p.edited = 1;
  save(list);
  return 1;
}

// v1.639.0 账本回同步同族（窗前下标盲用收编）共用：长按快照 {text, ts, reply} 与当前行
// 全同才算同条（reply 缺省当 0）
function sameCmt(c, snap) {
  return !!c && !!snap && c.text === snap.text && (c.reply || 0) === (snap.reply || 0) &&
    (snap.ts == null || c.ts === snap.ts);
}

// 删除自己的楼中楼回复（v1.479.0，微信长按自己的评论→删除 同构）：只删 reply:1 的
// 我的回复行——她的评论（无 reply）/她的回回（reply:2）不是我的楼，删不得。snap=长按时
// 账层快照（v1.639.0 账本回同步同族）：确认弹窗是分钟级用户窗，窗里另一实例动过楼中楼
// 时窗前 idx 错位——原位不符按快照就近重定位，找不到（弹窗里已被删/整楼清了）放弃本口
// 不硬删错行。snap 缺省走旧盲下标（老调用兼容）。返回 1 成功 / 0 没删。
function delReply(id, idx, snap) {
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p || !p.hr || !Array.isArray(p.hr.comments)) return 0;
  let i = Number(idx);
  if (snap && !sameCmt(p.hr.comments[i], snap)) {
    let hit = -1;
    for (let d = 0; d < p.hr.comments.length && hit < 0; d++) {
      if (i - d >= 0 && sameCmt(p.hr.comments[i - d], snap)) hit = i - d;
      else if (i + d < p.hr.comments.length && sameCmt(p.hr.comments[i + d], snap)) hit = i + d;
    }
    if (hit < 0) return 0;
    i = hit;
  }
  const c = p.hr.comments[i];
  if (!c || c.reply !== 1) return 0;
  p.hr.comments.splice(i, 1);
  save(list);
  return 1;
}

// 楼主删除她的评论/回回（v1.494.0，微信自己动态长按别人评论→删除 楼主特权 同构）：只删她的行
// （无 reply / reply:2）——我的回复（reply:1）走 delReply，别在这误删。snap 对位同 delReply
//（v1.639.0）。返回 1 成功 / 0 没删。
function delHerComment(id, idx, snap) {
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p || !p.hr || !Array.isArray(p.hr.comments)) return 0;
  let i = Number(idx);
  if (snap && !sameCmt(p.hr.comments[i], snap)) {
    let hit = -1;
    for (let d = 0; d < p.hr.comments.length && hit < 0; d++) {
      if (i - d >= 0 && sameCmt(p.hr.comments[i - d], snap)) hit = i - d;
      else if (i + d < p.hr.comments.length && sameCmt(p.hr.comments[i + d], snap)) hit = i + d;
    }
    if (hit < 0) return 0;
    i = hit;
  }
  const c = p.hr.comments[i];
  if (!c || c.reply === 1) return 0;
  p.hr.comments.splice(i, 1);
  save(list);
  return 1;
}

module.exports = {
  KEY: KEY,
  DIR: DIR,
  CAP: CAP,
  load: load,
  save: save,
  add: add,
  remove: remove,
  addReply: addReply,
  setPinned: setPinned,
  edit: edit,
  delReply: delReply,
  delHerComment: delHerComment
};
