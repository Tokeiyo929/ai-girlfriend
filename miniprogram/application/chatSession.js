"use strict";

// 聊天会话的纯状态转换。
// 页面负责生命周期和渲染，领域规则与网络请求仍由现有编排层执行。

const CONTINUE_NOTE =
  "〔他按了继续——你上一条回复没说完。接着你上面最后那条消息从中断处直接往下写：" +
  "不要重复已说过的内容，不要另起话头，语气自然衔接，写完就收〕";

function textOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

function createUserMessage(options) {
  const o = options || {};
  const content = textOf(o.text);
  if (!content) return null;
  const message = {
    id: o.id,
    role: "user",
    content,
    ts: o.ts || Date.now()
  };
  if (o.quote) {
    message.quote = o.quote;
    message.quoteId = o.quoteId || "";
  }
  return {
    message,
    quoteExtra: o.quote
      ? (o.quoteWho === "self" ? "他引用了自己说的「" : "他引用了你说的「") +
        o.quote + "」来回应："
      : ""
  };
}

function prepareRegeneration(history, message) {
  const list = Array.isArray(history) ? history : [];
  if (!message || !message.id || !list.length || list[list.length - 1].id !== message.id) {
    return null;
  }
  const variants = message.variants
    ? message.variants.slice(0, message.variantIndex == null ? message.variants.length : message.variantIndex + 1)
    : [message.content];
  return {
    history: list.slice(0, -1),
    variantsPending: {
      variants,
      turnId: list[list.length - 2] ? list[list.length - 2].id : ""
    }
  };
}

function prepareContinuation(history, message) {
  const list = Array.isArray(history) ? history : [];
  if (!message || !message.id || !message.content || !list.length || list[list.length - 1].id !== message.id) {
    return null;
  }
  return {
    pending: { msg: message, base: message.content },
    note: CONTINUE_NOTE,
    history: list
  };
}

module.exports = { CONTINUE_NOTE, createUserMessage, prepareRegeneration, prepareContinuation };
