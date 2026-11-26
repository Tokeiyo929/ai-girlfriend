// 滚动摘要（v1.257.0，SillyTavern Summarize 同构）：上下文窗口裁掉的旧对话不蒸发——
// 被裁段攒够一批就让模型生成「对话脉络」摘要，每轮常驻注入，补上「今天聊了一天的整体线索」。
// ST 语义同构：
//   触发=按消息数定期（「消息开始被裁出 prompt 时」最理想 → 被裁未摘条数 ≥ DIGEST_BATCH 才摘）；
//   更新=增量滚动（Raw 模式：旧摘要 + 新消息一起送入重摘，脉络越滚越厚而非分段独立）；
//   非阻塞=Raw non-blocking（摘要请求不阻塞本轮聊天回复）。
// 个人裁剪：注入位置固定〔你们更早的对话脉络：…〕不上模板宏；上限/批次全局常量不上设置页；
// 删除消息导致的账本漂移容忍（最坏重复摘一段，无破坏性）。

// 攒批阈值：被裁未摘条数 ≥ 8 才触发一次摘要（ST 滑块「每 N 条消息」同构，省请求）
const DIGEST_BATCH = 8;
// 单次摘要素材硬顶（ST「Max messages per request」同构）：超取最旧的 20 条，防 token 爆炸
const DIGEST_SOURCE_MAX = 20;
// 目标摘要字数（ST「Target summary length」+ {{words}} 宏同构）
const DIGEST_WORDS = 200;

// 摘要系统提示词（ST Summary Prompt 同构）：只留事实与约定，口语水分全拧干
const DIGEST_PROMPT =
  "你是聊天记录压缩器。把下面的对话压成一段" + DIGEST_WORDS + "字以内的脉络摘要，" +
  "只保留事实、约定、情绪转折、聊过的话题和他透露的生活信息，删掉寒暄、重复和语气词。" +
  "用第三人称的「他」和「她」叙述。只输出摘要本身。";

// 被裁未摘条数（纯函数）：窗口外且账本未覆盖的段长
function pendingCount(total, upTo, limit) {
  const t = Number(total) || 0;
  const u = Number(upTo) || 0;
  const l = Number(limit) || 0;
  return Math.max(0, t - u - l);
}

// 摘要素材切片（纯函数）：usable = 已过滤 failed 的消息数组。取 [upTo, total-limit) 区间，
// 超 DIGEST_SOURCE_MAX 取最旧的一段（脉络从早往晚滚，新消息留给下一批）
function pendingSlice(usable, upTo, limit) {
  const start = Math.max(0, Number(upTo) || 0);
  const end = Math.max(start, (usable ? usable.length : 0) - (Number(limit) || 0));
  return usable.slice(start, end).slice(0, DIGEST_SOURCE_MAX);
}

// 是否该摘（接线判断）：素材非空且攒够 DIGEST_BATCH 条
function shouldDigest(usable, state, limit) {
  const s = state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const upTo = Number(s.upTo) || 0;
  const hasDigest = typeof s.digest === "string" && !!s.digest;
  if (!hasDigest && pendingCount(usable.length, upTo, limit) < DIGEST_BATCH) return false;
  return pendingSlice(usable, upTo, limit).length >= DIGEST_BATCH;
}

// 摘要请求消息体（纯函数，ST Raw 模式同构）：system = 摘要提示词 + 旧摘要，
// user = 本批消息（带「他/她」前缀的原文）。首摘无旧摘要时去掉旧脉络行。
function buildDigestMessages(state, texts) {
  const s = state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const prev = typeof s.digest === "string" ? s.digest.trim() : "";
  let sys = DIGEST_PROMPT;
  if (prev) sys += "\n\n你们之前的对话脉络如下：\n" + prev;
  const body = (texts || [])
    .filter((t) => typeof t === "string" && t.trim())
    .map((t) => (t.startsWith("他：") || t.startsWith("她：") ? t : "他：" + t))
    .join("\n");
  return [
    { role: "system", content: sys },
    { role: "user", content: body || "（本批无新对话）" }
  ];
}

// 摘要成功后的账本落定（纯函数）：digest=新摘要文本，upTo=已覆盖到本批末尾的条数
function settleDigest(state, usable, limit, digestText) {
  const s = state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const upTo = Number(s.upTo) || 0;
  const batch = pendingSlice(usable, upTo, limit).length;
  return { upTo: upTo + batch, digest: String(digestText || "").trim() };
}

// 每轮注入串（纯函数）：有摘要才有注入，空账本零影响
function pickDigest(state) {
  const s = state && typeof state === "object" && !Array.isArray(state) ? state : {};
  if (typeof s.digest === "string" && s.digest) {
    return "〔你们更早的对话脉络：" + s.digest + "〕";
  }
  return "";
}

// 消息对象 → 摘要素材文本（带角色前缀；图片消息取占位描述）
function toDigestText(msg) {
  if (!msg || typeof msg !== "object") return "";
  const who = msg.role === "user" ? "他" : "她";
  const body = msg.content ? String(msg.content) : (msg.imgPath ? "（发了一张图片）" : "");
  return body ? who + "：" + body : "";
}

module.exports = {
  DIGEST_BATCH, DIGEST_SOURCE_MAX, DIGEST_WORDS,
  pendingCount, pendingSlice, shouldDigest, buildDigestMessages, settleDigest, pickDigest, toDigestText
};
