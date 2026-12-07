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
    photos: [],
    selMode: false, // 多选管理（v1.548.0，微信图片管理页「选择」同构）
    selSet: [],
    selMap: {}
  },

  onShow() {
    const photos = store.loadGallery();
    this.setData({ photos, selMode: false, selSet: [], selMap: {} });
    // 存储卫生：清单里已不存在的文件清掉（长按删除只删了记录或只删了文件的另一半）
    cleanDir(DIR, new Set(photos));
  },

  // 下拉刷新（v1.670.0，微信聊天图片/视频页下拉刷新 同构）：重读本地清单对账；多选态不重置
  // （刷新只对账不重置视图，selSet 锚 path 身份稳定不漂），moments 页 v1.303.0 同款收口
  onPullDownRefresh() {
    this.setData({ photos: store.loadGallery() });
    wx.stopPullDownRefresh();
  },

  // 右上「选择」（v1.548.0，微信图片管理页右上选择 同构）：进多选态，再点取消收
  onManage() {
    this.setData({ selMode: !this.data.selMode, selSet: [], selMap: {} });
  },

  // 多选态点图=切换勾选（同聊天多选 v1.226.0 守卫同款），看图态照旧进预览
  onCellTap(e) {
    if (this.data.selMode) return this.toggleSel(e);
    this.onPreview(e);
  },

  toggleSel(e) {
    const path = e.currentTarget.dataset.path;
    const i = this.data.selSet.indexOf(path);
    if (i >= 0) this.data.selSet.splice(i, 1);
    else this.data.selSet.push(path);
    const selMap = {};
    this.data.selSet.forEach((p) => { selMap[p] = true; });
    this.setData({ selSet: this.data.selSet, selMap });
  },

  // 全选/取消全选（v1.666.0，微信图片管理多选「全选」同构，聊天多选 v1.666 同批）：一键勾满
  // 全部照片，再点全满即清空。selSet 整体重建、selMap 随重建（toggleSel 同姿势，逐条 push 也
  // 行但几百张时 N 次 indexOf 白扫），删除底条复用既有 onDeleteSel 链零改
  onSelAll() {
    const full = this.data.photos.length > 0 && this.data.selSet.length === this.data.photos.length;
    const selSet = full ? [] : this.data.photos.slice();
    const selMap = {};
    selSet.forEach((p) => { selMap[p] = true; });
    this.setData({ selSet: selSet, selMap: selMap });
  },

  // 底条「删除」（v1.548.0）：一次确认批量删——文件+清单同清（与长按删除同口径），删完退多选
  onDeleteSel() {
    const n = this.data.selSet.length;
    if (!n) return;
    wx.showModal({
      title: "删除照片",
      content: `删除选中的 ${n} 张照片？`,
      confirmColor: "#fa5151",
      success: (r) => {
        if (!r.confirm) return;
        const gone = new Set(this.data.selSet);
        this.data.selSet.forEach((p) => fsm.unlink({ filePath: p, fail: () => {} }));
        const list = store.loadGallery().filter((p) => !gone.has(p)); // 确认窗里另一实例落的账原样保留（v1.642.0 落账重读）
        store.saveGallery(list);
        this.setData({ photos: list, selMode: false, selSet: [], selMap: {} });
        wx.showToast({ title: `已删除 ${n} 张`, icon: "none" });
      }
    });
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
        const { ok, tooBig, failed } = await this.importFiles(paths);
        wx.hideLoading();
        this.setData({ photos: store.loadGallery() });
        // 收藏结果诚实三分支（v1.684.0）：全失败不再静默——loading 收起后一个字不说，
        // 用户不知道发生了什么，此后每次收藏都无声死掉（典型：相册目录 200MB 配额满了）。
        // 红字说真相；混合成功也点名几张没存下来/几张太大，不让「已收藏 N 张」把失败盖掉
        //（旧码 ok>0 且 tooBig>0 时也只报太大、丢了收藏数，一并修）。
        if (ok === 0 && failed > 0) {
          wx.showToast({ title: "一张都没存下来，相册目录可能满了（200MB），删几张再试", icon: "none" });
        } else if (ok === 0 && tooBig > 0) {
          wx.showToast({ title: `${tooBig} 张太大（>10MB）没收藏`, icon: "none" });
        } else if (ok > 0) {
          const rest = [];
          if (failed > 0) rest.push(`${failed} 张没存下来`);
          if (tooBig > 0) rest.push(`${tooBig} 张太大没收藏`);
          wx.showToast({ title: `已收藏 ${ok} 张` + (rest.length ? "，" + rest.join("，") : ""), icon: rest.length ? "none" : "success" });
        }
      }
    });
  },

  // 原图直存（不压缩）；本地配额 200MB，>10MB 的单张拦下防配额提前爆掉。
  // failed 单独计数（v1.684.0）：copyFile 失败被吞时不能也跟着数没了——全失败要红字说真相，
  // 混合成功要点名几张没存下来，三态在回调里各说各话。
  async importFiles(tempPaths) {
    await ensureDir();
    const saved = [];
    let ok = 0;
    let tooBig = 0;
    let failed = 0;
    for (let i = 0; i < tempPaths.length; i += 1) {
      const size = await statSize(tempPaths[i]);
      if (size > 10 * 1024 * 1024) {
        tooBig += 1;
        continue;
      }
      const dest = DIR + "/g" + Date.now() + "_" + i + ".jpg";
      const path = await copyOriginal(tempPaths[i], dest);
      if (path) {
        saved.push(path); // 新的在前
        ok += 1;
      } else {
        failed += 1;
      }
    }
    if (saved.length) store.saveGallery(saved.concat(store.loadGallery())); // 落账重读当下账本：拷贝窗里另一实例落的账原样保留（v1.642.0）；空收成不落账
    return { ok, tooBig, failed };
  },

  onPreview(e) {
    const path = e.currentTarget.dataset.path;
    const ii = Math.max(this.data.photos.indexOf(path), 0);
    wx.previewMedia({ urls: this.data.photos.map((u) => ({ url: u })), current: ii }); // v1.547.0 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  },

  onDelete(e) {
    if (this.data.selMode) return; // 多选态长按不弹单删（微信同款，删除走底条批量）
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
