"use strict";

// 用户目录和文件系统适配器。文件 API 仍保持微信原生回调形状，业务层只获取适配器对象。
function manager() {
  return wx.getFileSystemManager();
}

function root() {
  return wx.env.USER_DATA_PATH;
}

module.exports = { manager, root };
