const storage = require("../platform/storage");
// 我的资料（v1.303.0）：用户本人的头像+昵称。微信「头像昵称填写能力」同构——
// 头像走 button open-type="chooseAvatar" 拿临时文件后落盘到用户目录，昵称走 input type="nickname"。
// 纯本地：聊天右侧头像、朋友圈署名/评论名/点赞名、导出署名全 app 通用；不上传任何服务器。
const files = require("../platform/files");
const ME_KEY = "aigf_me";
const AVATAR_PATH = files.root() + "/aigf_avatar.png";
const DEFAULT_NICK = "我";

function fsm() {
  return files.manager();
}

function loadMe() {
  try {
    const v = storage.get(ME_KEY);
    if (v && typeof v === "object") {
      return {
        nickname: typeof v.nickname === "string" && v.nickname.trim() ? v.nickname.trim() : DEFAULT_NICK,
        avatar: typeof v.avatar === "string" && v.avatar ? v.avatar : ""
      };
    }
  } catch (e) {
    // storage 异常静默
  }
  return { nickname: DEFAULT_NICK, avatar: "" };
}

// 保存：昵称空串=回退默认「我」；tempAvatarPath 传了就把临时头像拷到固定路径
// （temp 路径会失效，必须落盘；copyFile 不覆盖，先 unlink 旧头像再拷）。
function saveMe(nickname, tempAvatarPath) {
  const me = loadMe();
  const nick = typeof nickname === "string" && nickname.trim() ? nickname.trim() : DEFAULT_NICK;
  const pickAvatar = new Promise((resolve) => {
    if (!tempAvatarPath) {
      resolve(me.avatar);
      return;
    }
    fsm().unlink({
      filePath: AVATAR_PATH,
      complete: () => {
        fsm().copyFile({
          srcPath: tempAvatarPath,
          destPath: AVATAR_PATH,
          success: () => resolve(AVATAR_PATH),
          fail: () => resolve(me.avatar) // 拷贝失败保住旧头像
        });
      }
    });
  });
  return pickAvatar.then((avatar) => {
    const next = { nickname: nick, avatar: avatar };
    try {
      storage.set(ME_KEY, next);
    } catch (e) {
      // storage 异常静默
    }
    return next;
  });
}

// 页面展示用统一出口：没设头像的回退空串（各页面自己决定占位样式）。
function displayMe() {
  const me = loadMe();
  return {
    nickname: me.nickname || DEFAULT_NICK,
    avatar: me.avatar,
    hasAvatar: !!me.avatar
  };
}

module.exports = {
  ME_KEY: ME_KEY,
  AVATAR_PATH: AVATAR_PATH,
  DEFAULT_NICK: DEFAULT_NICK,
  loadMe: loadMe,
  saveMe: saveMe,
  displayMe: displayMe
};
