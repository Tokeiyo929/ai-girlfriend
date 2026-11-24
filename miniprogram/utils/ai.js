// LLM 对话请求（OpenAI 兼容 /chat/completions）。
// 主路：enableChunked SSE 流式输出（打字机效果）；流式不可用/未收到任何增量时回退整段请求。

const { createUtf8Decoder } = require("./utf8");

function chatStream(opts) {
  const { settings, messages, onDelta, onFinish, onError } = opts;

  let finished = false;      // 已走完成功/失败收尾
  let gotAny = false;        // 是否已收到过流式增量（决定能否回退）
  let cancelled = false;     // 用户主动停止：不再触发整段兜底
  let fullText = "";
  let task = null;

  function done() {
    if (finished) return;
    finished = true;
    onFinish(fullText);
  }

  function failTo(reason) {
    if (finished) return;
    if (cancelled) {
      finished = true;
      onError(reason, fullText);
      return;
    }
    if (!gotAny) {
      fallbackWhole(reason);
      return;
    }
    finished = true;
    onError(reason, fullText);
  }

  // 整段请求兜底：某些环境不支持 enableChunked 时也能聊
  function fallbackWhole(reason) {
    finished = true;
    wx.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 120000,
      header: {
        "content-type": "application/json",
        Authorization: "Bearer " + settings.apiKey
      },
      data: {
        model: settings.model,
        messages,
        stream: false,
        temperature: settings.temperature,
        effort: settings.effort
      },
      success(res) {
        const body = res && res.data;
        const text =
          body &&
          body.choices &&
          body.choices[0] &&
          body.choices[0].message &&
          body.choices[0].message.content;
        if (typeof text === "string" && text) {
          onDelta(text);
          onFinish(text);
        } else {
          onError(`响应异常(${(res && res.statusCode) || "?"})`, "");
        }
      },
      fail(err) {
        onError((err && err.errMsg) || reason || "网络请求失败", "");
      }
    });
  }

  const decodeChunk = createUtf8Decoder();
  let lineBuf = "";

  function handleChunk(chunk) {
    if (finished) return;
    const text = typeof chunk === "string" ? chunk : decodeChunk(chunk);
    lineBuf += text;
    const lines = lineBuf.split("\n");
    lineBuf = lines.pop() || ""; // 最后一段可能是半行，留到下一块
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].replace(/\r$/, "");
      if (!line || line[0] === ":") continue;
      if (line.indexOf("data:") !== 0) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        done();
        return;
      }
      try {
        const json = JSON.parse(payload);
        const choice = json.choices && json.choices[0];
        const delta = choice && (choice.delta || choice.message);
        const piece = delta && delta.content;
        if (typeof piece === "string" && piece) {
          gotAny = true;
          fullText += piece;
          onDelta(piece, fullText);
        }
      } catch (e) {
        // 半包 JSON 留给后续 chunk 拼接（理论上 split 已按行切，忽略即可）
      }
    }
  }

  try {
    task = wx.request({
      url: settings.apiBase,
      method: "POST",
      enableChunked: true,
      timeout: 120000,
      header: {
        "content-type": "application/json",
        Authorization: "Bearer " + settings.apiKey
      },
      data: {
        model: settings.model,
        messages,
        stream: true,
        temperature: settings.temperature,
        effort: settings.effort
      },
      success() {
        // 流正常结束（或 [DONE] 后）也会走 success
        done();
      },
      fail(err) {
        failTo((err && err.errMsg) || "网络请求失败");
      }
    });
    if (task && task.onChunkReceived) {
      task.onChunkReceived((res) => handleChunk(res && res.data));
    } else {
      // 老基础库不支持分块：等 success 拿不到内容，直接走整段兜底
      failTo("当前基础库不支持流式输出");
    }
  } catch (e) {
    failTo(String(e && e.message ? e.message : e));
  }

  return {
    abort() {
      cancelled = true;
      if (task && task.abort) {
        try { task.abort(); } catch (e) { /* 已结束 */ }
      }
      if (gotAny) done(); // 停止时保留已生成的部分
      else if (!finished) failTo("已取消");
    }
  };
}

// 一句话描述照片（vision 调用，用于把照片沉成文字进记忆）；失败返回 null
function describePhoto(settings, base64) {
  return new Promise((resolve) => {
    wx.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        Authorization: "Bearer " + settings.apiKey
      },
      data: {
        model: settings.model,
        stream: false,
        temperature: 0.2,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "用一句话（30字内）第三人称描述这张照片：他在哪、在做什么、画面里有什么值得注意的。只输出描述句，不要任何前缀。"
              },
              { type: "image_url", image_url: { url: "data:image/jpeg;base64," + base64 } }
            ]
          }
        ]
      },
      success(res) {
        try {
          const text = (res.data.choices[0].message.content || "").trim();
          resolve(text || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

module.exports = { chatStream, describePhoto };
