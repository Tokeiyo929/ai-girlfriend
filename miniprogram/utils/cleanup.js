// 用户目录照片文件对账清理（防 200MB 配额被孤儿文件吃光）。
const files = require("../platform/files");
// cleanDir: 删除 dir 下不在 keepSet（完整路径集合）里的文件，返回删除数；目录不存在视为 0。
function cleanDir(dir, keepSet) {
  return new Promise((resolve) => {
    if (!dir) {
      resolve(0);
      return;
    }
    const fsm = files.manager();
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

// 存储空间（v1.201.0，微信 设置→通用→存储空间 同构）：fmtSize 纯函数给页面显示，
// walkDir 递归求目录占用（目录还没建/读不了一律记 0，不惊扰）。
function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

function walkDir(dir) {
  return new Promise((resolve) => {
    if (!dir) {
      resolve({ size: 0, files: 0 });
      return;
    }
    const fsm = files.manager();
    fsm.readdir({
      dirPath: dir,
      success: (r) => {
        const names = r.files || [];
        let pending = names.length;
        let size = 0;
        let files = 0;
        if (!pending) {
          resolve({ size: 0, files: 0 });
          return;
        }
        const done = () => {
          if (--pending === 0) resolve({ size, files });
        };
        for (const name of names) {
          const full = dir + "/" + name;
          fsm.stat({
            path: full,
            recursive: false,
            success: (s) => {
              if (s.file) {
                size += s.size || 0;
                files += 1;
                done();
              } else if (s.directory) {
                walkDir(full).then((sub) => {
                  size += sub.size;
                  files += sub.files;
                  done();
                });
              } else {
                done();
              }
            },
            fail: () => done()
          });
        }
      },
      fail: () => resolve({ size: 0, files: 0 }) // 目录还没建=零占用
    });
  });
}

module.exports = { cleanDir, fmtSize, walkDir };
