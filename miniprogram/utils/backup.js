"use strict";

// 聊天备份（v1.433.0，微信「聊天记录备份与迁移」同构；ChatGPT-Web/LobeChat 导出导入同款思路）：
// 纯逻辑模块——打包形状、解析校验、恢复计划全是纯函数，Node 可测（exporter.js 同家族）。
// 真机侧设置页拿 wx.getStorageInfoSync().keys 收集全部数据键（键随版本增减，不维护手写清单），
// 打包成 JSON 经 wx.shareFileMessage 转发出去，恢复从聊天记录选回文件覆盖导入。
// 图片等用户目录二进制文件不包含——文字与清单（聊天记录/记忆/档案/世界书/收藏）才是丢不起的。

const APP = "aigf";
const SCHEMA = 1;

// 收集范围：全部 aigf_ 前缀键 + 历史遗留 girlfriend 键。缓存类键（天气/热点）跟着走无害——
// 换机后第一次刷新就覆盖回来，不值得为此维护一个排除清单（排除清单本身也会过时）。
function pickDataKeys(keys) {
  const seen = {};
  const out = [];
  (keys || []).forEach((k) => {
    if (typeof k !== "string") return;
    if ((k.indexOf("aigf_") === 0 || k === "girlfriend") && !seen[k]) {
      seen[k] = true;
      out.push(k);
    }
  });
  return out;
}

// 打包：{app, schema, exportedAt, data}——app/schema 双版本戳，恢复侧逐项明示拒绝。
function packPayload(data, exportedAt) {
  return { app: APP, schema: SCHEMA, exportedAt: exportedAt || "", data: data || {} };
}

// 解析：任何不合法都 {ok:false, error:面向用户的文案}，页面 toast 原文；备份里混进的
// 外星键（非本应用命名）直接过滤，不进恢复计划。
function parsePayload(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: "文件不是合法的 JSON" };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, error: "文件不是备份格式" };
  if (obj.app !== APP) return { ok: false, error: "不是本应用的备份文件" };
  if (obj.schema !== SCHEMA) return { ok: false, error: "备份文件版本不兼容" };
  if (!obj.data || typeof obj.data !== "object" || Array.isArray(obj.data)) return { ok: false, error: "备份内容缺失" };
  const data = {};
  let count = 0;
  pickDataKeys(Object.keys(obj.data)).forEach((k) => {
    data[k] = obj.data[k];
    count++;
  });
  return { ok: true, data, count, exportedAt: obj.exportedAt || "" };
}

// 恢复计划：备份里有→写回；现在有但备份里没有→删掉。完整迁移不留残键——备份时的「清空
// 聊天」状态恢复出来也必须是清空态，残留旧键会让换机后多出幽灵数据。纯函数：write 是
// {键: 值} 表，remove 是要删的键数组。
function planRestore(data, currentKeys) {
  const write = {};
  Object.keys(data || {}).forEach((k) => {
    write[k] = data[k];
  });
  const inBackup = {};
  Object.keys(write).forEach((k) => {
    inBackup[k] = true;
  });
  const remove = pickDataKeys(currentKeys).filter((k) => !inBackup[k]);
  return { write, remove };
}

module.exports = { APP, SCHEMA, pickDataKeys, packPayload, parsePayload, planRestore };
