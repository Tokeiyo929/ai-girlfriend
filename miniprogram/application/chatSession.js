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
  if (o.quote || o.quoteImg) {
    message.quote = o.quote || "";
    message.quoteImg = o.quoteImg || "";
    message.quoteId = o.quoteId || "";
  }
  return {
    message,
    // 图片引用（v1.651.0，微信长按图片→引用 同构）：图注（配文/提取字）随括注带给模型，
    // 纯图只说「发的图片」——图片本体在上下文里有 vision image_url/文本层，模型能对上哪张
    quoteExtra: o.quoteImg
      ? (o.quoteWho === "self" ? "他引用了自己发的图片" : "他引用了你发的图片") +
        (o.quote ? "（图注「" + o.quote + "」）" : "") + "来回应："
      : o.quote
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

function shouldRetry(failed, reason, attempt) {
  return failed && reason !== "已取消" && (attempt || 0) < 1;
}

function retryHistory(messages, continuing) {
  const list = Array.isArray(messages) ? messages : [];
  return continuing ? list.filter((item) => item.id !== "__cont") : list.slice(0, -1);
}

function finalContent(options) {
  const o = options || {};
  if (o.continuing) return (o.base || "") + (o.finalText || "");
  if (o.failed) return o.finalText || (o.reason || "聊天回复失败") + "，点我重试";
  return o.finalText || "";
}

function stripContinue(messages) {
  return (messages || []).filter((item) => item.id !== "__cont");
}

function settleReply(options) {
  const o = options || {};
  const continuing = !!o.continuing;
  const replyText = continuing ? String(o.content || "").slice(String(o.base || "").length) : (o.finalText || "");
  if (typeof o.consolidate === "function") o.consolidate();
  if (typeof o.onAiReply === "function") o.onAiReply(replyText);
  if (!continuing && typeof o.speak === "function") o.speak();
  if (typeof o.afterReply === "function") o.afterReply();
  if (typeof o.digest === "function") o.digest();
  return replyText;
}

function createRequestLifecycle(version, currentVersion) {
  let finished = false;
  return {
    active() {
      return !finished && version === currentVersion();
    },
    finish() {
      finished = true;
    },
    finished() {
      return finished;
    }
  };
}

module.exports = {
  CONTINUE_NOTE,
  createUserMessage,
  prepareRegeneration,
  prepareContinuation,
  shouldRetry,
  retryHistory,
  finalContent,
  stripContinue,
  settleReply,
  createRequestLifecycle
};
