const { createUtf8Decoder } = require("./utf8");
const http = require("../platform/http");

function bridgeRequest(settings, url, data, options) {
  return http.request({
    url,
    method: "POST",
    header: { "content-type": "application/json", "X-Pin": settings.bridgePin || "" },
    data,
    ...options
  });
}

function responseMessage(res) {
  if (!res || res.statusCode < 200 || res.statusCode >= 300) return null;
  const choice = res.data && res.data.choices && res.data.choices[0];
  return choice && choice.message;
}

function complete(settings, data, timeout = 60000) {
  return new Promise((resolve) => {
    try {
      bridgeRequest(settings, settings.apiBase, { model: settings.model, stream: false, ...data }, {
        timeout,
        success(res) {
          const msg = responseMessage(res);
          const text = msg && typeof msg.content === "string" && msg.content.trim();
          resolve(text || null);
        },
        fail() { resolve(null); }
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function statusError(status) {
  if (status === 401 || status === 403) return "聊天接口鉴权失败";
  if (status === 429) return "聊天接口请求过于频繁";
  return "聊天接口请求失败（HTTP " + status + "）";
}

function withoutImages(ingredients) {
  if (!ingredients || !Array.isArray(ingredients.messages)) return null;
  let removed = false;
  const messages = ingredients.messages.map((msg) => {
    if (!Array.isArray(msg.content) || !msg.content.some((part) => part.type === "image_url")) return msg;
    removed = true;
    const text = msg.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    return { ...msg, content: text + "\n[图片无法读取，请按文字回复]" };
  });
  return removed ? { ...ingredients, messages } : null;
}

function chatStream(opts) {
  const { settings, ingredients, onDelta, onFinish, onError, onThink } = opts;
  const timeout = settings.think ? 300000 : 120000;
  const idleMs = opts.watchdogMs > 0 ? opts.watchdogMs : 90000;
  const data = {
    model: settings.think ? "deepseek-reasoner" : settings.model,
    temperature: settings.temperature,
    effort: settings.effort,
    sysBudget: settings.sysBudget,
    ingredients
  };

  let phase = "stream";
  let streamTask;
  let wholeTask;
  let watchdog;
  let fullText = "";
  let fullThink = "";
  let sawStreamContent = false;
  let buffer = "";
  const decode = createUtf8Decoder();

  function stopTask(task) {
    if (!task || !task.abort) return;
    try { task.abort(); } catch (e) { /* 请求已结束 */ }
  }

  function finish(reason, retryable = true) {
    if (phase === "done") return;
    phase = "done";
    clearTimeout(watchdog);
    if (reason) onError(reason, fullText, retryable && !fullText);
    else onFinish(fullText);
  }

  function watch(ms) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (phase === "stream") {
        failStream("聊天请求超时");
      } else if (phase === "whole") {
        finish("聊天请求超时");
        stopTask(wholeTask);
      }
    }, ms);
  }

  function append(piece, thinking) {
    if (typeof thinking === "string" && thinking) {
      fullThink += thinking;
      if (onThink) onThink(thinking, fullThink);
    }
    if (phase !== "done" && typeof piece === "string" && piece) {
      fullText += piece;
      onDelta(piece, fullText);
    }
  }

  function failStream(reason) {
    if (phase !== "stream") return;
    if (sawStreamContent) {
      finish(reason);
      stopTask(streamTask);
      return;
    }
    requestWhole(ingredients);
  }

  function rejectHttp(status, sent) {
    if (!sawStreamContent && [400, 413, 415, 422].includes(status)) {
      const textOnly = withoutImages(sent);
      if (textOnly) {
        requestWhole(textOnly);
        return;
      }
    }
    finish(statusError(status), status >= 500);
  }

  function requestWhole(sent) {
    const previous = phase;
    phase = "whole";
    if (previous === "stream") stopTask(streamTask);
    watch(opts.watchdogMs > 0 ? idleMs : timeout);
    try {
      wholeTask = bridgeRequest(settings, settings.chatV2, { ...data, ingredients: sent, stream: false }, {
        timeout,
        success(res) {
          if (phase !== "whole") return;
          if (res.statusCode >= 400) {
            rejectHttp(res.statusCode, sent);
            return;
          }
          const msg = responseMessage(res);
          if (msg) append(msg.content, msg.reasoning_content);
          finish(fullText.trim() ? null : "聊天接口返回了空回复");
        },
        fail() { finish("无法连接聊天接口"); }
      });
    } catch (e) {
      finish("无法连接聊天接口");
    }
  }

  function handleLine(line) {
    if (phase !== "stream" || !line.startsWith("data:")) return;
    const value = line.slice(5).trim();
    if (value === "[DONE]") {
      if (fullText.trim()) finish();
      else failStream("聊天接口返回了空回复");
      return;
    }
    let event;
    try { event = JSON.parse(value); } catch (e) { return; }
    if (!event) return;
    if (event.error) {
      failStream("模型生成中断");
      return;
    }
    const choice = event.choices && event.choices[0];
    const delta = choice && (choice.delta || choice.message);
    if (!delta) return;
    if (delta.content || delta.reasoning_content) sawStreamContent = true;
    append(delta.content, delta.reasoning_content);
  }

  try {
    watch(opts.watchdogMs > 0 || !settings.think ? idleMs : timeout);
    streamTask = bridgeRequest(settings, settings.chatV2, { ...data, stream: true }, {
      timeout,
      enableChunked: true,
      success(res) {
        if (phase !== "stream") return;
        if (res.statusCode >= 400) {
          rejectHttp(res.statusCode, ingredients);
          return;
        }
        handleLine(buffer);
        if (phase !== "stream") return;
        if (!fullText.trim()) {
          const msg = responseMessage(res);
          if (msg) append(msg.content, msg.reasoning_content);
        }
        if (fullText.trim()) finish();
        else failStream("聊天接口返回了空回复");
      },
      fail() { failStream("无法连接聊天接口"); }
    });
    if (phase !== "stream") stopTask(streamTask);
    else if (streamTask && streamTask.onChunkReceived) {
      streamTask.onChunkReceived(({ data: chunk }) => {
        if (phase !== "stream") return;
        watch(idleMs);
        buffer += typeof chunk === "string" ? chunk : decode(chunk);
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) handleLine(line);
      });
    } else {
      failStream("当前基础库不支持流式输出");
    }
  } catch (e) {
    failStream("无法连接聊天接口");
  }

  return {
    abort() {
      if (phase === "done") return;
      const activeTask = phase === "stream" ? streamTask : wholeTask;
      finish(fullText.trim() ? null : "已取消", false);
      stopTask(activeTask);
    }
  };
}

function imageMessage(photo, prompt) {
  const { base64, mime } = typeof photo === "string" ? { base64: photo } : photo || {};
  return {
    role: "user",
    content: [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: "data:" + (mime || "image/jpeg") + ";base64," + base64, detail: "original" } }
    ]
  };
}

function describePhoto(settings, photo) {
  return complete(settings, {
    temperature: 0.2,
    messages: [imageMessage(photo, "用一句话（30字内）第三人称描述这张照片：他在哪、在做什么、画面里有什么值得注意的。只输出描述句，不要任何前缀。")]
  });
}

function translateText(settings, text) {
  return complete(settings, {
    temperature: 0.2,
    messages: [
      { role: "system", content: "你是翻译。把用户发来的内容翻译成简体中文，只输出译文本身，不要解释、不要引号、不要任何前缀。" },
      { role: "user", content: text }
    ]
  });
}

async function transcribeImage(settings, photo) {
  const text = await complete(settings, {
    temperature: 0,
    messages: [imageMessage(photo, "逐字转录这张图片里的全部文字（含屏幕截图、手写、路牌、菜单），保持原有换行与段落，不要翻译、不要总结、不要加任何前缀或说明。图里没有任何文字时只输出：无字。")]
  });
  return text && /^无字[。.\s]*$/.test(text) ? "" : text;
}

module.exports = { chatStream, complete, describePhoto, translateText, transcribeImage };
