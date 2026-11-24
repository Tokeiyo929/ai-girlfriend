// 用户目录照片文件对账清理（防 200MB 配额被孤儿文件吃光）。
// cleanDir: 删除 dir 下不在 keepSet（完整路径集合）里的文件，返回删除数；目录不存在视为 0。
function cleanDir(dir, keepSet) {
  return new Promise((resolve) => {
    if (!dir) {
      resolve(0);
      return;
    }
    const fsm = wx.getFileSystemManager();
    fsm.readdir({
      dirPath: dir,
      success: (r) => {
        const orphans = (r.files || []).filter((f) => !keepSet.has(dir + "/" + f));
        for (const f of orphans) {
          fsm.unlink({ filePath: dir + "/" + f, fail: () => {} });
        }
        resolve(orphans.length);
      },
      fail: () => resolve(0) // 目录还没建=没有孤儿
    });
  });
}

module.exports = { cleanDir };
