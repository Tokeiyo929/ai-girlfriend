const storage = require("../platform/storage");
// 她的头像（v1.665.0）：persona 自定义头像，落盘到用户目录。avatarSrc 数据位全链早已
// 备好（她侧气泡/聊天信息浮层/来电浮条/通话页大头像与视频回退/朋友圈封面署名+她侧帖子
// +我点赞行、她的资料页头像本体），只缺数据源——本文件补上。纯本地不上传；微信对端
// 必有头像照片，这里是同构缺口的管理口（资料页头像处选图，同 meinfo 填写卡家族口径）。
const files = require("../platform/files");
const HER_KEY = "aigf_her";
const AVATAR_PATH = files.root() + "/aigf_her_avatar.png";

function fsm() {
  return files.manager();
}

function loadAvatar() {
  try {
    const v = storage.get(HER_KEY);
    if (v && typeof v.avatar === "string") return v.avatar;
  } catch (e) {
    // storage 异常静默
  }
  return "";
}

// 保存：tempPath 传了就把临时头像拷到固定路径（temp 路径会失效，必须落盘；
// copyFile 不覆盖，先 unlink 旧头像再拷）。拷贝失败=本口无新头像，回退当下账本头像。
// 单字段单写者，不需要 me.saveMe 的多字段对位窗。
function saveAvatar(tempPath) {
  return new Promise((resolve) => {
    if (!tempPath) {
      resolve(loadAvatar());
      return;
    }
    fsm().unlink({
      filePath: AVATAR_PATH,
      complete: () => {
        fsm().copyFile({
          srcPath: tempPath,
          destPath: AVATAR_PATH,
          success: () => {
            try {
              storage.set(HER_KEY, { avatar: AVATAR_PATH });
            } catch (e) {
              // storage 异常静默
            }
            resolve(AVATAR_PATH);
          },
          fail: () => resolve(loadAvatar())
        });
      }
    });
  });
}

module.exports = {
  HER_KEY: HER_KEY,
  AVATAR_PATH: AVATAR_PATH,
  loadAvatar: loadAvatar,
  saveAvatar: saveAvatar
};
