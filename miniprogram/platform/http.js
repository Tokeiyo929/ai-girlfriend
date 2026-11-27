"use strict";

// 网络适配器。业务模块只依赖 request，微信基础库差异留在这一层。
function request(options) {
  return wx.request(options);
}

module.exports = { request };
