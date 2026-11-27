// 我的动态（v1.303.0，朋友圈原生化）：他自己在朋友圈发的图文（文字 + 最多 9 图），
// 与她的动态（utils/feed）按时间混排展示。纯本地：图落盘 USER_DATA_PATH/aigf_moment/
// （chooseMedia 的 temp 路径会失效，必须拷贝；同 me.js 头像落盘先例）。
// 她的互动注入块只接她动态上的点赞/评论（feed.block），我的动态不进互动账——展示层只读。
const KEY = "aigf_moments_mine";
const DIR = wx.env.USER_DATA_PATH + "/aigf_moment";
const CAP = 200; // storage 保险丝（自己发动态频率远低于她，够用）

function fsm() {
  return wx.getFileSystemManager();
}

// 入库结构白名单化：id/at/text/images，防手改 storage 带进脏字段
function sanitize(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.id !== "string" || !v.id) return null;
  const at = typeof v.at === "number" ? v.at : 0;
  const text = typeof v.text === "string" ? v.text.slice(0, 600) : "";
  let images = Array.isArray(v.images) ? v.images : [];
  images = images.filter((x) => typeof x === "string" && x).slice(0, 9);
  if (!text && !images.length) return null;
  return { id: v.id, at: at, text: text, images: images };
}

function load() {
  try {
    const v = wx.getStorageSync(KEY);
    if (!Array.isArray(v)) return [];
    return v.map(sanitize).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    wx.setStorageSync(KEY, list);
  } catch (e) {}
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
    next();
  });
}

// 发一条我的动态（文字与图至少其一）。返回 Promise<post|null>。
function add(text, tempPaths, now) {
  const t = String(text || "").trim().slice(0, 600);
  const imgs = (tempPaths || []).filter((x) => typeof x === "string" && x).slice(0, 9);
  if (!t && !imgs.length) return Promise.resolve(null);
  const id = "me" + (now || Date.now());
  return copyImages(id, imgs).then((images) => {
    if (!t && !images.length) return null; // 图全拷失败且无文字 → 不入库
    const post = sanitize({ id: id, at: now || Date.now(), text: t, images: images });
    const list = load();
    list.push(post);
    while (list.length > CAP) list.shift();
    save(list);
    return post;
  });
}

// 删除自己的动态：图片文件一并清掉（unlink complete 兜底，文件不在也不炸）
function remove(id) {
  const list = load();
  const post = list.find((x) => x.id === id);
  if (!post) return false;
  (post.images || []).forEach((p) => {
    fsm().unlink({ filePath: p, complete: () => {} });
  });
  save(list.filter((x) => x.id !== id));
  return true;
}

module.exports = {
  KEY: KEY,
  DIR: DIR,
  CAP: CAP,
  load: load,
  save: save,
  add: add,
  remove: remove
};
