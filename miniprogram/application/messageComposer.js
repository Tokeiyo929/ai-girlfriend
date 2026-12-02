"use strict";

// 消息对象构造器。页面只负责收集微信事件和展示反馈，消息形状在这里统一。

function timestamp(value) {
  return value || Date.now();
}

function location(options) {
  const o = options || {};
  const name = String(o.name || "").trim();
  if (!name) return null;
  const address = String(o.address || "");
  // 坐标（v1.473.0，微信点位置卡→地图详情 同构）：chooseLocation 返回的真实经纬度随卡落账，
  // 点卡 wx.openLocation 真开地图用；非法值丢弃（她侧位置卡是虚构地点没坐标，照旧纯展示）
  const lat = o.lat == null || o.lat === "" ? NaN : Number(o.lat);
  const lon = o.lon == null || o.lon === "" ? NaN : Number(o.lon);
  const hasGeo = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return {
    id: o.id,
    role: "user",
    location: hasGeo ? { name, address, lat, lon } : { name, address },
    content: "[位置] " + name + (address && address !== name ? "（" + address + "）" : ""),
    ts: timestamp(o.ts)
  };
}

function amount(value) {
  const n = Number(value);
  return n > 0 && n <= 888 ? Math.round(n * 100) / 100 : null;
}

function missedCall(options) {
  const o = options || {};
  // v1.463.0 视频来电同款拒接行（微信通话记录行同构，灰字 pat 家族不进 LLM）
  return { id: o.id, role: "pat", content: o.video ? "未接听——她给你打了个视频通话" : "未接听——她给你打了个语音通话", ts: timestamp(o.ts) };
}

function userMedia(options) {
  const o = options || {};
  const message = { id: o.id, role: "user", content: o.content || "", ts: timestamp(o.ts) };
  if (o.kind === "video") message.videoPath = o.path || "";
  else {
    message.imgPath = o.path || "";
    if (o.imageMime) message.imageMime = o.imageMime;
  }
  if (o.sticker) message.sticker = true;
  return message;
}

function userFile(options) {
  const o = options || {};
  const name = String(o.name || "").trim();
  if (!name) return null;
  return {
    id: o.id,
    role: "user",
    file: { name, kind: o.kind || "other", sizeKB: Math.max(1, Math.round((o.sizeKB || 0))) , path: o.path || "" },
    content: "[文件] " + name,
    ts: timestamp(o.ts)
  };
}

// 我推荐名片（v1.458.0，微信 ⊕→名片 同构）：微信推荐名片卡上只有名字和头衔，没有长导语
// （导语是引荐人说的话，落在他随卡片配的聊天文字里）——line 恒空，点卡浮层 wx:if 守空
function userContact(options) {
  const o = options || {};
  const name = String(o.name || "").trim();
  if (!name) return null;
  return {
    id: o.id,
    role: "user",
    contact: { name, role: String(o.role || ""), line: "" },
    content: "[名片] " + name,
    ts: timestamp(o.ts)
  };
}

// 我分享歌曲（v1.459.0，微信 ⊕→音乐 同构）：微信音乐分享卡上只有歌名和歌手，推荐语是
// 发的人随卡配的聊天文字——why 不给模型，点卡浮层同理（同 userContact line 恒空口径）
function userSong(options) {
  const o = options || {};
  const title = String(o.title || "").trim();
  if (!title) return null;
  return {
    id: o.id,
    role: "user",
    song: { title, artist: String(o.artist || "") },
    content: "[歌曲] " + title,
    ts: timestamp(o.ts)
  };
}

function voice(options) {
  const o = options || {};
  return {
    id: o.id,
    role: "user",
    content: o.content || "[语音]",
    voicePath: o.path || "",
    voiceSec: Math.max(1, Math.round((o.durationMs || 0) / 1000)),
    ts: timestamp(o.ts)
  };
}

function game(options) {
  const o = options || {};
  return {
    id: o.id,
    role: "user",
    type: o.kind,
    value: o.value,
    content: o.content,
    ts: timestamp(o.ts)
  };
}

function pat(options) {
  const o = options || {};
  return { id: o.id, role: "pat", content: o.content || "", ts: timestamp(o.ts) };
}

module.exports = { location, missedCall, userMedia, userFile, userContact, userSong, voice, game, pat };
