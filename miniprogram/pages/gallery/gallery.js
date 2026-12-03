// 心动相册：照片压缩后拷进小程序用户目录（temp 路径会失效，必须落盘），清单存 storage。
// 纯本地：不上传任何服务器。
const store = require("../../utils/store");
const { cleanDir } = require("../../utils/cleanup");
const files = require("../../platform/files");

const fsm = files.manager();
const DIR = files.root() + "/aigf_gallery";

function ensureDir() {
  return new Promise((resolve) => {
    fsm.mkdir({
      dirPath: DIR,
      recursive: true,
      success: () => resolve(true),
      fail: () => resolve(true) // 已存在等情形，继续
    });
  });
}

// 原图直存（不压缩，看的就是原图）；失败返回 ""。
function copyOriginal(src, dest) {
  return new Promise((resolve) => {
    fsm.copyFile({
      srcPath: src,
      destPath: dest,
      success: () => resolve(dest),
      fail: () => resolve("")
    });
  });
}

function statSize(path) {
  return new Promise((resolve) => {
    fsm.stat({
      path,
      success: (r) => resolve(r.size || 0),
      fail: () => resolve(0)
    });
  });
}

Page({
  data: {
    photos: []
  },

  onShow() {
    const photos = store.loadGallery();
    this.setData({ photos });
    // 存储卫生：清单里已不存在的文件清掉（长按删除只删了记录或只删了文件的另一半）
    cleanDir(DIR, new Set(photos));
  },

  onAdd() {
    wx.chooseMedia({
      count: 9,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      success: async (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath);
        if (!paths.length) return;
        wx.showLoading({ title: "收藏中…" });
        const { ok, tooBig } = await this.importFiles(paths);
        wx.hideLoading();
        this.setData({ photos: store.loadGallery() });
        if (tooBig > 0) {
          wx.showToast({ title: `${tooBig} 张太大（>10MB）没收藏`, icon: "none" });
        } else if (ok > 0) {
          wx.showToast({ title: `已收藏 ${ok} 张`, icon: "success" });
        }
      }
    });
  },

  // 原图直存（不压缩）；本地配额 200MB，>10MB 的单张拦下防配额提前爆掉
  async importFiles(tempPaths) {
    await ensureDir();
    const list = store.loadGallery();
    let ok = 0;
    let tooBig = 0;
    for (let i = 0; i < tempPaths.length; i += 1) {
      const size = await statSize(tempPaths[i]);
      if (size > 10 * 1024 * 1024) {
        tooBig += 1;
        continue;
      }
      const dest = DIR + "/g" + Date.now() + "_" + i + ".jpg";
      const saved = await copyOriginal(tempPaths[i], dest);
      if (saved) {
        list.unshift(saved); // 新的在前
        ok += 1;
      }
    }
    store.saveGallery(list);
    return { ok, tooBig };
  },

  onPreview(e) {
    const path = e.currentTarget.dataset.path;
    const ii = Math.max(this.data.photos.indexOf(path), 0);
    wx.previewMedia({ urls: this.data.photos.map((u) => ({ url: u })), current: ii }); // v1.547.0 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  },

  onDelete(e) {
    const path = e.currentTarget.dataset.path;
    wx.showActionSheet({
      itemList: ["删除这张照片"],
      itemColor: "#fa5151",
      success: (r) => {
        if (r.tapIndex !== 0) return;
        fsm.unlink({ filePath: path, fail: () => {} }); // 文件没了也要清清单
        const list = store.loadGallery().filter((p) => p !== path);
        store.saveGallery(list);
        this.setData({ photos: list });
      }
    });
  }
});
