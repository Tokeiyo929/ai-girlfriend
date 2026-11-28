"use strict";

module.exports = {
  feed: require("../../utils/feed"),
  friends: require("../../utils/friends"),
  visits: require("../../utils/visits")
};

// 动态页面按需加载，避免领域入口初始化时触碰用户目录平台 API。
Object.defineProperty(module.exports, "momentsMine", {
  enumerable: true,
  get: () => require("../../utils/momentsMine")
});
