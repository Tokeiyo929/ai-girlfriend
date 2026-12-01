"use strict";

// 聊天身份预设（v1.430.0 数字人架构）：AI 不再固定是「女友小雅」，而是由灌入数据定义的
// 数字人——「他的档案」里描述的那个人本人（第一人称，事实见 utils/hisData.js）。聊天另一端
// （用户）的身份变成可换预设：女朋友/哥哥/弟弟/爸爸/妈妈/朋友，激活哪个预设，sysCore 就注入
// 哪层关系。预设只改「关系层」，档案事实永远第一人称属于 AI 本人；零虚构口径不变。
// 铁律：预设是先验不是牢笼——对方聊天中途自居了别的身份，AI 按对方当下的身份接话
// （用户原话：「我可以有不同的身份说我是他的哥哥……身份都是可以换的」）。

const storage = require("../platform/storage");
const ROLE_KEY = "aigf_chat_role";

// rel：关系描述（注入用）；label：设置页选择器显示名
const PRESETS = [
  { key: "girlfriend", label: "女朋友", rel: "你的女朋友，你们是恋人，在一起有一阵子了，关系很熟" },
  { key: "older-brother", label: "哥哥", rel: "你的哥哥，你们是亲兄弟，从小一起长大，关系很熟" },
  { key: "younger-brother", label: "弟弟", rel: "你的弟弟，你们是亲兄弟，关系很熟" },
  { key: "father", label: "爸爸", rel: "你的爸爸" },
  { key: "mother", label: "妈妈", rel: "你的妈妈" },
  { key: "friend", label: "朋友", rel: "你的老朋友，认识很多年了，关系很熟" }
];
const DEFAULT_KEY = "girlfriend"; // 当前要的预设：AI 用用户本人的数据当真实的人，用户身份是他的女朋友

function loadRole() {
  const v = storage.get(ROLE_KEY);
  return PRESETS.some((p) => p.key === v) ? v : DEFAULT_KEY;
}

function saveRole(key) {
  try {
    storage.set(ROLE_KEY, PRESETS.some((p) => p.key === key) ? key : DEFAULT_KEY);
  } catch (e) {
    // storage 异常静默：下次回默认
  }
}

function presetOf(key) {
  return PRESETS.find((p) => p.key === key) || PRESETS[0];
}

// 注入块：sysCore 身份层（core 永不裁）。未知/未配 key 兜底默认预设。
// 身份锚（v1.431.9）：这句只说「对方是谁」，但探针实测模型偶尔把它安到自己头上——
// 问「你是男是女」答「女的啊」（预设是女朋友），真机 v1.431.8 同款（问是谁答「你的
// 女朋友」）。补一句两侧钉死：预设描述的是对方，你自己始终是「他的档案」里那个人
// 本人（男的）；换预设（哥哥/爸爸）也不改变你是谁，只改对方是谁。
function roleBlock() {
  const p = presetOf(loadRole());
  return (
    "\n\n【你们的关系】正在跟你聊天的人是" + p.rel + "——这说的是对方的身份，不是你的。" +
    "你自己始终就是「他的档案」里那个人本人，男的。按这层关系自然相处；" +
    "对方中途自居了别的身份，就按对方当下的身份接话，别纠正别拆台。"
  );
}

module.exports = { ROLE_KEY, PRESETS, DEFAULT_KEY, loadRole, saveRole, presetOf, roleBlock };
