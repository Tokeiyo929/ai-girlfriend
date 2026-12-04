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
  const me0 = loadMe(); // v1.643.0 窗前快照：对位基准
  const nick0 = typeof nickname === "string" && nickname.trim() ? nickname.trim() : DEFAULT_NICK;
  const pickAvatar = new Promise((resolve) => {
    if (!tempAvatarPath) {
      resolve("");
      return;
    }
    fsm().unlink({
      filePath: AVATAR_PATH,
      complete: () => {
        fsm().copyFile({
          srcPath: tempAvatarPath,
          destPath: AVATAR_PATH,
          success: () => resolve(AVATAR_PATH),
          fail: () => resolve("") // 拷贝失败=本口无新头像，落账保当下账本里的头像
        });
      }
    });
  });
  return pickAvatar.then((saved) => {
    // v1.643.0 落账对位（账本回同步同族）：头像 unlink+copyFile IO 窗里另一实例改的头像/昵称
    // 原样保留——窗前快照做基准，昵称被别人动过取当下、未被碰过用参数（单实例窗口恒空两者
    // 恒等零行为差）；头像落当下账本兜底，本口只交新头像路径。纯昵称口 IO 窗恒空读写同点
    const fresh = loadMe();
    const next = {
      nickname: fresh.nickname === me0.nickname ? nick0 : fresh.nickname,
      avatar: saved || fresh.avatar
    };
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
