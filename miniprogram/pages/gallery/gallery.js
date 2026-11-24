// 心动相册：照片压缩后拷进小程序用户目录（temp 路径会失效，必须落盘），清单存 storage。
// 纯本地：不上传任何服务器。
const store = require("../../utils/store");

const fsm = wx.getFileSystemManager();
const DIR = wx.env.USER_DATA_PATH + "/aigf_gallery";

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

// 压缩后拷到用户目录；失败返回 ""（由调用方回退原图）。
// compressedWidth 必须带上：部分 iOS 版本只传 quality 不生效。
function compressTo(src, dest) {
  return new Promise((resolve) => {
    wx.compressImage({
      src,
      quality: 60,
      compressedWidth: 1080,
      success: (r) => {
        fsm.copyFile({
          srcPath: r.tempFilePath,
          destPath: dest,
          success: () => resolve(dest),
          fail: () => resolve("")
        });
      },
      fail: () => resolve("")
    });
  });
}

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
    this.setData({ photos: store.loadGallery() });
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

  // 本地配额 200MB：压缩到 1080 宽（约 100-300KB/张）；>10MB 的原图直接拦下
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
      let saved = await compressTo(tempPaths[i], dest);
      if (!saved) saved = await copyOriginal(tempPaths[i], dest);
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
    wx.previewImage({ urls: this.data.photos, current: path });
  },

  onDelete(e) {
    const path = e.currentTarget.dataset.path;
    wx.showActionSheet({
      itemList: ["删除这张照片"],
      itemColor: "#e0708c",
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
